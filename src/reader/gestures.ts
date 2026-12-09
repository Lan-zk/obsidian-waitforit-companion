import { Platform, Scope } from "obsidian";
import type WaitforitCompanionPlugin from "../main";
import { WheelTurnDetector, type CurlCorner, type PageTurnController, type Point2D } from "./page-turn";
import type { ReaderPaginator } from "./paginator";
import type { AnnotationSession } from "./reading-annotations";
import type { BookTocRail, FootnotePopover, SearchOverlay } from "./overlays";

/** Touch swipe & drag thresholds (borrowed from MD Reader). */
export const DRAG_CLAIM_PX = 10;
export const SWIPE_DISTANCE_PX = 48;
export const FLICK_DISTANCE_PX = 20;
export const FLICK_VELOCITY_PX_MS = 0.35;
export const OS_EDGE_GUARD_PX = 28;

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

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest("input, textarea, select, [contenteditable='true']"));
}

export function canScrollElement(el: HTMLElement, dx: number, dy: number): boolean {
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

export function touchDistance(touches: TouchList): number {
  return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
}

export function computePinchScale(baseScale: number, d0: number, d1: number): number {
  if (!(d0 > 0) || !(d1 > 0)) return baseScale;
  const raw = baseScale * (d1 / d0);
  return Math.max(0.7, Math.min(1.6, Math.round(raw * 20) / 20));
}

export interface ScopeHost {
  getTocRail(): BookTocRail | null;
  getAnnotationSession(): AnnotationSession | null;
  getSearchOverlay(): SearchOverlay | null;
  getFootnotePopover(): FootnotePopover | null;
  getAppearancePopover?(): { isOpen(): boolean; close(refocus?: boolean): boolean } | null;
  getLightbox?(): { isOpen(): boolean; close(restoreFocus?: boolean): boolean } | null;
  goToBookEdge(edge: "start" | "end"): Promise<void>;
  adjustFontScale(delta: number): void;
  toggleBookmark(): void;
  openSearch(): void;
  goNext(instant?: boolean): Promise<boolean>;
  goPrevious(instant?: boolean): Promise<boolean>;
  stepChapter(direction: -1 | 1): Promise<boolean>;
  goHistoryBack(): Promise<void>;
  goHistoryForward(): Promise<void>;
  toggleToc(): void;
  escapeReader(): void;
}

/** Builds the Obsidian key-binding Scope for BookReaderView. */
export function createReaderScope(
  parentScope: Scope,
  getDoc: () => Document,
  host: ScopeHost
): Scope {
  const scope = new Scope(parentScope);
  const bindKey = (
    modifiers: ("Shift" | "Alt" | "Mod")[],
    key: string,
    run: (event: KeyboardEvent) => void,
    allowInEditable = false,
    ignoreButtons = false
  ) => {
    scope.register(modifiers, key, (event: KeyboardEvent) => {
      if (!allowInEditable && isEditableTarget(event.target)) return;
      const lb = host.getLightbox?.();
      if (lb?.isOpen()) {
        if (key === "Escape") {
          event.preventDefault();
          lb.close(true);
        }
        return false;
      }
      if (
        event.target instanceof Element &&
        event.target.closest("[role='slider']")
      ) {
        return;
      }
      if (
        ignoreButtons &&
        event.target instanceof Element &&
        event.target.closest("button, [role='button'], a, .wf-reader-fn")
      ) {
        return;
      }
      const tocRail = host.getTocRail();
      if (tocRail?.isModalOpen() || tocRail?.contains(getDoc().activeElement)) {
        if (tocRail.handleKey(event)) return false;
        if (key === "t") {
          event.preventDefault();
          tocRail.close(true);
          return false;
        }
        return false;
      }
      if (key === "Escape") {
        const lb = host.getLightbox?.();
        if (lb?.isOpen()) {
          event.preventDefault();
          lb.close(true);
          return false;
        }
        const aaPop = host.getAppearancePopover?.();
        if (aaPop?.isOpen()) {
          event.preventDefault();
          aaPop.close(true);
          return false;
        }
        if (host.getAnnotationSession()?.handleEscape()) {
          event.preventDefault();
          return false;
        }
        if (tocRail?.handleKey(event)) return false;
        const searchOverlay = host.getSearchOverlay();
        if (searchOverlay?.isOpen()) {
          event.preventDefault();
          searchOverlay.close(true);
          return false;
        }
        const footnotePopover = host.getFootnotePopover();
        if (footnotePopover?.isOpen()) {
          event.preventDefault();
          footnotePopover.close(true);
          return false;
        }
      }
      event.preventDefault();
      run(event);
      return false;
    });
  };

  bindKey(["Mod"], "f", () => host.openSearch(), true);

  bindKey([], "ArrowRight", (evt) => void host.goNext(evt.repeat));
  bindKey([], "PageDown", (evt) => void host.goNext(evt.repeat));
  bindKey([], " ", (evt) => void host.goNext(evt.repeat), false, true);
  bindKey([], "d", (evt) => void host.goNext(evt.repeat));

  bindKey([], "ArrowLeft", (evt) => void host.goPrevious(evt.repeat));
  bindKey([], "PageUp", (evt) => void host.goPrevious(evt.repeat));
  bindKey(["Shift"], " ", (evt) => void host.goPrevious(evt.repeat), false, true);
  bindKey([], "a", (evt) => void host.goPrevious(evt.repeat));

  bindKey([], "Backspace", () => void host.goHistoryBack());
  bindKey(["Mod"], "=", () => host.adjustFontScale(0.05));
  bindKey(["Mod"], "-", () => host.adjustFontScale(-0.05));
  bindKey(["Mod"], "b", (evt) => {
    if (!evt.repeat) {
      host.toggleBookmark();
    }
  });

  bindKey(["Alt"], "ArrowLeft", () => void host.goHistoryBack());
  bindKey(["Alt"], "ArrowRight", () => void host.goHistoryForward());
  bindKey(["Shift"], "ArrowRight", () => void host.stepChapter(1));
  bindKey(["Shift"], "ArrowLeft", () => void host.stepChapter(-1));

  for (const overlayKey of ["ArrowUp", "ArrowDown", "Enter"] as const) {
    scope.register([], overlayKey, (event: KeyboardEvent) => {
      if (host.getTocRail()?.handleKey(event)) {
        return false;
      }
      return;
    });
  }

  bindKey([], "t", () => host.toggleToc());
  bindKey([], "Home", (evt) => {
    if (!evt.repeat) {
      void host.goToBookEdge("start");
    }
  });
  bindKey([], "End", (evt) => {
    if (!evt.repeat) {
      void host.goToBookEdge("end");
    }
  });
  bindKey([], "Escape", (event) => {
    if (!event.repeat) { host.escapeReader(); }
  }, true);

  return scope;
}

export interface GestureHost {
  plugin: WaitforitCompanionPlugin;
  containerEl: HTMLElement;
  registerDomEvent: <K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    callback: (ev: HTMLElementEventMap[K]) => unknown,
    options?: boolean | AddEventListenerOptions
  ) => void;
  getViewportEl(): HTMLElement | null;
  getStageEl(): HTMLElement | null;
  getContentEl(): HTMLElement | null;
  getPaginator(): ReaderPaginator;
  getPageTurn(): PageTurnController | null;
  getTocRail(): BookTocRail | null;
  getFootnotePopover(): FootnotePopover | null;
  getSearchOverlay(): SearchOverlay | null;
  getAnnotationSession(): AnnotationSession | null;
  toggleReadingChrome?(): void;
  getAppearancePopover?(): { isOpen(): boolean; contains(t: EventTarget | null): boolean; close(refocus?: boolean): boolean } | null;
  getLightbox?(): { isOpen(): boolean } | null;
  tryOpenLightbox?(target: EventTarget | null): boolean;
  getPage(): number;
  getTotalPages(): number;
  isAtBookStart(): boolean;
  isAtBookEnd(): boolean;
  applyVisualSettings(): void;
  refresh(): void;
  goTo(page: number, instant?: boolean, skipOverlay?: boolean): void;
  goNext(instant?: boolean): Promise<boolean>;
  goPrevious(instant?: boolean): Promise<boolean>;
  commitInteractiveCurlPage(targetPage: number): void;
  openFootnoteMarker(marker: HTMLElement): void;
  handleInternalLinkClick(linkEl: HTMLAnchorElement, event: MouseEvent): void;
}

