import { MarkdownRenderer, Platform, TFile, type App, type Component, type EventRef, type Scope, type WorkspaceLeaf } from "obsidian";
import { t } from "../i18n";
import type WaitforitCompanionPlugin from "../main";
import type { TocPosition, WaitforitCompanionSettings } from "../settings";
import type { TextAnchor } from "./anchors";
import type { BookSource, ChapterSection } from "./book-source";
import { withoutEmbeds } from "./backlinks";
import { renderFootnoteMarkdown } from "./footnotes";
import { ReaderGestureController, createReaderScope } from "./gestures";
import { findLightboxTarget, type PaperLightbox } from "./lightbox";
import { ReaderNavigation, attachScrubberEvents, type ReaderStatusHandles } from "./navigation";
import {
  BookTocRail,
  FootnotePopover,
  ReaderAppearancePopover,
  SearchOverlay,
  renderEndOfBookSections,
} from "./overlays";
import { exportAnnotationsDigest, exportBookDigest } from "./digest-export";
import { updateReaderStatusBar } from "./navigation";
import type { PageTurnController } from "./page-turn";
import { ReaderPaginator } from "./paginator";
import { AnnotationSession } from "./reading-annotations";
import { clearSearchHighlights } from "./search";

export interface ReaderOverlaysBundle {
  tocRail: BookTocRail;
  footnotePopover: FootnotePopover;
  appearancePopover: ReaderAppearancePopover;
  annotationSession: AnnotationSession;
  searchOverlay: SearchOverlay;
}

export interface CreateReaderOverlaysOptions {
  app: App;
  plugin: WaitforitCompanionPlugin;
  component: Component;
  viewport: HTMLElement;
  stage: HTMLElement;
  statusHandles: ReaderStatusHandles;
  nav: ReaderNavigation;
  gestures: ReaderGestureController;
  getSource: () => BookSource | null;
  getCurrentFile: () => TFile | null;
  getContentEl: () => HTMLElement | null;
  getChapterIndex: () => number;
  getPage: () => number;
  getTotalPages: () => number;
  registerDomEvent: <K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    cb: (ev: HTMLElementEventMap[K]) => unknown,
    opts?: boolean | AddEventListenerOptions
  ) => void;
  openFootnoteMarker: (marker: HTMLElement) => void;
  clearModifyTimer: () => void;
  reloadModifiedFile: () => Promise<void>;
  syncAnnotationActionState: (active: boolean, enabled: boolean) => void;
  exportDigest: () => void;
  updateStatus: () => void;
  updateAppearanceBtnState: () => void;
  goHistoryBack: () => Promise<void>;
  toggleBookmark: () => void;
  toggleAppearancePopover: () => void;
  toggleToc: () => void;
  togglePageMode: () => void;
}

function resolveSectionFromNode(
  source: BookSource | null | undefined,
  chapterIndex: number,
  node?: Node | null
): { section: ChapterSection | null; sectionIndex: number } {
  if (!source) return { section: null, sectionIndex: 0 };
  const el = node?.nodeType === 1 ? node as Element : node?.parentElement ?? null;
  const secEl = el?.closest<HTMLElement>(".wf-book-section");
  if (secEl) {
    const idxRaw = secEl.dataset.wfSection;
    if (idxRaw !== undefined) {
      const idx = Number(idxRaw);
      const sec = Number.isInteger(idx) ? source.getSections(chapterIndex)[idx] ?? null : null;
      if (sec) return { section: sec, sectionIndex: idx };
    }
    const filePath = secEl.dataset.wfFilePath;
    if (filePath) {
      const sections = source.getSections(chapterIndex);
      const idx = sections.findIndex((s) => s.sourcePath === filePath);
      if (idx >= 0) return { section: sections[idx], sectionIndex: idx };
    }
  }
  const sections = source.getSections(chapterIndex);
  return { section: sections[0] ?? null, sectionIndex: 0 };
}

