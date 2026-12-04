/**
 * Floating editorial overlays for the book reader: minimalist Table of Contents
 * drawer (`BKR-02`), in-reader Footnote Popover (`MAR-02`), and inline Search
 * bar (`BKR-05`). Uses Obsidian's DOM helpers and CSS custom properties only.
 */
import { Component, MarkdownRenderer, setIcon, type App } from "obsidian";
import { t } from "../i18n";
import type { TocEntry } from "./chapters";
import type { SearchHit } from "./search";
import { TocRailWidget, type TocBookmarkItem, type TocPreviewData } from "./toc-rail";

export class BookTocRail {
  private readonly widget: TocRailWidget<TocEntry>;

  constructor(
    viewport: HTMLElement,
    onSelect: (entry: TocEntry) => void,
    onClose?: (refocus: boolean) => void,
    getPreview?: (entry: TocEntry, index: number) => TocPreviewData,
    bookmarkHooks?: {
      onSelectBookmark: (id: string) => void;
      onDeleteBookmark: (id: string) => void;
    }
  ) {
    this.widget = new TocRailWidget<TocEntry>({
      parentEl: viewport,
      boundsEl: viewport,
      hostClass: "wf-reader-toc-host",
      cardClass: "wf-reader-toc",
      initiallyHidden: true,
      enableBookmarksTab: Boolean(bookmarkHooks),
      onSelect: (entry) => onSelect(entry),
      getPreview:
        getPreview ??
        ((entry) => ({
          title: entry.text.trim() || t("reader.tocUntitled"),
          excerpt: t("reader.tocEmptySection"),
          isMuted: true,
        })),
      onSelectBookmark: bookmarkHooks?.onSelectBookmark,
      onDeleteBookmark: bookmarkHooks?.onDeleteBookmark,
      onClose,
    });
  }

  setBookmarks(items: readonly TocBookmarkItem[]): void {
    this.widget.setBookmarks(items);
  }

  setEntries(entries: readonly TocEntry[], activeIndex: number): void {
    this.widget.setEntries(entries, activeIndex);
  }

  setActiveIndex(activeIndex: number): void {
    this.widget.setActiveIndex(activeIndex);
  }

  isOpen(): boolean {
    return this.widget.isOpen();
  }

  isModalOpen(): boolean {
    return this.widget.isModalOpen();
  }

  isExpanded(): boolean {
    return this.widget.isExpanded();
  }

  contains(target: EventTarget | null): boolean {
    return this.widget.contains(target);
  }

  toggleModal(): void {
    this.widget.toggleModal();
  }

  close(refocus = false, unpin = false): boolean {
    return this.widget.close(refocus, unpin);
  }

  handleKey(event: KeyboardEvent): boolean {
    return this.widget.handleKey(event);
  }

  destroy(): void {
    this.widget.destroy();
  }
}

interface ActiveFootnoteState {
  pop: HTMLDivElement;
  component: Component;
  anchor: HTMLElement;
}

export class FootnotePopover {
  private state: ActiveFootnoteState | null = null;

  constructor(
    private readonly app: App,
    private readonly host: Component,
    private readonly viewport: HTMLElement,
    private readonly onNestedMarker: (marker: HTMLElement) => void,
    private readonly onClose: (refocus: boolean) => void,
    private readonly onInternalLink?: (linkEl: HTMLAnchorElement, event: MouseEvent) => void,
    private readonly onEdit?: (marker: HTMLElement) => void
  ) {}

  isOpen(): boolean {
    return this.state !== null;
  }

  contains(target: EventTarget | null): boolean {
    return target instanceof Node && this.state !== null && this.state.pop.contains(target);
  }

