import { Notice, parseLinktext, setIcon, type App, type TFile } from "obsidian";
import { t } from "../i18n";
import type WaitforitCompanionPlugin from "../main";
import {
  anchorMatch,
  buildDomTextIndex,
  findAnchorChapter,
  findSourceLineForAnchor,
  type DomTextIndex,
  type TextAnchor,
} from "./anchors";
import type { BookSource } from "./book-source";
import { chapterAtGlobalRatio, type ChapterSplit, type TocEntry } from "./chapters";
import type { BookmarkEntry, SavedReadingPosition } from "../storage";
import {
  clearSearchHighlights,
  findRangeInContent,
  highlightSearchRange,
  searchChapters,
  type SearchHit,
} from "./search";
import type { TocPreviewData } from "./toc-rail";
import { extractSectionExcerpt } from "./toc-ui";

export interface HeadingPageEntry {
  page: number;
  tocIndex: number;
}

export interface PendingHeadingTarget {
  index: number;
  text: string;
}

export interface PendingSearchTarget {
  query: string;
  ordinal: number;
  fraction: number;
  highlighted: boolean;
}

export interface HistoryEntry {
  sourceId?: string;
  filePath: string;
  chapterIndex: number;
  pageRatio: number;
  anchor: TextAnchor | null;
}

export function createBookmarkEntry(params: {
  label: string;
  chapterIndex: number;
  pageRatio: number;
  anchor?: TextAnchor | null;
  createdAt?: number;
}): BookmarkEntry {
  const createdAt = params.createdAt ?? Date.now();
  const ratioKey = Math.round(Math.max(0, Math.min(1, params.pageRatio)) * 1000);
  return {
    id: `bm-${createdAt}-${params.chapterIndex}-${ratioKey}`,
    label: params.label.trim() || t("reader.chapterFallback", { n: params.chapterIndex + 1 }),
    chapterIndex: Math.max(0, params.chapterIndex),
    pageRatio: Math.max(0, Math.min(1, params.pageRatio)),
    ...(params.anchor ? { anchor: params.anchor } : {}),
    createdAt,
  };
}

export function findNearbyBookmark(
  bookmarks: readonly BookmarkEntry[],
  chapterIndex: number,
  pageRatio: number,
  anchor?: TextAnchor | null
): BookmarkEntry | null {
  for (const bm of bookmarks) {
    if (bm.chapterIndex !== chapterIndex) continue;
    if (anchor?.quote && bm.anchor?.quote && bm.anchor.quote === anchor.quote) {
      return bm;
    }
    if (Math.abs(bm.pageRatio - pageRatio) < 0.04) {
      return bm;
    }
  }
  return null;
}

export type ChapterStepTarget =
  | { kind: "heading"; entry: TocEntry }
  | { kind: "chapter"; chapterIndex: number }
  | { kind: "page"; page: number };

export function computeChapterStepTarget(params: {
  direction: -1 | 1;
  chapterIndex: number;
  chapterCount: number;
  page: number;
  toc: readonly TocEntry[];
  currentTocIndex: number;
  currentHeadingPage?: number | null;
}): ChapterStepTarget | null {
  const { direction, chapterIndex, chapterCount, page, toc, currentTocIndex, currentHeadingPage } = params;
  if (direction > 0) {
    if (currentTocIndex + 1 < toc.length) {
      const nextEntry = toc[currentTocIndex + 1];
      if (nextEntry.chapter > chapterIndex + 1 && chapterIndex + 1 < chapterCount) {
        return { kind: "chapter", chapterIndex: chapterIndex + 1 };
      }
      return { kind: "heading", entry: nextEntry };
    }
    if (chapterIndex + 1 < chapterCount) {
      return { kind: "chapter", chapterIndex: chapterIndex + 1 };
    }
    return null;
  }

  if (currentTocIndex >= 0 && currentTocIndex < toc.length) {
    if (typeof currentHeadingPage === "number" && currentHeadingPage >= 0 && page > currentHeadingPage) {
      return { kind: "page", page: currentHeadingPage };
    }
    if (toc[currentTocIndex].chapter < chapterIndex) {
      if (page > 0) return { kind: "page", page: 0 };
      return { kind: "heading", entry: toc[currentTocIndex] };
    }
    if (toc[currentTocIndex].chapter === chapterIndex && page > 0 && currentHeadingPage == null) {
      return { kind: "page", page: 0 };
    }
    if (currentTocIndex > 0) {
      return { kind: "heading", entry: toc[currentTocIndex - 1] };
    }
    if (page > 0) {
      return { kind: "page", page: 0 };
    }
    if (chapterIndex > 0) {
      return { kind: "chapter", chapterIndex: chapterIndex - 1 };
    }
    return null;
  }

  if (page > 0) {
    return { kind: "page", page: 0 };
  }
  if (chapterIndex > 0) {
    return { kind: "chapter", chapterIndex: chapterIndex - 1 };
  }
  return null;
}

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

