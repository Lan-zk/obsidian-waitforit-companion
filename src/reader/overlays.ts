/**
 * Floating editorial overlays for the book reader: minimalist Table of Contents
 * drawer (`BKR-02`), in-reader Footnote Popover (`MAR-02`), and inline Search
 * bar (`BKR-05`). Uses Obsidian's DOM helpers and CSS custom properties only.
 */
import { Component, MarkdownRenderer, setIcon, type App } from "obsidian";
import { t } from "../i18n";
import type { TocEntry } from "./chapters";
import type { SearchHit } from "./search";
import { normalizeTocRows, renderTocList, updateTocActiveState } from "./toc-ui";

const HOVER_OPEN_DELAY_MS = 75;
const HOVER_CLOSE_DELAY_MS = 210;

export class BookTocRail {
  private readonly hostEl: HTMLDivElement;
  private readonly railEl: HTMLDivElement;
  private readonly backdropEl: HTMLDivElement;
  private readonly cardEl: HTMLDivElement;
  private readonly pinBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly listEl: HTMLDivElement;

  private entries: readonly TocEntry[] = [];
  private tickEls: HTMLButtonElement[] = [];
  private itemEls: HTMLButtonElement[] = [];
  private activeIndex = -1;
  private selectedIndex = 0;
  private hoverOpen = false;
  private pinned = false;
  private modalOpen = false;
  private openTimer: number | null = null;
  private closeTimer: number | null = null;

  constructor(
    private readonly viewport: HTMLElement,
    private readonly onSelect: (entry: TocEntry) => void,
    private readonly onClose?: (refocus: boolean) => void
  ) {
    this.hostEl = this.viewport.createDiv({
      cls: "wf-md-toc-host wf-reader-toc-host",
      attr: { hidden: "true" },
    });

    this.railEl = this.hostEl.createDiv({
      cls: "wf-md-toc-rail",
      attr: { role: "navigation", "aria-label": t("reader.tocRailLabel") },
    });

    this.backdropEl = this.hostEl.createDiv({ cls: "wf-md-toc-backdrop" });
    this.cardEl = this.hostEl.createDiv({
      cls: "wf-md-toc-card wf-reader-toc",
      attr: { role: "dialog", "aria-label": t("reader.tocTitle") },
    });

    const head = this.cardEl.createDiv({ cls: "wf-toc-card-head" });
    head.createSpan({ cls: "wf-toc-card-title", text: t("reader.tocTitle") });
    const actions = head.createDiv({ cls: "wf-md-toc-head-actions" });

    this.pinBtn = actions.createEl("button", {
      cls: "wf-md-toc-pin clickable-icon",
      attr: {
        type: "button",
        "aria-pressed": "false",
        "aria-label": t("reader.tocPin"),
      },
    });
    setIcon(this.pinBtn, "pin");

    this.closeBtn = actions.createEl("button", {
      cls: "wf-reader-overlay-close clickable-icon",
      text: "×",
      attr: { type: "button", "aria-label": t("reader.tocClose") },
    });

    this.listEl = this.cardEl.createDiv({
      cls: "wf-toc-list",
      attr: { role: "listbox" },
    });

    this.bindEvents();
  }

  private get win(): Window {
    return this.viewport.ownerDocument.defaultView ?? window;
  }