  open(marker: HTMLElement, num: number, markdown: string, sourcePath: string): void {
    if (this.state && this.state.anchor === marker) {
      this.close(true);
      return;
    }
    const insideExisting = this.state?.pop.contains(marker) ?? false;
    const anchor = insideExisting && this.state ? this.state.anchor : marker;
    this.close(false);

    const pop = this.viewport.createDiv({
      cls: "wf-reader-fn-pop",
      attr: { role: "dialog", "aria-label": t("reader.fnAria", { n: num }) },
    });

    const head = pop.createDiv({ cls: "wf-reader-fn-pop-head" });
    head.createSpan({ cls: "wf-reader-fn-pop-title", text: t("reader.fnTitle", { n: num }) });
    const headActions = head.createDiv({ cls: "wf-reader-fn-pop-actions" });
    if (this.onEdit) {
      const editBtn = headActions.createEl("button", {
        cls: "wf-reader-fn-edit clickable-icon",
        attr: { type: "button", "aria-label": t("anno.editNote") },
      });
      setIcon(editBtn, "pencil");
      editBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        const targetMarker = anchor;
        this.close(false);
        this.onEdit?.(targetMarker);
      });
    }
    const closeBtn = headActions.createEl("button", {
      cls: "wf-reader-overlay-close clickable-icon",
      text: "×",
      attr: { type: "button", "aria-label": t("reader.fnClose") },
    });
    closeBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.close(true);
    });

    const body = pop.createDiv({ cls: "wf-reader-fn-pop-body markdown-rendered" });
    const component = new Component();
    this.host.addChild(component);
    anchor.classList.add("is-active");
    this.state = { pop, component, anchor };

    body.addEventListener("click", (evt) => {
      const target = evt.target instanceof HTMLElement ? evt.target : null;
      const nestedMarker = target?.closest<HTMLElement>(".wf-reader-fn");
      if (nestedMarker) {
        evt.stopPropagation();
        this.onNestedMarker(nestedMarker);
        return;
      }
      const internalLink = target?.closest<HTMLAnchorElement>("a.internal-link");
      if (internalLink) {
        this.close(false);
        this.onInternalLink?.(internalLink, evt);
        return;
      }
      if (target?.closest("a[href]")) {
        this.viewport.ownerDocument.defaultView?.setTimeout(() => this.close(false), 0);
      }
    });

    this.reposition();
    void MarkdownRenderer.render(this.app, markdown, body, sourcePath, component).then(() => {
      if (!this.state || this.state.pop !== pop) return;
      component.load();
      this.reposition();
    });
  }

  reposition(): void {
    if (!this.state) return;
    const { pop, anchor } = this.state;
    const vr = this.viewport.getBoundingClientRect();
    const mr = anchor.isConnected ? anchor.getBoundingClientRect() : null;
    const sheet = vr.width < 600 || !mr;
    pop.classList.toggle("is-sheet", sheet);
    if (sheet || !mr) return;

    const width = pop.offsetWidth || 320;
    const height = pop.offsetHeight || 120;
    const margin = 12;
    const gap = 8;

    const left = Math.max(
      margin,
      Math.min(mr.left - vr.left + mr.width / 2 - width / 2, vr.width - width - margin)
    );
    let top = mr.bottom - vr.top + gap;
    let originY = "top";
    if (top + height > vr.height - 44) {
      top = Math.max(margin, mr.top - vr.top - height - gap);
      originY = "bottom";
    }
    const anchorCenterX = mr.left - vr.left + mr.width / 2;
    const originX = `${Math.max(16, Math.min(width - 16, Math.round(anchorCenterX - left)))}px`;

    pop.setCssProps({
      "--wf-pop-left": `${Math.round(left)}px`,
      "--wf-pop-top": `${Math.round(top)}px`,
      "--wf-pop-origin": `${originX} ${originY}`,
    });
  }

  close(refocus = false): boolean {
    const active = this.state;
    if (!active) return false;
    this.state = null;
    active.pop.remove();
    this.host.removeChild(active.component);
    active.anchor.classList.remove("is-active");
    this.onClose(refocus);
    return true;
  }
}

export class SearchOverlay {
  private rootEl: HTMLDivElement | null = null;
  private inputEl: HTMLInputElement | null = null;
  private countEl: HTMLSpanElement | null = null;
  private hits: SearchHit[] = [];
  private currentIndex = -1;
  private lastSelectedIndex = 0;
  private lastQuery = "";

  constructor(
    private readonly viewport: HTMLElement,
    private readonly runSearch: (query: string) => SearchHit[],
    private readonly onSelectHit: (hit: SearchHit) => void,
    private readonly onClear: () => void,
    private readonly onClose: (refocus: boolean) => void,
    private readonly getCurrentFraction?: () => number
  ) {}

  isOpen(): boolean {
    return this.rootEl !== null;
  }

  contains(target: EventTarget | null): boolean {
    return target instanceof Node && this.rootEl !== null && this.rootEl.contains(target);
  }

