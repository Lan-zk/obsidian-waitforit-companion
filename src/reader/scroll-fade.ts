/**
 * Scroll Edge Fade controller (`ATM-01`): gently reveals top/bottom paper fade
 * gradients on scrollable Markdown reading & editing panes without affecting
 * layout, scrolling physics, or pointer hit-testing.
 */
import type { EventRef } from "obsidian";
import type WaitforitCompanionPlugin from "../main";

const SCROLL_THRESHOLD_PX = 8;
const NESTED_IGNORE_SELECTOR = ".markdown-embed, .hover-popover, .popover, .canvas-node";

type ResizeObserverCtor = new (callback: (entries: ResizeObserverEntry[]) => void) => ResizeObserver;

interface WindowFadeTracker {
  win: Window;
  observer: ResizeObserver | null;
  observed: WeakSet<Element>;
}

export class ScrollFadeController {
  private readonly windows = new Map<Window, WindowFadeTracker>();
  private readonly eventRefs: EventRef[] = [];
  private rafId: number | null = null;

  private readonly onScrollCapture = (event: Event) => {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.matches !== "function") return;
    if (!target.matches(".markdown-preview-view, .cm-scroller")) return;
    if (target.closest(NESTED_IGNORE_SELECTOR)) return;
    this.updateScrollContainer(target);
  };

  constructor(private readonly plugin: WaitforitCompanionPlugin) {}

  mount(): void {
    this.syncEnabled();
    this.attachWindow(window);

    this.eventRefs.push(
      this.plugin.app.workspace.on("window-open", (_wsWin, win) => {
        this.attachWindow(win);
        this.scheduleRefreshAll();
      }),
      this.plugin.app.workspace.on("window-close", (_wsWin, win) => {
        this.detachWindow(win);
      }),
      this.plugin.app.workspace.on("layout-change", () => {
        this.scheduleRefreshAll();
      })
    );
    this.scheduleRefreshAll();
  }

  private attachWindow(win: Window): void {
    if (this.windows.has(win)) return;
    win.addEventListener("scroll", this.onScrollCapture, { capture: true, passive: true });
    const Ctor = (win as unknown as { ResizeObserver?: ResizeObserverCtor }).ResizeObserver;
    const observer = Ctor ? new Ctor(() => this.scheduleRefreshAll()) : null;
    this.windows.set(win, { win, observer, observed: new WeakSet() });
  }

  private detachWindow(win: Window): void {
    const tracker = this.windows.get(win);
    if (!tracker) return;
    win.removeEventListener("scroll", this.onScrollCapture, { capture: true });
    tracker.observer?.disconnect();
    this.windows.delete(win);
  }

  syncEnabled(): void {
    document.body.classList.toggle("wf-scroll-fade", this.plugin.settings.enableScrollFade);
    if (this.plugin.settings.enableScrollFade) {
      this.scheduleRefreshAll();
    } else {
      for (const { win } of this.windows.values()) {
        win.document
          .querySelectorAll<HTMLElement>('.workspace-leaf-content[data-type="markdown"]')
          .forEach((el) => el.classList.remove("wf-fade-top", "wf-fade-bottom"));
      }
    }
  }

  scheduleRefreshAll(): void {
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.refreshAll();
    });
  }

  refreshAll(): void {
    if (!this.plugin.settings.enableScrollFade) return;
    for (const tracker of this.windows.values()) {
      const scrollers = tracker.win.document.querySelectorAll<HTMLElement>(
        '.workspace-leaf-content[data-type="markdown"] :is(.markdown-preview-view, .cm-scroller)'
      );
      scrollers.forEach((scroller) => {
        if (scroller.closest(NESTED_IGNORE_SELECTOR)) return;
        this.observeScroller(tracker, scroller);
        if (scroller.clientHeight > 0) {
          this.updateScrollContainer(scroller);
        }
      });
    }
  }

  private observeScroller(tracker: WindowFadeTracker, scroller: HTMLElement): void {
    if (!tracker.observer) return;
    if (!tracker.observed.has(scroller)) {
      tracker.observed.add(scroller);
      tracker.observer.observe(scroller);
    }
    const inner = scroller.querySelector<HTMLElement>(":scope > .markdown-preview-sizer, :scope > .cm-content");
    if (inner && !tracker.observed.has(inner)) {
      tracker.observed.add(inner);
      tracker.observer.observe(inner);
    }
  }

  private updateScrollContainer(scroller: HTMLElement): void {
    if (scroller.clientHeight <= 0) return;
    const leafContent = scroller.closest<HTMLElement>('.workspace-leaf-content[data-type="markdown"]');
    if (!leafContent || leafContent.closest(NESTED_IGNORE_SELECTOR)) return;

    const fadeTop = scroller.scrollTop > SCROLL_THRESHOLD_PX;
    const fadeBottom =
      scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - SCROLL_THRESHOLD_PX;

    leafContent.classList.toggle("wf-fade-top", fadeTop);
    leafContent.classList.toggle("wf-fade-bottom", fadeBottom);
  }

  destroy(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    for (const ref of this.eventRefs) {
      this.plugin.app.workspace.offref(ref);
    }
    this.eventRefs.length = 0;

    for (const { win } of Array.from(this.windows.values())) {
      win.document
        .querySelectorAll<HTMLElement>('.workspace-leaf-content[data-type="markdown"]')
        .forEach((el) => el.classList.remove("wf-fade-top", "wf-fade-bottom"));
      this.detachWindow(win);
    }
    document.body.classList.remove("wf-scroll-fade");
  }
}