/**
 * Handles pointer/touch page curl dragging, mobile OS edge guard & swipe isolation,
 * two-finger pinch zoom, wheel/trackpad pagination, and margin tap zones.
 */
export class ReaderGestureController {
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

  constructor(private readonly host: GestureHost) {}

  attach(viewport: HTMLElement): void {
    const reg = this.host.registerDomEvent;

    reg(viewport, "wheel", (event: WheelEvent) => this.onWheel(event), { passive: true });
    reg(viewport, "pointerdown", (event: PointerEvent) => {
      if (Platform.isMobile && event.pointerType === "touch") {
        const winWidth = this.host.containerEl.win.innerWidth;
        if (this.touchOwnsGesture || Math.min(event.clientX, winWidth - event.clientX) >= OS_EDGE_GUARD_PX) {
          event.stopPropagation();
        }
      }
      this.onPointerDown(event);
    });
    reg(viewport, "pointermove", (event: PointerEvent) => {
      if (Platform.isMobile && event.pointerType === "touch" && this.touchOwnsGesture) {
        event.stopPropagation();
      }
      this.onPointerMove(event);
    });
    reg(viewport, "pointerup", (event: PointerEvent) => {
      if (Platform.isMobile && event.pointerType === "touch" && this.touchOwnsGesture) {
        event.stopPropagation();
      }
      const wasCurl = Boolean(this.pointerCurlDrag?.active);
      this.onPointerUp(event);
      const annotations = this.host.getAnnotationSession();
      if (!wasCurl && !annotations?.contains(event.target)) {
        annotations?.scheduleSelectionEvaluation(true);
      }
    });
    reg(viewport, "pointercancel", (event: PointerEvent) => {
      if (Platform.isMobile && event.pointerType === "touch" && this.touchOwnsGesture) {
        event.stopPropagation();
      }
      this.cancelPointerCurl();
    });
    reg(viewport, "contextmenu", (event: MouseEvent) => {
      if (this.host.getAnnotationSession()?.handleContextMenu(event)) return;
    });
    reg(viewport, "click", (event: MouseEvent) => this.onClick(event));
    reg(viewport, "keydown", (event: KeyboardEvent) => {
      if ((event.key === "Enter" || event.key === " ") && event.target instanceof HTMLElement) {
        const fnMarker = event.target.closest<HTMLElement>(".wf-reader-fn");
        if (fnMarker) {
          event.preventDefault();
          event.stopPropagation();
          this.host.openFootnoteMarker(fnMarker);
        }
      }
    });
    reg(viewport, "keyup", (event: KeyboardEvent) => {
      if (event.shiftKey || event.key.startsWith("Arrow")) {
        this.host.getAnnotationSession()?.scheduleSelectionEvaluation(false);
      }
    });

    reg(viewport, "touchstart", (event: TouchEvent) => this.onTouchStart(event), {
      capture: true,
      passive: true,
    });
    reg(viewport, "touchmove", (event: TouchEvent) => this.onTouchMove(event), {
      capture: true,
      passive: false,
    });
    reg(viewport, "touchend", (event: TouchEvent) => this.onTouchEnd(event), {
      capture: true,
      passive: true,
    });
    reg(viewport, "touchcancel", () => this.cancelTouches(), {
      capture: true,
      passive: true,
    });

    // Bubble-phase isolation on mobile: stop mid-screen touches from bubbling to Obsidian's drawer swipe listener
    reg(
      viewport,
      "touchstart",
      (event: TouchEvent) => {
        if (!Platform.isMobile || event.touches.length === 0) {
          this.touchOwnsGesture = false;
          return;
        }
        const touch = event.touches[0];
        const winWidth = this.host.containerEl.win.innerWidth;
        if (Math.min(touch.clientX, winWidth - touch.clientX) >= OS_EDGE_GUARD_PX) {
          this.touchOwnsGesture = true;
          event.stopPropagation();
        } else {
          this.touchOwnsGesture = false;
        }
      },
      { capture: false, passive: true }
    );
    reg(
      viewport,
      "touchmove",
      (event: TouchEvent) => {
        if (this.touchOwnsGesture) event.stopPropagation();
      },
      { capture: false, passive: true }
    );
    reg(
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
    reg(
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
  }

  noteOverlayDismissed(): void {
    this.lastOverlayDismissAt = Date.now();
  }

  reset(): void {
    this.wheelGuard.reset();
  }

  destroy(): void {
    this.pointerCurlDrag = null;
    this.touchDrag = null;
    this.touchPinch = null;
    this.wheelGuard.reset();
  }

  private onWheel(event: WheelEvent): void {
    const target = (event.target as Node | null)?.nodeType === 1 ? event.target as Element : null;
    if (
      this.host.getLightbox?.()?.isOpen() ||
      this.host.getTocRail()?.contains(target) ||
      this.host.getFootnotePopover()?.contains(target) ||
      this.host.getSearchOverlay()?.contains(target) ||
      this.host.getAppearancePopover?.()?.contains(target) ||
      this.host.getAnnotationSession()?.contains(target)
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
      void (dir > 0 ? this.host.goNext() : this.host.goPrevious());
    }
  }

  private onPointerDown(event: PointerEvent): void {
    const target = (event.target as Node | null)?.nodeType === 1 ? event.target as Element : null;
    const aaPop = this.host.getAppearancePopover?.();
    if (aaPop?.isOpen() && !aaPop.contains(event.target) && !target?.closest(".wf-reader-aa-btn")) {
      this.lastOverlayDismissAt = Date.now();
      aaPop.close();
      return;
    }
    const annotations = this.host.getAnnotationSession();
    if (annotations?.contains(event.target)) {
      return;
    }
    if (annotations?.isNotePopoverOpen()) {
      this.lastOverlayDismissAt = Date.now();
      annotations.notePopover.close();
      if (event.pointerType === "touch") return;
    }
    if (event.pointerType === "touch") return;
    this.pointerDownPos = { x: event.clientX, y: event.clientY };
    const sel = this.host.containerEl.win.getSelection();
    this.hadSelectionOnPointerDown = Boolean(
      sel && !sel.isCollapsed && sel.toString().trim().length > 0
    );
    const paginator = this.host.getPaginator();
    const stage = this.host.getStageEl();
    const content = this.host.getContentEl();
    const pageTurn = this.host.getPageTurn();
    if (
      event.button !== 0 ||
      this.hadSelectionOnPointerDown ||
      annotations?.isPenMode() ||
      this.host.plugin.settings.bookPageStyle !== "curl" ||
      !paginator.shouldAnimateTurn(false) ||
      !stage ||
      !content ||
      !pageTurn ||
      paginator.stageWidth <= 0
    ) {
      return;
    }
    if (
      target?.closest(
        "a, button, input, textarea, select, summary, label, video, audio, .callout-fold, .callout-title, .wf-reader-status, .wf-md-toc-host, .wf-reader-toc, .wf-reader-fn-pop, .wf-reader-aa-pop, .wf-reader-search, .wf-reader-fn, .wf-anno-topbar, .wf-anno-float, .wf-anno-note-pop, .wf-anno-drawer"
      )
    ) {
      return;
    }
    const rect = stage.getBoundingClientRect();
    const stageX = event.clientX - rect.left;
    const stageY = event.clientY - rect.top;
    if (stageX < 0 || stageX > rect.width || stageY < 0 || stageY > rect.height) return;

    const page = this.host.getPage();
    const totalPages = this.host.getTotalPages();
    const edgeZone = Math.min(40, rect.width * 0.07);
    let direction: -1 | 1 | 0 = 0;
    if (stageX >= rect.width - edgeZone && page + 1 < totalPages) direction = 1;
    else if (stageX <= edgeZone && page - 1 >= 0) direction = -1;
    if (direction === 0) return;

    this.pointerCurlDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      corner: stageY < rect.height * 0.5 ? "top" : "bottom",
      direction,
      targetPage: page + direction,
      active: false,
    };
  }

  private onPointerMove(event: PointerEvent): void {
    const drag = this.pointerCurlDrag;
    const stage = this.host.getStageEl();
    const content = this.host.getContentEl();
    const pageTurn = this.host.getPageTurn();
    const viewport = this.host.getViewportEl();
    const paginator = this.host.getPaginator();
    if (!drag || event.pointerId !== drag.pointerId || !stage || !content || !pageTurn) {
      return;
    }
    const rect = stage.getBoundingClientRect();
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
      viewport?.classList.add("wf-curl-dragging");
      try {
        viewport?.setPointerCapture(event.pointerId);
      } catch {
        // Ignore environments without pointer capture
      }
      this.host.getFootnotePopover()?.close(false);
      pageTurn.beginInteractiveCurl({
        stage,
        sourceContent: content,
        oldPage: this.host.getPage(),
        newPage: drag.targetPage,
        direction: drag.direction,
        isSpread: paginator.isSpread,
        stageWidth: paginator.stageWidth,
        stageHeight: paginator.stageHeight,
        pageWidth: paginator.pageWidth,
        pageHeight: paginator.pageHeight,
        pageStride: paginator.pageStride,
        singlePad: paginator.singlePad,
        corner: drag.corner,
        pointerSheetPos: pos,
      });
      return;
    }
    event.preventDefault();
    pageTurn.updateInteractiveCurl(pos);
  }

