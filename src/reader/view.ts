import {
  Component,
  ItemView,
  MarkdownRenderer,
  Platform,
  Scope,
  TFile,
  parseLinktext,
  setIcon,
  type ViewStateResult,
  type WorkspaceLeaf,
} from "obsidian";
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
import {
  adaptiveChapterTargets,
  chapterAtGlobalRatio,
  extractFrontmatter,
  hasMatchingLeadingH1,
  splitChapters,
  type ChapterSplit,
  type TocEntry,
} from "./chapters";
import { PageTurnController, WheelTurnDetector, type CurlCorner, type Point2D } from "./page-turn";
import {
  prepareFootnotes,
  renderFootnoteMarkdown,
  type PreparedFootnotes,
} from "./footnotes";
import { BookTocRail, FootnotePopover, SearchOverlay } from "./overlays";
import { AnnotationSession } from "./reading-annotations";
import { extractSectionExcerpt } from "./toc-ui";
import type { TocPreviewData } from "./toc-rail";
import {
  clearSearchHighlights,
  findRangeInContent,
  highlightSearchRange,
  searchChapters,
  type SearchHit,
} from "./search";

export const BOOK_READER_VIEW_TYPE = "waitforit-book-reader";

/** The typings' Window lacks ResizeObserver; pop-out windows need theirs. */
type ResizeObserverCtor = new (callback: (entries: ResizeObserverEntry[]) => void) => ResizeObserver;

/** Sub-pixel size noise below this moves no page break (borrowed from Pagewise). */
const RESIZE_TOLERANCE_PX = 0.5;
/** Async relayout triggers funnel into one debounced measure pass. */
const RELAYOUT_DEBOUNCE_MS = 120;
/** Debounce delay before silently reloading after an external file edit. */
const FILE_RELOAD_DEBOUNCE_MS = 300;
/** Touch swipe & drag thresholds (borrowed from MD Reader). */
const DRAG_CLAIM_PX = 10;
const SWIPE_DISTANCE_PX = 48;
const FLICK_DISTANCE_PX = 20;
const FLICK_VELOCITY_PX_MS = 0.35;
const OS_EDGE_GUARD_PX = 28;

interface ReaderViewState {
  file?: string | null;
  chapterIndex?: number;
  pageRatio?: number;
  anchor?: TextAnchor | null;
}

interface HeadingPageEntry {
  page: number;
  tocIndex: number;
}

interface PendingHeadingTarget {
  index: number;
  text: string;
}

interface PendingSearchTarget {
  query: string;
  ordinal: number;
  fraction: number;
  highlighted: boolean;
}

interface CachedChapter {
  el: HTMLDivElement;
  component: Component;
  filePath: string;
}

interface PrefetchedChapter extends CachedChapter {
  index: number;
  ready: boolean;
  discarded: boolean;
}

interface HistoryEntry {
  filePath: string;
  chapterIndex: number;
  pageRatio: number;
  anchor: TextAnchor | null;
}

interface TouchDragState {
  x0: number;
  y0: number;
  t0: number;
  decided: boolean;
  horizontal: boolean;
  target: EventTarget | null;
  curlActive?: boolean;
  curlDirection?: -1 | 1;
  curlTargetPage?: number;
  stageRect?: DOMRect;
}

interface TouchPinchState {
  d0: number;
  baseScale: number;
  currentScale: number;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest("input, textarea, select, [contenteditable='true']"));
}

function canScrollElement(el: HTMLElement, dx: number, dy: number): boolean {
  const win = el.ownerDocument.defaultView;
  if (!win) return false;
  const style = win.getComputedStyle(el);
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (!/(auto|scroll)/.test(style.overflowX)) return false;
    return dx > 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollLeft > 0;
  }
  if (!/(auto|scroll)/.test(style.overflowY)) return false;
  return dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0;
}