export function normalizeHeading(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

export function firstClientRect(range: Range): DOMRect {
  const rects = range.getClientRects();
  return rects.length > 0 ? rects[0] : range.getBoundingClientRect();
}

/**
 * Manages text anchors, reading progress persistence, heading-page index,
 * internal link jumps, and the in-reader back/forward history stack.
 */
export interface ReadingPaceSample {
  /** Epoch ms of the page turn. */
  t: number;
  /** Global book progress 0..1 after the turn. */
  g: number;
}

export const READING_PACE_MIN_GAP_MS = 2000;
export const READING_PACE_MAX_GAP_MS = 180000;
/** Forward jumps above this progress delta are navigation, not reading. */
export const READING_PACE_MAX_DELTA = 0.25;
export const READING_PACE_SAMPLE_CAP = 40;

/**
 * Estimates reading speed as global-progress-per-ms over recent sequential page
 * turns, ignoring speed-skims (<2s), idle gaps (>180s), backward turns, and jumps.
 */
export function computeReadingPace(samples: readonly ReadingPaceSample[]): number | null {
  let deltaProgress = 0;
  let deltaTime = 0;
  for (let i = 1; i < samples.length; i++) {
    const gap = samples[i].t - samples[i - 1].t;
    const delta = samples[i].g - samples[i - 1].g;
    if (gap < READING_PACE_MIN_GAP_MS || gap > READING_PACE_MAX_GAP_MS) continue;
    if (delta <= 0 || delta > READING_PACE_MAX_DELTA) continue;
    deltaProgress += delta;
    deltaTime += gap;
  }
  return deltaTime > 0 ? deltaProgress / deltaTime : null;
}

/** Projects minutes left from the current progress and measured pace; null when unmeasured. */
export function estimateRemainingMinutes(progress: number, pace: number | null): number | null {
  if (!pace || pace <= 0) return null;
  const remaining = 1 - Math.max(0, Math.min(1, progress));
  if (remaining <= 0) return 0;
  return remaining / pace / 60000;
}

export class ReaderNavigation {
  private anchorIndex: DomTextIndex | null = null;
  private readingAnchor: TextAnchor | null = null;
  private pendingAnchor: TextAnchor | null = null;
  private pendingHeading: PendingHeadingTarget | null = null;
  private pendingSearch: PendingSearchTarget | null = null;
  private pendingEndPage = false;
  private pendingPageRatio: number | null = null;
  private headingPages: HeadingPageEntry[] = [];
  private readonly tocPreviewCache = new Map<number, TocPreviewData>();
  readonly historyBack: HistoryEntry[] = [];
  readonly historyForward: HistoryEntry[] = [];

  constructor(private readonly host: NavigationHost) {}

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

  private paceSamples: ReadingPaceSample[] = [];

  /** Records one genuine sequential page turn for reading-speed estimation. */
  noteReadingPace(): void {
    const g = this.globalProgress();
    const last = this.paceSamples[this.paceSamples.length - 1];
    if (last && Math.abs(last.g - g) < 1e-6) return;
    this.paceSamples.push({ t: Date.now(), g });
    if (this.paceSamples.length > READING_PACE_SAMPLE_CAP) this.paceSamples.shift();
  }

  resetReadingPace(): void {
    this.paceSamples = [];
  }

  /** Remaining-reading label for the status bar, or null when disabled/unmeasured. */
  getRemainingLabel(): string | null {
    const settings = this.host.plugin.settings;
    if (!settings.showRemainingReadingTime) return null;
    const minutes = estimateRemainingMinutes(this.globalProgress(), computeReadingPace(this.paceSamples));
    if (minutes === null || minutes <= 0) return null;
    if (minutes < 1) return t("reader.remainingUnderMinute");
    if (minutes >= 90) return t("reader.remainingHours", { h: Math.round(minutes / 60) });
    return t("reader.remainingMinutes", { n: Math.round(minutes) });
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

  private textIndex(): DomTextIndex | null {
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

  private anchorPage(anchor: TextAnchor): number | null {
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
          totalPages,
          totalChars: split?.totalChars,
        },
      }
    );
  }

  private headingEls(root?: HTMLElement | null): HTMLElement[] {
    const scope = root ?? this.host.getContentEl();
    if (!scope) return [];
    return Array.from(scope.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")).filter(
      (el) =>
        !el.classList.contains("wf-reader-doc-title") &&
        !el.closest(".markdown-embed, blockquote, .callout")
    );
  }

  private findSectionEl(filePath: string): HTMLElement | null {
    const content = this.host.getContentEl();
    if (!content) return null;
    for (const sec of Array.from(content.querySelectorAll<HTMLElement>(".wf-book-section"))) {
      if (sec.dataset.wfFilePath === filePath) return sec;
    }
    return null;
  }

  private getActiveVisibleSection(): HTMLElement | null {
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

  private resolveTocEntryEl(entry: TocEntry): HTMLElement | null {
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

  private captureHistoryEntry(): HistoryEntry | null {
    const source = this.host.getSource();
    const file = source?.resolveFile(this.host.getChapterIndex());
    if (!file) return null;
    const totalPages = this.host.getTotalPages();
    const pageRatio = totalPages > 1 ? this.host.getPage() / (totalPages - 1) : 0;
    return {
      sourceId: source?.id,
      filePath: file.path,
      chapterIndex: this.host.getChapterIndex(),
      pageRatio,
      anchor: this.readingAnchor ?? this.captureAnchor(),
    };
  }

  pushHistoryCheckpoint(): void {
    const current = this.captureHistoryEntry();
    if (!current) return;
    this.historyBack.push(current);
    if (this.historyBack.length > 50) this.historyBack.shift();
    this.historyForward.length = 0;
  }

  private async restoreHistoryEntry(entry: HistoryEntry): Promise<void> {
    const activeSource = this.host.getSource();
    if (entry.sourceId && activeSource && activeSource.id === entry.sourceId) {
      this.onUserPageTurn();
      this.clearPendingTargets();
      if (entry.anchor) this.setPendingAnchor(entry.anchor, entry.pageRatio);
      else this.setPendingPageRatio(entry.pageRatio);
      if (entry.chapterIndex === this.host.getChapterIndex() && this.host.isMeasured()) {
        const anchorPage = entry.anchor ? this.anchorPage(entry.anchor) : null;
        const target = anchorPage ?? Math.round(entry.pageRatio * Math.max(0, this.host.getTotalPages() - 1));
        this.goTo(target, true);
      } else {
        await this.host.renderChapter(entry.chapterIndex);
      }
      this.host.updateStatus();
      this.host.app.workspace.requestSaveLayout();
      return;
    }

    const book = entry.sourceId ? this.host.plugin.createBookSource(entry.sourceId) : null;
    if (book) {
      await this.host.openBookSource(book, {
        chapterIndex: entry.chapterIndex,
        pageRatio: entry.pageRatio,
        anchor: entry.anchor,
      });
    } else {
      const file = this.host.app.vault.getFileByPath(entry.filePath);
      if (!file) return;
      await this.host.openFile(file, {
        chapterIndex: entry.chapterIndex,
        pageRatio: entry.pageRatio,
        anchor: entry.anchor,
      });
    }
    this.host.updateStatus();
    this.host.app.workspace.requestSaveLayout();
  }

  previewGlobalRatio(ratio: number): { pct: number; label: string } {
    const clamped = Math.max(0, Math.min(1, ratio));
    const pct = Math.round(clamped * 100);
    const split = this.host.getSplit();
    if (!split || split.totalChars <= 0) {
      return { pct, label: this.host.getSource()?.title ?? t("reader.tocTitle") };
    }
    const { chapter } = chapterAtGlobalRatio(split.charsBefore, split.chars, split.totalChars, clamped);
    let bestToc: TocEntry | null = null;
    for (const item of split.toc) {
      if (item.chapter <= chapter) bestToc = item;
      else break;
    }
    const label = bestToc?.text.trim() || this.host.getSource()?.getChapterTitle(chapter) || t("reader.tocTitle");
    return { pct, label };
  }

  async goToGlobalRatio(ratio: number): Promise<void> {
    const split = this.host.getSplit();
    if (!split || split.totalChars <= 0) return;
    const clamped = Math.max(0, Math.min(1, ratio));
    this.pushHistoryCheckpoint();
    const { chapter, within } = chapterAtGlobalRatio(
      split.charsBefore,
      split.chars,
      split.totalChars,
      clamped
    );
    this.host.dismissTurnPopovers();
    this.onUserPageTurn();
    if (chapter === this.host.getChapterIndex() && this.host.isMeasured()) {
      const total = this.host.getTotalPages();
      this.goTo(Math.round(within * Math.max(0, total - 1)), true);
      return;
    }
    this.clearPendingTargets();
    this.setPendingPageRatio(within);
    await this.host.renderChapter(chapter);
    this.host.updateStatus();
    this.host.app.workspace.requestSaveLayout();
  }

  async stepChapter(direction: -1 | 1): Promise<boolean> {
    const split = this.host.getSplit();
    if (!split) return false;
    const chapterIndex = this.host.getChapterIndex();
    const page = this.host.getPage();
    const curTocIdx = this.currentTocIndex();
    const curHeadingPage =
      curTocIdx >= 0
        ? (this.headingPages.find((hp) => hp.tocIndex === curTocIdx)?.page ?? null)
        : null;
    const step = computeChapterStepTarget({
      direction,
      chapterIndex,
      chapterCount: split.chapters.length,
      page,
      toc: split.toc,
      currentTocIndex: curTocIdx,
      currentHeadingPage: curTocIdx >= 0 && split.toc[curTocIdx]?.chapter === chapterIndex ? curHeadingPage : null,
    });
    if (!step) return false;

    this.pushHistoryCheckpoint();
    if (step.kind === "page") {
      this.goTo(step.page);
      return true;
    }
    if (step.kind === "heading") {
      this.goToTocEntry(step.entry);
      return true;
    }
    this.onUserPageTurn();
    this.clearPendingTargets();
    await this.host.renderChapter(step.chapterIndex, { direction });
    this.host.updateStatus();
    this.host.app.workspace.requestSaveLayout();
    return true;
  }

  getBookmarks(): BookmarkEntry[] {
    const source = this.host.getSource();
    if (!source) return [];
    return this.host.plugin.getBookRecord(source.id)?.bookmarks ?? [];
  }

  hasBookmarkNearCurrent(): boolean {
    const source = this.host.getSource();
    if (!source || !this.host.isMeasured()) return false;
    const totalPages = this.host.getTotalPages();
    const ratio = totalPages > 1 ? this.host.getPage() / (totalPages - 1) : 0;
    const anchor = this.readingAnchor ?? this.captureAnchor();
    return findNearbyBookmark(this.getBookmarks(), this.host.getChapterIndex(), ratio, anchor) !== null;
  }

  toggleCurrentBookmark(): boolean {
    const source = this.host.getSource();
    if (!source || !this.host.isMeasured()) return false;
    const chapterIndex = this.host.getChapterIndex();
    const totalPages = this.host.getTotalPages();
    const pageRatio = totalPages > 1 ? this.host.getPage() / (totalPages - 1) : 0;
    const anchor = this.readingAnchor ?? this.captureAnchor();
    const existing = findNearbyBookmark(this.getBookmarks(), chapterIndex, pageRatio, anchor);

    if (existing) {
      this.host.plugin.deleteBookBookmark(source.id, existing.id, true);
      new Notice(t("reader.bookmarkRemovedNotice"));
      this.host.updateStatus();
      return false;
    }

    const section = this.resolveCurrentSectionTitle();
    const pct = Math.round(this.globalProgress() * 100);
    const label = section ? `${section} (${pct}%)` : `${source.title} (${pct}%)`;
    const entry = createBookmarkEntry({
      label,
      chapterIndex,
      pageRatio,
      anchor,
    });
    this.host.plugin.saveBookBookmarks(source.id, entry, { title: source.title }, true);
    new Notice(t("reader.bookmarkAddedNotice"));
    this.host.updateStatus();
    return true;
  }

  async jumpToBookmark(entry: BookmarkEntry): Promise<void> {
    const source = this.host.getSource();
    const split = this.host.getSplit();
    if (!source || !split) return;
    this.pushHistoryCheckpoint();
    const targetChapter = Math.max(0, Math.min(entry.chapterIndex, split.chapters.length - 1));
    this.onUserPageTurn();
    this.clearPendingTargets();

    if (targetChapter === this.host.getChapterIndex() && this.host.isMeasured()) {
      const anchorPage = entry.anchor ? this.anchorPage(entry.anchor) : null;
      const target = anchorPage ?? Math.round(entry.pageRatio * Math.max(0, this.host.getTotalPages() - 1));
      this.goTo(target, true);
      return;
    }

    if (entry.anchor) this.setPendingAnchor(entry.anchor, entry.pageRatio);
    else this.setPendingPageRatio(entry.pageRatio);
    await this.host.renderChapter(targetChapter);
    this.host.updateStatus();
    this.host.app.workspace.requestSaveLayout();
  }

  async goHistoryBack(): Promise<void> {
    const prev = this.historyBack.pop();
    if (!prev) return;
    const current = this.captureHistoryEntry();
    if (current) this.historyForward.push(current);
    await this.restoreHistoryEntry(prev);
  }

  async goHistoryForward(): Promise<void> {
    const next = this.historyForward.pop();
    if (!next) return;
    const current = this.captureHistoryEntry();
    if (current) this.historyBack.push(current);
    await this.restoreHistoryEntry(next);
  }

  handleInternalLinkClick(linkEl: HTMLAnchorElement, event: MouseEvent): void {
    const chapterIndex = this.host.getChapterIndex();
    const source = this.host.getSource();
    const secPath = linkEl.closest<HTMLElement>(".wf-book-section")?.dataset.wfFilePath;
    const file =
      (secPath ? source?.getSectionByFilePath?.(chapterIndex, secPath)?.file : null) ??
      source?.resolveFile(chapterIndex);
    if (!file) return;
    const linktext = linkEl.getAttribute("data-href") ?? linkEl.getAttribute("href") ?? "";
    if (!linktext) return;

    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1) {
      event.preventDefault();
      void this.host.app.workspace.openLinkText(linktext, file.path, true);
      return;
    }

    const { path: linkPath, subpath } = parseLinktext(linktext);
    const dest = this.host.app.metadataCache.getFirstLinkpathDest(linkPath || file.path, file.path);
    if (!dest || dest.extension !== "md") {
      event.preventDefault();
      void this.host.app.workspace.openLinkText(linktext, file.path, false);
      return;
    }

    event.preventDefault();
    const headingSubpath = subpath.startsWith("#") && !subpath.startsWith("#^") ? subpath.slice(1) : null;

    if (dest === file) {
      const source = this.host.getSource();
      const split = this.host.getSplit();
      if (headingSubpath && split) {
        const want = normalizeHeading(headingSubpath);
        const entry =
          split.toc.find(
            (item) => source?.resolveFile(item.chapter) === file && normalizeHeading(item.text) === want
          ) ?? split.toc.find((item) => normalizeHeading(item.text) === want);
        if (entry) {
          this.goToTocEntry(entry);
          return;
        }
      }
      return;
    }

    const current = this.captureHistoryEntry();
    if (current) {
      this.historyBack.push(current);
      this.historyForward.length = 0;
    }
    void this.host.openFile(dest, { targetHeading: headingSubpath }).then(() => {
      this.host.updateStatus();
      this.host.app.workspace.requestSaveLayout();
    });
  }

  goTo(page: number, instant = false, skipOverlay = false): void {
    const current = this.host.getPage();
    const target = Math.max(0, Math.min(page, this.host.getTotalPages() - 1));
    if (target !== current) {
      const direction = target > current ? 1 : -1;
      this.host.dismissTurnPopovers();
      this.onUserPageTurn();
      this.host.setPage(target);
      if (Math.abs(target - current) === 1) this.noteReadingPace();
      this.host.applyTransform(instant, direction, current, false, skipOverlay);
      this.host.updateStatus();
      this.persistCurrentReadingPosition();
      this.host.schedulePrefetch();
      this.host.app.workspace.requestSaveLayout();
    }
  }

  commitInteractiveCurlPage(targetPage: number): void {
    this.host.setPage(targetPage);
    this.onUserPageTurn();
    this.noteReadingPace();
    this.host.applyTransform(true, 0, targetPage, true);
    this.host.updateStatus();
    this.persistCurrentReadingPosition();
    this.host.schedulePrefetch();
    this.host.app.workspace.requestSaveLayout();
  }

  goToTocEntry(entry: TocEntry): void {
    if (!this.host.getSplit()) return;
    if (entry.chapter === this.host.getChapterIndex()) {
      const el = this.resolveTocEntryEl(entry);
      if (el) this.goTo(this.pageOfRect(el.getBoundingClientRect()));
      return;
    }
    this.onUserPageTurn();
    this.setPendingHeading({ index: entry.headingInChapter, text: entry.text });
    void this.host.renderChapter(entry.chapter);
    this.host.app.workspace.requestSaveLayout();
  }

  async jumpToAnnotation(line: number, anchor?: TextAnchor | null, filePath?: string | null): Promise<void> {
    const source = this.host.getSource();
    const split = this.host.getSplit();
    if (!source || !split) return;
    void line;
    this.pushHistoryCheckpoint();

    let targetChapter = this.host.getChapterIndex();
    if (filePath) {
      const matching = source.findChaptersForFile?.(filePath) ?? [];
      if (matching.length === 0) {
        for (let i = 0; i < split.chapters.length; i++) {
          if (source.resolveFile(i)?.path === filePath) matching.push(i);
        }
      }
      if (matching.length === 1) {
        targetChapter = matching[0];
      } else if (matching.length > 1) {
        if (anchor) {
          const subChapters = matching.map((c) => source.readMarkdown(c));
          const subChars = matching.map((c) => split.chars[c] ?? 0);
          const subBefore: number[] = [];
          let acc = 0;
          for (const len of subChars) {
            subBefore.push(acc);
            acc += len;
          }
          const idx = findAnchorChapter(subChapters, subBefore, subChars, acc, anchor, anchor.hint ?? 0);
          targetChapter = matching[idx] ?? matching[0];
        } else {
          targetChapter = matching[0];
        }
      }
    } else if (anchor) {
      targetChapter = findAnchorChapter(
        split.chapters,
        split.charsBefore,
        split.chars,
        split.totalChars,
        anchor,
        anchor.hint ?? 0
      );
    }

    if (targetChapter !== this.host.getChapterIndex()) {
      this.pendingAnchor = anchor ?? null;
      this.pendingPageRatio = anchor?.hint ?? 0;
      this.onUserPageTurn();
      await this.host.renderChapter(targetChapter);
      return;
    }

    const total = this.host.getTotalPages();
    const p = anchor ? this.anchorPage(anchor) : null;
    if (p !== null) {
      this.goTo(p, true);
    } else if (typeof anchor?.hint === "number") {
      this.goTo(Math.round(Math.max(0, Math.min(1, anchor.hint)) * Math.max(0, total - 1)), true);
    }
  }

  searchBook(query: string): SearchHit[] {
    const split = this.host.getSplit();
    if (!split) return [];
    return searchChapters(split.chapters, split.charsBefore, split.chars, split.totalChars, query);
  }

  goToSearchHit(hit: SearchHit): void {
    const content = this.host.getContentEl();
    if (!this.host.getSplit() || !content) return;
    if (hit.chapter !== this.host.getChapterIndex()) {
      this.onUserPageTurn();
      this.setPendingSearch({
        query: hit.query,
        ordinal: hit.ordinal,
        fraction: hit.fraction,
        highlighted: false,
      });
      void this.host.renderChapter(hit.chapter);
      return;
    }

    clearSearchHighlights(content);
    const range = findRangeInContent(content, hit.query, hit.ordinal);
    if (range) {
      const page = this.pageOfRect(firstClientRect(range));
      highlightSearchRange(content, range);
      this.goTo(page, true);
    } else {
      this.goTo(Math.round(hit.fraction * (this.host.getTotalPages() - 1)), true);
    }
  }

  async goNext(instant = false): Promise<boolean> {
    const split = this.host.getSplit();
    if (!split) return false;
    const page = this.host.getPage();
    if (page < this.host.getTotalPages() - 1) {
      this.goTo(page + 1, instant);
      return true;
    }
    const chapterIndex = this.host.getChapterIndex();
    if (chapterIndex < split.chapters.length - 1) {
      this.onUserPageTurn();
      await this.host.renderChapter(chapterIndex + 1, { direction: 1 });
      this.noteReadingPace();
      this.host.updateStatus();
      this.host.app.workspace.requestSaveLayout();
      return true;
    }
    return false;
  }

  async goPrevious(instant = false): Promise<boolean> {
    if (!this.host.getSplit()) return false;
    const page = this.host.getPage();
    if (page > 0) {
      this.goTo(page - 1, instant);
      return true;
    }
    const chapterIndex = this.host.getChapterIndex();
    if (chapterIndex > 0) {
      this.onUserPageTurn();
      await this.host.renderChapter(chapterIndex - 1, { landAtEnd: true, direction: -1 });
      this.noteReadingPace();
      this.host.updateStatus();
      this.host.app.workspace.requestSaveLayout();
      return true;
    }
    return false;
  }

  resolveLeaveTarget(): { file: TFile; line: number } | null {
    const source = this.host.getSource();
    const chapterIndex = this.host.getChapterIndex();
    const visibleSecEl = this.getActiveVisibleSection();
    const visibleSecPath = visibleSecEl?.dataset.wfFilePath;
    const section = visibleSecPath ? source?.getSectionByFilePath?.(chapterIndex, visibleSecPath) ?? null : null;
    const file = section?.file ?? source?.resolveFile(chapterIndex);
    if (!source || !file) return null;

    const anchor = this.readingAnchor ?? this.captureAnchor();
    const tocIdx = this.currentTocIndex();
    const split = this.host.getSplit();
    const tocEntry = tocIdx >= 0 && split ? split.toc[tocIdx] : null;
    const fallbackBodyLine =
      tocEntry && (!tocEntry.filePath || tocEntry.filePath === file.path) ? tocEntry.line : 0;
    const bodyLines = section?.bodyLines ?? source.getBodyLines(chapterIndex, file.path);
    const bodyLineOffset = section?.bodyLineOffset ?? source.getBodyLineOffset(chapterIndex);
    const bodyLine = findSourceLineForAnchor(bodyLines as string[], anchor, fallbackBodyLine);
    return {
      file,
      line: bodyLineOffset + bodyLine,
    };
  }

  /** Computes the target chapter and configures pending anchor/heading/ratio restoration on open. */
  planInitialChapter(
    split: ChapterSplit,
    saved: SavedReadingPosition | null,
    opts: {
      chapterIndex?: number;
      pageRatio?: number | null;
      anchor?: TextAnchor | null;
      targetHeading?: string | null;
    }
  ): number {
    let targetChapter = Math.max(
      0,
      Math.min(opts.chapterIndex ?? saved?.chapterIndex ?? 0, split.chapters.length - 1)
    );
    this.clearPendingTargets();

    const anchorToRestore = opts.anchor ?? saved?.anchor ?? null;
    const ratioToRestore = opts.pageRatio !== undefined ? opts.pageRatio : saved ? saved.ratio : null;

    if (opts.targetHeading) {
      const want = normalizeHeading(opts.targetHeading);
      const entry = split.toc.find((item) => normalizeHeading(item.text) === want);
      if (entry) {
        targetChapter = entry.chapter;
        this.setPendingHeading({ index: entry.headingInChapter, text: entry.text });
      }
    } else if (anchorToRestore) {
      const fallback = typeof ratioToRestore === "number" ? ratioToRestore : 0;
      targetChapter = findAnchorChapter(
        split.chapters,
        split.charsBefore,
        split.chars,
        split.totalChars,
        anchorToRestore,
        fallback
      );
      this.setPendingAnchor(anchorToRestore, ratioToRestore);
    } else if (typeof ratioToRestore === "number") {
      this.setPendingPageRatio(ratioToRestore);
    }

    return targetChapter;
  }
}

export interface ReaderStatusHandles {
  statusBar: HTMLDivElement;
  scrubberEl: HTMLDivElement;
  scrubberFillEl: HTMLDivElement;
  scrubPreviewEl: HTMLDivElement;
  backBtn: HTMLButtonElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  aaBtn: HTMLButtonElement;
  bookmarkBtn: HTMLButtonElement;
  tocBtn: HTMLButtonElement;
  layoutToggleBtn: HTMLButtonElement;
  layoutToggleIcon: HTMLSpanElement;
  layoutToggleText: HTMLSpanElement;
  statusCounter: HTMLElement;
  statusMetaEl: HTMLSpanElement;
  remainingEl: HTMLSpanElement;
}

export function createReaderStatusBar(viewport: HTMLElement): ReaderStatusHandles {
  const statusBar = viewport.createDiv({ cls: "wf-reader-status" });
  const scrubberEl = statusBar.createDiv({
    cls: "wf-reader-scrubber",
    attr: {
      role: "slider",
      tabindex: "0",
      "aria-label": t("reader.scrubberAria"),
      "aria-valuemin": "0",
      "aria-valuemax": "100",
      "aria-valuenow": "0",
    },
  });
  const scrubberFillEl = scrubberEl.createDiv({ cls: "wf-reader-scrubber-fill" });
  const scrubPreviewEl = scrubberEl.createDiv({ cls: "wf-reader-scrub-preview" });
  scrubPreviewEl.hidden = true;

  const navGroup = statusBar.createDiv({ cls: "wf-reader-status-group" });
  const attr = (label: string, extra?: Record<string, string>) => ({
    type: "button",
    "aria-label": label,
    "data-tooltip-position": "top",
    ...extra,
  });

  const backBtn = navGroup.createEl("button", {
    cls: "wf-reader-nav-btn wf-reader-back-btn clickable-icon",
    text: "↩",
    attr: attr(t("reader.historyBack"), { hidden: "true" }),
  });
  const prevBtn = navGroup.createEl("button", {
    cls: "wf-reader-nav-btn clickable-icon",
    text: "‹",
    attr: attr(t("reader.prevPage")),
  });
  const statusCounter = navGroup.createSpan({ cls: "wf-reader-counter" });
  const nextBtn = navGroup.createEl("button", {
    cls: "wf-reader-nav-btn clickable-icon",
    text: "›",
    attr: attr(t("reader.nextPage")),
  });
  const centerGroup = statusBar.createDiv({ cls: "wf-reader-status-center" });
  const statusMetaEl = centerGroup.createSpan({ cls: "wf-reader-meta-label" });
  const remainingEl = centerGroup.createSpan({ cls: "wf-reader-remaining-label" });
  remainingEl.hidden = true;

  const rightGroup = statusBar.createDiv({ cls: "wf-reader-status-actions" });
  const aaBtn = rightGroup.createEl("button", {
    cls: "wf-reader-layout-btn wf-reader-aa-btn clickable-icon",
    text: "Aa",
    attr: attr(t("action.readerAppearance"), { "aria-pressed": "false" }),
  });

  const bookmarkBtn = rightGroup.createEl("button", {
    cls: "wf-reader-layout-btn wf-reader-bookmark-btn clickable-icon",
    attr: attr(t("reader.bookmarkAdd"), { "aria-pressed": "false" }),
  });
  setIcon(bookmarkBtn.createSpan({ cls: "wf-reader-layout-icon" }), "bookmark");

  const tocBtn = rightGroup.createEl("button", {
    cls: "wf-reader-layout-btn wf-reader-toc-btn clickable-icon",
    attr: attr(t("reader.openToc")),
  });
  setIcon(tocBtn.createSpan({ cls: "wf-reader-layout-icon" }), "list");
  tocBtn.createSpan({ cls: "wf-reader-layout-text", text: t("action.toc") });

  const layoutToggleBtn = rightGroup.createEl("button", {
    cls: "wf-reader-layout-btn clickable-icon",
    attr: attr(t("action.switchToSingle")),
  });
  const layoutToggleIcon = layoutToggleBtn.createSpan({ cls: "wf-reader-layout-icon" });
  const layoutToggleText = layoutToggleBtn.createSpan({ cls: "wf-reader-layout-text" });

  return {
    statusBar,
    scrubberEl,
    scrubberFillEl,
    scrubPreviewEl,
    backBtn,
    prevBtn,
    nextBtn,
    aaBtn,
    bookmarkBtn,
    tocBtn,
    layoutToggleBtn,
    layoutToggleIcon,
    layoutToggleText,
    statusCounter,
    statusMetaEl,
    remainingEl,
  };
}

export function updateReaderStatusBar(
  handles: ReaderStatusHandles,
  params: {
    chapterIndex: number;
    chapterCount: number;
    page: number;
    totalPages: number;
    isSpread: boolean;
    hasHistoryBack: boolean;
    isBookmarked?: boolean;
    globalProgress: number;
    sectionTitle: string;
    remainingLabel?: string | null;
    tocHidden?: boolean;
  }
): void {
  const {
    chapterIndex,
    chapterCount,
    page,
    totalPages,
    isSpread,
    hasHistoryBack,
    isBookmarked = false,
    globalProgress,
    sectionTitle,
    remainingLabel = null,
    tocHidden = false,
  } = params;

  handles.prevBtn.disabled = chapterIndex === 0 && page === 0;
  handles.nextBtn.disabled = chapterIndex >= chapterCount - 1 && page >= totalPages - 1;
  if (hasHistoryBack) handles.backBtn.removeAttribute("hidden");
  else handles.backBtn.setAttribute("hidden", "true");
  if (tocHidden) handles.tocBtn.setAttribute("hidden", "true");
  else handles.tocBtn.removeAttribute("hidden");

  handles.bookmarkBtn.classList.toggle("is-active", isBookmarked);
  handles.bookmarkBtn.setAttribute("aria-pressed", isBookmarked ? "true" : "false");
  handles.bookmarkBtn.setAttribute(
    "aria-label",
    isBookmarked ? t("reader.bookmarkRemove") : t("reader.bookmarkAdd")
  );

  setIcon(handles.layoutToggleIcon, isSpread ? "book-open" : "file");
  handles.layoutToggleText.setText(isSpread ? t("reader.doubleShort") : t("reader.singleShort"));
  handles.layoutToggleBtn.setAttribute(
    "aria-label",
    isSpread ? t("action.switchToSingle") : t("action.switchToDouble")
  );
  handles.prevBtn.setAttribute("aria-label", t("reader.prevPage"));
  handles.nextBtn.setAttribute("aria-label", t("reader.nextPage"));
  handles.backBtn.setAttribute("aria-label", t("reader.historyBack"));

  const pct = Math.max(0, Math.min(100, Math.round(globalProgress * 100)));
  if (!handles.scrubberEl.classList.contains("is-scrubbing")) {
    handles.scrubberEl.setAttribute("aria-valuenow", String(pct));
    handles.scrubberEl.setCssProps({ "--wf-scrub-pct": `${pct}%` });
  }
  const pageSpan = isSpread
    ? `${page * 2 + 1}–${page * 2 + 2} / ${totalPages * 2}`
    : `${page + 1} / ${totalPages}`;
  handles.statusCounter.setText(
    chapterCount > 1 ? `${chapterIndex + 1}/${chapterCount} · ${pageSpan} · ${pct}%` : `${pageSpan} · ${pct}%`
  );
  handles.statusMetaEl.setText(sectionTitle);
  handles.remainingEl.setText(remainingLabel ?? "");
  handles.remainingEl.hidden = !remainingLabel;
}

export function attachScrubberEvents(
  handles: ReaderStatusHandles,
  nav: ReaderNavigation,
  registerDomEvent: <K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    cb: (ev: HTMLElementEventMap[K]) => unknown
  ) => void,
  updateStatus: () => void
): void {
  let scrubbing = false;
  let activeRatio = 0;

  const computeRatio = (clientX: number): number => {
    const rect = handles.scrubberEl.getBoundingClientRect();
    if (!(rect.width > 0)) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const updateScrubUi = (ratio: number) => {
    activeRatio = ratio;
    const preview = nav.previewGlobalRatio(ratio);
    handles.scrubberEl.setCssProps({ "--wf-scrub-pct": `${(ratio * 100).toFixed(2)}%` });
    handles.scrubPreviewEl.setText(`${preview.pct}% · ${preview.label}`);
    handles.scrubPreviewEl.hidden = false;
  };

  registerDomEvent(handles.scrubberEl, "pointerdown", (e: PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    scrubbing = true;
    handles.scrubberEl.classList.add("is-scrubbing");
    try {
      handles.scrubberEl.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture failure on synthetic pointers
    }
    updateScrubUi(computeRatio(e.clientX));
  });

  registerDomEvent(handles.scrubberEl, "pointermove", (e: PointerEvent) => {
    if (!scrubbing) return;
    e.stopPropagation();
    updateScrubUi(computeRatio(e.clientX));
  });

  const endScrub = (commit: boolean, e: PointerEvent) => {
    if (!scrubbing) return;
    scrubbing = false;
    handles.scrubberEl.classList.remove("is-scrubbing");
    handles.scrubPreviewEl.hidden = true;
    try {
      handles.scrubberEl.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    if (commit) void nav.goToGlobalRatio(activeRatio);
    else updateStatus();
  };

  registerDomEvent(handles.scrubberEl, "pointerup", (e: PointerEvent) => {
    e.stopPropagation();
    endScrub(true, e);
  });
  registerDomEvent(handles.scrubberEl, "pointercancel", (e: PointerEvent) => {
    endScrub(false, e);
  });
  registerDomEvent(handles.scrubberEl, "keydown", (e: KeyboardEvent) => {
    const cur = Number(handles.scrubberEl.getAttribute("aria-valuenow") ?? "0") / 100;
    let next: number | null = null;
    if (e.key === "ArrowRight") next = Math.min(1, cur + 0.05);
    else if (e.key === "ArrowLeft") next = Math.max(0, cur - 0.05);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = 1;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    void nav.goToGlobalRatio(next);
  });
}
