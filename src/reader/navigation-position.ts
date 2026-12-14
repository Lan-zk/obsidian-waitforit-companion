import { remainingReadingLabel } from "./reading-pace";
import { type App, type TFile } from "obsidian";
import { t } from "../i18n";
import type WaitforitCompanionPlugin from "../main";
import { anchorMatch, buildDomTextIndex, type DomTextIndex, type TextAnchor } from "./anchors";
import type { BookSource } from "./book-source";
import { chapterAtGlobalRatio, type ChapterSplit, type TocEntry } from "./chapters";
import { findRangeInContent, highlightSearchRange } from "./search";
import type { TocPreviewData } from "./toc-rail";
import { extractSectionExcerpt } from "./toc-ui";

import { computeWholeBookPages } from "./status-bar";
import { type HeadingPageEntry, type PendingHeadingTarget, type PendingSearchTarget, type HistoryEntry, normalizeHeading, firstClientRect } from "./navigation-core";
export interface NavigationHost {
  app: App;
  plugin: WaitforitCompanionPlugin;
  getSource(): BookSource | null;
  getSplit(): ChapterSplit | null;
  getChapterIndex(): number;
  getPage(): number;
  setPage(page: number): void;
  getTotalPages(): number;
  getPageStride(): number;
  isMeasured(): boolean;
  getContentEl(): HTMLElement | null;
  openFile(
    file: TFile,
    opts?: {
      chapterIndex?: number;
      pageRatio?: number | null;
      anchor?: TextAnchor | null;
      targetHeading?: string | null;
    }
  ): Promise<void>;
  openBookSource(
    source: BookSource,
    opts?: { chapterIndex?: number; pageRatio?: number | null; anchor?: TextAnchor | null }
  ): Promise<void>;
  renderChapter(
    index: number,
    options?: { landAtEnd?: boolean; stashCurrent?: boolean; direction?: -1 | 0 | 1 }
  ): Promise<void>;
  applyTransform(
    instant?: boolean,
    direction?: number,
    previousPage?: number,
    preserveInteractiveTurn?: boolean,
    skipOverlay?: boolean
  ): void;
  schedulePrefetch(): void;
  dismissTurnPopovers(): void;
  updateStatus(): void;
}

export class NavigationPosition {
  protected anchorIndex: DomTextIndex | null = null;
  protected readingAnchor: TextAnchor | null = null;
  protected pendingAnchor: TextAnchor | null = null;
  protected pendingHeading: PendingHeadingTarget | null = null;
  protected pendingSearch: PendingSearchTarget | null = null;
  protected pendingEndPage = false;
  protected pendingPageRatio: number | null = null;
  protected headingPages: HeadingPageEntry[] = [];
  protected readonly tocPreviewCache = new Map<number, TocPreviewData>();
  readonly historyBack: HistoryEntry[] = [];
  readonly historyForward: HistoryEntry[] = [];

  constructor(protected readonly host: NavigationHost) {}

  resetChapterState(landAtEnd = false): void {
    this.pendingEndPage = landAtEnd;
    this.anchorIndex = null;
    this.headingPages = [];
  }

  clearPendingTargets(): void {
    this.pendingHeading = null;
    this.pendingSearch = null;
    this.pendingAnchor = null;
    this.pendingEndPage = false;
    this.pendingPageRatio = null;
    this.readingAnchor = null;
  }

  clearSearchTarget(): void {
    this.pendingSearch = null;
  }

  clearTocPreviews(): void {
    this.tocPreviewCache.clear();
  }

  invalidateAnchorIndex(): void {
    this.anchorIndex = null;
  }

  setPendingHeading(target: PendingHeadingTarget | null): void {
    this.pendingHeading = target;
  }

  setPendingSearch(target: PendingSearchTarget | null): void {
    this.pendingSearch = target;
  }

  setPendingAnchor(anchor: TextAnchor | null, pageRatio: number | null): void {
    this.pendingAnchor = anchor;
    this.pendingPageRatio = pageRatio;
  }

  setPendingPageRatio(pageRatio: number | null): void {
    this.pendingPageRatio = pageRatio;
  }

  protected pageShownAt: number | null = null;

  recordForwardTurn(): void {
    const shownAt = this.pageShownAt;
    if (shownAt === null || !this.host.isMeasured() || this.hasPendingTargets()) return;
    const chars = this.host.getSplit()?.chars[this.host.getChapterIndex()] ?? 0;
    this.host.plugin.noteReadingSpeed(chars / this.host.getTotalPages(), Date.now() - shownAt);
  }

