import { Notice, parseLinktext, type TFile } from "obsidian";
import { t } from "../i18n";
import { findAnchorChapter, findSourceLineForAnchor, type TextAnchor } from "./anchors";
import { chapterAtGlobalRatio, type ChapterSplit, type TocEntry } from "./chapters";
import type { BookmarkEntry, SavedReadingPosition } from "../storage";
import { clearSearchHighlights, findRangeInContent, highlightSearchRange, searchChapters, type SearchHit } from "./search";

import { type HistoryEntry, createBookmarkEntry, findNearbyBookmark, computeChapterStepTarget, normalizeHeading, firstClientRect } from "./navigation-core";
import { NavigationPosition } from "./navigation-position";
export type { NavigationHost } from "./navigation-position";
export * from "./navigation-core";
export * from "./status-bar";

export class ReaderNavigation extends NavigationPosition {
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

  async goToBookEdge(edge: "start" | "end"): Promise<void> {
    const chapterCount = this.host.getSplit()?.chapters.length ?? 0;
    if (chapterCount === 0) {
      return;
    }

    const landAtEnd = edge === "end";
    const chapter = landAtEnd ? chapterCount - 1 : 0;
    const sameChapter = chapter === this.host.getChapterIndex() && this.host.isMeasured();
    const page = landAtEnd ? Math.max(0, this.host.getTotalPages() - 1) : 0;
    if (sameChapter && page === this.host.getPage()) {
      return;
    }

    this.pushHistoryCheckpoint();
    this.clearPendingTargets();
    if (sameChapter) {
      this.goTo(page, true);
      return;
    }

    await this.host.renderChapter(chapter, { landAtEnd });
    this.host.updateStatus();
    this.host.app.workspace.requestSaveLayout();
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

    if (step.kind === "heading") {
      this.goToTocEntry(step.entry);
      return true;
    }

    this.pushHistoryCheckpoint();
    if (step.kind === "page") {
      this.goTo(step.page);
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

  goTo(page: number, instant = false, skipOverlay = false, sequential = false): void {
    const current = this.host.getPage();
    const target = Math.max(0, Math.min(page, this.host.getTotalPages() - 1));
    if (target !== current) {
      const direction = target > current ? 1 : -1;
      if (sequential && target === current + 1) {
        this.recordForwardTurn();
      }
      this.host.dismissTurnPopovers();
      this.onUserPageTurn();
      this.host.setPage(target);
      this.startReadingPage();
      this.host.applyTransform(instant, direction, current, false, skipOverlay);
      this.host.updateStatus();
      this.persistCurrentReadingPosition();
      this.host.schedulePrefetch();
      this.host.app.workspace.requestSaveLayout();
    }
  }

  commitInteractiveCurlPage(targetPage: number): void {
    if (targetPage === this.host.getPage() + 1) {
      this.recordForwardTurn();
    }
    this.host.setPage(targetPage);
    this.onUserPageTurn();
    this.startReadingPage();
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
      if (el) {
        this.pushHistoryCheckpoint();
        this.goTo(this.pageOfRect(el.getBoundingClientRect()));
        this.host.updateStatus();
      }
      return;
    }
    this.pushHistoryCheckpoint();
    this.clearPendingTargets();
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
    this.pushHistoryCheckpoint();
    if (hit.chapter !== this.host.getChapterIndex()) {
      this.clearPendingTargets();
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
    this.host.updateStatus();
  }

  async goNext(instant = false): Promise<boolean> {
    const split = this.host.getSplit();
    if (!split) return false;
    const page = this.host.getPage();
    if (page < this.host.getTotalPages() - 1) {
      this.goTo(page + 1, instant, false, true);
      return true;
    }
    const chapterIndex = this.host.getChapterIndex();
    if (chapterIndex < split.chapters.length - 1) {
      this.recordForwardTurn();
      this.onUserPageTurn();
      await this.host.renderChapter(chapterIndex + 1, { direction: 1 });
      this.startReadingPage();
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
      this.startReadingPage();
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