function normalizeHeading(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function firstClientRect(range: Range): DOMRect {
  const rects = range.getClientRects();
  return rects.length > 0 ? rects[0] : range.getBoundingClientRect();
}

function touchDistance(touches: TouchList): number {
  return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
}

/**
 * Book reader view: renders the current note into fixed-size pages laid out as
 * CSS columns and flips through them horizontally (keyboard, wheel/trackpad,
 * margin tap zones, live touch drag, two-finger pinch zoom).
 */
export class BookReaderView extends ItemView {
  private file: TFile | null = null;
  private bodyLineOffset = 0;
  private bodyLines: string[] = [];
  private footnotes: PreparedFootnotes | null = null;
  private split: ChapterSplit | null = null;
  private chapterIndex = 0;
  private renderComponent: Component | null = null;

  private viewport: HTMLElement | null = null;
  private stage: HTMLElement | null = null;
  private content: HTMLElement | null = null;
  private statusMetaEl: HTMLSpanElement | null = null;
  private statusCounter: HTMLElement | null = null;
  private prevBtn: HTMLButtonElement | null = null;
  private nextBtn: HTMLButtonElement | null = null;
  private backBtn: HTMLButtonElement | null = null;
  private layoutToggleBtn: HTMLButtonElement | null = null;
  private layoutToggleIcon: HTMLSpanElement | null = null;
  private layoutToggleText: HTMLSpanElement | null = null;
  private tocBtn: HTMLButtonElement | null = null;
  private annotationActionBtn: HTMLElement | null = null;
  private canSpread = true;

  private tocRail: BookTocRail | null = null;
  private tocPreviewCache = new Map<number, TocPreviewData>();
  private footnotePopover: FootnotePopover | null = null;
  private searchOverlay: SearchOverlay | null = null;
  private annotationSession: AnnotationSession | null = null;
  private pageTurn: PageTurnController | null = null;

  private page = 0;
  private totalPages = 1;
  private pageStride = 0;
  private pageWidth = 0;
  private pageHeight = 0;
  private stageWidth = 0;
  private stageHeight = 0;
  private singlePad = 0;
  private isSpread = false;
  private measured = false;

  private anchorIndex: DomTextIndex | null = null;
  private readingAnchor: TextAnchor | null = null;
  private pendingAnchor: TextAnchor | null = null;
  private pendingHeading: PendingHeadingTarget | null = null;
  private pendingSearch: PendingSearchTarget | null = null;
  private pendingEndPage = false;
  private pendingPageRatio: number | null = null;
  private headingPages: HeadingPageEntry[] = [];
  private lastLayoutKey = "";
  private activeTurnAnim: Animation | null = null;
  private pendingTurnDirection: -1 | 0 | 1 = 0;
  private pendingChapterSnapshot: HTMLElement | null = null;
  private pendingChapterOldPage = 0;
  private pendingChapterOldSpread = false;
  private pendingChapterOldStageWidth = 0;
  private turningTimer: number | null = null;

  private readonly chapterCache = new Map<number, CachedChapter>();
  private prefetch: PrefetchedChapter | null = null;
  private prefetchTimer: number | null = null;
  private prefetchIdleId: number | null = null;
  private prefetchWant = -1;

  private readonly historyBack: HistoryEntry[] = [];
  private readonly historyForward: HistoryEntry[] = [];

  private viewportObserver: ResizeObserver | null = null;
  private blockObserver: ResizeObserver | null = null;
  private readonly blockSizes = new Map<Element, number>();
  private relayoutTimer: number | null = null;
  private modifyTimer: number | null = null;

  private readonly wheelGuard = new WheelTurnDetector();
  private lastTouchAt = 0;
  private lastOverlayDismissAt = 0;
  private hadOverlayOnTouchStart = false;
  private pointerDownPos: { x: number; y: number } | null = null;
  private hadSelectionOnPointerDown = false;
  private pointerCurlDrag: {
    pointerId: number;
    startX: number;
    startY: number;
    corner: CurlCorner;
    direction: -1 | 1;
    targetPage: number;
    active: boolean;
  } | null = null;
  private suppressNextClick = false;
  private touchOwnsGesture = false;
  private touchDrag: TouchDragState | null = null;
  private touchPinch: TouchPinchState | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: WaitforitCompanionPlugin
  ) {
    super(leaf);
    this.setupScope();
  }

  getViewType(): string {
    return BOOK_READER_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.file ? this.file.basename : "";
  }

  getIcon(): string {
    return "book-open";
  }

  getState(): Record<string, unknown> {
    const pageRatio = this.totalPages > 1 ? this.page / (this.totalPages - 1) : 0;
    const anchor = this.readingAnchor ?? this.captureAnchor();
    return {
      file: this.file?.path ?? null,
      chapterIndex: this.chapterIndex,
      pageRatio,
      ...(anchor ? { anchor } : {}),
    };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const parsed = (state ?? {}) as ReaderViewState;
    if (typeof parsed.file === "string") {
      const tFile = this.app.vault.getFileByPath(parsed.file);
      if (tFile) {
        await this.openFile(tFile, {
          chapterIndex: typeof parsed.chapterIndex === "number" ? parsed.chapterIndex : 0,
          pageRatio: typeof parsed.pageRatio === "number" ? parsed.pageRatio : null,
          anchor: parsed.anchor ?? null,
        });
      }
    }
    await super.setState(state, result);
  }

  private setupScope(): void {
    const scope = new Scope(this.app.scope);
    const bindKey = (
      modifiers: ("Shift" | "Alt" | "Mod")[],
      key: string,
      run: (event: KeyboardEvent) => void,
      allowInEditable = false,
      ignoreButtons = false
    ) => {
      scope.register(modifiers, key, (event: KeyboardEvent) => {
        if (!allowInEditable && isEditableTarget(event.target)) return;
        if (
          ignoreButtons &&
          event.target instanceof HTMLElement &&
          event.target.closest("button, [role='button'], a, .wf-reader-fn")
        ) {
          return;
        }
        if (this.tocRail?.isModalOpen() || this.tocRail?.contains(this.containerEl.doc.activeElement)) {
          if (this.tocRail.handleKey(event)) return false;
          if (key === "t") {
            event.preventDefault();
            this.tocRail.close(true);
            return false;
          }
          return false;
        }
        if (key === "Escape") {
          if (this.annotationSession?.handleEscape()) {
            event.preventDefault();
            return false;
          }
          if (this.tocRail?.handleKey(event)) return false;
          if (this.searchOverlay?.isOpen()) {
            event.preventDefault();
            this.searchOverlay.close(true);
            return false;
          }
          if (this.footnotePopover?.isOpen()) {
            event.preventDefault();
            this.footnotePopover.close(true);
            return false;
          }
        }
        event.preventDefault();
        run(event);
        return false;
      });
    };

    bindKey(["Mod"], "f", () => this.openSearch(), true);

    bindKey([], "ArrowRight", (evt) => void this.goNext(evt.repeat));
    bindKey([], "PageDown", (evt) => void this.goNext(evt.repeat));
    bindKey([], " ", (evt) => void this.goNext(evt.repeat), false, true);
    bindKey([], "d", (evt) => void this.goNext(evt.repeat));

    bindKey([], "ArrowLeft", (evt) => void this.goPrevious(evt.repeat));
    bindKey([], "PageUp", (evt) => void this.goPrevious(evt.repeat));
    bindKey(["Shift"], " ", (evt) => void this.goPrevious(evt.repeat), false, true);
    bindKey([], "a", (evt) => void this.goPrevious(evt.repeat));

    bindKey(["Alt"], "ArrowLeft", () => void this.goHistoryBack());
    bindKey(["Alt"], "ArrowRight", () => void this.goHistoryForward());

    for (const overlayKey of ["ArrowUp", "ArrowDown", "Enter"] as const) {
      scope.register([], overlayKey, (event: KeyboardEvent) => {
        if (this.tocRail?.handleKey(event)) {
          return false;
        }
        return;
      });
    }

    bindKey([], "t", () => this.toggleToc());
    bindKey([], "Home", () => this.goTo(0, true));
    bindKey([], "End", () => this.goTo(this.totalPages - 1, true));
    bindKey([], "Escape", () => void this.leaveReader(), true);

    this.scope = scope;
  }

  async onOpen(): Promise<void> {
    this.containerEl.classList.add("wf-book-reader-pane");
    this.annotationActionBtn = this.addAction("highlighter", t("action.annotationToolbar"), () => {
      this.annotationSession?.toggleToolbarExpanded();
    });
    this.annotationActionBtn.classList.add("wf-annotation-action");
    this.addAction("search", t("action.searchInBook"), () => this.toggleSearch());
    this.addAction("file-text", t("action.returnToNote"), () => {
      void this.leaveReader();
    });

    const viewport = this.contentEl.createDiv({
      cls: "wf-reader-viewport",
      attr: { tabindex: "-1" },
    });
    const stage = viewport.createDiv({ cls: "wf-reader-stage" });
    const content = stage.createDiv({ cls: "wf-reader-content markdown-rendered is-repaginating" });
    const statusBar = viewport.createDiv({ cls: "wf-reader-status" });

    const navGroup = statusBar.createDiv({ cls: "wf-reader-status-group" });
    this.backBtn = navGroup.createEl("button", {
      cls: "wf-reader-nav-btn wf-reader-back-btn clickable-icon",
      text: "↩",
      attr: { type: "button", "aria-label": t("reader.historyBack"), "data-tooltip-position": "top", hidden: "true" },
    });
    this.prevBtn = navGroup.createEl("button", {
      cls: "wf-reader-nav-btn clickable-icon",
      text: "‹",
      attr: { type: "button", "aria-label": t("reader.prevPage"), "data-tooltip-position": "top" },
    });
    this.statusCounter = navGroup.createSpan({ cls: "wf-reader-counter" });
    this.nextBtn = navGroup.createEl("button", {
      cls: "wf-reader-nav-btn clickable-icon",
      text: "›",
      attr: { type: "button", "aria-label": t("reader.nextPage"), "data-tooltip-position": "top" },
    });

    this.statusMetaEl = statusBar.createSpan({ cls: "wf-reader-meta-label" });

    const rightGroup = statusBar.createDiv({ cls: "wf-reader-status-actions" });
    const tocBtn = rightGroup.createEl("button", {
      cls: "wf-reader-layout-btn wf-reader-toc-btn clickable-icon",
      attr: { type: "button", "aria-label": t("reader.openToc"), "data-tooltip-position": "top" },
    });
    const tocBtnIcon = tocBtn.createSpan({ cls: "wf-reader-layout-icon" });
    setIcon(tocBtnIcon, "list");
    tocBtn.createSpan({ cls: "wf-reader-layout-text", text: t("action.toc") });

    const layoutBtn = rightGroup.createEl("button", {
      cls: "wf-reader-layout-btn clickable-icon",
      attr: { type: "button", "aria-label": t("action.switchToSingle"), "data-tooltip-position": "top" },
    });
    const layoutIcon = layoutBtn.createSpan({ cls: "wf-reader-layout-icon" });
    const layoutText = layoutBtn.createSpan({ cls: "wf-reader-layout-text" });
    this.viewport = viewport;
    this.stage = stage;
    this.content = content;
    this.tocBtn = tocBtn;
    this.layoutToggleBtn = layoutBtn;
    this.layoutToggleIcon = layoutIcon;
    this.layoutToggleText = layoutText;
    this.pageTurn = new PageTurnController();

    this.tocRail = new BookTocRail(
      viewport,
      (entry) => this.goToTocEntry(entry),
      (refocus) => {
        if (refocus) this.viewport?.focus();
      },
      (entry, index) => this.getTocPreview(entry, index)
    );

    this.footnotePopover = new FootnotePopover(
      this.app,
      this,
      viewport,
      (marker) => this.openFootnoteMarker(marker),
      (refocus) => {
        if (refocus) this.viewport?.focus();
      },
      (linkEl, event) => this.handleInternalLinkClick(linkEl, event),
      (marker) => {
        void this.annotationSession?.openEditFootnoteForMarker(marker);
      }
    );

    this.annotationSession = new AnnotationSession({
      plugin: this.plugin,
      hostEl: viewport,
      getContentEl: () => this.content,
      getFile: () => this.file,
      getHint: () => this.globalProgress(),
      resolveFootnoteLabel: (marker) => {
        if (!this.footnotes) return null;
        const num = parseInt(marker.getAttribute("data-fn") ?? marker.textContent ?? "", 10);
        if (!Number.isFinite(num) || num < 1) return null;
        return this.footnotes.labels[num - 1] ?? null;
      },
      onBeforeMutate: () => {
        this.retainLayoutAnchor();
      },
      onAfterMutate: async () => {
        this.clearModifyTimer();
        await this.reloadModifiedFile();
      },
      onRefocus: () => {
        this.viewport?.focus();
      },
      onToolbarStateChange: (active, enabled) => {
        this.syncAnnotationActionState(active, enabled);
      },
    });
    this.syncAnnotationActionState(
      this.annotationSession.isToolbarActive(),
      this.annotationSession.isEnabled()
    );

    this.searchOverlay = new SearchOverlay(
      viewport,
      (query) => this.searchBook(query),
      (hit) => this.goToSearchHit(hit),
      () => {
        this.pendingSearch = null;
        if (this.content) clearSearchHighlights(this.content);
      },
      (refocus) => {
        this.viewport?.classList.remove("wf-search-open");
        this.lastOverlayDismissAt = Date.now();
        if (refocus) this.viewport?.focus();
      },
      () => this.globalProgress()
    );

    this.registerDomEvent(this.backBtn, "click", (evt) => {
      evt.stopPropagation();
      void this.goHistoryBack();
    });
    this.registerDomEvent(this.prevBtn, "click", (evt) => {
      evt.stopPropagation();
      void this.goPrevious();
    });
    this.registerDomEvent(this.nextBtn, "click", (evt) => {
      evt.stopPropagation();
      void this.goNext();
    });
    this.registerDomEvent(tocBtn, "click", (evt) => {
      evt.stopPropagation();
      this.toggleToc();
    });
    this.registerDomEvent(layoutBtn, "click", (evt) => {
      evt.stopPropagation();
      this.togglePageMode();
    });

    this.registerDomEvent(stage, "scroll", () => {
      if (stage.scrollLeft !== 0) stage.scrollLeft = 0;
      if (stage.scrollTop !== 0) stage.scrollTop = 0;
    });
    this.registerDomEvent(viewport, "wheel", (event: WheelEvent) => this.onWheel(event), { passive: true });
    this.registerDomEvent(viewport, "pointerdown", (event: PointerEvent) => {
      if (Platform.isMobile && event.pointerType === "touch") {
        const winWidth = this.containerEl.win.innerWidth;
        if (this.touchOwnsGesture || Math.min(event.clientX, winWidth - event.clientX) >= OS_EDGE_GUARD_PX) {
          event.stopPropagation();
        }
      }
      this.onPointerDown(event);
    });
    this.registerDomEvent(viewport, "pointermove", (event: PointerEvent) => {
      if (Platform.isMobile && event.pointerType === "touch" && this.touchOwnsGesture) {
        event.stopPropagation();
      }
      this.onPointerMove(event);
    });
    this.registerDomEvent(viewport, "pointerup", (event: PointerEvent) => {
      if (Platform.isMobile && event.pointerType === "touch" && this.touchOwnsGesture) {
        event.stopPropagation();
      }
      const wasCurl = Boolean(this.pointerCurlDrag?.active);
      this.onPointerUp(event);
      if (!wasCurl && !this.annotationSession?.contains(event.target)) {
        this.annotationSession?.scheduleSelectionEvaluation(true);
      }
    });
    this.registerDomEvent(viewport, "pointercancel", (event: PointerEvent) => {
      if (Platform.isMobile && event.pointerType === "touch" && this.touchOwnsGesture) {
        event.stopPropagation();
      }
      this.cancelPointerCurl();
    });
    this.registerDomEvent(viewport, "contextmenu", (event: MouseEvent) => {
      if (this.annotationSession?.handleContextMenu(event)) return;
    });
    this.registerDomEvent(viewport, "click", (event: MouseEvent) => this.onClick(event));
    this.registerDomEvent(viewport, "keydown", (event: KeyboardEvent) => {
      if ((event.key === "Enter" || event.key === " ") && event.target instanceof HTMLElement) {
        const fnMarker = event.target.closest<HTMLElement>(".wf-reader-fn");
        if (fnMarker) {
          event.preventDefault();
          event.stopPropagation();
          this.openFootnoteMarker(fnMarker);
        }
      }
    });
    this.registerDomEvent(viewport, "keyup", (event: KeyboardEvent) => {
      if (event.shiftKey || event.key.startsWith("Arrow")) {
        this.annotationSession?.scheduleSelectionEvaluation(false);
      }
    });

    this.registerDomEvent(viewport, "touchstart", (event: TouchEvent) => this.onTouchStart(event), {
      capture: true,
      passive: true,
    });
    this.registerDomEvent(viewport, "touchmove", (event: TouchEvent) => this.onTouchMove(event), {
      capture: true,
      passive: false,
    });
    this.registerDomEvent(viewport, "touchend", (event: TouchEvent) => this.onTouchEnd(event), {
      capture: true,
      passive: true,
    });
    this.registerDomEvent(viewport, "touchcancel", () => this.cancelTouches(), {
      capture: true,
      passive: true,
    });

    // Bubble-phase isolation on mobile: stop mid-screen touches from bubbling to Obsidian's drawer swipe listener
    this.registerDomEvent(
      viewport,
      "touchstart",
      (event: TouchEvent) => {
        if (!Platform.isMobile || event.touches.length === 0) {
          this.touchOwnsGesture = false;
          return;
        }
        const touch = event.touches[0];
        const winWidth = this.containerEl.win.innerWidth;
        if (Math.min(touch.clientX, winWidth - touch.clientX) >= OS_EDGE_GUARD_PX) {
          this.touchOwnsGesture = true;
          event.stopPropagation();
        } else {
          this.touchOwnsGesture = false;
        }
      },
      { capture: false, passive: true }
    );
    this.registerDomEvent(
      viewport,
      "touchmove",
      (event: TouchEvent) => {
        if (this.touchOwnsGesture) event.stopPropagation();
      },
      { capture: false, passive: true }
    );
    this.registerDomEvent(
      viewport,
      "touchend",
      (event: TouchEvent) => {
        if (this.touchOwnsGesture) {
          event.stopPropagation();
          if (event.touches.length === 0) this.touchOwnsGesture = false;
        }
      },
      { capture: false, passive: true }
    );
    this.registerDomEvent(
      viewport,
      "touchcancel",
      (event: TouchEvent) => {
        if (this.touchOwnsGesture) {
          event.stopPropagation();
          if (event.touches.length === 0) this.touchOwnsGesture = false;
        }
      },
      { capture: false, passive: true }
    );

    this.registerEvent(
      this.app.workspace.on("css-change", () => {
        this.retainLayoutAnchor();
        this.lastLayoutKey = "";
        this.requestMeasure();
      })
    );
    this.registerEvent(
      this.app.vault.on("modify", (abstractFile) => {
        if (abstractFile === this.file) this.scheduleLiveReload();
      })
    );
    this.registerEvent(
      this.app.vault.on("rename", (abstractFile, oldPath) => {
        if (abstractFile instanceof TFile && abstractFile === this.file) {
          if (oldPath) this.plugin.renameReadingPosition(oldPath, abstractFile.path);
          const titleEl = this.content?.querySelector<HTMLElement>(".wf-reader-doc-title");
          if (titleEl) titleEl.setText(abstractFile.basename);
          (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
          this.updateStatus();
          this.app.workspace.requestSaveLayout();
        }
      })
    );
    this.registerEvent(
      this.app.vault.on("delete", (abstractFile) => {
        if (abstractFile === this.file) {
          this.file = null;
          this.leaf.detach();
        }
      })
    );

    this.bindObservers(this.containerEl.win);
    this.register(
      this.containerEl.onWindowMigrated((win) => {
        this.bindObservers(win);
        this.retainLayoutAnchor();
        this.lastLayoutKey = "";
        this.requestMeasure();
      })
    );
  }

  private boundDoc: Document | null = null;
  private readonly onDocSelectionChange = (): void => {
    const win = this.boundDoc?.defaultView ?? this.containerEl.win;
    const sel = win.getSelection();
    if (!sel || sel.isCollapsed) {
      this.annotationSession?.hideTransient();
    } else if (!this.annotationSession?.isPenMode()) {
      this.annotationSession?.scheduleSelectionEvaluation(false);
    } else if (Platform.isMobile) {
      this.annotationSession?.scheduleMobilePenEvaluation();
    }
  };

  private bindObservers(win: Window): void {
    this.viewportObserver?.disconnect();
    this.blockObserver?.disconnect();
    if (this.boundDoc) {
      this.boundDoc.removeEventListener("selectionchange", this.onDocSelectionChange);
      this.boundDoc = null;
    }
    this.boundDoc = win.document;
    this.boundDoc.addEventListener("selectionchange", this.onDocSelectionChange);
    const Observer = (win as unknown as { ResizeObserver?: ResizeObserverCtor }).ResizeObserver;
    if (!Observer || !this.viewport) return;
    this.viewportObserver = new Observer(() => {
      this.retainLayoutAnchor();
      this.requestMeasure();
    });
    this.viewportObserver.observe(this.viewport);
    this.blockObserver = new Observer((entries) => this.onBlocksResized(entries));
    this.trackBlocks();
  }

  async onClose(): Promise<void> {
    this.persistCurrentReadingPosition(true);
    this.clearRelayoutTimer();
    this.clearModifyTimer();
    this.clearTurningTimer();
    this.activeTurnAnim?.cancel();
    this.pointerCurlDrag = null;
    this.viewport?.classList.remove("wf-curl-dragging", "wf-search-open");
    this.pageTurn?.destroy();
    this.pageTurn = null;
    this.wheelGuard.reset();
    this.pendingChapterSnapshot = null;
    this.discardPrefetch();
    this.clearChapterCache();
    this.tocRail?.destroy();
    this.tocRail = null;
    this.annotationSession?.destroy();
    this.annotationSession = null;
    if (this.boundDoc) {
      this.boundDoc.removeEventListener("selectionchange", this.onDocSelectionChange);
      this.boundDoc = null;
    }
    this.footnotePopover?.close(false);
    this.searchOverlay?.close(false);
    this.viewportObserver?.disconnect();
    this.viewportObserver = null;
    this.blockObserver?.disconnect();
    this.blockObserver = null;
    this.blockSizes.clear();
    this.unmountRender();
  }

  /** Opens (or reloads) a note in the reader, restoring saved reading progress when omitted. */
  async openFile(
    file: TFile,
    opts: {
      chapterIndex?: number;
      pageRatio?: number | null;
      anchor?: TextAnchor | null;
      targetHeading?: string | null;
    } = {}
  ): Promise<void> {
    const fileChanged = this.file?.path !== file.path;
    if (fileChanged) {
      if (this.file) this.persistCurrentReadingPosition(true);
      this.wheelGuard.reset();
      this.discardPrefetch();
      this.clearChapterCache();
      this.searchOverlay?.resetPosition();
      this.searchOverlay?.close(false);
    }
    this.tocRail?.close(false);
    this.footnotePopover?.close(false);

    this.file = file;
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
    const raw = await this.app.vault.cachedRead(file);
    const { body, lineOffset } = extractFrontmatter(raw);
    this.bodyLineOffset = lineOffset;
    this.bodyLines = body.split("\n");
    this.tocPreviewCache.clear();
    this.footnotes = prepareFootnotes(body);

    const targets = adaptiveChapterTargets(this.plugin.getLayoutRate(), Platform.isMobile);
    this.split = splitChapters(this.footnotes.body, targets);

    const saved =
      opts.chapterIndex === undefined &&
      opts.pageRatio === undefined &&
      opts.anchor === undefined &&
      !opts.targetHeading
        ? this.plugin.getReadingPosition(file.path)
        : null;

    let targetChapter = Math.max(
      0,
      Math.min(opts.chapterIndex ?? saved?.chapterIndex ?? 0, this.split.chapters.length - 1)
    );
    this.pendingHeading = null;
    this.pendingSearch = null;
    this.pendingAnchor = null;
    this.pendingPageRatio = null;
    this.readingAnchor = null;

    const anchorToRestore = opts.anchor ?? saved?.anchor ?? null;
    const ratioToRestore =
      opts.pageRatio !== undefined ? opts.pageRatio : saved ? saved.ratio : null;

    if (opts.targetHeading) {
      const want = normalizeHeading(opts.targetHeading);
      const entry = this.split.toc.find((item) => normalizeHeading(item.text) === want);
      if (entry) {
        targetChapter = entry.chapter;
        this.pendingHeading = { index: entry.headingInChapter, text: entry.text };
      }
    } else if (anchorToRestore) {
      const fallback = typeof ratioToRestore === "number" ? ratioToRestore : 0;
      targetChapter = findAnchorChapter(
        this.split.chapters,
        this.split.charsBefore,
        this.split.chars,
        this.split.totalChars,
        anchorToRestore,
        fallback
      );
      this.pendingAnchor = anchorToRestore;
      this.pendingPageRatio = ratioToRestore;
    } else if (typeof ratioToRestore === "number") {
      this.pendingPageRatio = ratioToRestore;
    }

    await this.renderChapter(targetChapter, { stashCurrent: false });
  }

  /** Re-reads settings that affect typography or animation and re-measures preserving spot. */
  refresh(): void {
    this.retainLayoutAnchor();
    this.applyVisualSettings();
    this.annotationSession?.syncFromSettings();
    this.lastLayoutKey = "";
    this.measure(true);
  }

  /** Toggles the collapsible annotation brush toolbar in this book reader pane. */
  toggleAnnotationToolbar(): void {
    this.annotationSession?.toggleToolbarExpanded();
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
    if (!this.canSpread) return;
    const currentlySpread = Boolean(this.stage?.classList.contains("wf-two"));
    this.plugin.settings.bookPageMode = currentlySpread ? "single" : "double";
    void this.plugin.saveSettings();
    this.refresh();
  }

  /** Toggles the left-edge / modal Table of Contents drawer. */
  toggleToc(): void {
    if (!this.tocRail || !this.split) return;
    this.footnotePopover?.close(false);
    this.searchOverlay?.close(false);
    this.tocRail.toggleModal();
  }

  private getTocPreview(entry: TocEntry, index: number): TocPreviewData {
    const cached = this.tocPreviewCache.get(index);
    if (cached) return cached;

    const title = entry.text.trim() || t("reader.tocUntitled");
    const extracted = extractSectionExcerpt(
      (n) => (n >= 0 && n < this.bodyLines.length ? this.bodyLines[n] : undefined),
      this.bodyLines.length,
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

  /** Toggles the inline top-right search bar. */
  toggleSearch(): void {
    if (this.searchOverlay?.isOpen()) {
      this.searchOverlay.close(true);
      return;
    }
    this.openSearch();
  }

  /** Opens the inline in-reader search bar. */
  openSearch(): void {
    if (!this.searchOverlay || !this.split) return;
    this.tocRail?.close(false);
    this.footnotePopover?.close(false);
    this.viewport?.classList.add("wf-search-open");
    this.searchOverlay.open();
  }

  private applyVisualSettings(): void {
    if (!this.viewport) return;
    const style = this.plugin.settings.bookPageStyle;
    this.viewport.classList.toggle("wf-no-anim", !this.plugin.settings.bookAnimate);
    this.viewport.classList.toggle("wf-style-curl", style === "curl");
    this.viewport.classList.toggle("wf-style-cover", style === "cover");
    this.viewport.setCssProps({
      "--wf-book-font-scale": String(this.plugin.settings.bookFontScale),
    });
  }

  private async renderChapter(
    index: number,
    options: { landAtEnd?: boolean; stashCurrent?: boolean; direction?: -1 | 0 | 1 } = {}
  ): Promise<void> {
    if (!this.split || !this.content || index < 0 || index >= this.split.chapters.length) return;
    const { landAtEnd = false, stashCurrent = true, direction = 0 } = options;

    this.clearRelayoutTimer();
    this.clearTurningTimer();
    this.activeTurnAnim?.cancel();
    this.pageTurn?.cancel();
    this.content.classList.remove("is-turning");
    this.pendingTurnDirection = direction;
    this.pendingChapterSnapshot = null;
    const pageStyle = this.plugin.settings.bookPageStyle;
    if (
      direction !== 0 &&
      (pageStyle === "curl" || pageStyle === "cover") &&
      this.shouldAnimateTurn(false) &&
      this.content.children.length > 0 &&
      this.stageWidth > 0
    ) {
      this.pendingChapterSnapshot = this.content.cloneNode(true) as HTMLElement;
      this.pendingChapterOldPage = this.page;
      this.pendingChapterOldSpread = this.isSpread;
      this.pendingChapterOldStageWidth = this.stageWidth;
    }
    this.footnotePopover?.close(false);
    this.tocRail?.close(false);
    this.annotationSession?.hideTransient();
    this.annotationSession?.notePopover.close();
    clearSearchHighlights(this.content);

    if (stashCurrent && this.chapterIndex !== index && this.renderComponent) {
      this.stashChapter(this.chapterIndex);
    } else {
      this.unmountRender();
    }

    this.chapterIndex = index;
    this.content.empty();
    this.measured = false;
    this.page = 0;
    this.pendingEndPage = landAtEnd;
    this.anchorIndex = null;
    this.headingPages = [];
    this.lastLayoutKey = "";
    this.blockSizes.clear();

    const cached = this.takeCachedChapter(index);
    if (cached) {
      while (cached.el.firstChild) this.content.appendChild(cached.el.firstChild);
      this.renderComponent = cached.component;
    } else {
      const prefetched = this.takePrefetchedChapter(index);
      if (prefetched) {
        while (prefetched.el.firstChild) this.content.appendChild(prefetched.el.firstChild);
        this.renderComponent = prefetched.component;
      } else {
        const chapterMarkdown = this.split.chapters[index];
        if (index === 0 && this.file && !hasMatchingLeadingH1(chapterMarkdown, this.file.basename)) {
          this.content.createEl("h1", {
            cls: "wf-reader-doc-title inline-title",
            text: this.file.basename,
          });
        }

        const component = new Component();
        this.addChild(component);
        this.renderComponent = component;
        await MarkdownRenderer.render(
          this.app,
          chapterMarkdown,
          this.content,
          this.file?.path ?? "",
          component
        );
        if (this.renderComponent !== component) return;
        component.load();
      }
    }

    this.content.querySelectorAll("img").forEach((img) => {
      if (!img.complete) {
        img.addEventListener("load", this.onMediaReady, { once: true });
        img.addEventListener("error", this.onMediaReady, { once: true });
      }
    });
    this.applyVisualSettings();
    this.trackBlocks();
    this.measure(true);
  }

  private onMediaReady = (): void => {
    this.retainLayoutAnchor();
    this.lastLayoutKey = "";
    this.requestMeasure();
  };

  private unmountRender(): void {
    if (this.renderComponent) {
      this.removeChild(this.renderComponent);
      this.renderComponent = null;
    }
  }

  private createDetachedContainer(): HTMLDivElement {
    const host = this.viewport ?? this.contentEl;
    const container = host.createDiv({ cls: "wf-companion-offscreen" });
    container.remove();
    return container;
  }

  private stashChapter(index: number): void {
    if (!this.renderComponent || !this.content || !this.file) return;
    this.dropCachedChapter(index);
    const el = this.createDetachedContainer();
    while (this.content.firstChild) el.appendChild(this.content.firstChild);
    this.chapterCache.set(index, {
      el,
      component: this.renderComponent,
      filePath: this.file.path,
    });
    this.renderComponent = null;
    Array.from(this.chapterCache.keys())
      .sort((a, b) => Math.abs(a - index) - Math.abs(b - index))
      .slice(2)
      .forEach((stale) => this.dropCachedChapter(stale));
  }

  private takeCachedChapter(index: number): CachedChapter | null {
    const hit = this.chapterCache.get(index);
    if (!hit || !this.file || hit.filePath !== this.file.path) return null;
    this.chapterCache.delete(index);
    return hit;
  }

  private dropCachedChapter(index: number): void {
    const rec = this.chapterCache.get(index);
    if (!rec) return;
    this.chapterCache.delete(index);
    this.removeChild(rec.component);
  }

  private clearChapterCache(): void {
    for (const index of Array.from(this.chapterCache.keys())) {
      this.dropCachedChapter(index);
    }
  }

  private schedulePrefetch(): void {
    if (!this.split || this.split.chapters.length < 2 || !this.file) return;
    const want = this.chapterIndex + 1;
    if (want >= this.split.chapters.length) return;
    if (this.chapterCache.has(want)) return;
    if (this.prefetch && this.prefetch.index === want && this.prefetch.filePath === this.file.path) return;
    if (this.totalPages > 3 && this.page < (this.totalPages - 1) * 0.4) return;
    if (this.prefetchWant === want && (this.prefetchTimer !== null || this.prefetchIdleId !== null)) return;

    this.cancelPrefetchTimer();
    this.prefetchWant = want;
    const win = this.containerEl.win as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    const start = () => {
      this.prefetchTimer = null;
      this.prefetchIdleId = null;
      this.prefetchWant = -1;
      void this.prefetchChapter(want);
    };
    if (typeof win.requestIdleCallback === "function") {
      this.prefetchIdleId = win.requestIdleCallback(start, { timeout: 2000 });
    } else {
      this.prefetchTimer = this.containerEl.win.setTimeout(start, 280);
    }
  }

  private cancelPrefetchTimer(): void {
    const win = this.containerEl.win as Window & { cancelIdleCallback?: (id: number) => void };
    if (this.prefetchTimer !== null) {
      win.clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }
    if (this.prefetchIdleId !== null && typeof win.cancelIdleCallback === "function") {
      win.cancelIdleCallback(this.prefetchIdleId);
      this.prefetchIdleId = null;
    }
    this.prefetchWant = -1;
  }

  private async prefetchChapter(index: number): Promise<void> {
    if (!this.file || !this.split || index !== this.chapterIndex + 1) return;
    this.discardPrefetch();
    const el = this.createDetachedContainer();
    const chapterMarkdown = this.split.chapters[index] ?? "";
    const component = new Component();
    this.addChild(component);
    const entry: PrefetchedChapter = {
      index,
      el,
      component,
      filePath: this.file.path,
      ready: false,
      discarded: false,
    };
    this.prefetch = entry;

    try {
      await MarkdownRenderer.render(this.app, chapterMarkdown, el, this.file.path, component);
    } catch {
      // Non-fatal: normal renderChapter() path handles retries cleanly.
    }
    if (this.prefetch !== entry) {
      if (!entry.discarded) this.removeChild(component);
      return;
    }
    component.load();
    entry.ready = true;
  }

  private takePrefetchedChapter(index: number): PrefetchedChapter | null {
    const entry = this.prefetch;
    if (!entry || !entry.ready || !this.file || entry.index !== index || entry.filePath !== this.file.path) {
      return null;
    }
    this.prefetch = null;
    return entry;
  }

  private discardPrefetch(): void {
    this.cancelPrefetchTimer();
    if (this.prefetch) {
      this.prefetch.discarded = true;
      this.removeChild(this.prefetch.component);
      this.prefetch = null;
    }
  }

  /** Watches the current chapter's blocks so late-drawing content re-measures. */
  private trackBlocks(): void {
    const observer = this.blockObserver;
    if (!observer || !this.content) return;
    for (const element of Array.from(this.blockSizes.keys())) {
      observer.unobserve(element);
    }
    this.blockSizes.clear();
    for (const child of Array.from(this.content.children)) {
      observer.observe(child);
      this.blockSizes.set(child, (child as HTMLElement).getBoundingClientRect().height);
    }
  }

  private onBlocksResized(entries: ResizeObserverEntry[]): void {
    let moved = false;
    for (const entry of entries) {
      const previous = this.blockSizes.get(entry.target);
      const size = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      this.blockSizes.set(entry.target, size);
      if (previous !== undefined && Math.abs(size - previous) > RESIZE_TOLERANCE_PX) moved = true;
    }
    if (moved) {
      this.retainLayoutAnchor();
      this.lastLayoutKey = "";
      this.requestMeasure();
    }
  }

  private requestMeasure(): void {
    if (this.relayoutTimer !== null) return;
    this.relayoutTimer = this.containerEl.win.setTimeout(() => {
      this.relayoutTimer = null;
      this.measure();
    }, RELAYOUT_DEBOUNCE_MS);
  }

  private clearRelayoutTimer(): void {
    if (this.relayoutTimer !== null) {
      this.containerEl.win.clearTimeout(this.relayoutTimer);
      this.relayoutTimer = null;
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
    if (!this.file) return;
    this.retainLayoutAnchor();
    const anchor = this.pendingAnchor ?? this.readingAnchor ?? this.captureAnchor();
    const ratio = this.totalPages > 1 ? this.page / (this.totalPages - 1) : 0;
    await this.openFile(this.file, {
      chapterIndex: this.chapterIndex,
      pageRatio: ratio,
      anchor,
    });
  }

  private textIndex(): DomTextIndex | null {
    if (!this.content) return null;
    if (!this.anchorIndex) this.anchorIndex = buildDomTextIndex(this.content);
    return this.anchorIndex;
  }

  private pageOfRect(rect: DOMRect): number {
    if (!this.content || this.pageStride <= 0) return this.page;
    const offset = rect.left - this.content.getBoundingClientRect().left;
    const page = Math.floor(offset / this.pageStride + 0.001);
    return Number.isFinite(page) ? Math.max(0, Math.min(this.totalPages - 1, page)) : 0;
  }

  private globalProgress(withinChapter?: number): number {
    if (!this.split || this.split.totalChars <= 0) {
      return this.totalPages > 1 ? this.page / (this.totalPages - 1) : 0;
    }
    const within =
      withinChapter ?? (this.totalPages > 1 ? this.page / (this.totalPages - 1) : 0);
    const before = this.split.charsBefore[this.chapterIndex] ?? 0;
    const chars = this.split.chars[this.chapterIndex] ?? 0;
    return (before + within * chars) / this.split.totalChars;
  }

  private captureAnchor(): TextAnchor | null {
    if (!this.measured || !this.pageStride) return null;
    const index = this.textIndex();
    if (!index || !index.text) return null;

    let lo = 0;
    let hi = index.text.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const range = index.rangeAt(mid) ?? index.rangeAt(mid + 1);
      const page = range ? this.pageOfRect(firstClientRect(range)) : this.page;
      if (page < this.page) lo = mid + 1;
      else hi = mid;
    }
    while (lo < index.text.length && (!index.rangeAt(lo) || index.text[lo] === " ")) lo++;

    const range = index.rangeAt(lo);
    if (!range || this.pageOfRect(firstClientRect(range)) !== this.page) return null;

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
    if (!index || !this.split) return null;
    const withinHint = chapterAtGlobalRatio(
      this.split.charsBefore,
      this.split.chars,
      this.split.totalChars,
      anchor.hint
    ).within;
    const match = anchorMatch(index.text, anchor, withinHint);
    const range = match ? index.rangeAt(match.start) : null;
    return range ? this.pageOfRect(firstClientRect(range)) : null;
  }

  private retainLayoutAnchor(): void {
    if (!this.pendingAnchor && !this.pendingHeading && !this.pendingSearch && this.measured) {
      this.pendingAnchor = this.readingAnchor ?? this.captureAnchor();
      if (this.pendingAnchor) {
        this.pendingPageRatio = this.totalPages > 1 ? this.page / (this.totalPages - 1) : 0;
      }
    }
  }

  private persistCurrentReadingPosition(flushNow = false): void {
    if (!this.file || !this.measured) return;
    if (
      this.pendingAnchor ||
      this.pendingHeading ||
      this.pendingSearch ||
      this.pendingEndPage ||
      this.pendingPageRatio !== null
    ) {
      return;
    }
    const anchor = this.readingAnchor ?? this.captureAnchor();
    const ratio = this.totalPages > 1 ? this.page / (this.totalPages - 1) : 0;
    this.plugin.saveReadingPosition(
      this.file.path,
      {
        chapterIndex: this.chapterIndex,
        ratio,
        anchor: anchor ?? undefined,
        updatedAt: Date.now(),
      },
      flushNow
    );
  }

  /** Measures geometry, paginates via column width, and restores the reading position. */
  private measure(force = false): void {
    if (!this.file || !this.viewport || !this.stage || !this.content || !this.split) return;
    if (this.content.children.length === 0) return;

    const viewportWidth = this.viewport.clientWidth;
    const viewportHeight = this.stage.clientHeight;
    if (viewportWidth === 0 || viewportHeight === 0) return;

    const mode = this.plugin.settings.bookPageMode;
    const fontScale = this.plugin.settings.bookFontScale;
    const layoutKey = `${viewportWidth}x${viewportHeight}:${mode}:${fontScale}:${this.chapterIndex}`;
    if (!force && layoutKey === this.lastLayoutKey) return;
    this.lastLayoutKey = layoutKey;

    const gap = parseFloat(this.containerEl.win.getComputedStyle(this.content).columnGap) || 0;
    const outer =
      viewportWidth >= 760
        ? Math.min(48, Math.max(40, viewportWidth / 16))
        : Math.min(32, viewportWidth / 6);
    const available = Math.max(1, viewportWidth - outer * 2);

    let columns = 1;
    if (mode === "double") columns = 2;
    else if (mode === "auto" && Platform.isDesktop && viewportWidth >= 860) columns = 2;

    const canSpread = (available - gap) / 2 >= 260;
    this.canSpread = canSpread;
    if (this.layoutToggleBtn) {
      this.layoutToggleBtn.hidden = !canSpread;
    }

    let pageWidth = (available - gap * (columns - 1)) / columns;
    if (columns === 2 && pageWidth < 260) {
      columns = 1;
      pageWidth = available;
    }

    const scaleFactor = Math.min(1.25, Math.max(1, fontScale * 0.95));
    const singlePad = columns === 1 && viewportWidth >= 720 ? 28 : 0;
    const maxSingleColumn = Math.round(660 * scaleFactor);
    const maxDoubleColumn = Math.round(540 * scaleFactor);
    if (columns === 1) {
      pageWidth = Math.min(pageWidth, Math.max(240, available - singlePad * 2), maxSingleColumn);
    } else if (pageWidth > maxDoubleColumn) {
      pageWidth = maxDoubleColumn;
    }

    const contentWidth = columns === 1 ? pageWidth : columns * pageWidth + gap * (columns - 1);
    const stageWidth = columns === 1 ? pageWidth + singlePad * 2 : contentWidth;
    const pageHeight = Math.max(200, viewportHeight - 80);

    this.stage.classList.toggle("wf-two", columns === 2);
    this.stage.classList.toggle("wf-single", columns === 1 && singlePad > 0);
    this.containerEl.classList.toggle("wf-reader-is-single", columns === 1);
    this.viewport.setCssProps({
      "--wf-stage-width": `${stageWidth}px`,
      "--wf-content-width": `${contentWidth}px`,
      "--wf-single-pad": `${singlePad}px`,
    });
    this.content.setCssProps({
      "--wf-page-width": `${pageWidth}px`,
      "--wf-page-height": `${pageHeight}px`,
    });
    this.pageWidth = pageWidth;
    this.pageHeight = pageHeight;
    this.stageWidth = stageWidth;
    this.stageHeight = viewportHeight;
    this.singlePad = singlePad;
    this.isSpread = columns === 2;
    this.pageStride = contentWidth + gap;

    const tLayout = performance.now();
    const scrollWidth = this.content.scrollWidth;
    this.plugin.noteLayoutRate(performance.now() - tLayout, this.split.chars[this.chapterIndex] ?? 0);

    this.totalPages = Math.max(1, Math.round((scrollWidth + gap) / this.pageStride));
    this.measured = true;
    this.anchorIndex = null;
    this.indexHeadingPages();
    if (this.split) {
      this.tocRail?.setEntries(this.split.toc, this.currentTocIndex());
    }

    const mediaPending = Array.from(this.content.querySelectorAll("img")).some((img) => !img.complete);

    if (this.pendingHeading) {
      const targetEl = this.resolveHeadingEl(this.pendingHeading.index, this.pendingHeading.text);
      if (targetEl) this.page = this.pageOfRect(targetEl.getBoundingClientRect());
      if (!mediaPending) this.pendingHeading = null;
    } else if (this.pendingSearch) {
      const range = findRangeInContent(this.content, this.pendingSearch.query, this.pendingSearch.ordinal);
      if (range) {
        this.page = this.pageOfRect(firstClientRect(range));
        if (!this.pendingSearch.highlighted) {
          highlightSearchRange(this.content, range);
          this.pendingSearch.highlighted = true;
        }
      } else {
        this.page = Math.round(this.pendingSearch.fraction * (this.totalPages - 1));
      }
      if (!mediaPending) this.pendingSearch = null;
    } else if (this.pendingAnchor) {
      const resolvedPage = this.anchorPage(this.pendingAnchor);
      if (resolvedPage !== null) {
        this.page = resolvedPage;
      } else if (this.pendingPageRatio !== null) {
        this.page = Math.round(this.pendingPageRatio * (this.totalPages - 1));
      }
      if (!mediaPending) {
        this.readingAnchor = resolvedPage !== null ? this.pendingAnchor : null;
        this.pendingAnchor = null;
        this.pendingPageRatio = null;
      }
    } else if (this.pendingEndPage) {
      this.page = this.totalPages - 1;
      if (!mediaPending) this.pendingEndPage = false;
    } else if (this.pendingPageRatio !== null) {
      this.page = Math.round(this.pendingPageRatio * (this.totalPages - 1));
      if (!mediaPending) this.pendingPageRatio = null;
    }

    if (this.page > this.totalPages - 1) this.page = this.totalPages - 1;
    if (this.page < 0) this.page = 0;

    this.applyTransform(true);
    if (this.pendingTurnDirection !== 0) {
      const crossDir = this.pendingTurnDirection;
      this.pendingTurnDirection = 0;
      this.animateChapterEntrance(crossDir);
    }
    this.updateStatus();
    this.footnotePopover?.reposition();

    if (
      !mediaPending &&
      !this.pendingAnchor &&
      !this.pendingHeading &&
      !this.pendingSearch &&
      !this.pendingEndPage &&
      !this.pendingPageRatio
    ) {
      this.persistCurrentReadingPosition();
      this.schedulePrefetch();
    }
  }

  private headingEls(): HTMLElement[] {
    if (!this.content) return [];
    return Array.from(
      this.content.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")
    ).filter(
      (el) =>
        !el.classList.contains("wf-reader-doc-title") &&
        !el.closest(".markdown-embed, blockquote, .callout")
    );
  }

  private resolveHeadingEl(index: number, text: string): HTMLElement | null {
    const els = this.headingEls();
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

  private indexHeadingPages(): void {
    this.headingPages = [];
    if (!this.split || !this.content || this.pageStride <= 0) return;
    const mine: number[] = [];
    for (let i = 0; i < this.split.toc.length; i++) {
      if (this.split.toc[i].chapter === this.chapterIndex) mine.push(i);
    }
    if (mine.length === 0) return;

    const els = this.headingEls();
    if (els.length === 0) return;

    const exact = els.length === mine.length;
    const indexed: HeadingPageEntry[] = [];
    mine.forEach((tocIndex, k) => {
      const entry = this.split!.toc[tocIndex];
      const el = exact ? els[k] : this.resolveHeadingEl(entry.headingInChapter, entry.text);
      if (el) {
        indexed.push({ page: this.pageOfRect(el.getBoundingClientRect()), tocIndex });
      }
    });
    indexed.sort((a, b) => a.page - b.page);
    this.headingPages = indexed;
  }

  private currentTocIndex(): number {
    if (!this.split || this.split.toc.length === 0) return -1;
    let active = -1;
    for (const item of this.headingPages) {
      if (item.page < this.page) {
        active = item.tocIndex;
      } else if (item.page === this.page) {
        return item.tocIndex;
      } else {
        break;
      }
    }
    if (active >= 0) return active;

    for (let i = this.split.toc.length - 1; i >= 0; i--) {
      if (this.split.toc[i].chapter < this.chapterIndex) return i;
    }
    return -1;
  }

  private shouldAnimateTurn(instant: boolean): boolean {
    if (instant || !this.plugin.settings.bookAnimate) return false;
    if (document.body.classList.contains("e-ink")) return false;
    const win = this.containerEl.win;
    return !win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  }

  private clearTurningTimer(): void {
    if (this.turningTimer !== null) {
      this.containerEl.win.clearTimeout(this.turningTimer);
      this.turningTimer = null;
    }
  }

  private beginTurning(durationMs = 210): void {
    this.clearTurningTimer();
    this.content?.classList.add("is-turning");
    this.turningTimer = this.containerEl.win.setTimeout(() => {
      this.turningTimer = null;
      this.content?.classList.remove("is-turning");
    }, durationMs);
  }

  private animateChapterEntrance(direction: -1 | 1): void {
    const oldSnapshot = this.pendingChapterSnapshot;
    this.pendingChapterSnapshot = null;
    if (!this.content || !this.stage || this.pageStride <= 0) return;
    if (!this.shouldAnimateTurn(false)) return;

    const style = this.plugin.settings.bookPageStyle;
    if (
      (style === "curl" || style === "cover") &&
      this.pageTurn &&
      oldSnapshot &&
      this.pendingChapterOldSpread === this.isSpread &&
      this.pendingChapterOldStageWidth === this.stageWidth
    ) {
      this.pageTurn.play({
        turnStyle: style,
        stage: this.stage,
        sourceContent: this.content,
        oldSnapshot,
        oldPage: this.pendingChapterOldPage,
        newPage: this.page,
        direction,
        isSpread: this.isSpread,
        stageWidth: this.stageWidth,
        stageHeight: this.stageHeight,
        pageWidth: this.pageWidth,
        pageHeight: this.pageHeight,
        pageStride: this.pageStride,
        singlePad: this.singlePad,
      });
    }
  }

  private applyTransform(
    instant = false,
    direction = 0,
    previousPage = this.page,
    preserveInteractiveTurn = false,
    skipOverlay = false
  ): void {
    if (!this.content || this.pageStride <= 0) return;
    this.activeTurnAnim?.cancel();
    this.activeTurnAnim = null;
    if (!preserveInteractiveTurn) {
      this.pageTurn?.cancel();
    }

    const targetX = -this.page * this.pageStride;
    const animated = !preserveInteractiveTurn && this.shouldAnimateTurn(instant);
    const style = this.plugin.settings.bookPageStyle;
    const usePageTurn =
      !skipOverlay &&
      (style === "curl" || style === "cover") &&
      animated &&
      direction !== 0 &&
      previousPage !== this.page &&
      Boolean(this.stage) &&
      Boolean(this.pageTurn) &&
      this.stageWidth > 0;

    if (instant || usePageTurn || preserveInteractiveTurn) {
      this.clearTurningTimer();
      this.content.classList.remove("is-turning");
      this.content.classList.add("is-repaginating");
    } else if (animated) {
      this.beginTurning(340);
    }

    this.content.setCssProps({
      "--wf-page-offset": `${targetX}px`,
    });

    if (instant || usePageTurn || preserveInteractiveTurn) {
      void this.content.offsetWidth;
      this.content.classList.remove("is-repaginating");
    }

    if (usePageTurn && this.stage && this.pageTurn) {
      this.pageTurn.play({
        turnStyle: style,
        stage: this.stage,
        sourceContent: this.content,
        oldPage: previousPage,
        newPage: this.page,
        direction: direction > 0 ? 1 : -1,
        isSpread: this.isSpread,
        stageWidth: this.stageWidth,
        stageHeight: this.stageHeight,
        pageWidth: this.pageWidth,
        pageHeight: this.pageHeight,
        pageStride: this.pageStride,
        singlePad: this.singlePad,
      });
    }
  }

  private resolveCurrentSectionTitle(): string {
    const tocIdx = this.currentTocIndex();
    if (tocIdx >= 0 && this.split) {
      return this.split.toc[tocIdx].text;
    }
    return this.file?.basename ?? t("reader.tocTitle");
  }

  private updateStatus(): void {
    if (!this.statusCounter || !this.statusMetaEl || !this.split) return;
    const atStart = this.chapterIndex === 0 && this.page === 0;
    const atEnd =
      this.chapterIndex >= this.split.chapters.length - 1 && this.page >= this.totalPages - 1;

    if (this.prevBtn) this.prevBtn.disabled = atStart;
    if (this.nextBtn) this.nextBtn.disabled = atEnd;
    if (this.backBtn) {
      if (this.historyBack.length > 0) this.backBtn.removeAttribute("hidden");
      else this.backBtn.setAttribute("hidden", "true");
    }

    const isSpread = Boolean(this.stage?.classList.contains("wf-two"));
    if (this.layoutToggleBtn && this.layoutToggleIcon && this.layoutToggleText) {
      setIcon(this.layoutToggleIcon, isSpread ? "book-open" : "file");
      this.layoutToggleText.setText(isSpread ? t("reader.doubleShort") : t("reader.singleShort"));
      this.layoutToggleBtn.setAttribute(
        "aria-label",
        isSpread ? t("action.switchToSingle") : t("action.switchToDouble")
      );
    }
    if (this.prevBtn) this.prevBtn.setAttribute("aria-label", t("reader.prevPage"));
    if (this.nextBtn) this.nextBtn.setAttribute("aria-label", t("reader.nextPage"));
    if (this.backBtn) this.backBtn.setAttribute("aria-label", t("reader.historyBack"));

    const pct = Math.max(0, Math.min(100, Math.round(this.globalProgress() * 100)));
    const pageSpan = isSpread
      ? `${this.page * 2 + 1}–${this.page * 2 + 2} / ${this.totalPages * 2}`
      : `${this.page + 1} / ${this.totalPages}`;
    const counterLabel =
      this.split.chapters.length > 1
        ? `${this.chapterIndex + 1}/${this.split.chapters.length} · ${pageSpan} · ${pct}%`
        : `${pageSpan} · ${pct}%`;
    this.statusCounter.setText(counterLabel);
    this.statusMetaEl.setText(this.resolveCurrentSectionTitle());
    this.tocRail?.setActiveIndex(this.currentTocIndex());
  }

  private goTo(page: number, instant = false, skipOverlay = false): void {
    const target = Math.max(0, Math.min(page, this.totalPages - 1));
    if (target !== this.page) {
      const previousPage = this.page;
      const direction = target > previousPage ? 1 : -1;
      this.footnotePopover?.close(false);
      this.annotationSession?.hideTransient();
      this.annotationSession?.notePopover.close();
      this.readingAnchor = null;
      this.pendingAnchor = null;
      this.pendingEndPage = false;
      this.pendingPageRatio = null;
      this.page = target;
      this.applyTransform(instant, direction, previousPage, false, skipOverlay);
      this.updateStatus();
      this.persistCurrentReadingPosition();
      this.schedulePrefetch();
      this.app.workspace.requestSaveLayout();
    }
  }

  private goToTocEntry(entry: TocEntry): void {
    if (!this.split) return;
    if (entry.chapter === this.chapterIndex) {
      const el = this.resolveHeadingEl(entry.headingInChapter, entry.text);
      if (el) this.goTo(this.pageOfRect(el.getBoundingClientRect()));
      return;
    }
    this.readingAnchor = null;
    this.pendingAnchor = null;
    this.pendingHeading = { index: entry.headingInChapter, text: entry.text };
    void this.renderChapter(entry.chapter);
    this.app.workspace.requestSaveLayout();
  }

  private searchBook(query: string): SearchHit[] {
    if (!this.split) return [];
    return searchChapters(
      this.split.chapters,
      this.split.charsBefore,
      this.split.chars,
      this.split.totalChars,
      query
    );
  }

  private goToSearchHit(hit: SearchHit): void {
    if (!this.split || !this.content) return;
    if (hit.chapter !== this.chapterIndex) {
      this.readingAnchor = null;
      this.pendingAnchor = null;
      this.pendingSearch = {
        query: hit.query,
        ordinal: hit.ordinal,
        fraction: hit.fraction,
        highlighted: false,
      };
      void this.renderChapter(hit.chapter);
      return;
    }

    clearSearchHighlights(this.content);
    const range = findRangeInContent(this.content, hit.query, hit.ordinal);
    if (range) {
      const page = this.pageOfRect(firstClientRect(range));
      highlightSearchRange(this.content, range);
      this.goTo(page, true);
    } else {
      this.goTo(Math.round(hit.fraction * (this.totalPages - 1)), true);
    }
  }

  private async goNext(instant = false): Promise<boolean> {
    if (!this.split) return false;
    if (this.page < this.totalPages - 1) {
      this.goTo(this.page + 1, instant);
      return true;
    }
    if (this.chapterIndex < this.split.chapters.length - 1) {
      this.readingAnchor = null;
      this.pendingAnchor = null;
      await this.renderChapter(this.chapterIndex + 1, { direction: 1 });
      this.app.workspace.requestSaveLayout();
      return true;
    }
    return false;
  }

  private async goPrevious(instant = false): Promise<boolean> {
    if (!this.split) return false;
    if (this.page > 0) {
      this.goTo(this.page - 1, instant);
      return true;
    }
    if (this.chapterIndex > 0) {
      this.readingAnchor = null;
      this.pendingAnchor = null;
      await this.renderChapter(this.chapterIndex - 1, { landAtEnd: true, direction: -1 });
      this.app.workspace.requestSaveLayout();
      return true;
    }
    return false;
  }

  private captureHistoryEntry(): HistoryEntry | null {
    if (!this.file) return null;
    const pageRatio = this.totalPages > 1 ? this.page / (this.totalPages - 1) : 0;
    return {
      filePath: this.file.path,
      chapterIndex: this.chapterIndex,
      pageRatio,
      anchor: this.readingAnchor ?? this.captureAnchor(),
    };
  }

  private async restoreHistoryEntry(entry: HistoryEntry): Promise<void> {
    const file = this.app.vault.getFileByPath(entry.filePath);
    if (!file) return;
    await this.openFile(file, {
      chapterIndex: entry.chapterIndex,
      pageRatio: entry.pageRatio,
      anchor: entry.anchor,
    });
    this.updateStatus();
    this.app.workspace.requestSaveLayout();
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

  private openFootnoteMarker(marker: HTMLElement): void {
    if (!this.footnotes || !this.footnotePopover || !this.file) return;
    const num = parseInt(marker.getAttribute("data-fn") ?? marker.textContent ?? "", 10);
    if (!Number.isFinite(num) || num < 1) return;
    const label = this.footnotes.labels[num - 1];
    if (!label) return;
    const md = renderFootnoteMarkdown(
      label,
      this.footnotes.notes,
      this.footnotes.order,
      this.footnotes.labels
    );
    if (!md) return;
    this.tocRail?.close(false);
    this.footnotePopover.open(marker, num, md, this.file.path);
  }

  private handleInternalLinkClick(linkEl: HTMLAnchorElement, event: MouseEvent): void {
    if (!this.file) return;
    const linktext = linkEl.getAttribute("data-href") ?? linkEl.getAttribute("href") ?? "";
    if (!linktext) return;

    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1) {
      event.preventDefault();
      void this.app.workspace.openLinkText(linktext, this.file.path, true);
      return;
    }

    const { path: linkPath, subpath } = parseLinktext(linktext);
    const dest = this.app.metadataCache.getFirstLinkpathDest(linkPath || this.file.path, this.file.path);
    if (!dest || dest.extension !== "md") {
      event.preventDefault();
      void this.app.workspace.openLinkText(linktext, this.file.path, false);
      return;
    }

    event.preventDefault();
    const headingSubpath = subpath.startsWith("#") && !subpath.startsWith("#^") ? subpath.slice(1) : null;

    if (dest === this.file) {
      if (headingSubpath && this.split) {
        const want = normalizeHeading(headingSubpath);
        const entry = this.split.toc.find((item) => normalizeHeading(item.text) === want);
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
    void this.openFile(dest, { targetHeading: headingSubpath }).then(() => {
      this.updateStatus();
      this.app.workspace.requestSaveLayout();
    });
  }

  private onWheel(event: WheelEvent): void {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (
      this.tocRail?.contains(target) ||
      this.footnotePopover?.contains(target) ||
      this.searchOverlay?.contains(target)
    ) {
      return;
    }

    const scrollable = target?.closest<HTMLElement>("pre, .table-wrapper, .math-block");
    if (scrollable && canScrollElement(scrollable, event.deltaX, event.deltaY)) return;

    const dir = this.wheelGuard.feed({
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      now: Date.now(),
    });
    if (dir !== 0) {
      void (dir > 0 ? this.goNext() : this.goPrevious());
    }
  }

  private onPointerDown(event: PointerEvent): void {
    if (this.annotationSession?.contains(event.target)) {
      return;
    }
    if (this.annotationSession?.isNotePopoverOpen()) {
      this.lastOverlayDismissAt = Date.now();
      this.annotationSession.notePopover.close();
      if (event.pointerType === "touch") return;
    }
    if (event.pointerType === "touch") return;
    this.pointerDownPos = { x: event.clientX, y: event.clientY };
    const sel = this.containerEl.win.getSelection();
    this.hadSelectionOnPointerDown = Boolean(
      sel && !sel.isCollapsed && sel.toString().trim().length > 0
    );
    if (
      event.button !== 0 ||
      this.hadSelectionOnPointerDown ||
      this.annotationSession?.isPenMode() ||
      this.plugin.settings.bookPageStyle !== "curl" ||
      !this.shouldAnimateTurn(false) ||
      !this.stage ||
      !this.content ||
      !this.pageTurn ||
      this.stageWidth <= 0
    ) {
      return;
    }
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (
      target?.closest(
        "a, button, input, textarea, select, summary, label, video, audio, .callout-fold, .callout-title, .wf-reader-status, .wf-md-toc-host, .wf-reader-toc, .wf-reader-fn-pop, .wf-reader-search, .wf-reader-fn, .wf-anno-topbar, .wf-anno-float, .wf-anno-note-pop"
      )
    ) {
      return;
    }
    const rect = this.stage.getBoundingClientRect();
    const stageX = event.clientX - rect.left;
    const stageY = event.clientY - rect.top;
    if (stageX < 0 || stageX > rect.width || stageY < 0 || stageY > rect.height) return;

    const edgeZone = Math.min(40, rect.width * 0.07);
    let direction: -1 | 1 | 0 = 0;
    if (stageX >= rect.width - edgeZone && this.page + 1 < this.totalPages) direction = 1;
    else if (stageX <= edgeZone && this.page - 1 >= 0) direction = -1;
    if (direction === 0) return;

    this.pointerCurlDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      corner: stageY < rect.height * 0.5 ? "top" : "bottom",
      direction,
      targetPage: this.page + direction,
      active: false,
    };
  }

  private onPointerMove(event: PointerEvent): void {
    const drag = this.pointerCurlDrag;
    if (!drag || event.pointerId !== drag.pointerId || !this.stage || !this.content || !this.pageTurn) {
      return;
    }
    const rect = this.stage.getBoundingClientRect();
    const pos: Point2D = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
    if (!drag.active) {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.hypot(dx, dy) < 8) return;
      if ((drag.direction > 0 && dx > -4) || (drag.direction < 0 && dx < 4)) {
        this.pointerCurlDrag = null;
        return;
      }
      drag.active = true;
      this.viewport?.classList.add("wf-curl-dragging");
      try {
        this.viewport?.setPointerCapture(event.pointerId);
      } catch {
        // Ignore environments without pointer capture
      }
      this.footnotePopover?.close(false);
      this.pageTurn.beginInteractiveCurl({
        stage: this.stage,
        sourceContent: this.content,
        oldPage: this.page,
        newPage: drag.targetPage,
        direction: drag.direction,
        isSpread: this.isSpread,
        stageWidth: this.stageWidth,
        stageHeight: this.stageHeight,
        pageWidth: this.pageWidth,
        pageHeight: this.pageHeight,
        pageStride: this.pageStride,
        singlePad: this.singlePad,
        corner: drag.corner,
        pointerSheetPos: pos,
      });
      return;
    }
    event.preventDefault();
    this.pageTurn.updateInteractiveCurl(pos);
  }

  private onPointerUp(event: PointerEvent): void {
    const drag = this.pointerCurlDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    this.pointerCurlDrag = null;
    this.viewport?.classList.remove("wf-curl-dragging", "wf-search-open");
    try {
      if (this.viewport?.hasPointerCapture(event.pointerId)) {
        this.viewport.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore
    }
    if (!drag.active || !this.pageTurn) return;

    this.suppressNextClick = true;
    const rect = this.stage?.getBoundingClientRect();
    const stageX = rect ? event.clientX - rect.left : 0;
    const dx = event.clientX - drag.startX;
    const commit = rect
      ? drag.direction > 0
        ? stageX < rect.width * 0.72 || dx < -rect.width * 0.1
        : stageX > rect.width * 0.28 || dx > rect.width * 0.1
      : Math.abs(dx) > 48;

    if (commit) {
      this.page = drag.targetPage;
      this.readingAnchor = null;
      this.applyTransform(true, 0, drag.targetPage, true);
      this.updateStatus();
      this.persistCurrentReadingPosition();
      this.pageTurn.finishInteractiveCurl(true);
    } else {
      this.pageTurn.finishInteractiveCurl(false);
    }
  }

  private cancelPointerCurl(): void {
    const drag = this.pointerCurlDrag;
    if (!drag) return;
    this.pointerCurlDrag = null;
    this.viewport?.classList.remove("wf-curl-dragging", "wf-search-open");
    if (drag.active) {
      this.pageTurn?.finishInteractiveCurl(false);
    }
  }

  private onClick(event: MouseEvent): void {
    if (!this.viewport) return;
    if (this.suppressNextClick) {
      this.suppressNextClick = false;
      return;
    }
    if (Date.now() - this.lastTouchAt < 650) return;

    const target = event.target instanceof HTMLElement ? event.target : null;
    if (this.annotationSession?.contains(target)) {
      return;
    }

    if (this.tocRail?.isOpen() && !this.tocRail.contains(target)) {
      this.tocRail.close(false);
      return;
    }

    const fnMarker = target?.closest<HTMLElement>(".wf-reader-fn");
    if (fnMarker) {
      event.stopPropagation();
      this.openFootnoteMarker(fnMarker);
      return;
    }

    if (this.footnotePopover?.isOpen() && !this.footnotePopover.contains(target)) {
      this.footnotePopover.close(false);
      return;
    }

    if (this.searchOverlay?.isOpen() && this.searchOverlay.contains(target)) {
      return;
    }

    const internalLink = target?.closest<HTMLAnchorElement>("a.internal-link");
    if (internalLink) {
      this.handleInternalLinkClick(internalLink, event);
      return;
    }

    if (event.detail >= 2) return;
    if (this.hadSelectionOnPointerDown) {
      this.hadSelectionOnPointerDown = false;
      return;
    }
    if (this.annotationSession?.isPenMode()) return;

    const selection = this.containerEl.win.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) return;
    if (this.pointerDownPos) {
      const moved = Math.hypot(event.clientX - this.pointerDownPos.x, event.clientY - this.pointerDownPos.y);
      this.pointerDownPos = null;
      if (moved > 6) return;
    }

    if (
      target?.closest(
        "a, button, input, textarea, select, summary, label, video, audio, .callout-fold, .callout-title, .wf-reader-status, .wf-md-toc-host, .wf-reader-toc, .wf-reader-fn-pop, .wf-reader-search, .wf-anno-topbar, .wf-anno-float, .wf-anno-note-pop"
      )
    ) {
      return;
    }

    const rect = this.viewport.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const zoneRatio = Platform.isMobile ? 1 / 3 : 0.24;
    if (x < rect.width * zoneRatio) void this.goPrevious();
    else if (x > rect.width * (1 - zoneRatio)) void this.goNext();
  }

  private previewFontScale(scale: number): void {
    const next = Math.max(0.7, Math.min(1.6, Math.round(scale * 20) / 20));
    if (!this.touchPinch || !this.viewport || next === this.touchPinch.currentScale) return;
    this.touchPinch.currentScale = next;
    this.viewport.setCssProps({
      "--wf-book-font-scale": String(next),
    });
  }

  private cancelTouches(): void {
    if (this.touchPinch) {
      this.touchPinch = null;
      this.applyVisualSettings();
    }
    if (this.touchDrag) {
      const wasCurl = Boolean(this.touchDrag.curlActive);
      this.touchDrag = null;
      this.content?.classList.remove("is-dragging");
      this.viewport?.classList.remove("wf-curl-dragging");
      if (wasCurl) {
        this.pageTurn?.finishInteractiveCurl(false);
      } else {
        this.applyTransform(true);
      }
    }
  }

  private onTouchStart(event: TouchEvent): void {
    this.hadOverlayOnTouchStart = Boolean(
      this.annotationSession?.isNotePopoverOpen() ||
        this.footnotePopover?.isOpen() ||
        this.tocRail?.isOpen() ||
        this.searchOverlay?.isOpen()
    );
    if (event.touches.length === 2) {
      this.cancelTouches();
      this.touchPinch = {
        d0: touchDistance(event.touches),
        baseScale: this.plugin.settings.bookFontScale,
        currentScale: this.plugin.settings.bookFontScale,
      };
      return;
    }
    if (event.touches.length !== 1) {
      this.cancelTouches();
      return;
    }
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (
      this.annotationSession?.isPenMode() ||
      this.annotationSession?.contains(target) ||
      target?.closest(
        ".wf-reader-status, .wf-md-toc-host, .wf-reader-toc, .wf-reader-fn-pop, .wf-reader-search, .wf-anno-topbar, .wf-anno-float, .wf-anno-note-pop, a, button, input"
      )
    ) {
      return;
    }
    const touch = event.touches[0];
    const winWidth = this.containerEl.win.innerWidth;
    if (Math.min(touch.clientX, winWidth - touch.clientX) < OS_EDGE_GUARD_PX) return;

    this.activeTurnAnim?.cancel();
    this.pageTurn?.cancel();
    this.touchDrag = {
      x0: touch.clientX,
      y0: touch.clientY,
      t0: Date.now(),
      decided: false,
      horizontal: false,
      target: event.target,
    };
  }

  private onTouchMove(event: TouchEvent): void {
    if (this.touchPinch) {
      if (event.touches.length < 2) return;
      event.stopPropagation();
      event.preventDefault();
      if (this.touchPinch.d0 > 0) {
        this.previewFontScale(this.touchPinch.baseScale * (touchDistance(event.touches) / this.touchPinch.d0));
      }
      return;
    }

    const drag = this.touchDrag;
    if (!drag || !this.content || this.pageStride <= 0) return;

    const selection = this.containerEl.win.getSelection();
    if (selection && !selection.isCollapsed && this.content.contains(selection.anchorNode)) {
      this.cancelTouches();
      return;
    }

    const touch = event.touches[0];
    if (!touch) return;
    const dx = touch.clientX - drag.x0;
    const dy = touch.clientY - drag.y0;

    if (!drag.decided) {
      if (Math.abs(dx) < DRAG_CLAIM_PX && Math.abs(dy) < DRAG_CLAIM_PX) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        this.touchDrag = null;
        return;
      }
      const dragTarget = drag.target instanceof HTMLElement ? drag.target : null;
      const scrollable = dragTarget?.closest<HTMLElement>("pre, .table-wrapper, .math-block");
      if (scrollable && canScrollElement(scrollable, -dx, -dy)) {
        this.touchDrag = null;
        return;
      }
      drag.decided = true;
      drag.horizontal = true;

      const direction: -1 | 1 = dx < 0 ? 1 : -1;
      const targetPage = this.page + direction;
      if (
        this.plugin.settings.bookPageStyle === "curl" &&
        this.shouldAnimateTurn(false) &&
        this.stage &&
        this.pageTurn &&
        this.stageWidth > 0 &&
        targetPage >= 0 &&
        targetPage < this.totalPages
      ) {
        const rect = this.stage.getBoundingClientRect();
        drag.curlActive = true;
        drag.curlDirection = direction;
        drag.curlTargetPage = targetPage;
        drag.stageRect = rect;
        this.viewport?.classList.add("wf-curl-dragging");
        this.footnotePopover?.close(false);
        this.pageTurn.beginInteractiveCurl({
          stage: this.stage,
          sourceContent: this.content,
          oldPage: this.page,
          newPage: targetPage,
          direction,
          isSpread: this.isSpread,
          stageWidth: this.stageWidth,
          stageHeight: this.stageHeight,
          pageWidth: this.pageWidth,
          pageHeight: this.pageHeight,
          pageStride: this.pageStride,
          singlePad: this.singlePad,
          corner: drag.y0 - rect.top < rect.height * 0.5 ? "top" : "bottom",
          pointerSheetPos: {
            x: touch.clientX - rect.left,
            y: touch.clientY - rect.top,
          },
        });
      } else {
        this.content.classList.add("is-dragging");
      }
    }

    if (drag.horizontal) {
      event.stopPropagation();
      event.preventDefault();
      if (drag.curlActive && this.stage && this.pageTurn) {
        const rect = drag.stageRect ?? this.stage.getBoundingClientRect();
        this.pageTurn.updateInteractiveCurl({
          x: touch.clientX - rect.left,
          y: touch.clientY - rect.top,
        });
        return;
      }
      const atStart = this.chapterIndex === 0 && this.page === 0;
      const atEnd =
        Boolean(this.split) &&
        this.chapterIndex >= this.split!.chapters.length - 1 &&
        this.page >= this.totalPages - 1;
      const dampedDx = (atStart && dx > 0) || (atEnd && dx < 0) ? dx * 0.28 : dx;
      this.content.setCssProps({
        "--wf-page-offset": `${-this.page * this.pageStride + dampedDx}px`,
      });
    }
  }

  private onTouchEnd(event: TouchEvent): void {
    if (this.touchPinch) {
      if (event.touches.length < 2) {
        const committed = this.touchPinch.currentScale;
        this.touchPinch = null;
        this.lastTouchAt = Date.now();
        if (committed !== this.plugin.settings.bookFontScale) {
          this.plugin.settings.bookFontScale = committed;
          this.refresh();
          void this.plugin.saveSettings();
        }
      }
      return;
    }

    const drag = this.touchDrag;
    const hadOverlay = this.hadOverlayOnTouchStart;
    this.hadOverlayOnTouchStart = false;
    if (!drag) return;
    this.touchDrag = null;
    this.content?.classList.remove("is-dragging");
    this.viewport?.classList.remove("wf-curl-dragging");
    this.lastTouchAt = Date.now();

    const touch = event.changedTouches[0];
    if (!touch) {
      if (drag.curlActive) this.pageTurn?.finishInteractiveCurl(false);
      else this.applyTransform(false);
      return;
    }
    const dx = touch.clientX - drag.x0;
    const dy = touch.clientY - drag.y0;
    const dt = Math.max(1, Date.now() - drag.t0);
    const velocity = Math.abs(dx) / dt;

    if (drag.curlActive && this.pageTurn) {
      const commit =
        Math.abs(dx) > Math.abs(dy) * 1.25 &&
        (Math.abs(dx) >= SWIPE_DISTANCE_PX ||
          (Math.abs(dx) >= FLICK_DISTANCE_PX && velocity >= FLICK_VELOCITY_PX_MS));
      if (commit && typeof drag.curlTargetPage === "number") {
        this.page = drag.curlTargetPage;
        this.readingAnchor = null;
        this.applyTransform(true, 0, drag.curlTargetPage, true);
        this.updateStatus();
        this.persistCurrentReadingPosition();
        this.schedulePrefetch();
        this.app.workspace.requestSaveLayout();
        this.pageTurn.finishInteractiveCurl(true);
      } else {
        this.pageTurn.finishInteractiveCurl(false);
      }
      return;
    }

    if (!drag.horizontal && Math.abs(dx) < DRAG_CLAIM_PX && Math.abs(dy) < DRAG_CLAIM_PX && dt < 300) {
      this.applyTransform(true);
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (this.tocRail?.isOpen() && !this.tocRail.contains(target)) {
        this.lastOverlayDismissAt = Date.now();
        this.tocRail.close(false);
        return;
      }
      const fnMarker = target?.closest<HTMLElement>(".wf-reader-fn");
      if (fnMarker) {
        this.openFootnoteMarker(fnMarker);
        return;
      }
      if (this.footnotePopover?.isOpen() && !this.footnotePopover.contains(target)) {
        this.lastOverlayDismissAt = Date.now();
        this.footnotePopover.close(false);
        return;
      }
      if (hadOverlay || Date.now() - this.lastOverlayDismissAt < 350) {
        return;
      }
      const sel = this.containerEl.win.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
        this.annotationSession?.scheduleSelectionEvaluation(true);
        return;
      }
      if (
        !this.annotationSession?.isPenMode() &&
        !target?.closest("a, button, input, textarea, select, summary, label, video, audio, .callout-fold, .callout-title, .wf-anno-topbar, .wf-anno-float, .wf-anno-note-pop") &&
        this.viewport
      ) {
        const rect = this.viewport.getBoundingClientRect();
        const x = touch.clientX - rect.left;
        if (x < rect.width / 3) void this.goPrevious();
        else if (x > (rect.width * 2) / 3) void this.goNext();
      }
      return;
    }

    if (
      drag.horizontal &&
      Math.abs(dx) > Math.abs(dy) * 1.25 &&
      (Math.abs(dx) >= SWIPE_DISTANCE_PX ||
        (Math.abs(dx) >= FLICK_DISTANCE_PX && velocity >= FLICK_VELOCITY_PX_MS))
    ) {
      if (dx < 0 && this.page < this.totalPages - 1) {
        this.goTo(this.page + 1, false, true);
        return;
      }
      if (dx > 0 && this.page > 0) {
        this.goTo(this.page - 1, false, true);
        return;
      }
      const turn = dx < 0 ? this.goNext() : this.goPrevious();
      void turn.then((moved) => {
        if (!moved) this.applyTransform(false);
      });
    } else {
      this.applyTransform(false);
    }
  }

  /** Returns the pane to the note's Markdown view, restoring the reader's spot line. */
  async leaveReader(): Promise<void> {
    if (!this.file) return;
    this.persistCurrentReadingPosition(true);
    const anchor = this.readingAnchor ?? this.captureAnchor();
    const tocIdx = this.currentTocIndex();
    const fallbackBodyLine = tocIdx >= 0 && this.split ? this.split.toc[tocIdx].line : 0;
    const bodyLine = findSourceLineForAnchor(this.bodyLines, anchor, fallbackBodyLine);
    const targetLine = this.bodyLineOffset + bodyLine;
    await this.leaf.openFile(this.file, { eState: { line: targetLine } });
  }
}