  resetReadingPace(): void {
    this.pageShownAt = null;
  }

  startReadingPage(): void {
    this.pageShownAt = Date.now();
  }

  getRemainingLabel(): string | null {
    const { plugin } = this.host;
    if (!plugin.settings.showRemainingReadingTime) return null;
    return remainingReadingLabel(
      this.host.getSplit()?.totalChars, this.globalProgress(), plugin.getReadingCpm()
    );
  }

  onUserPageTurn(): void {
    this.readingAnchor = null;
    this.pendingAnchor = null;
    this.pendingEndPage = false;
    this.pendingPageRatio = null;
  }

  hasPendingTargets(): boolean {
    return Boolean(
      this.pendingAnchor ||
        this.pendingHeading ||
        this.pendingSearch ||
        this.pendingEndPage ||
        this.pendingPageRatio !== null
    );
  }

  getActiveAnchor(): TextAnchor | null {
    return this.readingAnchor ?? this.captureAnchor();
  }

  getPendingOrActiveAnchor(): TextAnchor | null {
    return this.pendingAnchor ?? this.readingAnchor ?? this.captureAnchor();
  }

  protected textIndex(): DomTextIndex | null {
    const content = this.host.getContentEl();
    if (!content) return null;
    if (!this.anchorIndex) this.anchorIndex = buildDomTextIndex(content);
    return this.anchorIndex;
  }

  pageOfRect(rect: DOMRect): number {
    const content = this.host.getContentEl();
    const pageStride = this.host.getPageStride();
    if (!content || pageStride <= 0) return this.host.getPage();
    const offset = rect.left - content.getBoundingClientRect().left;
    const page = Math.floor(offset / pageStride + 0.001);
    const totalPages = this.host.getTotalPages();
    return Number.isFinite(page) ? Math.max(0, Math.min(totalPages - 1, page)) : 0;
  }

  globalProgress(withinChapter?: number): number {
    const split = this.host.getSplit();
    const page = this.host.getPage();
    const totalPages = this.host.getTotalPages();
    if (!split || split.totalChars <= 0) {
      return totalPages > 1 ? page / (totalPages - 1) : 0;
    }
    const within = withinChapter ?? (totalPages > 1 ? page / (totalPages - 1) : 0);
    const chapterIndex = this.host.getChapterIndex();
    const before = split.charsBefore[chapterIndex] ?? 0;
    const chars = split.chars[chapterIndex] ?? 0;
    return (before + within * chars) / split.totalChars;
  }

  captureAnchor(): TextAnchor | null {
    if (!this.host.isMeasured() || !this.host.getPageStride()) return null;
    const index = this.textIndex();
    if (!index || !index.text) return null;

    const currentPage = this.host.getPage();
    let lo = 0;
    let hi = index.text.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const range = index.rangeAt(mid) ?? index.rangeAt(mid + 1);
      const page = range ? this.pageOfRect(firstClientRect(range)) : currentPage;
      if (page < currentPage) lo = mid + 1;
      else hi = mid;
    }
    while (lo < index.text.length && (!index.rangeAt(lo) || index.text[lo] === " ")) lo++;

    const range = index.rangeAt(lo);
    if (!range || this.pageOfRect(firstClientRect(range)) !== currentPage) return null;