  resetPosition(): void {
    this.lastSelectedIndex = 0;
  }

  open(): void {
    if (this.rootEl) {
      this.inputEl?.focus();
      this.inputEl?.select();
      return;
    }

    const bar = this.viewport.createDiv({
      cls: "wf-reader-search",
      attr: { role: "search", "aria-label": t("reader.searchLabel") },
    });

    const input = bar.createEl("input", {
      cls: "wf-reader-search-input",
      attr: {
        type: "search",
        placeholder: t("reader.searchPlaceholder"),
        "aria-label": t("reader.searchAria"),
      },
    });
    if (this.lastQuery) input.value = this.lastQuery;

    const count = bar.createSpan({ cls: "wf-reader-search-count", text: "" });
    const prevBtn = bar.createEl("button", {
      cls: "wf-reader-nav-btn clickable-icon",
      text: "‹",
      attr: { type: "button", "aria-label": t("reader.searchPrev") },
    });
    const nextBtn = bar.createEl("button", {
      cls: "wf-reader-nav-btn clickable-icon",
      text: "›",
      attr: { type: "button", "aria-label": t("reader.searchNext") },
    });
    const closeBtn = bar.createEl("button", {
      cls: "wf-reader-overlay-close clickable-icon",
      text: "×",
      attr: { type: "button", "aria-label": t("reader.searchClose") },
    });

    this.rootEl = bar;
    this.inputEl = input;
    this.countEl = count;

    const pickNearestHitIndex = (): number => {
      if (this.hits.length === 0) return -1;
      const nowFraction = this.getCurrentFraction?.();
      if (typeof nowFraction !== "number" || !Number.isFinite(nowFraction)) return 0;
      const idx = this.hits.findIndex((hit) => hit.fraction >= nowFraction - 0.01);
      return idx >= 0 ? idx : 0;
    };

    const refreshQuery = (jumpToHit: boolean, preserveSavedIndex = false) => {
      const q = input.value;
      this.lastQuery = q;
      this.hits = this.runSearch(q);
      if (this.hits.length === 0) {
        this.currentIndex = -1;
        this.lastSelectedIndex = 0;
        this.updateCounter();
        this.onClear();
        return;
      }
      this.currentIndex = preserveSavedIndex
        ? Math.max(0, Math.min(this.lastSelectedIndex, this.hits.length - 1))
        : pickNearestHitIndex();
      this.lastSelectedIndex = this.currentIndex;
      this.updateCounter();
      if (jumpToHit) {
        this.onSelectHit(this.hits[this.currentIndex]);
      }
    };

    input.addEventListener("input", () => refreshQuery(true, false));
    input.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        evt.preventDefault();
        evt.stopPropagation();
        this.step(evt.shiftKey ? -1 : 1);
      } else if (evt.key === "Escape") {
        evt.preventDefault();
        evt.stopPropagation();
        this.close(true);
      }
    });

    prevBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.step(-1);
    });
    nextBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.step(1);
    });
    closeBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.close(true);
    });

    if (this.lastQuery) refreshQuery(true, true);
    const win = this.viewport.ownerDocument.defaultView ?? window;
    const focusInput = () => {
      if (this.rootEl !== bar) return;
      input.focus();
      input.select();
    };
    focusInput();
    win.requestAnimationFrame(focusInput);
  }

  step(delta: number): void {
    if (this.hits.length === 0) return;
    this.currentIndex = (this.currentIndex + delta + this.hits.length) % this.hits.length;
    this.lastSelectedIndex = this.currentIndex;
    this.updateCounter();
    this.onSelectHit(this.hits[this.currentIndex]);
  }

  close(refocus = false): boolean {
    if (!this.rootEl) return false;
    if (this.currentIndex >= 0) this.lastSelectedIndex = this.currentIndex;
    this.rootEl.remove();
    this.rootEl = null;
    this.inputEl = null;
    this.countEl = null;
    this.hits = [];
    this.currentIndex = -1;
    this.onClear();
    this.onClose(refocus);
    return true;
  }

  private updateCounter(): void {
    if (!this.countEl) return;
    if (!this.lastQuery.trim()) {
      this.countEl.setText("");
      return;
    }
    this.countEl.setText(
      this.hits.length > 0 ? `${this.currentIndex + 1} / ${this.hits.length}` : "0 / 0"
    );
  }
}
