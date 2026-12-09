import { layoutMentionColumns } from "./backlinks";
import { Component, MarkdownRenderer, type App } from "obsidian";
import type WaitforitCompanionPlugin from "../main";
import type { BookSource } from "./book-source";
import type { ReaderNavigation } from "./navigation";
import type { PageTurnController } from "./page-turn";

/** The typings' Window lacks ResizeObserver; pop-out windows need theirs. */
type ResizeObserverCtor = new (callback: (entries: ResizeObserverEntry[]) => void) => ResizeObserver;

/** Sub-pixel size noise below this moves no page break (borrowed from Pagewise). */
export const RESIZE_TOLERANCE_PX = 0.5;
/** Async relayout triggers funnel into one debounced measure pass. */
export const RELAYOUT_DEBOUNCE_MS = 120;

export interface CachedChapter {
  el: HTMLDivElement;
  component: Component;
  sourceId: string;
}

export interface PrefetchedChapter extends CachedChapter {
  index: number;
  ready: boolean;
  discarded: boolean;
}

export interface ColumnLayoutMetrics {
  columns: 1 | 2;
  canSpread: boolean;
  pageWidth: number;
  pageHeight: number;
  contentWidth: number;
  stageWidth: number;
  stageHeight: number;
  singlePad: number;
  pageStride: number;
}

/** Pure column geometry solver for single-page vs two-page spread Book Reader layout. */
export function computeColumnMetrics(params: {
  viewportWidth: number;
  viewportHeight: number;
  columnGap: number;
  mode: "auto" | "single" | "double";
  fontScale: number;
  marginScale?: number;
  isDesktop: boolean;
}): ColumnLayoutMetrics {
  const { viewportWidth, viewportHeight, columnGap, mode, fontScale, isDesktop } = params;
  const outer = (
    viewportWidth >= 760
      ? Math.min(48, Math.max(40, viewportWidth / 16))
      : Math.min(32, viewportWidth / 6)) * (params.marginScale ?? 1);
  const available = Math.max(1, viewportWidth - outer * 2);

  let columns: 1 | 2 = 1;
  if (mode === "double") columns = 2;
  else if (mode === "auto" && isDesktop && viewportWidth >= 860) columns = 2;

  const canSpread = (available - columnGap) / 2 >= 260;

  let pageWidth = (available - columnGap * (columns - 1)) / columns;
  if (columns === 2 && pageWidth < 260) {
    columns = 1;
    pageWidth = available;
  }

  const scaleFactor = Math.min(1.25, Math.max(1, fontScale * 0.95));
  const singlePad = columns === 1 && viewportWidth >= 720 ? 28 : 0;
  const measure = 1 - ((params.marginScale ?? 1) - 1) * 0.25;
  const maxSingleColumn = Math.round(660 * scaleFactor * measure);
  const maxDoubleColumn = Math.round(540 * scaleFactor * measure);
  if (columns === 1) {
    pageWidth = Math.min(pageWidth, Math.max(240, available - singlePad * 2), maxSingleColumn);
  } else if (pageWidth > maxDoubleColumn) {
    pageWidth = maxDoubleColumn;
  }

  const contentWidth = columns === 1 ? pageWidth : columns * pageWidth + columnGap * (columns - 1);
  const stageWidth = columns === 1 ? pageWidth + singlePad * 2 : contentWidth;
  const pageHeight = Math.max(200, viewportHeight - 80);

  return {
    columns,
    canSpread,
    pageWidth,
    pageHeight,
    contentWidth,
    stageWidth,
    stageHeight: viewportHeight,
    singlePad,
    pageStride: contentWidth + columnGap,
  };
}

export interface PaginatorHost {
  app: App;
  plugin: WaitforitCompanionPlugin;
  containerEl: HTMLElement;
  isDesktop: boolean;
  addChild<T extends Component>(component: T): T;
  removeChild<T extends Component>(component: T): T;
  getSource(): BookSource | null;
  getChapterIndex(): number;
  getPage(): number;
  setPage(page: number): void;
  getTotalPages(): number;
  setTotalPages(total: number): void;
  getMeasured(): boolean;
  setMeasured(measured: boolean): void;
  getViewportEl(): HTMLElement | null;
  getStageEl(): HTMLElement | null;
  getContentEl(): HTMLElement | null;
  getLayoutToggleBtn(): HTMLButtonElement | null;
  getPageTurn(): PageTurnController | null;
  getNavigation(): ReaderNavigation;
  onMeasureCompleted(): void;
}