/** Builds all Book Reader overlays and binds status bar controls. */
export function createReaderOverlaysAndActions(opts: CreateReaderOverlaysOptions): ReaderOverlaysBundle {
  const { app, plugin, viewport, stage, statusHandles, nav, gestures } = opts;

  const tocRail = new BookTocRail(
    viewport,
    (entry) => nav.goToTocEntry(entry),
    (refocus) => refocus && viewport.focus(),
    (entry, index) => nav.getTocPreview(entry, index),
    {
      onSelectBookmark: (id) => {
        const bm = nav.getBookmarks().find((b) => b.id === id);
        if (bm) void nav.jumpToBookmark(bm);
      },
      onDeleteBookmark: (id) => {
        const source = opts.getSource();
        if (!source) return;
        plugin.deleteBookBookmark(source.id, id, true);
        opts.updateStatus();
      },
    }
  );
  tocRail.setPosition(plugin.settings.tocPosition);

  let annotationSession!: AnnotationSession;
  const footnotePopover = new FootnotePopover(
    app,
    opts.component,
    viewport,
    (marker) => opts.openFootnoteMarker(marker),
    (refocus) => refocus && viewport.focus(),
    (linkEl, event) => nav.handleInternalLinkClick(linkEl, event),
    (marker) => void annotationSession.openEditFootnoteForMarker(marker)
  );

  const appearancePopover = new ReaderAppearancePopover(
    viewport,
    () => plugin.settings,
    (key, value) => {
      plugin.settings[key] = value;
      void plugin.saveSettings();
      plugin.syncBookReader();
    },
    (refocus) => {
      opts.updateAppearanceBtnState();
      if (refocus) viewport.focus();
    }
  );

  annotationSession = new AnnotationSession({
    plugin,
    hostEl: viewport,
    adapter: {
      getFile: (target?: Node | null) =>
        resolveSectionFromNode(opts.getSource(), opts.getChapterIndex(), target).section?.file ??
        opts.getCurrentFile(),
      getContainerEl: () => opts.getContentEl(),
      getHint: () => {
        const total = opts.getTotalPages();
        return total > 1 ? opts.getPage() / (total - 1) : 0;
      },
      resolveFootnoteLabel: (marker) => {
        const { sectionIndex } = resolveSectionFromNode(opts.getSource(), opts.getChapterIndex(), marker);
        const footnotes = opts.getSource()?.getFootnotes(opts.getChapterIndex(), sectionIndex) ?? null;
        if (!footnotes) return null;
        const num = parseInt(marker.getAttribute("data-fn") ?? marker.textContent ?? "", 10);
        return Number.isFinite(num) && num >= 1 ? (footnotes.labels[num - 1] ?? null) : null;
      },
      beforeMutation: () => nav.retainLayoutAnchor(),
      refreshAfterMutation: async () => {
        opts.clearModifyTimer();
        await opts.reloadModifiedFile();
      },
      scrollToLine: (line: number, anchor?: TextAnchor, filePath?: string | null) =>
        nav.jumpToAnnotation(line, anchor, filePath),
      focus: () => viewport.focus(),
      onToolbarStateChange: (active, enabled) => opts.syncAnnotationActionState(active, enabled),
    },
    getFiles: () => opts.getSource()?.getFiles() ?? [],
    exportDigest: () => opts.exportDigest(),
  });
  opts.syncAnnotationActionState(annotationSession.isToolbarActive(), annotationSession.isEnabled());

  const searchOverlay = new SearchOverlay(
    viewport,
    (q) => nav.searchBook(q),
    (hit) => nav.goToSearchHit(hit),
    () => {
      nav.clearSearchTarget();
      const content = opts.getContentEl();
      if (content) clearSearchHighlights(content);
    },
    (refocus) => {
      viewport.classList.remove("wf-search-open");
      gestures.noteOverlayDismissed();
      if (refocus) viewport.focus();
    },
    () => nav.globalProgress()
  );

  opts.registerDomEvent(statusHandles.backBtn, "click", (e) => (e.stopPropagation(), void opts.goHistoryBack()));
  opts.registerDomEvent(statusHandles.prevBtn, "click", (e) => (e.stopPropagation(), void nav.goPrevious()));
  opts.registerDomEvent(statusHandles.nextBtn, "click", (e) => (e.stopPropagation(), void nav.goNext()));
  opts.registerDomEvent(statusHandles.bookmarkBtn, "click", (e) => (e.stopPropagation(), opts.toggleBookmark()));
  opts.registerDomEvent(statusHandles.aaBtn, "pointerdown", (e) => e.stopPropagation());
  opts.registerDomEvent(statusHandles.aaBtn, "click", (e) => (e.stopPropagation(), opts.toggleAppearancePopover()));
  opts.registerDomEvent(statusHandles.tocBtn, "click", (e) => (e.stopPropagation(), opts.toggleToc()));
  opts.registerDomEvent(statusHandles.layoutToggleBtn, "click", (e) => (e.stopPropagation(), opts.togglePageMode()));
  attachScrubberEvents(
    statusHandles,
    nav,
    (el, type, cb) => opts.registerDomEvent(el, type, cb),
    () => opts.updateStatus()
  );
  opts.registerDomEvent(stage, "scroll", () => {
    if (stage.scrollLeft !== 0) stage.scrollLeft = 0;
    if (stage.scrollTop !== 0) stage.scrollTop = 0;
  });

  return { tocRail, footnotePopover, appearancePopover, annotationSession, searchOverlay };
}