    const hint = this.globalProgress(lo / Math.max(1, index.text.length));
    return {
      v: 1,
      quote: index.text.slice(lo, lo + 96),
      prefix: index.text.slice(Math.max(0, lo - 48), lo),
      hint,
    };
  }

  protected anchorPage(anchor: TextAnchor): number | null {
    const index = this.textIndex();
    const split = this.host.getSplit();
    if (!index || !split) return null;
    const withinHint = chapterAtGlobalRatio(
      split.charsBefore,
      split.chars,
      split.totalChars,
      anchor.hint
    ).within;
    const match = anchorMatch(index.text, anchor, withinHint);
    const range = match ? index.rangeAt(match.start) : null;
    return range ? this.pageOfRect(firstClientRect(range)) : null;
  }

  retainLayoutAnchor(): void {
    if (!this.pendingAnchor && !this.pendingHeading && !this.pendingSearch && this.host.isMeasured()) {
      this.pendingAnchor = this.readingAnchor ?? this.captureAnchor();
      if (this.pendingAnchor) {
        const totalPages = this.host.getTotalPages();
        this.pendingPageRatio = totalPages > 1 ? this.host.getPage() / (totalPages - 1) : 0;
      }
    }
  }

  resolvePendingPage(currentPage: number, totalPages: number, mediaPending: boolean): number {
    const content = this.host.getContentEl();
    let nextPage = currentPage;

    if (this.pendingHeading) {
      const targetEl = this.resolveHeadingEl(this.pendingHeading.index, this.pendingHeading.text);
      if (targetEl) nextPage = this.pageOfRect(targetEl.getBoundingClientRect());
      if (!mediaPending) this.pendingHeading = null;
    } else if (this.pendingSearch && content) {
      const range = findRangeInContent(content, this.pendingSearch.query, this.pendingSearch.ordinal);
      if (range) {
        nextPage = this.pageOfRect(firstClientRect(range));
        if (!this.pendingSearch.highlighted) {
          highlightSearchRange(content, range);
          this.pendingSearch.highlighted = true;
        }
      } else {
        nextPage = Math.round(this.pendingSearch.fraction * (totalPages - 1));
      }
      if (!mediaPending) this.pendingSearch = null;
    } else if (this.pendingAnchor) {
      const resolvedPage = this.anchorPage(this.pendingAnchor);
      if (resolvedPage !== null) {
        nextPage = resolvedPage;
      } else if (this.pendingPageRatio !== null) {
        nextPage = Math.round(this.pendingPageRatio * (totalPages - 1));
      }
      if (!mediaPending) {
        this.readingAnchor = resolvedPage !== null ? this.pendingAnchor : null;
        this.pendingAnchor = null;
        this.pendingPageRatio = null;
      }
    } else if (this.pendingEndPage) {
      nextPage = totalPages - 1;
      if (!mediaPending) this.pendingEndPage = false;
    } else if (this.pendingPageRatio !== null) {
      nextPage = Math.round(this.pendingPageRatio * (totalPages - 1));
      if (!mediaPending) this.pendingPageRatio = null;
    }

    return Math.max(0, Math.min(totalPages - 1, nextPage));
  }

  persistCurrentReadingPosition(flushNow = false): void {
    const source = this.host.getSource();
    if (!source || !this.host.isMeasured()) return;
    if (this.hasPendingTargets()) return;

    const totalPages = this.host.getTotalPages();
    const anchor = this.readingAnchor ?? this.captureAnchor();
    const ratio = totalPages > 1 ? this.host.getPage() / (totalPages - 1) : 0;
    const split = this.host.getSplit();
    const chIdx = this.host.getChapterIndex();
    const globalRatio = this.globalProgress(ratio);
    const wholeTotalPages = split
      ? computeWholeBookPages({
          page: this.host.getPage(),
          totalPages,
          chapterIndex: chIdx,
          chapterCount: split.chapters.length,
          charsBefore: split.charsBefore[chIdx],
          chapterChars: split.chars[chIdx],
          totalChars: split.totalChars,
        }).totalPages
      : totalPages;
    this.host.plugin.saveReadingPosition(
      source.id,
      {
        chapterIndex: chIdx,
        ratio,
        anchor: anchor ?? undefined,
        updatedAt: Date.now(),
      },
      flushNow,
      {
        title: source.title,
        stats: {
          lastProgressRatio: Math.max(0, Math.min(1, globalRatio)),
          totalPages: wholeTotalPages,
          totalChars: split?.totalChars,
        },
      }
    );
  }

  protected headingEls(root?: HTMLElement | null): HTMLElement[] {
    const scope = root ?? this.host.getContentEl();
    if (!scope) return [];
    return Array.from(scope.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")).filter(
      (el) =>
        !el.classList.contains("wf-reader-doc-title") &&
        !el.closest(".markdown-embed, blockquote, .callout")
    );
  }

  protected findSectionEl(filePath: string): HTMLElement | null {
    const content = this.host.getContentEl();
    if (!content) return null;
    for (const sec of Array.from(content.querySelectorAll<HTMLElement>(".wf-book-section"))) {
      if (sec.dataset.wfFilePath === filePath) return sec;
    }
    return null;
  }

  protected getActiveVisibleSection(): HTMLElement | null {
    const content = this.host.getContentEl();
    const stage = content?.parentElement ?? null;
    if (!content || !stage) return null;
    const sections = Array.from(content.querySelectorAll<HTMLElement>(".wf-book-section"));
    if (sections.length === 0) return null;
    const stageRect = stage.getBoundingClientRect();
    let best: HTMLElement | null = null;
    let bestOverlap = -1;
    for (const sec of sections) {
      const rect = sec.getBoundingClientRect();
      const overlap = Math.min(rect.right, stageRect.right) - Math.max(rect.left, stageRect.left);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = sec;
      }
    }
    return bestOverlap > 0 ? best : sections[0];
  }

  resolveHeadingEl(index: number, text: string, root?: HTMLElement | null): HTMLElement | null {
    const els = this.headingEls(root);
    if (els.length === 0) return null;
    const want = normalizeHeading(text);
    if (want) {
      let best: HTMLElement | null = null;
      let bestDistance = Infinity;
      for (let i = 0; i < els.length; i++) {
        if (normalizeHeading(els[i].textContent ?? "") !== want) continue;
        const d = Math.abs(i - index);
        if (d < bestDistance) {
          bestDistance = d;
          best = els[i];
        }
      }
      if (best) return best;
    }
    return els[index] ?? null;
  }

  protected resolveTocEntryEl(entry: TocEntry): HTMLElement | null {
    if (entry.filePath) {
      const sec = this.findSectionEl(entry.filePath);
      if (sec) {
        const secIdx = entry.headingInSection ?? entry.headingInChapter;
        if (secIdx < 0) {
          return sec.querySelector<HTMLElement>(".wf-reader-doc-title") ?? sec;
        }
        return this.resolveHeadingEl(secIdx, entry.text, sec);
      }
    }
    return this.resolveHeadingEl(entry.headingInChapter, entry.text);
  }

  indexHeadingPages(): void {
    this.headingPages = [];
    const split = this.host.getSplit();
    const content = this.host.getContentEl();
    if (!split || !content || this.host.getPageStride() <= 0) return;
    const chapterIndex = this.host.getChapterIndex();
    const mine: number[] = [];
    for (let i = 0; i < split.toc.length; i++) {
      if (split.toc[i].chapter === chapterIndex) mine.push(i);
    }
    if (mine.length === 0) return;

    const els = this.headingEls();
    const hasPackedSections = Boolean(content.querySelector(".wf-book-section"));
    const exact = !hasPackedSections && els.length === mine.length && els.length > 0;
    const indexed: HeadingPageEntry[] = [];
    mine.forEach((tocIndex, k) => {
      const entry = split.toc[tocIndex];
      const el = exact ? els[k] : this.resolveTocEntryEl(entry);
      if (el) {
        indexed.push({ page: this.pageOfRect(el.getBoundingClientRect()), tocIndex });
      }
    });
    indexed.sort((a, b) => a.page - b.page);
    this.headingPages = indexed;
  }

  currentTocIndex(): number {
    const split = this.host.getSplit();
    if (!split || split.toc.length === 0) return -1;
    const page = this.host.getPage();
    let active = -1;
    for (const item of this.headingPages) {
      if (item.page < page) {
        active = item.tocIndex;
      } else if (item.page === page) {
        return item.tocIndex;
      } else {
        break;
      }
    }
    if (active >= 0) return active;

    const chapterIndex = this.host.getChapterIndex();
    for (let i = split.toc.length - 1; i >= 0; i--) {
      if (split.toc[i].chapter < chapterIndex) return i;
    }
    return -1;
  }

  resolveCurrentSectionTitle(): string {
    const split = this.host.getSplit();
    const tocIdx = this.currentTocIndex();
    if (tocIdx >= 0 && split) {
      return split.toc[tocIdx].text;
    }
    const source = this.host.getSource();
    return source?.getChapterTitle(this.host.getChapterIndex()) ?? t("reader.tocTitle");
  }

  getTocPreview(entry: TocEntry, index: number): TocPreviewData {
    const cached = this.tocPreviewCache.get(index);
    if (cached) return cached;

    const bodyLines = this.host.getSource()?.getBodyLines(entry.chapter, entry.filePath) ?? [];
    const title = entry.text.trim() || t("reader.tocUntitled");
    const extracted = extractSectionExcerpt(
      (n) => (n >= 0 && n < bodyLines.length ? bodyLines[n] : undefined),
      bodyLines.length,
      entry.line,
      { headingLevel: entry.level }
    );
    const preview: TocPreviewData = {
      title,
      excerpt: extracted.text,
      isMuted: extracted.isMuted,
    };
    this.tocPreviewCache.set(index, preview);
    return preview;
  }

}