/**
 * Owns CSS multi-column measurement, ResizeObserver tracking, chapter DOM caching,
 * background offscreen prefetch, and page-turn transform/animation choreography.
 */
export class ReaderPaginator {
  pageStride = 0;
  pageWidth = 0;
  pageHeight = 0;
  stageWidth = 0;
  stageHeight = 0;
  singlePad = 0;
  isSpread = false;
  canSpread = true;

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

  private viewportObserver: ResizeObserver | null = null;
  private blockObserver: ResizeObserver | null = null;
  private readonly blockSizes = new Map<Element, number>();
  private relayoutTimer: number | null = null;

  constructor(private readonly host: PaginatorHost) {}

  invalidateLayoutKey(): void {
    this.lastLayoutKey = "";
  }

  prepareChapterRender(direction: -1 | 0 | 1): void {
    const content = this.host.getContentEl();
    this.clearRelayoutTimer();
    this.clearTurningTimer();
    this.activeTurnAnim?.cancel();
    this.host.getPageTurn()?.cancel();
    content?.classList.remove("is-turning");
    this.pendingTurnDirection = direction;
    this.pendingChapterSnapshot = null;

    const pageStyle = this.host.plugin.settings.bookPageStyle;
    if (
      direction !== 0 &&
      (pageStyle === "curl" || pageStyle === "cover") &&
      this.shouldAnimateTurn(false) &&
      content &&
      content.children.length > 0 &&
      this.stageWidth > 0
    ) {
      this.pendingChapterSnapshot = content.cloneNode(true) as HTMLElement;
      this.pendingChapterOldPage = this.host.getPage();
      this.pendingChapterOldSpread = this.isSpread;
      this.pendingChapterOldStageWidth = this.stageWidth;
    }
  }

  resetForNewChapter(): void {
    this.lastLayoutKey = "";
    this.blockSizes.clear();
  }

  bindObservers(win: Window): void {
    this.viewportObserver?.disconnect();
    this.blockObserver?.disconnect();
    const viewport = this.host.getViewportEl();
    const Observer = (win as unknown as { ResizeObserver?: ResizeObserverCtor }).ResizeObserver;
    if (!Observer || !viewport) return;

    this.viewportObserver = new Observer(() => {
      this.host.getNavigation().retainLayoutAnchor();
      this.requestMeasure();
    });
    this.viewportObserver.observe(viewport);
    this.blockObserver = new Observer((entries) => this.onBlocksResized(entries));
    this.trackBlocks();
  }

  trackBlocks(): void {
    const observer = this.blockObserver;
    const content = this.host.getContentEl();
    if (!observer || !content) return;
    for (const element of Array.from(this.blockSizes.keys())) {
      observer.unobserve(element);
    }
    this.blockSizes.clear();
    for (const child of Array.from(content.children)) {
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
      this.host.getNavigation().retainLayoutAnchor();
      this.lastLayoutKey = "";
      this.requestMeasure();
    }
  }

  requestMeasure(): void {
    if (this.relayoutTimer !== null) return;
    this.relayoutTimer = this.host.containerEl.win.setTimeout(() => {
      this.relayoutTimer = null;
      this.measure();
    }, RELAYOUT_DEBOUNCE_MS);
  }

  clearRelayoutTimer(): void {
    if (this.relayoutTimer !== null) {
      this.host.containerEl.win.clearTimeout(this.relayoutTimer);
      this.relayoutTimer = null;
    }
  }