/** Updates the end-of-book colophon page count estimate after layout measurement. */
export function updateColophonPageEstimate(
  content: HTMLElement | null,
  stage: HTMLElement | null,
  source: BookSource | null,
  chapterIndex: number,
  totalPages: number
): void {
  const split = source?.getSplit();
  const colPages = content?.querySelector<HTMLElement>(".wf-reader-colophon-pages");
  if (!colPages || !split) return;
  const isSpread = Boolean(stage?.classList.contains("wf-two"));
  const chPages = isSpread ? totalPages * 2 : totalPages;
  const chChars = split.chars[chapterIndex] ?? 0;
  const total =
    split.chapters.length > 1 && chChars > 0
      ? Math.max(chPages, Math.round((split.totalChars / chChars) * chPages))
      : chPages;
  colPages.setText(t("reader.colophonPages", { n: total }));
}

export interface ReaderControllerDeps {
  app: App;
  plugin: WaitforitCompanionPlugin;
  containerEl: HTMLElement;
  addChild: <T extends Component>(c: T) => T;
  removeChild: <T extends Component>(c: T) => T;
  registerDomEvent: <K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    cb: (ev: HTMLElementEventMap[K]) => unknown,
    opts?: boolean | AddEventListenerOptions
  ) => void;
  getSource: () => BookSource | null;
  getChapterIndex: () => number;
  getPage: () => number;
  setPage: (p: number) => void;
  getTotalPages: () => number;
  setTotalPages: (total: number) => void;
  isMeasured: () => boolean;
  setMeasured: (m: boolean) => void;
  getViewportEl: () => HTMLElement | null;
  getStageEl: () => HTMLElement | null;
  getContentEl: () => HTMLElement | null;
  getLayoutToggleBtn: () => HTMLButtonElement | null;
  getPageTurn: () => PageTurnController | null;
  getTocRail: () => BookTocRail | null;
  getFootnotePopover: () => FootnotePopover | null;
  getAppearancePopover: () => ReaderAppearancePopover | null;
  getSearchOverlay: () => SearchOverlay | null;
  getLightbox: () => PaperLightbox;
  getAnnotationSession: () => AnnotationSession | null;
  openFile: (file: TFile, opts?: { targetHeading?: string | null; line?: number }) => Promise<void>;
  openBookSource: (src: BookSource, opts?: { chapterIndex?: number; pageRatio?: number; anchor?: TextAnchor | null }) => Promise<void>;
  renderChapter: (index: number, options?: { landAtEnd?: boolean; stashCurrent?: boolean; direction?: 0 | 1 | -1 }) => Promise<void>;
  dismissTurnPopovers: () => void;
  updateStatus: () => void;
  applyVisualSettings: () => void;
  refresh: () => void;
  openSearch: () => void;
  toggleToc: () => void;
  goHistoryBack: () => Promise<void>;
  goHistoryForward: () => Promise<void>;
  escapeReader: () => void;
  toggleReadingChrome: () => void;
  openFootnoteMarker: (m: HTMLElement) => void;
}

