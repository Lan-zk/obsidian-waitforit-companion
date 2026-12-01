import {
  ItemView,
  MarkdownRenderer,
  Component,
  Platform,
  type TFile,
  type ViewStateResult,
  type WorkspaceLeaf,
} from "obsidian";
import type WaitforitCompanionPlugin from "../main";
import { splitChapters, stripFrontmatter, type ChapterSplit } from "./chapters";

export const BOOK_READER_VIEW_TYPE = "waitforit-book-reader";

/** The typings' Window lacks ResizeObserver; pop-out windows need theirs. */
type ResizeObserverCtor = new (callback: (entries: ResizeObserverEntry[]) => void) => ResizeObserver;

/** Sub-pixel size noise below this moves no page break (borrowed from Pagewise). */
const RESIZE_TOLERANCE_PX = 0.5;
/** All relayout triggers funnel into one debounced measure pass. */
const RELAYOUT_DEBOUNCE_MS = 120;
/** Wheel/trackpad gesture cooldown so one flick is one page turn. */
const WHEEL_COOLDOWN_MS = 240;

/**
 * Book reader view: renders the current note into fixed-size pages laid out as
 * CSS columns and flips through them horizontally (keyboard, wheel, tap zones,
 * swipe). Long notes are split into render blocks (see chapters.ts) so column
 * layout stays linear-time. Engine strategy documented in the theme repo's
 * docs/05-pagination-engine-reference.md.
 */
export class BookReaderView extends ItemView {
  private file: TFile | null = null;
  private split: ChapterSplit | null = null;
  private chapterIndex = 0;
  private renderComponent: Component | null = null;

  private viewport: HTMLElement | null = null;
  private stage: HTMLElement | null = null;
  private content: HTMLElement | null = null;
  private title: HTMLElement | null = null;
  private statusBar: HTMLElement | null = null;

  private page = 0;
  private totalPages = 1;
  private pageStride = 0;
  private measured = false;

