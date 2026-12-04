import {
  Component,
  ItemView,
  Notice,
  Platform,
  TFile,
  type ViewStateResult,
  type WorkspaceLeaf,
} from "obsidian";
import { t } from "../i18n";
import type WaitforitCompanionPlugin from "../main";
import type { TextAnchor } from "./anchors";
import { SingleFileBookSource, type BookSource } from "./book-source";
import { adaptiveChapterTargets } from "./chapters";
import { renderFootnoteMarkdown } from "./footnotes";
import { ReaderGestureController, createReaderScope } from "./gestures";
import {
  ReaderNavigation,
  createReaderStatusBar,
  updateReaderStatusBar,
  type ReaderStatusHandles,
} from "./navigation";
import {
  BookTocRail,
  FootnotePopover,
  ReaderAppearancePopover,
  SearchOverlay,
  countReadableWords,
  renderBookColophon,
} from "./overlays";
import { extractAnnotationsIndex } from "./annotations";
import { exportAnnotationsDigest, exportBookDigest } from "./digest-export";
import { exportEditorialHtmlBook } from "../export/html-book";
import { PageTurnController } from "./page-turn";
import { ReaderPaginator } from "./paginator";
import { AnnotationSession } from "./reading-annotations";
import { clearSearchHighlights } from "./search";
import { findLightboxTarget, PaperLightbox } from "./lightbox";
import { extractMentionExcerpt } from "./backlinks";

export const BOOK_READER_VIEW_TYPE = "waitforit-book-reader";
const FILE_RELOAD_DEBOUNCE_MS = 300;

interface ReaderViewState {
  file?: string | null;
  bookId?: string | null;
  chapterIndex?: number;
  pageRatio?: number;
  anchor?: TextAnchor | null;
}

/**
 * Book reader view: thin shell coordinating BookSource, ReaderPaginator,
 * ReaderNavigation, ReaderGestureController, and reader overlays.
 */
export class BookReaderView extends ItemView {
  private source: BookSource | null = null;
  private chapterIndex = 0;
  private renderComponent: Component | null = null;

  private viewport: HTMLElement | null = null;
  private stage: HTMLElement | null = null;
  private content: HTMLElement | null = null;
  private statusHandles: ReaderStatusHandles | null = null;
  private annotationActionBtn: HTMLElement | null = null;

  private tocRail: BookTocRail | null = null;
  private footnotePopover: FootnotePopover | null = null;
  private appearancePopover: ReaderAppearancePopover | null = null;
  private searchOverlay: SearchOverlay | null = null;
  private annotationSession: AnnotationSession | null = null;
  private pageTurn: PageTurnController | null = null;
  private readonly lightbox = new PaperLightbox();

  private page = 0;
  private totalPages = 1;
  private measured = false;
  private modifyTimer: number | null = null;
  private boundDoc: Document | null = null;