/** Wires shared Book Reader navigation, pagination, gesture, and keyboard scope controllers. */
export function createReaderControllers(deps: ReaderControllerDeps): {
  nav: ReaderNavigation;
  paginator: ReaderPaginator;
  gestures: ReaderGestureController;
  scope: Scope;
} {
  let nav!: ReaderNavigation;
  let paginator!: ReaderPaginator;
  const shared = {
    app: deps.app,
    plugin: deps.plugin,
    containerEl: deps.containerEl,
    isDesktop: Platform.isDesktop,
    addChild: deps.addChild,
    removeChild: deps.removeChild,
    registerDomEvent: deps.registerDomEvent,
    getSource: deps.getSource,
    getSplit: () => deps.getSource()?.getSplit() ?? null,
    getChapterIndex: deps.getChapterIndex,
    getPage: deps.getPage,
    setPage: deps.setPage,
    getTotalPages: deps.getTotalPages,
    setTotalPages: deps.setTotalPages,
    getPageStride: () => paginator.pageStride,
    isMeasured: deps.isMeasured,
    getMeasured: deps.isMeasured,
    setMeasured: deps.setMeasured,
    getViewportEl: deps.getViewportEl,
    getStageEl: deps.getStageEl,
    getContentEl: deps.getContentEl,
    getLayoutToggleBtn: deps.getLayoutToggleBtn,
    getPageTurn: deps.getPageTurn,
    getTocRail: deps.getTocRail,
    getFootnotePopover: deps.getFootnotePopover,
    getAppearancePopover: deps.getAppearancePopover,
    getSearchOverlay: deps.getSearchOverlay,
    getLightbox: deps.getLightbox,
    tryOpenLightbox: (target: EventTarget | null) => {
      const media = findLightboxTarget(target);
      if (!media) return false;
      deps.getLightbox().openTarget(media, deps.getViewportEl());
      return true;
    },
    getAnnotationSession: deps.getAnnotationSession,
    getPaginator: () => paginator,
    getNavigation: () => nav,
    openFile: deps.openFile,
    openBookSource: deps.openBookSource,
    renderChapter: deps.renderChapter,
    applyTransform: (instant?: boolean, dir?: number, prev?: number, preserve?: boolean, skip?: boolean) =>
      paginator.applyTransform(instant, dir, prev, preserve, skip),
    schedulePrefetch: () => paginator.schedulePrefetch(),
    dismissTurnPopovers: deps.dismissTurnPopovers,
    updateStatus: deps.updateStatus,
    applyVisualSettings: deps.applyVisualSettings,
    refresh: deps.refresh,
    openSearch: deps.openSearch,
    toggleToc: deps.toggleToc,
    toggleReadingChrome: deps.toggleReadingChrome,
    goTo: (p: number, instant?: boolean, skip?: boolean) => nav.goTo(p, instant, skip, true),
    goNext: (instant?: boolean) => nav.goNext(instant),
    goPrevious: (instant?: boolean) => nav.goPrevious(instant),
    goToBookEdge: (edge: "start" | "end") => nav.goToBookEdge(edge),
    adjustFontScale: (delta: number) => {
      const current = deps.plugin.settings.bookFontScale;
      const next = Math.max(0.7, Math.min(1.6, Math.round((current + delta) * 20) / 20));
      if (next === current) {
        return;
      }
      deps.plugin.settings.bookFontScale = next;
      deps.refresh();
      void deps.plugin.saveSettings();
    },
    toggleBookmark: () => nav.toggleCurrentBookmark(),
    stepChapter: (direction: -1 | 1) => nav.stepChapter(direction),
    goHistoryBack: deps.goHistoryBack,
    goHistoryForward: deps.goHistoryForward,
    escapeReader: deps.escapeReader,
    commitInteractiveCurlPage: (p: number) => nav.commitInteractiveCurlPage(p),
    openFootnoteMarker: deps.openFootnoteMarker,
    handleInternalLinkClick: (linkEl: HTMLAnchorElement, evt: MouseEvent) => nav.handleInternalLinkClick(linkEl, evt),
    isAtBookStart: () => deps.getChapterIndex() === 0 && deps.getPage() === 0,
    isAtBookEnd: () => {
      const split = deps.getSource()?.getSplit();
      return Boolean(split) && deps.getChapterIndex() >= split!.chapters.length - 1 && deps.getPage() >= deps.getTotalPages() - 1;
    },
    onMeasureCompleted: () => {
      const split = deps.getSource()?.getSplit();
      if (split) deps.getTocRail()?.setEntries(split.toc, nav.currentTocIndex());
      deps.updateStatus();
      deps.getFootnotePopover()?.reposition();
      deps.getAppearancePopover()?.reposition();
      updateColophonPageEstimate(
        deps.getContentEl(),
        deps.getStageEl(),
        deps.getSource(),
        deps.getChapterIndex(),
        deps.getTotalPages()
      );
    },
  };
  nav = new ReaderNavigation(shared);
  paginator = new ReaderPaginator(shared);
  const gestures = new ReaderGestureController(shared);
  const scope = createReaderScope(deps.app.scope, () => deps.containerEl.doc, shared);
  return { nav, paginator, gestures, scope };
}