  private onPointerUp(event: PointerEvent): void {
    const drag = this.pointerCurlDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    this.pointerCurlDrag = null;
    const viewport = this.host.getViewportEl();
    const pageTurn = this.host.getPageTurn();
    viewport?.classList.remove("wf-curl-dragging");
    try {
      if (viewport?.hasPointerCapture(event.pointerId)) {
        viewport.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore
    }
    if (!drag.active || !pageTurn) return;

    this.suppressNextClick = true;
    const rect = this.host.getStageEl()?.getBoundingClientRect();
    const stageX = rect ? event.clientX - rect.left : 0;
    const dx = event.clientX - drag.startX;
    const commit = rect
      ? drag.direction > 0
        ? stageX < rect.width * 0.72 || dx < -rect.width * 0.1
        : stageX > rect.width * 0.28 || dx > rect.width * 0.1
      : Math.abs(dx) > 48;

    if (commit) {
      this.host.commitInteractiveCurlPage(drag.targetPage);
      pageTurn.finishInteractiveCurl(true);
    } else {
      pageTurn.finishInteractiveCurl(false);
    }
  }

  private cancelPointerCurl(): void {
    const drag = this.pointerCurlDrag;
    if (!drag) return;
    this.pointerCurlDrag = null;
    this.host.getViewportEl()?.classList.remove("wf-curl-dragging");
    if (drag.active) {
      this.host.getPageTurn()?.finishInteractiveCurl(false);
    }
  }

  private onClick(event: MouseEvent): void {
    const viewport = this.host.getViewportEl();
    if (!viewport) return;
    if (this.suppressNextClick) {
      this.suppressNextClick = false;
      return;
    }
    if (Date.now() - this.lastTouchAt < 650) return;

    const target = (event.target as Node | null)?.nodeType === 1 ? event.target as Element : null;
    const aaPop = this.host.getAppearancePopover?.();
    if (aaPop?.isOpen() && !aaPop.contains(event.target) && !target?.closest(".wf-reader-aa-btn")) {
      this.lastOverlayDismissAt = Date.now();
      aaPop.close();
      return;
    }
    const annotations = this.host.getAnnotationSession();
    if (annotations?.contains(target)) {
      return;
    }
    if (annotations?.isDrawerOpen()) {
      this.lastOverlayDismissAt = Date.now();
      annotations.closeDrawer(false);
      return;
    }

    const tocRail = this.host.getTocRail();
    if (tocRail?.isOpen() && !tocRail.contains(target)) {
      tocRail.close(false);
      return;
    }

    const fnMarker = target?.closest<HTMLElement>(".wf-reader-fn");
    if (fnMarker) {
      event.stopPropagation();
      this.host.openFootnoteMarker(fnMarker);
      return;
    }

    const footnotePopover = this.host.getFootnotePopover();
    if (footnotePopover?.isOpen() && !footnotePopover.contains(target)) {
      footnotePopover.close(false);
      return;
    }

    const searchOverlay = this.host.getSearchOverlay();
    if (searchOverlay?.isOpen() && searchOverlay.contains(target)) {
      return;
    }

    const internalLink = target?.closest<HTMLAnchorElement>("a.internal-link");
    if (internalLink) {
      this.host.handleInternalLinkClick(internalLink, event);
      return;
    }

    if (event.detail >= 2) return;
    if (this.hadSelectionOnPointerDown) {
      this.hadSelectionOnPointerDown = false;
      return;
    }
    if (annotations?.isPenMode()) return;

    const selection = this.host.containerEl.win.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) return;
    if (this.pointerDownPos) {
      const moved = Math.hypot(event.clientX - this.pointerDownPos.x, event.clientY - this.pointerDownPos.y);
      this.pointerDownPos = null;
      if (moved > 6) return;
    }

    if (
      target?.closest(
        "a, button, input, textarea, select, summary, label, video, audio, .callout-fold, .callout-title, .wf-reader-status, .wf-md-toc-host, .wf-reader-toc, .wf-reader-fn-pop, .wf-reader-aa-pop, .wf-reader-search, .wf-anno-topbar, .wf-anno-float, .wf-anno-note-pop, .wf-anno-drawer, .wf-lightbox"
      )
    ) {
      return;
    }

    if (this.host.tryOpenLightbox?.(target)) {
      event.stopPropagation();
      return;
    }

    const rect = viewport.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const zoneRatio = Platform.isMobile ? 1 / 3 : 0.24;
    if (x < rect.width * zoneRatio) void this.host.goPrevious();
    else if (x > rect.width * (1 - zoneRatio)) void this.host.goNext();
    else this.host.toggleReadingChrome?.();
  }