  measure(force = false): void {
    const source = this.host.getSource();
    const split = source?.getSplit() ?? null;
    const viewport = this.host.getViewportEl();
    const stage = this.host.getStageEl();
    const content = this.host.getContentEl();
    if (!source || !viewport || !stage || !content || !split) return;
    if (content.children.length === 0) return;

    const viewportWidth = viewport.clientWidth;
    const viewportHeight = stage.clientHeight;
    if (viewportWidth === 0 || viewportHeight === 0) return;

    const mode = this.host.plugin.settings.bookPageMode;
    const fontScale = this.host.plugin.settings.bookFontScale;
    const chapterIndex = this.host.getChapterIndex();
    const layoutKey = `${viewportWidth}x${viewportHeight}:${mode}:${fontScale}:${chapterIndex}`;
    if (!force && layoutKey === this.lastLayoutKey) return;
    this.lastLayoutKey = layoutKey;

    const columnGap = parseFloat(this.host.containerEl.win.getComputedStyle(content).columnGap) || 0;
    const metrics = computeColumnMetrics({
      viewportWidth,
      viewportHeight,
      columnGap,
      mode,
      fontScale,
      marginScale: this.host.plugin.settings.bookMarginScale,
      isDesktop: this.host.isDesktop,
    });

    this.canSpread = metrics.canSpread;
    const layoutToggleBtn = this.host.getLayoutToggleBtn();
    if (layoutToggleBtn) {
      layoutToggleBtn.hidden = !metrics.canSpread;
    }

    stage.classList.toggle("wf-two", metrics.columns === 2);
    layoutMentionColumns(content, metrics.columns === 2 && metrics.pageWidth >= 440);
    stage.classList.toggle("wf-single", metrics.columns === 1 && metrics.singlePad > 0);
    this.host.containerEl.classList.toggle("wf-reader-is-single", metrics.columns === 1);
    viewport.setCssProps({
      "--wf-stage-width": `${metrics.stageWidth}px`,
      "--wf-content-width": `${metrics.contentWidth}px`,
      "--wf-single-pad": `${metrics.singlePad}px`,
    });
    content.setCssProps({
      "--wf-page-width": `${metrics.pageWidth}px`,
      "--wf-page-height": `${metrics.pageHeight}px`,
    });

    this.pageWidth = metrics.pageWidth;
    this.pageHeight = metrics.pageHeight;
    this.stageWidth = metrics.stageWidth;
    this.stageHeight = metrics.stageHeight;
    this.singlePad = metrics.singlePad;
    this.isSpread = metrics.columns === 2;
    this.pageStride = metrics.pageStride;

    const tLayout = performance.now();
    const scrollWidth = content.scrollWidth;
    this.host.plugin.noteLayoutRate(performance.now() - tLayout, split.chars[chapterIndex] ?? 0);

    const totalPages = Math.max(1, Math.round((scrollWidth + columnGap) / this.pageStride));
    this.host.setTotalPages(totalPages);
    this.host.setMeasured(true);

    const nav = this.host.getNavigation();
    nav.invalidateAnchorIndex();
    nav.indexHeadingPages();

    const mediaPending = Array.from(content.querySelectorAll("img")).some((img) => !img.complete);
    const resolvedPage = nav.resolvePendingPage(this.host.getPage(), totalPages, mediaPending);
    this.host.setPage(resolvedPage);
    nav.startReadingPage();

    this.applyTransform(true);
    if (this.pendingTurnDirection !== 0) {
      const crossDir = this.pendingTurnDirection;
      this.pendingTurnDirection = 0;
      this.animateChapterEntrance(crossDir);
    }

    this.host.onMeasureCompleted();

    if (!mediaPending && !nav.hasPendingTargets()) {
      nav.persistCurrentReadingPosition();
      this.schedulePrefetch();
    }
  }

  shouldAnimateTurn(instant: boolean): boolean {
    if (instant || !this.host.plugin.settings.bookAnimate) return false;
    if (this.host.containerEl.ownerDocument.body.classList.contains("e-ink")) return false;
    const win = this.host.containerEl.win;
    return !win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  }

  private clearTurningTimer(): void {
    if (this.turningTimer !== null) {
      this.host.containerEl.win.clearTimeout(this.turningTimer);
      this.turningTimer = null;
    }
  }

  private beginTurning(durationMs = 210): void {
    const content = this.host.getContentEl();
    this.clearTurningTimer();
    content?.classList.add("is-turning");
    this.turningTimer = this.host.containerEl.win.setTimeout(() => {
      this.turningTimer = null;
      this.host.getContentEl()?.classList.remove("is-turning");
    }, durationMs);
  }