/** Prepares notes below the prose block containing their reference. */
export async function renderInlineFootnotes(
  app: App, content: HTMLElement, source: BookSource, chapterIndex: number,
  component: Component, isStale: () => boolean, beforeInsert: () => void
): Promise<void> {
  const groups = new Map<Element, Set<number>>();
  const prepared: { block: Element; note: HTMLElement }[] = [];
  for (const marker of content.querySelectorAll<HTMLElement>(".wf-reader-fn")) {
    if (marker.closest(".markdown-embed, .wf-reader-mentions")) continue;
    const num = Number(marker.dataset.fn);
    const block = marker.closest("p, li, blockquote, h1, h2, h3, h4, h5, h6");
    if (!block || groups.get(block)?.has(num)) continue;
    const { section, sectionIndex } = resolveSectionFromNode(source, chapterIndex, marker);
    const footnotes = source.getFootnotes(chapterIndex, sectionIndex);
    const label = footnotes?.labels[num - 1];
    const markdown = label && footnotes?.notes.get(label);
    if (!markdown) continue;
    const seen = groups.get(block) ?? new Set<number>();
    seen.add(num);
    groups.set(block, seen);

    const note = content.createEl("aside", { cls: "wf-reader-inline-footnote", attr: { hidden: "" } });
    note.createEl("sup", { text: String(num) });
    const body = note.createDiv({ cls: "wf-reader-inline-footnote-body" });
    await MarkdownRenderer.render(app, withoutEmbeds(markdown), body, section?.sourcePath ?? source.getSourcePath(chapterIndex), component);
    if (isStale()) {
      note.remove();
      for (const item of prepared) { item.note.remove(); }
      return;
    }
    prepared.push({ block, note });
  }
  if (prepared.length) { beforeInsert(); }
  // Reverse insertion keeps multiple references under the same paragraph in order.
  for (const { block, note } of prepared.reverse()) {
    if (block.matches("li")) {
      block.append(note);
    } else {
      block.after(note);
    }
    note.hidden = false;
  }
}

/** Resolves and opens a footnote popover for a clicked marker. */
export function openReaderFootnoteMarker(
  marker: HTMLElement,
  source: BookSource | null,
  chapterIndex: number,
  file: TFile | null,
  tocRail: BookTocRail | null,
  footnotePopover: FootnotePopover | null
): void {
  const { section, sectionIndex } = resolveSectionFromNode(source, chapterIndex, marker);
  const footnotes = source?.getFootnotes(chapterIndex, sectionIndex);
  const resolvedFile = section?.file ?? file;
  if (!footnotes || !footnotePopover || !resolvedFile) return;
  const num = parseInt(marker.getAttribute("data-fn") ?? marker.textContent ?? "", 10);
  if (!Number.isFinite(num) || num < 1) return;
  const label = footnotes.labels[num - 1];
  if (!label) return;
  const md = renderFootnoteMarkdown(label, footnotes.notes, footnotes.order, footnotes.labels);
  if (!md) return;
  tocRail?.close(false);
  footnotePopover.open(marker, num, md, resolvedFile.path);
}

/** Exports the open book's annotations (single note or virtual book) as a Markdown digest. */
export function exportReaderDigest(app: App, source: BookSource | null, digestFolder: string): void {
  if (!source) return;
  const files = source.getFiles();
  if (files.length === 1) void exportAnnotationsDigest(app, files[0], digestFolder);
  else if (files.length > 1) void exportBookDigest(app, { title: source.title, files }, digestFolder);
}

/** Syncs the status bar, TOC rail active index/bookmarks, and appearance popover. */
export function syncReaderStatusWidgets(params: {
  statusHandles: ReaderStatusHandles | null;
  source: BookSource | null;
  stage: HTMLElement | null;
  nav: ReaderNavigation;
  tocRail: BookTocRail | null;
  tocPosition: TocPosition;
  appearancePopover: ReaderAppearancePopover | null;
  chapterIndex: number;
  page: number;
  totalPages: number;
  updateAppearanceBtnState: () => void;
}): void {
  params.tocRail?.setPosition(params.tocPosition);
  const split = params.source?.getSplit();
  if (!params.statusHandles || !split) return;
  updateReaderStatusBar(params.statusHandles, {
    chapterIndex: params.chapterIndex,
    chapterCount: split.chapters.length,
    page: params.page,
    totalPages: params.totalPages,
    isSpread: Boolean(params.stage?.classList.contains("wf-two")),
    hasHistoryBack: params.nav.historyBack.length > 0,
    isBookmarked: params.nav.hasBookmarkNearCurrent(),
    globalProgress: params.nav.globalProgress(),
    sectionTitle: params.nav.resolveCurrentSectionTitle(),
    remainingLabel: params.nav.getRemainingLabel(),
    tocHidden: params.tocPosition === "hidden",
    charsBefore: split.charsBefore[params.chapterIndex],
    chapterChars: split.chars[params.chapterIndex],
    totalChars: split.totalChars,
  });
  params.tocRail?.setActiveIndex(params.nav.currentTocIndex());
  params.tocRail?.setBookmarks(params.nav.getBookmarks().map((bm) => ({ id: bm.id, label: bm.label })));
  params.appearancePopover?.syncState();
  params.updateAppearanceBtnState();
}

