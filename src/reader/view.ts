import { readerEscapeAction } from "./immersive";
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
import { findExcerptHeading } from "./digest-core";
import { SingleFileBookSource, type BookSource } from "./book-source";
import { adaptiveChapterTargets } from "./chapters";
import type { ReaderGestureController } from "./gestures";
import {
  type ReaderNavigation,
  createReaderStatusBar,
  type ReaderStatusHandles,
} from "./navigation";
import type {
  BookTocRail,
  FootnotePopover,
  ReaderAppearancePopover,
  SearchOverlay,
} from "./overlays";
import { exportEditorialHtmlBook } from "../export/html-book";
import { PageTurnController } from "./page-turn";
import type { ReaderPaginator } from "./paginator";
import type { AnnotationSession } from "./reading-annotations";
import { clearSearchHighlights } from "./search";
import { PaperLightbox } from "./lightbox";
import {
  applyReaderVisualSettings,
  createReaderControllers,
  createReaderOverlaysAndActions,
  exportReaderDigest,
  mountReaderEndOfBookSections,
  openReaderFootnoteMarker,
  registerReaderWorkspaceEvents,
  renderInlineFootnotes,
  syncReaderStatusWidgets,
} from "./view-overlays";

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
  private drawerActionBtn: HTMLElement | null = null;
  private renderGen = 0;

  private tocRail: BookTocRail | null = null;
  private inlineFootnotesComponent: Component | null = null;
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
    const ctrls = createReaderControllers({
      app: this.app,
      plugin: this.plugin,
      containerEl: this.containerEl,
      addChild: <T extends Component>(c: T) => this.addChild(c),
      removeChild: <T extends Component>(c: T) => this.removeChild(c),
      registerDomEvent: <K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, cb: (ev: HTMLElementEventMap[K]) => unknown, opts?: boolean | AddEventListenerOptions) =>
        this.registerDomEvent(el, type, cb, opts),
      getSource: () => this.source, getChapterIndex: () => this.chapterIndex,
      getPage: () => this.page, setPage: (p) => (this.page = p),
      getTotalPages: () => this.totalPages, setTotalPages: (total) => (this.totalPages = total),
      isMeasured: () => this.measured, setMeasured: (m) => (this.measured = m),
      getViewportEl: () => this.viewport, getStageEl: () => this.stage, getContentEl: () => this.content,
      getLayoutToggleBtn: () => this.statusHandles?.layoutToggleBtn ?? null,
      getPageTurn: () => this.pageTurn, getTocRail: () => this.tocRail,
      getFootnotePopover: () => this.footnotePopover, getAppearancePopover: () => this.appearancePopover,
      getSearchOverlay: () => this.searchOverlay, getLightbox: () => this.lightbox,
      getAnnotationSession: () => this.annotationSession,
      openFile: (file, opts) => this.openFile(file, opts),
      openBookSource: (src, opts) => this.openBookSource(src, opts),
      renderChapter: (index, options) => this.renderChapter(index, options),
      dismissTurnPopovers: () => this.dismissTurnPopovers(), updateStatus: () => this.updateStatus(),
      applyVisualSettings: () => this.applyVisualSettings(), refresh: () => this.refresh(),
      openSearch: () => this.openSearch(), toggleToc: () => this.toggleToc(),
      goHistoryBack: () => this.goHistoryBack(), goHistoryForward: () => this.goHistoryForward(),
      escapeReader: () => this.escapeReader(), toggleReadingChrome: () => this.toggleReadingChrome(), openFootnoteMarker: (m) => this.openFootnoteMarker(m),
    });
    this.nav = ctrls.nav;
    this.paginator = ctrls.paginator;
    this.gestures = ctrls.gestures;
    this.scope = ctrls.scope;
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
      this.searchOverlay?.close(false);
      this.annotationSession?.toggleToolbarExpanded();
    });
    this.annotationActionBtn.classList.add("wf-annotation-action");
    this.drawerActionBtn = this.addAction("notebook-text", t("action.annotationsDrawer"), () =>
      this.toggleAnnotationDrawer()
    );
    this.drawerActionBtn.classList.add("wf-annotation-action");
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

    const overlays = createReaderOverlaysAndActions({
      app: this.app, plugin: this.plugin, component: this, viewport, stage, statusHandles,
      nav: this.nav, gestures: this.gestures,
      getSource: () => this.source, getCurrentFile: () => this.currentFile,
      getContentEl: () => this.content, getChapterIndex: () => this.chapterIndex,
      getPage: () => this.page, getTotalPages: () => this.totalPages,
      registerDomEvent: (el, type, cb, opts) => this.registerDomEvent(el, type, cb, opts),
      openFootnoteMarker: (marker) => this.openFootnoteMarker(marker),
      clearModifyTimer: () => this.clearModifyTimer(), reloadModifiedFile: () => this.reloadModifiedFile(),
      syncAnnotationActionState: (active, enabled) => this.syncAnnotationActionState(active, enabled),
      exportDigest: () => this.exportDigest(), updateStatus: () => this.updateStatus(),
      updateAppearanceBtnState: () => this.updateAppearanceBtnState(),
      goHistoryBack: () => this.goHistoryBack(), toggleBookmark: () => this.toggleBookmark(),
      toggleAppearancePopover: () => this.toggleAppearancePopover(),
      toggleToc: () => this.toggleToc(), togglePageMode: () => this.togglePageMode(),
    });
    this.tocRail = overlays.tocRail;
    this.footnotePopover = overlays.footnotePopover;
    this.appearancePopover = overlays.appearancePopover;
    this.annotationSession = overlays.annotationSession;
    this.searchOverlay = overlays.searchOverlay;
    this.gestures.attach(viewport);

    registerReaderWorkspaceEvents({
      app: this.app,
      plugin: this.plugin,
      leaf: this.leaf,
      registerEvent: (ref) => this.registerEvent(ref),
      nav: this.nav,
      paginator: this.paginator,
      getSource: () => this.source,
      clearSource: () => (this.source = null),
      getContentEl: () => this.content,
      scheduleLiveReload: () => this.scheduleLiveReload(),
      updateStatus: () => this.updateStatus(),
    });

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
    this.plugin.syncFocusBody(win.document.body);
    this.boundDoc.addEventListener("selectionchange", this.onDocSelectionChange);
    this.statusHandles?.roving.ensure();
    this.paginator.bindObservers(win);
  }

  async onClose(): Promise<void> {
    this.renderGen++;
    this.nav.persistCurrentReadingPosition(true);
    this.containerEl.classList.remove("wf-reader-chrome-hidden");
    this.clearModifyTimer();
    this.viewport?.classList.remove("wf-curl-dragging", "wf-search-open");
    this.pageTurn?.destroy();
    this.pageTurn = null;
    this.gestures.destroy();
    this.clearInlineFootnotes();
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
      this.searchOverlay?.resetPosition();
      this.searchOverlay?.close(false);
    }
    this.paginator.discardPrefetch();
    this.paginator.clearChapterCache();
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
    void this.annotationSession?.refreshDrawerIfOpen();
  }

  /** Re-reads settings that affect typography or animation and re-measures preserving spot. */
  refresh(): void {
    this.nav.retainLayoutAnchor();
    this.applyVisualSettings();
    this.annotationSession?.syncFromSettings();
    this.paginator.invalidateLayoutKey();
    this.paginator.measure(true);
    if (this.measured) {
      void this.mountInlineFootnotes();
    }
  }

  /** Toggles the collapsible annotation brush toolbar in this book reader pane. */
  toggleAnnotationToolbar(): void {
    this.annotationSession?.toggleToolbarExpanded();
  }

  /** Toggles the Annotations Index Drawer in this book reader pane. */
  toggleAnnotationDrawer(): void {
    this.footnotePopover?.close(false);
    this.appearancePopover?.close(false);
    this.updateAppearanceBtnState();
    this.searchOverlay?.close(false);
    this.tocRail?.close(false);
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
    this.annotationSession?.closeDrawer(false);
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

  getActiveFile(): TFile | null {
    return this.currentFile;
  }

  getExcerptSelection(): { file: TFile; text: string; heading: string | null } | null {
    const selection = this.containerEl.win.getSelection();
    if (!this.content || !selection?.rangeCount || selection.isCollapsed) {
      return null;
    }
    const range = selection.getRangeAt(0);
    if (!this.content.contains(range.commonAncestorContainer)) {
      return null;
    }
    const start = range.startContainer;
    const startEl = start.nodeType === Node.ELEMENT_NODE ? (start as Element) : start.parentElement;
    const section = startEl?.closest<HTMLElement>(".wf-book-section");
    const path = section?.getAttribute("data-wf-file-path");
    const file = path ? this.app.vault.getFileByPath(path) : this.currentFile;
    if (!file) {
      return null;
    }

    let heading = findExcerptHeading(section ?? this.content, range);
    if (!heading && this.source) {
      // A long note can continue in a new render block before the next heading.
      const source = this.source;
      const toc = source.getSplit()?.toc ?? [];
      for (let i = toc.length - 1; i >= 0; i--) {
        const entry = toc[i];
        if (entry.chapter < this.chapterIndex && entry.headingInChapter >= 0 &&
          (entry.filePath ?? source.resolveFile(entry.chapter)?.path) === file.path) {
          heading = entry.text;
          break;
        }
      }
    }
    return { file, text: selection.toString().trim(), heading };
  }

  /** Syncs annotation toolbar state from plugin settings without re-measuring pages. */
  syncAnnotationSettings(): void {
    this.annotationSession?.syncFromSettings();
  }

  private syncAnnotationActionState(active: boolean, enabled: boolean): void {
    if (this.annotationActionBtn) {
      this.annotationActionBtn.hidden = !enabled;
      this.annotationActionBtn.classList.toggle("is-active", enabled && active);
      this.annotationActionBtn.setAttribute("aria-pressed", enabled && active ? "true" : "false");
    }
    if (this.drawerActionBtn) {
      this.drawerActionBtn.hidden = !enabled;
    }
  }

  /** Switches between single-page book and two-page spread while keeping the current anchor. */
  togglePageMode(): void {
    if (!this.paginator.canSpread) return;
    const currentlySpread = Boolean(this.stage?.classList.contains("wf-two"));
    this.plugin.settings.bookPageMode = currentlySpread ? "single" : "double";
    void this.plugin.saveSettings();
    this.refresh();
  }

  /** Toggles the edge / modal Table of Contents drawer. */
  toggleToc(): void {
    if (this.plugin.settings.tocPosition === "hidden" || !this.tocRail || !this.source?.getSplit()) return;
    this.footnotePopover?.close(false);
    this.appearancePopover?.close(false);
    this.updateAppearanceBtnState();
    this.searchOverlay?.close(false);
    this.annotationSession?.closeDrawer(false);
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
    this.annotationSession?.setToolbarExpanded(false);
    this.annotationSession?.closeDrawer(false);
    this.updateAppearanceBtnState();
    this.viewport?.classList.add("wf-search-open");
    this.searchOverlay.open();
  }

  private applyVisualSettings(): void {
    applyReaderVisualSettings(this.viewport, this.plugin.settings);
    this.content?.setAttribute("lang", this.source?.language ?? "und");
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

    this.clearInlineFootnotes();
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

    const gen = ++this.renderGen;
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
    if (!ready || gen !== this.renderGen || !this.renderComponent) return;

    await this.annotationSession?.renderDetached();
    if (index === split.chapters.length - 1) {
      await mountReaderEndOfBookSections({
        app: this.app, plugin: this.plugin, contentEl: this.content, source,
        totalChars: split.totalChars, estimatedPages: this.totalPages,
        isStale: () => gen !== this.renderGen || !this.content,
        onExportDigest: () => this.exportDigest(),
        component: this.renderComponent,
        onOpenMention: (file, line) => {
          void this.app.workspace.getLeaf(true).openFile(file, line === undefined ? {} : { eState: { line } });
        },
        onExitReader: () => void this.leaveReader(),
      });
      if (gen !== this.renderGen) return;
    }

    this.applyVisualSettings();
    this.paginator.trackBlocks();
    this.paginator.measure(true);
    void this.mountInlineFootnotes();
  }

  private clearInlineFootnotes(): void {
    if (this.inlineFootnotesComponent) {
      this.removeChild(this.inlineFootnotesComponent);
      this.inlineFootnotesComponent = null;
      this.content?.querySelectorAll(".wf-reader-inline-footnote").forEach((note) => note.remove());
    }
  }

  private async mountInlineFootnotes(): Promise<void> {
    if (this.plugin.settings.bookFootnoteMode !== "inline" ||
        !this.content || !this.source || this.inlineFootnotesComponent) return;
    const component = this.addChild(new Component());
    this.inlineFootnotesComponent = component;
    const isStale = () => this.inlineFootnotesComponent !== component;
    await renderInlineFootnotes(this.app, this.content, this.source, this.chapterIndex, component, isStale,
      () => this.nav.retainLayoutAnchor());
    if (!isStale()) {
      this.paginator.measure(true);
    }
  }

  /** Exports the whole open book as a standalone print-ready HTML page. */
  async exportEditorialHtml(): Promise<void> {
    if (!this.source) return;
    await exportEditorialHtmlBook(this.app, this.source, this.plugin.settings.digestFolder);
  }

  /** Exports the whole open book (single note or virtual book) as a Markdown digest note. */
  exportDigest(): void {
    exportReaderDigest(this.app, this.source, this.plugin.settings.digestFolder);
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
    syncReaderStatusWidgets({
      statusHandles: this.statusHandles,
      source: this.source,
      stage: this.stage,
      nav: this.nav,
      tocRail: this.tocRail,
      tocPosition: this.plugin.settings.tocPosition,
      appearancePopover: this.appearancePopover,
      chapterIndex: this.chapterIndex,
      page: this.page,
      totalPages: this.totalPages,
      updateAppearanceBtnState: () => this.updateAppearanceBtnState(),
    });
  }

  async goHistoryBack(): Promise<void> {
    await this.nav.goHistoryBack();
  }

  async goHistoryForward(): Promise<void> {
    await this.nav.goHistoryForward();
  }

  private openFootnoteMarker(marker: HTMLElement): void {
    openReaderFootnoteMarker(marker, this.source, this.chapterIndex, this.currentFile, this.tocRail, this.footnotePopover);
  }

  private toggleReadingChrome(): void {
    if (this.plugin.isFocusMode()) {
      this.plugin.toggleFocusChrome();
    } else if (Platform.isMobile) {
      this.containerEl.classList.toggle("wf-reader-chrome-hidden");
    }
  }

  private escapeReader(): void {
    if (readerEscapeAction(this.plugin.isFocusMode(), this.containerEl.hasClass("wf-reader-chrome-hidden")) === "reveal") {
      this.containerEl.classList.remove("wf-reader-chrome-hidden");
      if (this.plugin.isFocusMode()) {
        this.plugin.setFocusMode(false);
      }
      return;
    }
    void this.leaveReader();
  }

  /** Returns the pane to the note's Markdown view, restoring the reader's spot line. */
  async leaveReader(): Promise<void> {
    this.nav.persistCurrentReadingPosition(true);
    const target = this.nav.resolveLeaveTarget();
    if (!target) return;
    await this.leaf.openFile(target.file, { eState: { line: target.line } });
  }
}