  private readonly nav: ReaderNavigation;
  private readonly paginator: ReaderPaginator;
  private readonly gestures: ReaderGestureController;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: WaitforitCompanionPlugin
  ) {
    super(leaf);

    const shared = {
      app: this.app,
      plugin: this.plugin,
      containerEl: this.containerEl,
      isDesktop: Platform.isDesktop,
      addChild: <T extends Component>(c: T) => this.addChild(c),
      removeChild: <T extends Component>(c: T) => this.removeChild(c),
      registerDomEvent: <K extends keyof HTMLElementEventMap>(
        el: HTMLElement,
        type: K,
        cb: (ev: HTMLElementEventMap[K]) => unknown,
        opts?: boolean | AddEventListenerOptions
      ) => this.registerDomEvent(el, type, cb, opts),
      getSource: () => this.source,
      getSplit: () => this.source?.getSplit() ?? null,
      getChapterIndex: () => this.chapterIndex,
      getPage: () => this.page,
      setPage: (p: number) => (this.page = p),
      getTotalPages: () => this.totalPages,
      setTotalPages: (total: number) => (this.totalPages = total),
      getPageStride: () => this.paginator.pageStride,
      isMeasured: () => this.measured,
      getMeasured: () => this.measured,
      setMeasured: (m: boolean) => (this.measured = m),
      getViewportEl: () => this.viewport,
      getStageEl: () => this.stage,
      getContentEl: () => this.content,
      getLayoutToggleBtn: () => this.statusHandles?.layoutToggleBtn ?? null,
      getPageTurn: () => this.pageTurn,
      getTocRail: () => this.tocRail,
      getFootnotePopover: () => this.footnotePopover,
      getAppearancePopover: () => this.appearancePopover,
      getSearchOverlay: () => this.searchOverlay,
      getLightbox: () => this.lightbox,
      tryOpenLightbox: (target: EventTarget | null) => {
        const media = findLightboxTarget(target);
        if (!media) return false;
        this.lightbox.openTarget(media, this.viewport);
        return true;
      },
      getAnnotationSession: () => this.annotationSession,
      getPaginator: () => this.paginator,
      getNavigation: () => this.nav,
      openFile: (file: TFile, opts?: Parameters<BookReaderView["openFile"]>[1]) => this.openFile(file, opts),
      openBookSource: (src: BookSource, opts?: Parameters<BookReaderView["openBookSource"]>[1]) =>
        this.openBookSource(src, opts),
      renderChapter: (index: number, options?: Parameters<BookReaderView["renderChapter"]>[1]) =>
        this.renderChapter(index, options),
      applyTransform: (instant?: boolean, dir?: number, prev?: number, preserve?: boolean, skip?: boolean) =>
        this.paginator.applyTransform(instant, dir, prev, preserve, skip),
      schedulePrefetch: () => this.paginator.schedulePrefetch(),
      dismissTurnPopovers: () => this.dismissTurnPopovers(),
      updateStatus: () => this.updateStatus(),
      applyVisualSettings: () => this.applyVisualSettings(),
      refresh: () => this.refresh(),
      openSearch: () => this.openSearch(),
      toggleToc: () => this.toggleToc(),
      goTo: (p: number, instant?: boolean, skip?: boolean) => this.nav.goTo(p, instant, skip),
      goNext: (instant?: boolean) => this.nav.goNext(instant),
      goPrevious: (instant?: boolean) => this.nav.goPrevious(instant),
      stepChapter: (direction: -1 | 1) => this.nav.stepChapter(direction),
      goHistoryBack: () => this.goHistoryBack(),
      goHistoryForward: () => this.goHistoryForward(),
      leaveReader: () => this.leaveReader(),
      commitInteractiveCurlPage: (p: number) => this.nav.commitInteractiveCurlPage(p),
      openFootnoteMarker: (m: HTMLElement) => this.openFootnoteMarker(m),
      handleInternalLinkClick: (linkEl: HTMLAnchorElement, evt: MouseEvent) =>
        this.nav.handleInternalLinkClick(linkEl, evt),
      isAtBookStart: () => this.chapterIndex === 0 && this.page === 0,
      isAtBookEnd: () => {
        const split = this.source?.getSplit();
        return Boolean(split) && this.chapterIndex >= split!.chapters.length - 1 && this.page >= this.totalPages - 1;
      },
      onMeasureCompleted: () => {
        const split = this.source?.getSplit();
        if (split) this.tocRail?.setEntries(split.toc, this.nav.currentTocIndex());
        this.updateStatus();
        this.footnotePopover?.reposition();
        const colPages = this.content?.querySelector<HTMLElement>(".wf-reader-colophon-pages");
        if (colPages) {
          const isSpread = Boolean(this.stage?.classList.contains("wf-two"));
          const count = isSpread ? this.totalPages * 2 : this.totalPages;
          colPages.setText(t("reader.colophonPages", { n: count }));
        }
      },
    };

    this.nav = new ReaderNavigation(shared);
    this.paginator = new ReaderPaginator(shared);
    this.gestures = new ReaderGestureController(shared);
    this.scope = createReaderScope(this.app.scope, () => this.containerEl.doc, shared);
  }

  private get currentFile(): TFile | null {
    return this.source?.resolveFile(this.chapterIndex) ?? this.source?.primaryFile ?? null;
  }

  getViewType(): string {
    return BOOK_READER_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.source ? this.source.title : "";
  }

  getIcon(): string {
    return "book-open";
  }

  getState(): Record<string, unknown> {
    const pageRatio = this.totalPages > 1 ? this.page / (this.totalPages - 1) : 0;
    const anchor = this.nav.getActiveAnchor();
    return {
      file: this.source?.primaryFile?.path ?? null,
      bookId: this.source?.id ?? null,
      chapterIndex: this.chapterIndex,
      pageRatio,
      ...(anchor ? { anchor } : {}),
    };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const parsed = (state ?? {}) as ReaderViewState;
    const opts = {
      chapterIndex: typeof parsed.chapterIndex === "number" ? parsed.chapterIndex : undefined,
      pageRatio: typeof parsed.pageRatio === "number" ? parsed.pageRatio : undefined,
      anchor: parsed.anchor ?? undefined,
    };
    const source = typeof parsed.bookId === "string" ? this.plugin.createBookSource(parsed.bookId) : null;
    if (source) {
      await this.openBookSource(source, opts);
    } else if (typeof parsed.file === "string") {
      const tFile = this.app.vault.getFileByPath(parsed.file);
      if (tFile) await this.openFile(tFile, opts);
    }
    await super.setState(state, result);
  }

  async onOpen(): Promise<void> {
    this.containerEl.classList.add("wf-book-reader-pane");
    this.annotationActionBtn = this.addAction("highlighter", t("action.annotationToolbar"), () => {
      this.annotationSession?.toggleToolbarExpanded();
    });
    this.annotationActionBtn.classList.add("wf-annotation-action");
    this.addAction("notebook-text", t("action.annotationsDrawer"), () => this.toggleAnnotationDrawer());
    this.addAction("search", t("action.searchInBook"), () => this.toggleSearch());
    this.addAction("file-text", t("action.returnToNote"), () => void this.leaveReader());

    const viewport = this.contentEl.createDiv({ cls: "wf-reader-viewport", attr: { tabindex: "-1" } });
    const stage = viewport.createDiv({ cls: "wf-reader-stage" });
    const content = stage.createDiv({ cls: "wf-reader-content markdown-rendered is-repaginating" });
    const statusHandles = createReaderStatusBar(viewport);

    this.viewport = viewport;
    this.stage = stage;
    this.content = content;
    this.statusHandles = statusHandles;
    this.pageTurn = new PageTurnController();

    this.tocRail = new BookTocRail(
      viewport,
      (entry) => this.nav.goToTocEntry(entry),
      (refocus) => refocus && this.viewport?.focus(),
      (entry, index) => this.nav.getTocPreview(entry, index),
      {
        onSelectBookmark: (id) => {
          const bm = this.nav.getBookmarks().find((b) => b.id === id);
          if (bm) void this.nav.jumpToBookmark(bm);
        },
        onDeleteBookmark: (id) => {
          if (!this.source) return;
          this.plugin.deleteBookBookmark(this.source.id, id, true);
          this.updateStatus();
        },
      }
    );
    this.footnotePopover = new FootnotePopover(
      this.app,
      this,
      viewport,
      (marker) => this.openFootnoteMarker(marker),
      (refocus) => refocus && this.viewport?.focus(),
      (linkEl, event) => this.nav.handleInternalLinkClick(linkEl, event),
      (marker) => void this.annotationSession?.openEditFootnoteForMarker(marker)
    );
    this.appearancePopover = new ReaderAppearancePopover(
      viewport,
      () => this.plugin.settings,
      (key, value) => {
        this.plugin.settings[key] = value;
        void this.plugin.saveSettings();
        this.plugin.syncBookReader();
      },
      (refocus) => {
        this.updateAppearanceBtnState();
        if (refocus) this.viewport?.focus();
      }
    );
    this.annotationSession = new AnnotationSession({
      plugin: this.plugin,
      hostEl: viewport,
      adapter: {
        getFile: () => this.currentFile,
        getContainerEl: () => this.content,
        getHint: () => this.nav.globalProgress(),
        resolveFootnoteLabel: (marker) => {
          const footnotes = this.source?.getFootnotes(this.chapterIndex) ?? null;
          if (!footnotes) return null;
          const num = parseInt(marker.getAttribute("data-fn") ?? marker.textContent ?? "", 10);
          return Number.isFinite(num) && num >= 1 ? (footnotes.labels[num - 1] ?? null) : null;
        },
        beforeMutation: () => this.nav.retainLayoutAnchor(),
        refreshAfterMutation: async () => {
          this.clearModifyTimer();
          await this.reloadModifiedFile();
        },
        scrollToLine: async (line, anchor) => {
          if (!this.source) return;
          const ratio = anchor?.hint ?? null;
          await this.openBookSource(this.source, { pageRatio: ratio, anchor: anchor ?? null });
          void line;
        },
        focus: () => this.viewport?.focus(),
        onToolbarStateChange: (active, enabled) => this.syncAnnotationActionState(active, enabled),
      },
      getFiles: () => this.source?.getFiles() ?? [],
      exportDigest: () => this.exportDigest(),
    });
    this.syncAnnotationActionState(this.annotationSession.isToolbarActive(), this.annotationSession.isEnabled());

    this.searchOverlay = new SearchOverlay(
      viewport,
      (q) => this.nav.searchBook(q),
      (hit) => this.nav.goToSearchHit(hit),
      () => {
        this.nav.clearSearchTarget();
        if (this.content) clearSearchHighlights(this.content);
      },
      (refocus) => {
        this.viewport?.classList.remove("wf-search-open");
        this.gestures.noteOverlayDismissed();
        if (refocus) this.viewport?.focus();
      },
      () => this.nav.globalProgress()
    );

    this.registerDomEvent(statusHandles.backBtn, "click", (e) => (e.stopPropagation(), void this.goHistoryBack()));
    this.registerDomEvent(statusHandles.prevBtn, "click", (e) => (e.stopPropagation(), void this.nav.goPrevious()));
    this.registerDomEvent(statusHandles.nextBtn, "click", (e) => (e.stopPropagation(), void this.nav.goNext()));
    this.registerDomEvent(statusHandles.bookmarkBtn, "click", (e) => (e.stopPropagation(), this.toggleBookmark()));
    this.registerDomEvent(statusHandles.aaBtn, "click", (e) => (e.stopPropagation(), this.toggleAppearancePopover()));
    this.registerDomEvent(statusHandles.tocBtn, "click", (e) => (e.stopPropagation(), this.toggleToc()));
    this.registerDomEvent(statusHandles.layoutToggleBtn, "click", (e) => (e.stopPropagation(), this.togglePageMode()));
    this.attachScrubberEvents(statusHandles);
    this.registerDomEvent(stage, "scroll", () => {
      if (stage.scrollLeft !== 0) stage.scrollLeft = 0;
      if (stage.scrollTop !== 0) stage.scrollTop = 0;
    });
    this.gestures.attach(viewport);

    this.registerEvent(this.app.workspace.on("css-change", () => (this.nav.retainLayoutAnchor(), this.paginator.invalidateLayoutKey(), this.paginator.requestMeasure())));
    this.registerEvent(this.app.vault.on("modify", (f) => this.source?.matchesFile(f) && this.scheduleLiveReload()));
    this.registerEvent(this.app.vault.on("rename", (f, oldPath) => {
      if (!(f instanceof TFile) || !this.source?.matchesFile(f)) return;
      if (!this.source.isRootFile(f)) {
        this.scheduleLiveReload();
        return;
      }
      if (oldPath) this.plugin.renameReadingPosition(oldPath, f.path);
      const titleEl = this.content?.querySelector<HTMLElement>(".wf-reader-doc-title");
      if (titleEl) titleEl.setText(f.basename);
      (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
      this.updateStatus();
      this.app.workspace.requestSaveLayout();
    }));
    this.registerEvent(this.app.vault.on("delete", (f) => {
      if (!this.source?.matchesFile(f)) return;
      if (!this.source.isRootFile(f)) {
        this.scheduleLiveReload();
        return;
      }
      this.source = null;
      this.leaf.detach();
    }));

    this.bindWindow(this.containerEl.win);
    this.register(this.containerEl.onWindowMigrated((win) => (this.bindWindow(win), this.nav.retainLayoutAnchor(), this.paginator.invalidateLayoutKey(), this.paginator.requestMeasure())));
  }

  private readonly onDocSelectionChange = (): void => {
    const win = this.boundDoc?.defaultView ?? this.containerEl.win;
    const sel = win.getSelection();
    if (!sel || sel.isCollapsed) this.annotationSession?.hideTransient();
    else if (!this.annotationSession?.isPenMode()) this.annotationSession?.scheduleSelectionEvaluation(false);
    else if (Platform.isMobile) this.annotationSession?.scheduleMobilePenEvaluation();
  };

  private bindWindow(win: Window): void {
    if (this.boundDoc) {
      this.boundDoc.removeEventListener("selectionchange", this.onDocSelectionChange);
      this.boundDoc = null;
    }
    this.boundDoc = win.document;
    this.boundDoc.addEventListener("selectionchange", this.onDocSelectionChange);
    this.paginator.bindObservers(win);
  }

  async onClose(): Promise<void> {
    this.nav.persistCurrentReadingPosition(true);
    this.clearModifyTimer();
    this.viewport?.classList.remove("wf-curl-dragging", "wf-search-open");
    this.pageTurn?.destroy();
    this.pageTurn = null;
    this.gestures.destroy();
    this.paginator.destroy();
    this.tocRail?.destroy();
    this.tocRail = null;
    this.annotationSession?.destroy();
    this.annotationSession = null;
    if (this.boundDoc) {
      this.boundDoc.removeEventListener("selectionchange", this.onDocSelectionChange);
      this.boundDoc = null;
    }
    this.footnotePopover?.close(false);
    this.appearancePopover?.close(false);
    this.appearancePopover = null;
    this.lightbox.destroy();
    this.searchOverlay?.close(false);
    this.unmountRender();
  }

  /** Opens (or reloads) a note in the reader, restoring saved reading progress when omitted. */
  async openFile(
    file: TFile,
    opts: { chapterIndex?: number; pageRatio?: number | null; anchor?: TextAnchor | null; targetHeading?: string | null } = {}
  ): Promise<void> {
    return this.openBookSource(new SingleFileBookSource(this.app, file), opts);
  }

  /** Opens (or reloads) any BookSource in the reader. */
  async openBookSource(
    source: BookSource,
    opts: { chapterIndex?: number; pageRatio?: number | null; anchor?: TextAnchor | null; targetHeading?: string | null } = {}
  ): Promise<void> {
    if (this.source?.id !== source.id) {
      if (this.source) this.nav.persistCurrentReadingPosition(true);
      this.nav.resetReadingPace();
      this.gestures.reset();
      this.paginator.discardPrefetch();
      this.paginator.clearChapterCache();
      this.searchOverlay?.resetPosition();
      this.searchOverlay?.close(false);
    }
    this.tocRail?.close(false);
    this.footnotePopover?.close(false);

    this.source = source;
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
    const split = await source.load(adaptiveChapterTargets(this.plugin.getLayoutRate(), Platform.isMobile));
    if (split.chapters.length === 0) {
      new Notice(t("book.emptyVirtualNotice"));
      this.leaf.detach();
      return;
    }
    this.nav.clearTocPreviews();

    const saved =
      opts.chapterIndex === undefined && opts.pageRatio === undefined && opts.anchor === undefined && !opts.targetHeading
        ? this.plugin.getReadingPosition(source.id)
        : null;

    const targetChapter = this.nav.planInitialChapter(split, saved, opts);
    await this.renderChapter(targetChapter, { stashCurrent: false });
  }

  /** Re-reads settings that affect typography or animation and re-measures preserving spot. */
  refresh(): void {
    this.nav.retainLayoutAnchor();
    this.applyVisualSettings();
    this.annotationSession?.syncFromSettings();
    this.paginator.invalidateLayoutKey();
    this.paginator.measure(true);
  }

  /** Toggles the collapsible annotation brush toolbar in this book reader pane. */
  toggleAnnotationToolbar(): void {
    this.annotationSession?.toggleToolbarExpanded();
  }

  /** Toggles the Annotations Index Drawer in this book reader pane. */
  toggleAnnotationDrawer(): void {
    this.annotationSession?.toggleDrawer();
  }

  /** Toggles a bookmark at the current reading position. */
  toggleBookmark(): void {
    this.nav.toggleCurrentBookmark();
  }

  /** Toggles the inline `Aa` quick typography/layout popover. */
  toggleAppearancePopover(): void {
    if (!this.appearancePopover) return;
    this.footnotePopover?.close(false);
    this.searchOverlay?.close(false);
    this.tocRail?.close(false);
    this.appearancePopover.toggle();
    this.updateAppearanceBtnState();
  }

  private updateAppearanceBtnState(): void {
    const btn = this.statusHandles?.aaBtn;
    if (!btn || !this.appearancePopover) return;
    const open = this.appearancePopover.isOpen();
    btn.classList.toggle("is-active", open);
    btn.setAttribute("aria-pressed", open ? "true" : "false");
  }

  private attachScrubberEvents(handles: NonNullable<typeof this.statusHandles>): void {
    let scrubbing = false;
    let activeRatio = 0;

    const computeRatio = (clientX: number): number => {
      const rect = handles.scrubberEl.getBoundingClientRect();
      if (!(rect.width > 0)) return 0;
      return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    };

    const updateScrubUi = (ratio: number) => {
      activeRatio = ratio;
      const preview = this.nav.previewGlobalRatio(ratio);
      handles.scrubberEl.setCssProps({
        "--wf-scrub-pct": `${(ratio * 100).toFixed(2)}%`,
      });
      handles.scrubPreviewEl.setText(`${preview.pct}% · ${preview.label}`);
      handles.scrubPreviewEl.hidden = false;
    };

    this.registerDomEvent(handles.scrubberEl, "pointerdown", (e: PointerEvent) => {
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

    this.registerDomEvent(handles.scrubberEl, "pointermove", (e: PointerEvent) => {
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
      if (commit) {
        void this.nav.goToGlobalRatio(activeRatio);
      } else {
        this.updateStatus();
      }
    };

    this.registerDomEvent(handles.scrubberEl, "pointerup", (e: PointerEvent) => {
      e.stopPropagation();
      endScrub(true, e);
    });
    this.registerDomEvent(handles.scrubberEl, "pointercancel", (e: PointerEvent) => {
      endScrub(false, e);
    });
  }

  getActiveFile(): TFile | null {
    return this.currentFile;
  }

  getCurrentSectionTitle(): string | null {
    return this.nav.resolveCurrentSectionTitle();
  }

  getSelectedText(): string {
    return this.containerEl.win.getSelection()?.toString() ?? "";
  }

  /** Syncs annotation toolbar state from plugin settings without re-measuring pages. */
  syncAnnotationSettings(): void {
    this.annotationSession?.syncFromSettings();
  }

  private syncAnnotationActionState(active: boolean, enabled: boolean): void {
    if (!this.annotationActionBtn) return;
    this.annotationActionBtn.hidden = !enabled;
    this.annotationActionBtn.classList.toggle("is-active", enabled && active);
    this.annotationActionBtn.setAttribute("aria-pressed", enabled && active ? "true" : "false");
  }

  /** Switches between single-page book and two-page spread while keeping the current anchor. */
  togglePageMode(): void {
    if (!this.paginator.canSpread) return;
    const currentlySpread = Boolean(this.stage?.classList.contains("wf-two"));
    this.plugin.settings.bookPageMode = currentlySpread ? "single" : "double";
    void this.plugin.saveSettings();
    this.refresh();
  }

  /** Toggles the left-edge / modal Table of Contents drawer. */
  toggleToc(): void {
    if (!this.tocRail || !this.source?.getSplit()) return;
    this.footnotePopover?.close(false);
    this.appearancePopover?.close(false);
    this.updateAppearanceBtnState();
    this.searchOverlay?.close(false);
    this.tocRail.toggleModal();
  }

  /** Toggles the inline top-right search bar. */
  toggleSearch(): void {
    if (this.searchOverlay?.isOpen()) this.searchOverlay.close(true);
    else this.openSearch();
  }

  /** Opens the inline in-reader search bar. */
  openSearch(): void {
    if (!this.searchOverlay || !this.source?.getSplit()) return;
    this.tocRail?.close(false);
    this.footnotePopover?.close(false);
    this.appearancePopover?.close(false);
    this.updateAppearanceBtnState();
    this.viewport?.classList.add("wf-search-open");
    this.searchOverlay.open();
  }

  private applyVisualSettings(): void {
    if (!this.viewport) return;
    const style = this.plugin.settings.bookPageStyle;
    this.viewport.classList.toggle("wf-no-anim", !this.plugin.settings.bookAnimate);
    this.viewport.classList.toggle("wf-style-curl", style === "curl");
    this.viewport.classList.toggle("wf-style-cover", style === "cover");
    this.viewport.setCssProps({ "--wf-book-font-scale": String(this.plugin.settings.bookFontScale) });
  }

  private dismissTurnPopovers(): void {
    this.footnotePopover?.close(false);
    this.appearancePopover?.close(false);
    this.updateAppearanceBtnState();
    this.annotationSession?.hideTransient();
    this.annotationSession?.notePopover.close();
  }

  private async renderChapter(
    index: number,
    options: { landAtEnd?: boolean; stashCurrent?: boolean; direction?: -1 | 0 | 1 } = {}
  ): Promise<void> {
    const source = this.source;
    const split = source?.getSplit() ?? null;
    if (!source || !split || !this.content || index < 0 || index >= split.chapters.length) return;
    const { landAtEnd = false, stashCurrent = true, direction = 0 } = options;

    this.paginator.prepareChapterRender(direction);
    this.dismissTurnPopovers();
    this.tocRail?.close(false);
    clearSearchHighlights(this.content);

    if (stashCurrent && this.chapterIndex !== index && this.renderComponent) {
      this.paginator.stashChapter(this.chapterIndex, this.renderComponent);
      this.renderComponent = null;
    } else {
      this.unmountRender();
    }

    this.chapterIndex = index;
    this.content.empty();
    this.measured = false;
    this.page = 0;
    this.nav.resetChapterState(landAtEnd);
    this.paginator.resetForNewChapter();

    const ready = await this.paginator.mountChapterContent(
      source,
      index,
      this.content,
      this.onMediaReady,
      (c) => this.renderComponent === c,
      (c) => {
        this.renderComponent = c;
      }
    );
    if (!ready) return;

    if (index === split.chapters.length - 1) {
      await this.appendBookColophon(source, split.totalChars);
    }

    this.applyVisualSettings();
    this.paginator.trackBlocks();
    this.paginator.measure(true);
  }

  private async appendBookColophon(source: BookSource, totalChars: number): Promise<void> {
    if (!this.content) return;
    const files = source.getFiles();
    let words = Math.max(1, Math.round(totalChars / 2));
    let annotations = 0;
    if (files.length > 0) {
      words = 0;
      for (const file of files) {
        const raw = await this.app.vault.cachedRead(file);
        words += countReadableWords(raw);
        annotations += extractAnnotationsIndex(raw, { filePath: file.path }).length;
      }
    }
    renderBookColophon(this.content, {
      title: source.title,
      stats: { words, pages: this.totalPages, annotations },
      hasFile: files.length > 0,
      onExportDigest: () => this.exportDigest(),
      onOpenShelf: () => this.plugin.openReadingShelf(),
      onExitReader: () => void this.leaveReader(),
    });
    await this.appendLinkedMentions(source);
  }

  /** Renders hairline backlink cards under the colophon; hidden entirely when none exist. */
  private async appendLinkedMentions(source: BookSource): Promise<void> {
    if (!this.content) return;
    const files = source.getFiles();
    if (files.length === 0) return;

    const targetPaths = new Set(files.map((file) => file.path));
    const targetBasenames = new Set(files.map((file) => file.basename));
    const rootPath = source.primaryFile?.path ?? null;
    // A virtual book's index note is not a chapter, but mentions of it still belong to the book.
    if (source.primaryFile) {
      targetPaths.add(source.primaryFile.path);
      targetBasenames.add(source.primaryFile.basename);
    }
    const resolved = this.app.metadataCache.resolvedLinks;

    const candidates: TFile[] = [];
    for (const [sourcePath, links] of Object.entries(resolved)) {
      if (sourcePath === rootPath || targetPaths.has(sourcePath)) continue;
      if (!Object.keys(links).some((dest) => targetPaths.has(dest))) continue;
      const file = this.app.vault.getAbstractFileByPath(sourcePath);
      if (file instanceof TFile && file.extension === "md") candidates.push(file);
    }
    if (candidates.length === 0) return;

    candidates.sort((a, b) => a.path.localeCompare(b.path));
    const mentions: Array<{ file: TFile; excerpt: string }> = [];
    for (const file of candidates.slice(0, 12)) {
      const raw = await this.app.vault.cachedRead(file);
      const excerpt = extractMentionExcerpt(raw, targetBasenames) ?? t("reader.mentionsNoExcerpt");
      mentions.push({ file, excerpt });
    }

    const box = this.content.createDiv({ cls: "wf-reader-mentions" });
    box.createDiv({ cls: "wf-reader-mentions-title", text: t("reader.linkedMentions") });
    for (const mention of mentions) {
      const card = box.createEl("button", {
        cls: "wf-reader-mention-card",
        attr: { type: "button" },
      });
      card.createDiv({ cls: "wf-reader-mention-title", text: mention.file.basename });
      card.createDiv({ cls: "wf-reader-mention-excerpt", text: mention.excerpt });
      card.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.nav.pushHistoryCheckpoint();
        void this.openFile(mention.file);
      });
    }
  }

  /** Exports the whole open book as a standalone print-ready HTML page. */
  async exportEditorialHtml(): Promise<void> {
    if (!this.source) return;
    await exportEditorialHtmlBook(this.app, this.source, this.plugin.settings.digestFolder);
  }

  /** Exports the whole open book (single note or virtual book) as a Markdown digest note. */
  exportDigest(): void {
    const source = this.source;
    if (!source) return;
    const files = source.getFiles();
    if (files.length === 1) {
      void exportAnnotationsDigest(this.app, files[0], this.plugin.settings.digestFolder);
    } else if (files.length > 1) {
      void exportBookDigest(this.app, { title: source.title, files }, this.plugin.settings.digestFolder);
    }
  }

  private readonly onMediaReady = (): void => {
    this.nav.retainLayoutAnchor();
    this.paginator.invalidateLayoutKey();
    this.paginator.requestMeasure();
  };

  private unmountRender(): void {
    if (this.renderComponent) {
      this.removeChild(this.renderComponent);
      this.renderComponent = null;
    }
  }

  private scheduleLiveReload(): void {
    this.clearModifyTimer();
    this.modifyTimer = this.containerEl.win.setTimeout(() => {
      this.modifyTimer = null;
      void this.reloadModifiedFile();
    }, FILE_RELOAD_DEBOUNCE_MS);
  }

  private clearModifyTimer(): void {
    if (this.modifyTimer !== null) {
      this.containerEl.win.clearTimeout(this.modifyTimer);
      this.modifyTimer = null;
    }
  }

  private async reloadModifiedFile(): Promise<void> {
    if (!this.source) return;
    this.nav.retainLayoutAnchor();
    await this.openBookSource(this.source, {
      chapterIndex: this.chapterIndex,
      pageRatio: this.totalPages > 1 ? this.page / (this.totalPages - 1) : 0,
      anchor: this.nav.getPendingOrActiveAnchor(),
    });
  }

  private updateStatus(): void {
    const split = this.source?.getSplit();
    if (!this.statusHandles || !split) return;
    updateReaderStatusBar(this.statusHandles, {
      chapterIndex: this.chapterIndex,
      chapterCount: split.chapters.length,
      page: this.page,
      totalPages: this.totalPages,
      isSpread: Boolean(this.stage?.classList.contains("wf-two")),
      hasHistoryBack: this.nav.historyBack.length > 0,
      isBookmarked: this.nav.hasBookmarkNearCurrent(),
      globalProgress: this.nav.globalProgress(),
      sectionTitle: this.nav.resolveCurrentSectionTitle(),
      remainingLabel: this.nav.getRemainingLabel(),
    });
    this.tocRail?.setActiveIndex(this.nav.currentTocIndex());
    this.tocRail?.setBookmarks(
      this.nav.getBookmarks().map((bm) => ({
        id: bm.id,
        label: bm.label,
      }))
    );
    this.appearancePopover?.syncState();
    this.updateAppearanceBtnState();
  }

  async goHistoryBack(): Promise<void> {
    await this.nav.goHistoryBack();
  }

  async goHistoryForward(): Promise<void> {
    await this.nav.goHistoryForward();
  }

  private openFootnoteMarker(marker: HTMLElement): void {
    const footnotes = this.source?.getFootnotes(this.chapterIndex);
    const file = this.currentFile;
    if (!footnotes || !this.footnotePopover || !file) return;
    const num = parseInt(marker.getAttribute("data-fn") ?? marker.textContent ?? "", 10);
    if (!Number.isFinite(num) || num < 1) return;
    const label = footnotes.labels[num - 1];
    if (!label) return;
    const md = renderFootnoteMarkdown(label, footnotes.notes, footnotes.order, footnotes.labels);
    if (!md) return;
    this.tocRail?.close(false);
    this.footnotePopover.open(marker, num, md, file.path);
  }

  /** Returns the pane to the note's Markdown view, restoring the reader's spot line. */
  async leaveReader(): Promise<void> {
    this.nav.persistCurrentReadingPosition(true);
    const target = this.nav.resolveLeaveTarget();
    if (!target) return;
    await this.leaf.openFile(target.file, { eState: { line: target.line } });
  }
}