export { renderEndOfBookSections };

/** Applies Book Reader visual classes and font scale CSS variable onto the viewport. */
export function applyReaderVisualSettings(viewport: HTMLElement | null, settings: WaitforitCompanionSettings): void {
  if (!viewport) return;
  const style = settings.bookPageStyle;
  viewport.classList.toggle("wf-no-anim", !settings.bookAnimate);
  viewport.classList.toggle("wf-style-curl", style === "curl");
  viewport.classList.toggle("wf-style-cover", style === "cover");
  viewport.classList.toggle("wf-reader-justify", settings.bookJustify);
  viewport.setAttribute("data-wf-footnotes", settings.bookFootnoteMode);
  viewport.setCssProps({
    "--wf-book-font-scale": String(settings.bookFontScale),
    "--wf-book-line-height": String(settings.bookLineHeight),
  });
}

/** Registers workspace/vault listeners for live reload, rename, and deletion in BookReaderView. */
export function registerReaderWorkspaceEvents(params: {
  app: App;
  plugin: WaitforitCompanionPlugin;
  leaf: WorkspaceLeaf;
  registerEvent: (ref: EventRef) => void;
  nav: ReaderNavigation;
  paginator: ReaderPaginator;
  getSource: () => BookSource | null;
  clearSource: () => void;
  getContentEl: () => HTMLElement | null;
  scheduleLiveReload: () => void;
  updateStatus: () => void;
}): void {
  const { app, plugin, leaf, nav, paginator } = params;
  params.registerEvent(
    app.workspace.on("css-change", () => (nav.retainLayoutAnchor(), paginator.invalidateLayoutKey(), paginator.requestMeasure()))
  );
  params.registerEvent(app.vault.on("modify", (f) => params.getSource()?.matchesFile(f) && params.scheduleLiveReload()));
  params.registerEvent(
    app.vault.on("rename", (f, oldPath) => {
      const source = params.getSource();
      if (!source?.matchesFile(f)) return;
      if (!source.isRootFile(f)) {
        params.scheduleLiveReload();
        return;
      }
      if (oldPath) plugin.renameReadingPosition(oldPath, f.path, !(f instanceof TFile));
      const titleEl = params.getContentEl()?.querySelector<HTMLElement>(".wf-reader-doc-title");
      if (titleEl) titleEl.setText(f instanceof TFile ? f.basename : f.name);
      (leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
      params.updateStatus();
      app.workspace.requestSaveLayout();
    })
  );
  params.registerEvent(
    app.vault.on("delete", (f) => {
      const source = params.getSource();
      if (!source?.matchesFile(f)) return;
      if (!source.isRootFile(f)) {
        params.scheduleLiveReload();
        return;
      }
      params.clearSource();
      leaf.detach();
    })
  );
}

/** Renders the end-of-book colophon and linked mentions when the final chapter is displayed. */
export async function mountReaderEndOfBookSections(params: {
  app: App;
  plugin: WaitforitCompanionPlugin;
  contentEl: HTMLElement;
  source: BookSource;
  totalChars: number;
  estimatedPages: number;
  isStale: () => boolean;
  onExportDigest: () => void;
  component: Component;
  onOpenMention: (file: TFile, line?: number) => void;
  onExitReader: () => void;
}): Promise<void> {
  await renderEndOfBookSections({
    app: params.app,
    contentEl: params.contentEl,
    source: params.source,
    totalChars: params.totalChars,
    estimatedPages: params.estimatedPages,
    isStale: params.isStale,
    onExportDigest: params.onExportDigest,
    onOpenShelf: () => params.plugin.openReadingShelf(),
    onExitReader: params.onExitReader,
    component: params.component,
    onOpenMention: params.onOpenMention,
  });
}