  private bindEvents(): void {
    const scheduleOpen = () => {
      this.clearTimers();
      if (this.pinned || this.modalOpen || this.hoverOpen) return;
      this.openTimer = this.win.setTimeout(() => {
        this.openTimer = null;
        this.hoverOpen = true;
        this.syncClasses();
        this.scrollActiveIntoView();
      }, HOVER_OPEN_DELAY_MS);
    };

    const scheduleClose = () => {
      this.clearTimers();
      if (this.pinned || this.modalOpen || !this.hoverOpen) return;
      this.closeTimer = this.win.setTimeout(() => {
        this.closeTimer = null;
        this.hoverOpen = false;
        this.syncClasses();
      }, HOVER_CLOSE_DELAY_MS);
    };

    this.railEl.addEventListener("pointerenter", (evt) => {
      if (evt.pointerType === "touch") return;
      scheduleOpen();
    });
    this.railEl.addEventListener("pointerleave", scheduleClose);
    this.cardEl.addEventListener("pointerenter", () => this.clearTimers());
    this.cardEl.addEventListener("pointerleave", scheduleClose);

    this.railEl.addEventListener("click", (evt) => {
      evt.stopPropagation();
      if (this.entries.length === 0) return;
      if (!this.hoverOpen && !this.pinned && !this.modalOpen) {
        this.clearTimers();
        this.hoverOpen = true;
        this.syncClasses();
        this.scrollActiveIntoView();
      }
    });

    this.backdropEl.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.close(true, false);
    });

    this.pinBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.pinned = !this.pinned;
      if (!this.pinned) {
        this.hoverOpen = false;
      }
      this.modalOpen = false;
      this.syncClasses();
    });

    this.closeBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.close(true, true);
    });
  }

  private clearTimers(): void {
    if (this.openTimer !== null) {
      this.win.clearTimeout(this.openTimer);
      this.openTimer = null;
    }
    if (this.closeTimer !== null) {
      this.win.clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
  }

  private syncClasses(): void {
    this.hostEl.hidden = this.entries.length === 0 && !this.modalOpen;
    this.hostEl.classList.toggle("is-open", this.hoverOpen);
    this.hostEl.classList.toggle("is-pinned", this.pinned);
    this.hostEl.classList.toggle("is-modal-open", this.modalOpen);
    this.pinBtn.classList.toggle("is-active", this.pinned);
    this.pinBtn.setAttribute("aria-pressed", this.pinned ? "true" : "false");
    this.pinBtn.setAttribute("aria-label", t(this.pinned ? "reader.tocUnpin" : "reader.tocPin"));
  }

  private scrollActiveIntoView(): void {
    const idx = this.activeIndex >= 0 ? this.activeIndex : this.selectedIndex;
    const targetEl = this.itemEls[idx];
    if (targetEl && typeof targetEl.scrollIntoView === "function") {
      targetEl.scrollIntoView({ block: "nearest" });
    }
  }

  setEntries(entries: readonly TocEntry[], activeIndex: number): void {
    this.entries = entries;
    this.activeIndex = activeIndex;
    this.selectedIndex = activeIndex >= 0 && activeIndex < entries.length ? activeIndex : 0;

    this.railEl.replaceChildren();
    this.tickEls = [];
    const rows = normalizeTocRows(entries, t("reader.tocUntitled"));
    this.railEl.classList.toggle("is-dense", rows.length > 26);

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const tick = this.railEl.createEl("button", {
        cls: `wf-md-toc-tick${i === activeIndex ? " is-active" : ""}`,
        attr: {
          type: "button",
          "data-depth": String(Math.min(4, Math.max(0, row.depth))),
          "aria-label": row.label,
          title: row.label,
        },
      });
      tick.addEventListener("click", (evt) => {
        evt.stopPropagation();
        if (!this.pinned) this.close(false);
        this.onSelect(row.entry);
      });
      this.tickEls.push(tick);
    }

    this.itemEls = renderTocList(
      this.listEl,
      entries,
      activeIndex,
      (entry) => {
        if (!this.pinned) this.close(false);
        this.onSelect(entry);
      },
      { selectedIndex: this.selectedIndex }
    );

    this.syncClasses();
  }

  setActiveIndex(activeIndex: number): void {
    this.activeIndex = activeIndex;
    if (activeIndex >= 0 && activeIndex < this.itemEls.length) {
      this.selectedIndex = activeIndex;
    }
    updateTocActiveState(this.itemEls, activeIndex);
    for (let i = 0; i < this.tickEls.length; i += 1) {
      this.tickEls[i].classList.toggle("is-active", i === activeIndex);
    }
    if (this.isExpanded()) {
      this.scrollActiveIntoView();
    }
  }

  isOpen(): boolean {
    return this.modalOpen || this.hoverOpen;
  }

  isModalOpen(): boolean {
    return this.modalOpen;
  }

  isExpanded(): boolean {
    return this.modalOpen || this.hoverOpen || this.pinned;
  }

  contains(target: EventTarget | null): boolean {
    return target instanceof Node && this.hostEl.contains(target);
  }

  toggleModal(): void {
    if (this.modalOpen) {
      this.close(true, false);
      return;
    }
    this.clearTimers();
    this.hoverOpen = false;
    this.modalOpen = true;
    this.syncClasses();
    this.scrollActiveIntoView();
    this.itemEls[this.selectedIndex]?.focus();
  }

  close(refocus = false, unpin = false): boolean {
    this.clearTimers();
    const wasVisible = this.modalOpen || this.hoverOpen || (unpin && this.pinned);
    if (!wasVisible) return false;
    this.modalOpen = false;
    this.hoverOpen = false;
    if (unpin) this.pinned = false;
    this.syncClasses();
    this.onClose?.(refocus);
    return true;
  }

  handleKey(event: KeyboardEvent): boolean {
    const activeDoc = this.viewport.ownerDocument;
    const focusInside = this.contains(activeDoc.activeElement);
    if (!this.modalOpen && !this.hoverOpen && !focusInside) return false;

    if (event.key === "Escape") {
      event.preventDefault();
      this.close(true, focusInside && this.pinned);
      return true;
    }
    if (!this.modalOpen && !focusInside) return false;
    if (this.itemEls.length === 0) return false;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = (this.selectedIndex + delta + this.itemEls.length) % this.itemEls.length;
      this.setSelected(next);
      return true;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      this.itemEls[this.selectedIndex]?.click();
      return true;
    }
    return false;
  }

  private setSelected(index: number): void {
    this.itemEls[this.selectedIndex]?.classList.remove("is-selected");
    this.itemEls[this.selectedIndex]?.setAttribute("aria-selected", "false");
    this.selectedIndex = index;
    const current = this.itemEls[index];
    if (current) {
      current.classList.add("is-selected");
      current.setAttribute("aria-selected", "true");
      if (typeof current.scrollIntoView === "function") {
        current.scrollIntoView({ block: "nearest" });
      }
    }
  }

  destroy(): void {
    this.clearTimers();
    this.hostEl.remove();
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
        attr: { type: "button", "aria-label": t("anno.editNote"), title: t("anno.editNote") },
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