  private animateChapterEntrance(direction: -1 | 1): void {
    const oldSnapshot = this.pendingChapterSnapshot;
    this.pendingChapterSnapshot = null;
    const content = this.host.getContentEl();
    const stage = this.host.getStageEl();
    const pageTurn = this.host.getPageTurn();
    if (!content || !stage || this.pageStride <= 0) return;
    if (!this.shouldAnimateTurn(false)) return;

    const style = this.host.plugin.settings.bookPageStyle;
    if (
      (style === "curl" || style === "cover") &&
      pageTurn &&
      oldSnapshot &&
      this.pendingChapterOldSpread === this.isSpread &&
      this.pendingChapterOldStageWidth === this.stageWidth
    ) {
      pageTurn.play({
        turnStyle: style,
        stage,
        sourceContent: content,
        oldSnapshot,
        oldPage: this.pendingChapterOldPage,
        newPage: this.host.getPage(),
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

  applyTransform(
    instant = false,
    direction = 0,
    previousPage = this.host.getPage(),
    preserveInteractiveTurn = false,
    skipOverlay = false
  ): void {
    const content = this.host.getContentEl();
    const stage = this.host.getStageEl();
    const pageTurn = this.host.getPageTurn();
    if (!content || this.pageStride <= 0) return;

    this.activeTurnAnim?.cancel();
    this.activeTurnAnim = null;
    if (!preserveInteractiveTurn) {
      pageTurn?.cancel();
    }

    const currentPage = this.host.getPage();
    const targetX = -currentPage * this.pageStride;
    const animated = !preserveInteractiveTurn && this.shouldAnimateTurn(instant);
    const style = this.host.plugin.settings.bookPageStyle;
    const usePageTurn =
      !skipOverlay &&
      (style === "curl" || style === "cover") &&
      animated &&
      direction !== 0 &&
      previousPage !== currentPage &&
      Boolean(stage) &&
      Boolean(pageTurn) &&
      this.stageWidth > 0;

    if (instant || usePageTurn || preserveInteractiveTurn) {
      this.clearTurningTimer();
      content.classList.remove("is-turning");
      content.classList.add("is-repaginating");
    } else if (animated) {
      this.beginTurning(340);
    }

    content.setCssProps({
      "--wf-page-offset": `${targetX}px`,
    });

    if (instant || usePageTurn || preserveInteractiveTurn) {
      void content.offsetWidth;
      content.classList.remove("is-repaginating");
    }

    if (usePageTurn && stage && pageTurn) {
      pageTurn.play({
        turnStyle: style,
        stage,
        sourceContent: content,
        oldPage: previousPage,
        newPage: currentPage,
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

  cancelAnimations(): void {
    this.activeTurnAnim?.cancel();
    this.activeTurnAnim = null;
  }

  private createDetachedContainer(): HTMLDivElement {
    const hostEl = this.host.getViewportEl() ?? this.host.containerEl;
    const container = hostEl.createDiv({ cls: "wf-companion-offscreen" });
    container.remove();
    return container;
  }

  stashChapter(index: number, component: Component): void {
    const content = this.host.getContentEl();
    const source = this.host.getSource();
    if (!content || !source) return;
    this.dropCachedChapter(index);
    const el = this.createDetachedContainer();
    while (content.firstChild) el.appendChild(content.firstChild);
    el.querySelectorAll(".wf-reader-colophon, .wf-reader-mentions").forEach((node) => node.remove());
    this.chapterCache.set(index, {
      el,
      component,
      sourceId: source.id,
    });
    Array.from(this.chapterCache.keys())
      .sort((a, b) => Math.abs(a - index) - Math.abs(b - index))
      .slice(2)
      .forEach((stale) => this.dropCachedChapter(stale));
  }

  takeCachedChapter(index: number): CachedChapter | null {
    const hit = this.chapterCache.get(index);
    const source = this.host.getSource();
    if (!hit || !source || hit.sourceId !== source.id) return null;
    this.chapterCache.delete(index);
    return hit;
  }

  private dropCachedChapter(index: number): void {
    const rec = this.chapterCache.get(index);
    if (!rec) return;
    this.chapterCache.delete(index);
    this.host.removeChild(rec.component);
  }

  clearChapterCache(): void {
    for (const index of Array.from(this.chapterCache.keys())) {
      this.dropCachedChapter(index);
    }
  }

  schedulePrefetch(): void {
    const source = this.host.getSource();
    const split = source?.getSplit() ?? null;
    if (!source || !split || split.chapters.length < 2) return;
    const want = this.host.getChapterIndex() + 1;
    if (want >= split.chapters.length) return;
    if (this.chapterCache.has(want)) return;
    if (this.prefetch && this.prefetch.index === want && this.prefetch.sourceId === source.id) return;
    if (this.host.getTotalPages() > 3 && this.host.getPage() < (this.host.getTotalPages() - 1) * 0.4) return;
    if (this.prefetchWant === want && (this.prefetchTimer !== null || this.prefetchIdleId !== null)) return;

    this.cancelPrefetchTimer();
    this.prefetchWant = want;
    const win = this.host.containerEl.win as Window & {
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
      this.prefetchTimer = this.host.containerEl.win.setTimeout(start, 280);
    }
  }

  private cancelPrefetchTimer(): void {
    const win = this.host.containerEl.win as Window & { cancelIdleCallback?: (id: number) => void };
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

  private async renderChapterInto(
    source: BookSource,
    index: number,
    targetEl: HTMLElement,
    component: Component
  ): Promise<void> {
    const sections = source.getSections(index);
    if (sections.length <= 1) {
      const chapterMarkdown = source.readMarkdown(index);
      if (source.shouldShowInlineTitle(index)) {
        targetEl.createEl("h1", {
          cls: "wf-reader-doc-title inline-title",
          text: source.getChapterTitle(index),
        });
      }
      await MarkdownRenderer.render(
        this.host.app,
        chapterMarkdown,
        targetEl,
        source.getSourcePath(index),
        component
      );
      return;
    }

    for (let sIdx = 0; sIdx < sections.length; sIdx++) {
      const sec = sections[sIdx];
      const secEl = targetEl.createEl("section", {
        cls: "wf-book-section",
        attr: {
          "data-wf-section": String(sIdx),
          "data-wf-file-path": sec.sourcePath,
        },
      });
      if (sec.showInlineTitle) {
        secEl.createEl("h1", {
          cls: "wf-reader-doc-title inline-title",
          text: sec.title,
        });
      }
      await MarkdownRenderer.render(this.host.app, sec.markdown, secEl, sec.sourcePath, component);
    }
  }

  private async prefetchChapter(index: number): Promise<void> {
    const source = this.host.getSource();
    const split = source?.getSplit() ?? null;
    if (!source || !split || index !== this.host.getChapterIndex() + 1) return;
    this.discardPrefetch();
    const el = this.createDetachedContainer();
    const component = new Component();
    this.host.addChild(component);
    const entry: PrefetchedChapter = {
      index,
      el,
      component,
      sourceId: source.id,
      ready: false,
      discarded: false,
    };
    this.prefetch = entry;

    try {
      await this.renderChapterInto(source, index, el, component);
    } catch {
      // Non-fatal: normal renderChapter() path handles retries cleanly.
    }
    if (this.prefetch !== entry) {
      if (!entry.discarded) this.host.removeChild(component);
      return;
    }
    component.load();
    entry.ready = true;
  }

  takePrefetchedChapter(index: number): PrefetchedChapter | null {
    const entry = this.prefetch;
    const source = this.host.getSource();
    if (!entry || !entry.ready || !source || entry.index !== index || entry.sourceId !== source.id) {
      return null;
    }
    this.prefetch = null;
    return entry;
  }

  /** Populates `content` from cache, prefetch, or fresh MarkdownRenderer and wires media listeners. */
  async mountChapterContent(
    source: BookSource,
    index: number,
    content: HTMLElement,
    onMediaReady: () => void,
    isCurrentRender: (c: Component) => boolean,
    setRenderComponent: (c: Component | null) => void
  ): Promise<boolean> {
    const cached = this.takeCachedChapter(index);
    if (cached) {
      while (cached.el.firstChild) content.appendChild(cached.el.firstChild);
      setRenderComponent(cached.component);
    } else {
      const prefetched = this.takePrefetchedChapter(index);
      if (prefetched) {
        while (prefetched.el.firstChild) content.appendChild(prefetched.el.firstChild);
        setRenderComponent(prefetched.component);
      } else {
        const component = new Component();
        this.host.addChild(component);
        setRenderComponent(component);
        await this.renderChapterInto(source, index, content, component);
        if (!isCurrentRender(component)) return false;
        component.load();
      }
    }

    content.querySelectorAll("img").forEach((img) => {
      if (!img.complete) {
        img.addEventListener("load", onMediaReady, { once: true });
        img.addEventListener("error", onMediaReady, { once: true });
      }
    });
    return true;
  }

  discardPrefetch(): void {
    this.cancelPrefetchTimer();
    if (this.prefetch) {
      this.prefetch.discarded = true;
      this.host.removeChild(this.prefetch.component);
      this.prefetch = null;
    }
  }

  destroy(): void {
    this.clearRelayoutTimer();
    this.clearTurningTimer();
    this.activeTurnAnim?.cancel();
    this.activeTurnAnim = null;
    this.pendingChapterSnapshot = null;
    this.discardPrefetch();
    this.clearChapterCache();
    this.viewportObserver?.disconnect();
    this.viewportObserver = null;
    this.blockObserver?.disconnect();
    this.blockObserver = null;
    this.blockSizes.clear();
  }
}