  private previewFontScale(d1: number): void {
    const viewport = this.host.getViewportEl();
    if (!this.touchPinch || !viewport) return;
    const next = computePinchScale(this.touchPinch.baseScale, this.touchPinch.d0, d1);
    if (next === this.touchPinch.currentScale) return;
    this.touchPinch.currentScale = next;
    viewport.setCssProps({
      "--wf-book-font-scale": String(next),
    });
  }

  private cancelTouches(): void {
    if (this.touchPinch) {
      this.touchPinch = null;
      this.host.applyVisualSettings();
    }
    if (this.touchDrag) {
      const wasCurl = Boolean(this.touchDrag.curlActive);
      this.touchDrag = null;
      this.host.getContentEl()?.classList.remove("is-dragging");
      this.host.getViewportEl()?.classList.remove("wf-curl-dragging");
      if (wasCurl) {
        this.host.getPageTurn()?.finishInteractiveCurl(false);
      } else {
        this.host.getPaginator().applyTransform(true);
      }
    }
  }

  private onTouchStart(event: TouchEvent): void {
    const annotations = this.host.getAnnotationSession();
    this.hadOverlayOnTouchStart = Boolean(
      annotations?.isNotePopoverOpen() ||
        annotations?.isDrawerOpen() ||
        this.host.getAppearancePopover?.()?.isOpen() ||
        this.host.getFootnotePopover()?.isOpen() ||
        this.host.getTocRail()?.isOpen() ||
        this.host.getSearchOverlay()?.isOpen()
    );
    if (event.touches.length === 2) {
      this.cancelTouches();
      this.touchPinch = {
        d0: touchDistance(event.touches),
        baseScale: this.host.plugin.settings.bookFontScale,
        currentScale: this.host.plugin.settings.bookFontScale,
      };
      return;
    }
    if (event.touches.length !== 1) {
      this.cancelTouches();
      return;
    }
    const target = (event.target as Node | null)?.nodeType === 1 ? event.target as Element : null;
    if (
      annotations?.isPenMode() ||
      annotations?.contains(target) ||
      target?.closest(
        ".wf-reader-status, .wf-md-toc-host, .wf-reader-toc, .wf-reader-fn-pop, .wf-reader-aa-pop, .wf-reader-search, .wf-anno-topbar, .wf-anno-float, .wf-anno-note-pop, .wf-anno-drawer, a, button, input"
      )
    ) {
      return;
    }
    const touch = event.touches[0];
    const winWidth = this.host.containerEl.win.innerWidth;
    if (Math.min(touch.clientX, winWidth - touch.clientX) < OS_EDGE_GUARD_PX) return;

    this.host.getPaginator().cancelAnimations();
    this.host.getPageTurn()?.cancel();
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
        this.previewFontScale(touchDistance(event.touches));
      }
      return;
    }

    const drag = this.touchDrag;
    const content = this.host.getContentEl();
    const paginator = this.host.getPaginator();
    if (!drag || !content || paginator.pageStride <= 0) return;

    const selection = this.host.containerEl.win.getSelection();
    if (selection && !selection.isCollapsed && content.contains(selection.anchorNode)) {
      this.cancelTouches();
      return;
    }

    const touch = event.touches[0];
    if (!touch) return;
    const dx = touch.clientX - drag.x0;
    const dy = touch.clientY - drag.y0;
    const page = this.host.getPage();
    const totalPages = this.host.getTotalPages();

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
      const targetPage = page + direction;
      const stage = this.host.getStageEl();
      const pageTurn = this.host.getPageTurn();
      if (
        this.host.plugin.settings.bookPageStyle === "curl" &&
        paginator.shouldAnimateTurn(false) &&
        stage &&
        pageTurn &&
        paginator.stageWidth > 0 &&
        targetPage >= 0 &&
        targetPage < totalPages
      ) {
        const rect = stage.getBoundingClientRect();
        drag.curlActive = true;
        drag.curlDirection = direction;
        drag.curlTargetPage = targetPage;
        drag.stageRect = rect;
        this.host.getViewportEl()?.classList.add("wf-curl-dragging");
        this.host.getFootnotePopover()?.close(false);
        pageTurn.beginInteractiveCurl({
          stage,
          sourceContent: content,
          oldPage: page,
          newPage: targetPage,
          direction,
          isSpread: paginator.isSpread,
          stageWidth: paginator.stageWidth,
          stageHeight: paginator.stageHeight,
          pageWidth: paginator.pageWidth,
          pageHeight: paginator.pageHeight,
          pageStride: paginator.pageStride,
          singlePad: paginator.singlePad,
          corner: drag.y0 - rect.top < rect.height * 0.5 ? "top" : "bottom",
          pointerSheetPos: {
            x: touch.clientX - rect.left,
            y: touch.clientY - rect.top,
          },
        });
      } else {
        content.classList.add("is-dragging");
      }
    }

    if (drag.horizontal) {
      event.stopPropagation();
      event.preventDefault();
      const stage = this.host.getStageEl();
      const pageTurn = this.host.getPageTurn();
      if (drag.curlActive && stage && pageTurn) {
        const rect = drag.stageRect ?? stage.getBoundingClientRect();
        pageTurn.updateInteractiveCurl({
          x: touch.clientX - rect.left,
          y: touch.clientY - rect.top,
        });
        return;
      }
      const dampedDx =
        (this.host.isAtBookStart() && dx > 0) || (this.host.isAtBookEnd() && dx < 0) ? dx * 0.28 : dx;
      content.setCssProps({
        "--wf-page-offset": `${-page * paginator.pageStride + dampedDx}px`,
      });
    }
  }

  private onTouchEnd(event: TouchEvent): void {
    if (this.touchPinch) {
      if (event.touches.length < 2) {
        const committed = this.touchPinch.currentScale;
        this.touchPinch = null;
        this.lastTouchAt = Date.now();
        if (committed !== this.host.plugin.settings.bookFontScale) {
          this.host.plugin.settings.bookFontScale = committed;
          this.host.refresh();
          void this.host.plugin.saveSettings();
        }
      }
      return;
    }

    const drag = this.touchDrag;
    const hadOverlay = this.hadOverlayOnTouchStart;
    this.hadOverlayOnTouchStart = false;
    if (!drag) return;
    this.touchDrag = null;
    this.host.getContentEl()?.classList.remove("is-dragging");
    this.host.getViewportEl()?.classList.remove("wf-curl-dragging");
    this.lastTouchAt = Date.now();

    const paginator = this.host.getPaginator();
    const pageTurn = this.host.getPageTurn();
    const touch = event.changedTouches[0];
    if (!touch) {
      if (drag.curlActive) pageTurn?.finishInteractiveCurl(false);
      else paginator.applyTransform(false);
      return;
    }
    const dx = touch.clientX - drag.x0;
    const dy = touch.clientY - drag.y0;
    const dt = Math.max(1, Date.now() - drag.t0);
    const velocity = Math.abs(dx) / dt;

    if (drag.curlActive && pageTurn) {
      const commit =
        Math.abs(dx) > Math.abs(dy) * 1.25 &&
        (Math.abs(dx) >= SWIPE_DISTANCE_PX ||
          (Math.abs(dx) >= FLICK_DISTANCE_PX && velocity >= FLICK_VELOCITY_PX_MS));
      if (commit && typeof drag.curlTargetPage === "number") {
        this.host.commitInteractiveCurlPage(drag.curlTargetPage);
        pageTurn.finishInteractiveCurl(true);
      } else {
        pageTurn.finishInteractiveCurl(false);
      }
      return;
    }

    const touchTarget = (event.target as Node | null)?.nodeType === 1 ? event.target as Element : null;
    const tocRail = this.host.getTocRail();
    const footnotePopover = this.host.getFootnotePopover();
    const aaPop = this.host.getAppearancePopover?.();
    if (aaPop?.isOpen() && !aaPop.contains(event.target) && !touchTarget?.closest(".wf-reader-aa-btn")) {
      this.lastOverlayDismissAt = Date.now();
      aaPop.close();
      return;
    }
    const annotations = this.host.getAnnotationSession();

    if (!drag.horizontal && Math.abs(dx) < DRAG_CLAIM_PX && Math.abs(dy) < DRAG_CLAIM_PX && dt < 300) {
      paginator.applyTransform(true);
      const target = touchTarget;
      if (annotations?.isDrawerOpen() && !annotations.contains(target)) {
        this.lastOverlayDismissAt = Date.now();
        annotations.closeDrawer(false);
        return;
      }
      if (tocRail?.isOpen() && !tocRail.contains(target)) {
        this.lastOverlayDismissAt = Date.now();
        tocRail.close(false);
        return;
      }
      const fnMarker = target?.closest<HTMLElement>(".wf-reader-fn");
      if (fnMarker) {
        this.host.openFootnoteMarker(fnMarker);
        return;
      }
      if (footnotePopover?.isOpen() && !footnotePopover.contains(target)) {
        this.lastOverlayDismissAt = Date.now();
        footnotePopover.close(false);
        return;
      }
      if (hadOverlay || Date.now() - this.lastOverlayDismissAt < 350) {
        return;
      }
      const sel = this.host.containerEl.win.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
        annotations?.scheduleSelectionEvaluation(true);
        return;
      }
      const viewport = this.host.getViewportEl();
      if (
        !annotations?.isPenMode() &&
        !target?.closest("a, button, input, textarea, select, summary, label, video, audio, .callout-fold, .callout-title, .wf-anno-topbar, .wf-anno-float, .wf-anno-note-pop, .wf-anno-drawer, .wf-reader-aa-pop") &&
        viewport
      ) {
        if (this.host.tryOpenLightbox?.(target)) {
          return;
        }
        const rect = viewport.getBoundingClientRect();
        const x = touch.clientX - rect.left;
        if (x < rect.width / 3) void this.host.goPrevious();
        else if (x > (rect.width * 2) / 3) void this.host.goNext();
        else this.host.toggleReadingChrome?.();
      }
      return;
    }

    const page = this.host.getPage();
    const totalPages = this.host.getTotalPages();
    if (
      drag.horizontal &&
      Math.abs(dx) > Math.abs(dy) * 1.25 &&
      (Math.abs(dx) >= SWIPE_DISTANCE_PX ||
        (Math.abs(dx) >= FLICK_DISTANCE_PX && velocity >= FLICK_VELOCITY_PX_MS))
    ) {
      if (dx < 0 && page < totalPages - 1) {
        this.host.goTo(page + 1, false, true);
        return;
      }
      if (dx > 0 && page > 0) {
        this.host.goTo(page - 1, false, true);
        return;
      }
      const turn = dx < 0 ? this.host.goNext() : this.host.goPrevious();
      void turn.then((moved) => {
        if (!moved) paginator.applyTransform(false);
      });
    } else {
      paginator.applyTransform(false);
    }
  }
}