  private viewportObserver: ResizeObserver | null = null;
  private blockObserver: ResizeObserver | null = null;
  private readonly blockSizes = new Map<Element, number>();
  private relayoutTimer: number | null = null;
  private lastWheel = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: WaitforitCompanionPlugin
  ) {
    super(leaf);
  }

  getViewType(): string {
    return BOOK_READER_VIEW_TYPE;
  }

  getDisplayText(): string {
    return `Book: ${this.file?.basename ?? ""}`;
  }

  getIcon(): string {
    return "book-open";
  }

  getState(): Record<string, unknown> {
    return { file: this.file?.path ?? null };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const file = (state as { file?: string | null })?.file;
    if (typeof file === "string") {
      const tFile = this.app.vault.getFileByPath(file);
      if (tFile) await this.openFile(tFile);
    }
    await super.setState(state, result);
  }

  async onOpen(): Promise<void> {
    this.containerEl.classList.add("wf-book-reader-pane");
    this.viewport = this.contentEl.createDiv({ cls: "wf-reader-viewport" });
    const stage = this.viewport.createDiv({ cls: "wf-reader-stage" });
    this.title = stage.createDiv({ cls: "wf-reader-title" });
    this.content = stage.createDiv({ cls: "wf-reader-content markdown-rendered" });
    this.statusBar = this.viewport.createDiv({ cls: "wf-reader-status" });
    this.content.style.transition = "none";

    this.registerDomEvent(document, "keydown", (event: KeyboardEvent) => {
      if (this.app.workspace.activeLeaf?.view !== this) return;
      this.onKey(event);
    });
    this.registerDomEvent(this.viewport, "wheel", (event: WheelEvent) => this.onWheel(event), { passive: true });
    this.registerDomEvent(this.viewport, "click", (event: MouseEvent) => this.onClick(event));
    this.registerDomEvent(this.viewport, "touchstart", (event: TouchEvent) => {
      this.touchStart = event.touches[0] ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
    }, { passive: true });
    this.registerDomEvent(this.viewport, "touchend", (event: TouchEvent) => this.onTouchEnd(event), { passive: true });
    this.registerEvent(
      this.app.workspace.on("css-change", () => this.requestMeasure())
    );

    const viewport = this.viewport!;
    const Observer = (this.containerEl.win as unknown as { ResizeObserver: ResizeObserverCtor }).ResizeObserver;
    this.viewportObserver = new Observer(() => this.requestMeasure());
    this.viewportObserver.observe(viewport);
    this.blockObserver = new Observer((entries) => this.onBlocksResized(entries));
  }

  async onClose(): Promise<void> {
    this.clearRelayoutTimer();
    this.viewportObserver?.disconnect();
    this.blockObserver?.disconnect();
    this.blockObserver = null;
    this.blockSizes.clear();
    this.unmountRender();
  }

  /** Opens (or re-opens) a note in the reader, starting from its first page. */
  async openFile(file: TFile): Promise<void> {
    this.file = file;
    this.title!.setText(file.basename);
    const body = stripFrontmatter(await this.app.vault.cachedRead(file));
    this.split = splitChapters(body);
    this.chapterIndex = 0;
    await this.renderChapter(0);
  }

  /** Re-reads settings that only matter at layout time and re-measures. */
  refresh(): void {
    if (this.viewport) {
      this.viewport.classList.toggle("wf-no-anim", !this.plugin.settings.bookAnimate);
      this.content!.style.setProperty("--wf-book-font-scale", String(this.plugin.settings.bookFontScale));
    }
    this.requestMeasure();
  }

  private async renderChapter(index: number): Promise<void> {
    if (!this.split || index < 0 || index >= this.split.chapters.length) return;
    this.unmountRender();
    this.chapterIndex = index;
    this.content!.empty();
    this.measured = false;
    this.page = 0;
    this.blockSizes.clear();

    const component = new Component();
    this.addChild(component);
    this.renderComponent = component;
    await MarkdownRenderer.render(
      this.app,
      this.split.chapters[index],
      this.content!,
      this.file?.path ?? "",
      component
    );
    if (this.renderComponent !== component) return;
    component.load();

    this.content!.querySelectorAll("img").forEach((img) => {
      if (!img.complete) {
        img.addEventListener("load", this.onMediaReady);
        img.addEventListener("error", this.onMediaReady);
      }
    });
    this.trackBlocks();
    this.refresh();
  }

  private onMediaReady = (): void => {
    this.requestMeasure();
  };

  private unmountRender(): void {
    if (this.renderComponent) {
      this.removeChild(this.renderComponent);
      this.renderComponent = null;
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
      // The first report after observe() is the size this layout measured;
      // only a later change can move a page break.
      if (previous !== undefined && Math.abs(size - previous) > RESIZE_TOLERANCE_PX) moved = true;
    }
    if (moved) this.requestMeasure();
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

  /** Measures geometry, paginates via column width, and re-applies the page. */
  private measure(): void {
    if (!this.file || !this.viewport || !this.stage || !this.content || !this.split) return;
    if (this.content.children.length === 0) return;

    const viewportWidth = this.viewport.clientWidth;
    if (viewportWidth === 0) return;

    const gap = parseFloat(this.containerEl.win.getComputedStyle(this.content).columnGap) || 0;
    const outer = Math.min(24, viewportWidth / 4);
    const available = Math.max(1, viewportWidth - outer * 2);

    const mode = this.plugin.settings.bookPageMode;
    let columns = 1;
    if (mode === "double") columns = 2;
    else if (mode === "auto" && Platform.isDesktop && viewportWidth >= 820) columns = 2;

    let pageWidth = (available - gap * (columns - 1)) / columns;
    if (columns === 2 && pageWidth < 260) {
      columns = 1;
      pageWidth = available;
    }

    const stageWidth = columns * pageWidth + gap * (columns - 1);
    this.stage.style.width = `${stageWidth}px`;
    this.stage.classList.toggle("wf-two", columns === 2);
    // Width and column width must be set together, or the browser's column
    // count drifts from the page count we compute below.
    this.content.style.width = `${stageWidth}px`;
    this.content.style.columnWidth = `${pageWidth}px`;
    this.pageStride = stageWidth + gap;

    const scrollWidth = this.content.scrollWidth;
    this.totalPages = Math.max(1, Math.round((scrollWidth + gap) / this.pageStride));
    this.measured = true;

    if (this.page > this.totalPages - 1) this.page = this.totalPages - 1;
    if (this.page < 0) this.page = 0;

    // Repagination jumps instead of animating; user turns keep the transition.
    this.content.style.transition = "none";
    this.applyTransform();
    void this.content.offsetWidth;
    if (this.plugin.settings.bookAnimate) this.content.style.transition = "";
    this.updateStatus();
  }

  private applyTransform(): void {
    if (this.content && this.pageStride > 0) {
      this.content.style.transform = `translateX(${-this.page * this.pageStride}px)`;
    }
  }

  private updateStatus(): void {
    if (!this.statusBar || !this.split) return;
    const parts = [`${this.page + 1} / ${this.totalPages}`];
    if (this.split.chapters.length > 1) {
      parts.push(`${this.chapterIndex + 1} / ${this.split.chapters.length}`);
    }
    this.statusBar.setText(parts.join("  ·  "));
  }

  private goTo(page: number): void {
    const target = Math.max(0, Math.min(page, this.totalPages - 1));
    if (target !== this.page) {
      this.page = target;
      this.applyTransform();
      this.updateStatus();
    }
  }

  private async goNext(): Promise<void> {
    if (!this.split) return;
    if (this.page < this.totalPages - 1) {
      this.goTo(this.page + 1);
    } else if (this.chapterIndex < this.split.chapters.length - 1) {
      await this.renderChapter(this.chapterIndex + 1);
    }
  }

  private async goPrevious(): Promise<void> {
    if (!this.split) return;
    if (this.page > 0) {
      this.goTo(this.page - 1);
    } else if (this.chapterIndex > 0) {
      await this.renderChapter(this.chapterIndex - 1);
      if (this.measured) this.goTo(this.totalPages - 1);
    }
  }

  private onKey(event: KeyboardEvent): void {
    const key = event.key;
    if (key === "ArrowRight" || key === "d" || key === "PageDown" || (key === " " && !event.shiftKey)) {
      event.preventDefault();
      void this.goNext();
    } else if (key === "ArrowLeft" || key === "a" || key === "PageUp" || (key === " " && event.shiftKey)) {
      event.preventDefault();
      void this.goPrevious();
    } else if (key === "Home") {
      event.preventDefault();
      this.goTo(0);
    } else if (key === "End") {
      event.preventDefault();
      this.goTo(this.totalPages - 1);
    } else if (key === "Escape") {
      void this.leaveReader();
    }
  }

  private onWheel(event: WheelEvent): void {
    const now = Date.now();
    if (now - this.lastWheel < WHEEL_COOLDOWN_MS || Math.abs(event.deltaY) < 4) return;
    this.lastWheel = now;
    void (event.deltaY > 0 ? this.goNext() : this.goPrevious());
  }

  private onClick(event: MouseEvent): void {
    if (!this.viewport) return;
    const target = event.target as HTMLElement;
    // Let links and interactive embeds work; only bare page areas turn.
    if (target.closest("a, button, input, textarea, select, video, audio")) return;
    const rect = this.viewport.getBoundingClientRect();
    const x = event.clientX - rect.left;
    if (x < rect.width / 3) void this.goPrevious();
    else if (x > (rect.width * 2) / 3) void this.goNext();
  }

  private touchStart: { x: number; y: number } | null = null;

  private onTouchEnd(event: TouchEvent): void {
    const start = this.touchStart;
    this.touchStart = null;
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      void (dx < 0 ? this.goNext() : this.goPrevious());
    }
  }

  /** Returns the pane to the note's Markdown view, restoring the reader's spot. */
  // ponytail: no position restore yet (text anchors planned, see docs/05 §4);
  // leaving lands on the chapter's first heading line once anchors exist.
  private async leaveReader(): Promise<void> {
    if (!this.file) return;
    await this.leaf.setViewState({ type: "markdown", state: { file: this.file.path } });
  }
}
