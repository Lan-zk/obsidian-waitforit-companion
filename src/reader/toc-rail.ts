/**
 * Shared Option A Left-Edge Ink Rail + Hover Preview + Full Directory widget.
 * Used by both `MarkdownTocController` and `BookTocRail` so rail downsampling,
 * Dock-style proximity wave physics, clamped section preview cards, and full
 * editorial directory navigation stay identical across views.
 */
import { setIcon } from "obsidian";
import { t } from "../i18n";
import {
  buildRailTicks,
  computeWaveWeights,
  findActiveRailTickIndex,
  findNearestTickIndex,
  normalizeTocRows,
  renderTocList,
  updateTocActiveState,
  computeSectionLengthFactors,
  type RailTickItem,
  type TocDisplayEntry,
} from "./toc-ui";

export interface TocPreviewData {
  title: string;
  excerpt: string;
  isMuted?: boolean;
}

export interface TocBookmarkItem {
  id: string;
  label: string;
}

export interface TocRailWidgetOptions<T extends TocDisplayEntry> {
  parentEl: HTMLElement;
  boundsEl?: HTMLElement;
  hostClass?: string;
  cardClass?: string;
  listClass?: string;
  maxTicks?: number;
  initiallyHidden?: boolean;
  side?: "left" | "right";
  enableBookmarksTab?: boolean;
  onSelect: (entry: T, index: number, event: MouseEvent) => void;
  getPreview: (entry: T, index: number) => TocPreviewData;
  onSelectBookmark?: (id: string) => void;
  onDeleteBookmark?: (id: string) => void;
  onClose?: (refocus: boolean) => void;
}

const HOVER_OPEN_DELAY_MS = 65;
const HOVER_CLOSE_DELAY_MS = 190;
const VIEWPORT_PAD_PX = 12;

function prefersReducedMotion(win: Window): boolean {
  if (win.document.body.classList.contains("e-ink")) return true;
  return Boolean(win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

export class TocRailWidget<T extends TocDisplayEntry> {
  readonly hostEl: HTMLDivElement;
  readonly railEl: HTMLDivElement;
  readonly backdropEl: HTMLDivElement;
  readonly previewEl: HTMLDivElement;
  readonly previewTitleEl: HTMLSpanElement;
  readonly previewExpandBtn: HTMLButtonElement;
  readonly previewBodyEl: HTMLDivElement;
  readonly cardEl: HTMLDivElement;
  readonly cardTitleEl: HTMLSpanElement;
  readonly pinBtn: HTMLButtonElement;
  readonly closeBtn: HTMLButtonElement;
  readonly listEl: HTMLDivElement;
  private readonly tabsEl: HTMLDivElement | null = null;
  private readonly tocTabBtn: HTMLButtonElement | null = null;
  private readonly bookmarksTabBtn: HTMLButtonElement | null = null;
  private readonly bookmarksListEl: HTMLDivElement | null = null;
  private activeTab: "toc" | "bookmarks" = "toc";
  private bookmarks: readonly TocBookmarkItem[] = [];

  private readonly boundsEl: HTMLElement;
  private readonly maxTicks: number;
  private entries: readonly T[] = [];
  private ticks: RailTickItem<T>[] = [];
  private tickEls: HTMLButtonElement[] = [];
  private itemEls: HTMLButtonElement[] = [];
  private activeHeadingIndex = -1;
  private activeTickIndex = -1;
  private selectedIndex = 0;
  private hoveredTickIndex = -1;

  private previewOpen = false;
  private fullOpen = false;
  private pinned = false;
  private modalOpen = false;
  private side: "left" | "right" = "left";
  private disabled = false;

  private openTimer: number | null = null;
  private closeTimer: number | null = null;
  private waveRaf: number | null = null;
  private lastPointerY = 0;
  private cachedTickCenters: number[] = [];
  private lastWaves: number[] = [];
  private pointerInsidePreview = false;

  private readonly cleanupFns: Array<() => void> = [];

  constructor(private readonly options: TocRailWidgetOptions<T>) {
    this.boundsEl = options.boundsEl ?? options.parentEl;
    this.maxTicks = options.maxTicks ?? 64;
    this.side = options.side ?? "left";

    const hostCls = options.hostClass ? `wf-md-toc-host ${options.hostClass}` : "wf-md-toc-host";
    this.hostEl = options.parentEl.createDiv({
      cls: hostCls,
      attr: options.initiallyHidden ? { hidden: "true" } : undefined,
    });
    this.hostEl.classList.toggle("is-right", this.side === "right");

    this.railEl = this.hostEl.createDiv({
      cls: "wf-md-toc-rail",
      attr: { role: "navigation", "aria-label": t("reader.tocRailLabel") },
    });

    this.backdropEl = this.hostEl.createDiv({ cls: "wf-md-toc-backdrop" });

    this.previewEl = this.hostEl.createDiv({
      cls: "wf-md-toc-preview",
      attr: { role: "region", "aria-label": t("reader.tocTitle") },
    });
    const previewHead = this.previewEl.createDiv({ cls: "wf-md-toc-preview-head" });
    this.previewTitleEl = previewHead.createSpan({ cls: "wf-md-toc-preview-title" });
    this.previewExpandBtn = previewHead.createEl("button", {
      cls: "wf-md-toc-preview-expand clickable-icon",
      attr: { type: "button", "aria-label": t("reader.tocExpandFull") },
    });
    setIcon(this.previewExpandBtn, "list");
    this.previewBodyEl = this.previewEl.createDiv({ cls: "wf-md-toc-preview-body" });

    const cardCls = options.cardClass ? `wf-md-toc-card ${options.cardClass}` : "wf-md-toc-card";
    this.cardEl = this.hostEl.createDiv({
      cls: cardCls,
      attr: { role: "dialog", "aria-label": t("reader.tocTitle") },
    });

    const head = this.cardEl.createDiv({ cls: "wf-toc-card-head" });
    this.cardTitleEl = head.createSpan({ cls: "wf-toc-card-title", text: t("reader.tocTitle") });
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

    const listCls = options.listClass ? `wf-toc-list ${options.listClass}` : "wf-toc-list";
    if (options.enableBookmarksTab) {
      this.tabsEl = this.cardEl.createDiv({
        cls: "wf-toc-tabs",
        attr: { role: "tablist" },
      });
      this.tocTabBtn = this.tabsEl.createEl("button", {
        cls: "wf-toc-tab is-active",
        text: t("reader.tocTitle"),
        attr: { type: "button", role: "tab", "aria-selected": "true" },
      });
      this.bookmarksTabBtn = this.tabsEl.createEl("button", {
        cls: "wf-toc-tab",
        text: t("reader.bookmarksTab"),
        attr: { type: "button", role: "tab", "aria-selected": "false" },
      });
      this.tocTabBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.switchTab("toc");
      });
      this.bookmarksTabBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.switchTab("bookmarks");
      });
    }

    this.listEl = this.cardEl.createDiv({
      cls: listCls,
      attr: { role: "listbox" },
    });

    if (options.enableBookmarksTab) {
      this.bookmarksListEl = this.cardEl.createDiv({
        cls: "wf-toc-bookmarks-list",
      });
      this.bookmarksListEl.hidden = true;
    }

    this.bindEvents();
  }

  private get win(): Window {
    return this.hostEl.ownerDocument.defaultView ?? window;
  }

  private bindEvents(): void {
    const onRailPointerEnter = (evt: PointerEvent) => {
      if (evt.pointerType === "touch") return;
      this.clearTimers();
      this.pointerInsidePreview = false;
      this.measureTickCenters();
      this.lastPointerY = evt.clientY;
      this.applyWaveAndHover(evt.clientY);

      if (this.fullOpen || this.pinned || this.modalOpen || this.previewOpen) return;
      this.openTimer = this.win.setTimeout(() => {
        this.openTimer = null;
        if (this.fullOpen || this.pinned || this.modalOpen || this.ticks.length === 0) return;
        this.previewOpen = true;
        this.syncClasses();
        this.positionPreviewForHoveredTick();
      }, HOVER_OPEN_DELAY_MS);
    };

    const onRailPointerMove = (evt: PointerEvent) => {
      if (evt.pointerType === "touch") return;
      this.lastPointerY = evt.clientY;
      if (this.waveRaf !== null) return;
      this.waveRaf = this.win.requestAnimationFrame(() => {
        this.waveRaf = null;
        this.applyWaveAndHover(this.lastPointerY);
      });
    };

    const onRailPointerLeave = (evt: PointerEvent) => {
      if (evt.pointerType === "touch") return;
      const related = evt.relatedTarget instanceof Node ? evt.relatedTarget : null;
      if (related && this.previewEl.contains(related)) return;
      this.schedulePreviewClose();
    };

    const onRailClick = (evt: MouseEvent) => {
      evt.stopPropagation();
      if (evt.target !== this.railEl || this.entries.length === 0) return;
      if (!this.fullOpen && !this.pinned && !this.modalOpen) {
        this.openFullPinned();
      }
    };

    const onPreviewPointerEnter = () => {
      this.clearTimers();
      this.pointerInsidePreview = true;
    };

    const onPreviewPointerLeave = (evt: PointerEvent) => {
      this.pointerInsidePreview = false;
      const related = evt.relatedTarget instanceof Node ? evt.relatedTarget : null;
      if (related && this.railEl.contains(related)) return;
      this.schedulePreviewClose();
    };

    const onPreviewClick = (evt: MouseEvent) => {
      evt.stopPropagation();
      const target = evt.target instanceof Node ? evt.target : null;
      if (target && this.previewExpandBtn.contains(target)) return;
      const tick = this.ticks[this.hoveredTickIndex];
      if (!tick) return;
      this.clearPreviewAndWave();
      this.options.onSelect(tick.row.entry, tick.row.index, evt);
    };

    const onExpandClick = (evt: MouseEvent) => {
      evt.stopPropagation();
      this.openFullPinned();
    };

    const onCardPointerEnter = () => {
      this.clearTimers();
    };

    const onCardPointerLeave = () => {
      this.clearTimers();
      if (this.pinned || this.modalOpen || !this.fullOpen) return;
      this.closeTimer = this.win.setTimeout(() => {
        this.closeTimer = null;
        this.fullOpen = false;
        this.syncClasses();
      }, HOVER_CLOSE_DELAY_MS);
    };

    const onBackdropClick = (evt: MouseEvent) => {
      evt.stopPropagation();
      this.close(true, false);
    };

    const onPinClick = (evt: MouseEvent) => {
      evt.stopPropagation();
      this.setPinned(!this.pinned);
    };

    const onCloseClick = (evt: MouseEvent) => {
      evt.stopPropagation();
      this.close(true, true);
    };

    this.railEl.addEventListener("pointerenter", onRailPointerEnter);
    this.railEl.addEventListener("pointermove", onRailPointerMove);
    this.railEl.addEventListener("pointerleave", onRailPointerLeave);
    this.railEl.addEventListener("click", onRailClick);
    this.previewEl.addEventListener("pointerenter", onPreviewPointerEnter);
    this.previewEl.addEventListener("pointerleave", onPreviewPointerLeave);
    this.previewEl.addEventListener("click", onPreviewClick);
    this.previewExpandBtn.addEventListener("click", onExpandClick);
    this.cardEl.addEventListener("pointerenter", onCardPointerEnter);
    this.cardEl.addEventListener("pointerleave", onCardPointerLeave);
    this.backdropEl.addEventListener("click", onBackdropClick);
    this.pinBtn.addEventListener("click", onPinClick);
    this.closeBtn.addEventListener("click", onCloseClick);

    this.cleanupFns.push(() => {
      this.clearTimers();
      this.cancelWaveRaf();
      this.railEl.removeEventListener("pointerenter", onRailPointerEnter);
      this.railEl.removeEventListener("pointermove", onRailPointerMove);
      this.railEl.removeEventListener("pointerleave", onRailPointerLeave);
      this.railEl.removeEventListener("click", onRailClick);
      this.previewEl.removeEventListener("pointerenter", onPreviewPointerEnter);
      this.previewEl.removeEventListener("pointerleave", onPreviewPointerLeave);
      this.previewEl.removeEventListener("click", onPreviewClick);
      this.previewExpandBtn.removeEventListener("click", onExpandClick);
      this.cardEl.removeEventListener("pointerenter", onCardPointerEnter);
      this.cardEl.removeEventListener("pointerleave", onCardPointerLeave);
      this.backdropEl.removeEventListener("click", onBackdropClick);
      this.pinBtn.removeEventListener("click", onPinClick);
      this.closeBtn.removeEventListener("click", onCloseClick);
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

  private cancelWaveRaf(): void {
    if (this.waveRaf !== null) {
      this.win.cancelAnimationFrame(this.waveRaf);
      this.waveRaf = null;
    }
  }

  private schedulePreviewClose(): void {
    this.clearTimers();
    this.closeTimer = this.win.setTimeout(() => {
      this.closeTimer = null;
      if (this.pointerInsidePreview) return;
      this.clearPreviewAndWave();
    }, HOVER_CLOSE_DELAY_MS);
  }

  private clearPreviewAndWave(): void {
    this.cancelWaveRaf();
    this.previewOpen = false;
    this.hoveredTickIndex = -1;
    this.resetWaveProps();
    this.syncTickClasses();
    this.syncClasses();
  }

  private measureTickCenters(): void {
    const centers = new Array<number>(this.tickEls.length);
    for (let i = 0; i < this.tickEls.length; i++) {
      const rect = this.tickEls[i].getBoundingClientRect();
      centers[i] = rect.top + rect.height / 2;
    }
    this.cachedTickCenters = centers;
  }

  private resetWaveProps(): void {
    for (let i = 0; i < this.tickEls.length; i++) {
      if (this.lastWaves[i] !== 0) {
        this.lastWaves[i] = 0;
        this.tickEls[i].setCssProps({ "--wf-tick-wave": "0" });
      }
    }
  }

  private applyWaveAndHover(pointerY: number): void {
    if (this.tickEls.length === 0) return;
    if (this.cachedTickCenters.length !== this.tickEls.length) {
      this.measureTickCenters();
    }

    const nearest = findNearestTickIndex(this.cachedTickCenters, pointerY);
    const reduced = prefersReducedMotion(this.win);
    if (reduced) {
      this.resetWaveProps();
    } else {
      const weights = computeWaveWeights(this.cachedTickCenters, pointerY);
      for (let i = 0; i < this.tickEls.length; i++) {
        const w = Math.round(weights[i] * 1000) / 1000;
        if (this.lastWaves[i] !== w) {
          this.lastWaves[i] = w;
          this.tickEls[i].setCssProps({ "--wf-tick-wave": String(w) });
        }
      }
    }

    if (nearest !== this.hoveredTickIndex && nearest >= 0) {
      this.hoveredTickIndex = nearest;
      this.syncTickClasses();
      this.renderHoveredPreview();
      this.positionPreviewForHoveredTick();
    } else if (nearest >= 0 && this.previewOpen) {
      this.positionPreviewForHoveredTick();
    }
  }

  private renderHoveredPreview(): void {
    const tick = this.ticks[this.hoveredTickIndex];
    if (!tick) return;
    const preview = this.options.getPreview(tick.row.entry, tick.row.index);
    this.previewTitleEl.setText(preview.title || tick.row.label);
    this.previewBodyEl.setText(preview.excerpt);
    this.previewBodyEl.classList.toggle("is-muted", Boolean(preview.isMuted));
  }

  private positionPreviewForHoveredTick(): void {
    if (this.hoveredTickIndex < 0 || this.hoveredTickIndex >= this.tickEls.length) return;
    if (this.cachedTickCenters.length !== this.tickEls.length) {
      this.measureTickCenters();
    }
    const tickCenterY = this.cachedTickCenters[this.hoveredTickIndex];
    if (!Number.isFinite(tickCenterY)) return;

    const hostRect = this.hostEl.getBoundingClientRect();
    const boundsRect = this.boundsEl.getBoundingClientRect();
    const previewHeight = this.previewEl.offsetHeight || 96;
    const minTop = boundsRect.top + VIEWPORT_PAD_PX;
    const maxTop = Math.max(minTop, boundsRect.bottom - previewHeight - VIEWPORT_PAD_PX);
    const desiredTop = Math.max(minTop, Math.min(maxTop, tickCenterY - previewHeight / 2));
    const offsetY = Math.round(desiredTop - hostRect.top);
    this.previewEl.setCssProps({ "--wf-preview-y": `${offsetY}px` });
  }

  setSide(side: "left" | "right"): void {
    if (this.side === side) return;
    this.side = side;
    this.hostEl.classList.toggle("is-right", side === "right");
  }

  setDisabled(disabled: boolean): void {
    if (this.disabled === disabled) return;
    this.disabled = disabled;
    if (disabled) {
      this.close(false, true);
      this.hostEl.hidden = true;
      return;
    }
    this.syncClasses();
  }

  private syncClasses(): void {
    if (this.disabled) {
      this.hostEl.hidden = true;
    } else if (this.options.initiallyHidden) {
      this.hostEl.hidden = this.entries.length === 0 && !this.modalOpen;
    } else {
      this.hostEl.hidden = false;
    }
    const fullVisible = this.fullOpen || this.pinned || this.modalOpen;
    this.hostEl.classList.toggle("is-preview-open", this.previewOpen && !fullVisible);
    this.hostEl.classList.toggle("is-open", this.fullOpen);
    this.hostEl.classList.toggle("is-pinned", this.pinned);
    this.hostEl.classList.toggle("is-modal-open", this.modalOpen);
    this.pinBtn.classList.toggle("is-active", this.pinned);
    this.pinBtn.setAttribute("aria-pressed", this.pinned ? "true" : "false");
    this.pinBtn.setAttribute("aria-label", t(this.pinned ? "reader.tocUnpin" : "reader.tocPin"));
  }

  private syncTickClasses(): void {
    for (let i = 0; i < this.tickEls.length; i++) {
      const tickEl = this.tickEls[i];
      tickEl.classList.toggle("is-active", i === this.activeTickIndex);
      tickEl.classList.toggle("is-past", this.activeTickIndex >= 0 && i < this.activeTickIndex);
      tickEl.classList.toggle("is-hovered", i === this.hoveredTickIndex);
    }
  }

  setBookmarks(items: readonly TocBookmarkItem[]): void {
    this.bookmarks = items;
    if (this.bookmarksTabBtn) {
      this.bookmarksTabBtn.setText(
        items.length > 0 ? `${t("reader.bookmarksTab")} (${items.length})` : t("reader.bookmarksTab")
      );
    }
    this.renderBookmarksList();
  }

  private switchTab(tab: "toc" | "bookmarks"): void {
    this.activeTab = tab;
    const isToc = tab === "toc";
    this.listEl.hidden = !isToc;
    if (this.bookmarksListEl) this.bookmarksListEl.hidden = isToc;
    this.tocTabBtn?.classList.toggle("is-active", isToc);
    this.tocTabBtn?.setAttribute("aria-selected", isToc ? "true" : "false");
    this.bookmarksTabBtn?.classList.toggle("is-active", !isToc);
    this.bookmarksTabBtn?.setAttribute("aria-selected", !isToc ? "true" : "false");
  }

  private renderBookmarksList(): void {
    if (!this.bookmarksListEl) return;
    this.bookmarksListEl.empty();
    if (this.bookmarks.length === 0) {
      this.bookmarksListEl.createDiv({ cls: "wf-reader-toc-empty", text: t("reader.bookmarksEmpty") });
      return;
    }
    for (const bm of this.bookmarks) {
      const row = this.bookmarksListEl.createDiv({ cls: "wf-toc-bookmark-row" });
      const btn = row.createEl("button", {
        cls: "wf-toc-bookmark-btn",
        text: bm.label,
        attr: { type: "button" },
      });
      btn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        if (!this.pinned) this.close(false);
        this.options.onSelectBookmark?.(bm.id);
      });
      const delBtn = row.createEl("button", {
        cls: "wf-toc-bookmark-del",
        text: "×",
        attr: { type: "button", "aria-label": t("reader.bookmarkDelete") },
      });
      delBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.options.onDeleteBookmark?.(bm.id);
      });
    }
  }

  setEntries(entries: readonly T[], activeIndex: number): void {
    this.entries = entries;
    this.activeHeadingIndex = activeIndex;
    this.selectedIndex = activeIndex >= 0 && activeIndex < entries.length ? activeIndex : 0;

    const rows = normalizeTocRows(entries, t("reader.tocUntitled"));
    this.ticks = buildRailTicks(rows, this.maxTicks);
    this.activeTickIndex = findActiveRailTickIndex(this.ticks, activeIndex);
    this.hoveredTickIndex = -1;
    this.cachedTickCenters = [];
    this.lastWaves = new Array<number>(this.ticks.length).fill(0);

    this.railEl.empty();
    this.tickEls = [];
    this.railEl.classList.toggle("is-dense", this.ticks.length > 22 && this.ticks.length <= 40);
    this.railEl.classList.toggle("is-ultra-dense", this.ticks.length > 40);

    const lenFactors = computeSectionLengthFactors(this.ticks.map((tk) => tk.row.entry.span));
    for (const tickItem of this.ticks) {
      const tickEl = this.railEl.createEl("button", {
        cls: "wf-md-toc-tick",
        attr: {
          type: "button",
          "data-depth": String(tickItem.row.depth),
          "aria-label": tickItem.row.label,
        },
      });
      tickEl.setCssProps({ "--wf-tick-len": String(lenFactors[tickItem.tickIndex] ?? 1) });
      tickEl.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.clearPreviewAndWave();
        if (!this.pinned) this.close(false);
        this.options.onSelect(tickItem.row.entry, tickItem.row.index, evt);
      });
      tickEl.addEventListener("focus", () => {
        if (this.fullOpen || this.pinned || this.modalOpen) return;
        this.hoveredTickIndex = tickItem.tickIndex;
        this.previewOpen = true;
        this.syncTickClasses();
        this.renderHoveredPreview();
        this.positionPreviewForHoveredTick();
        this.syncClasses();
      });
      tickEl.addEventListener("blur", (evt) => {
        const next = evt.relatedTarget instanceof Node ? evt.relatedTarget : null;
        if (!next || !this.hostEl.contains(next)) {
          this.clearPreviewAndWave();
        }
      });
      this.tickEls.push(tickEl);
    }

    this.itemEls = renderTocList(
      this.listEl,
      entries,
      activeIndex,
      (entry, index, evt) => {
        if (!this.pinned) this.close(false);
        this.options.onSelect(entry, index, evt);
      },
      { selectedIndex: this.selectedIndex }
    );

    this.syncTickClasses();
    this.syncClasses();
  }

  updateEntrySpans(entries: readonly T[]): void {
    this.entries = entries;
    const rows = normalizeTocRows(entries, t("reader.tocUntitled"));
    this.ticks = buildRailTicks(rows, this.maxTicks);
    const lenFactors = computeSectionLengthFactors(this.ticks.map((tk) => tk.row.entry.span));
    for (let i = 0; i < this.tickEls.length && i < this.ticks.length; i++) {
      this.tickEls[i].setCssProps({ "--wf-tick-len": String(lenFactors[i] ?? 1) });
    }
  }

  setActiveIndex(activeIndex: number): void {
    this.activeHeadingIndex = activeIndex;
    this.activeTickIndex = findActiveRailTickIndex(this.ticks, activeIndex);
    if (activeIndex >= 0 && activeIndex < this.itemEls.length) {
      this.selectedIndex = activeIndex;
    }
    this.syncTickClasses();
    updateTocActiveState(this.itemEls, activeIndex);
    if (this.isExpanded()) {
      this.scrollActiveIntoView();
    }
  }

  setPinned(pinned: boolean): void {
    if (this.disabled) return;
    if (pinned && this.boundsEl.clientWidth > 0 && this.boundsEl.clientWidth < 800) {
      return;
    }
    this.pinned = pinned;
    this.fullOpen = pinned || this.modalOpen;
    if (pinned) {
      this.previewOpen = false;
      this.modalOpen = false;
      this.resetWaveProps();
      this.hoveredTickIndex = -1;
      this.syncTickClasses();
    }
    this.syncClasses();
    if (pinned) {
      this.scrollActiveIntoView();
    }
  }

  openFullPinned(): void {
    this.clearTimers();
    this.previewOpen = false;
    this.modalOpen = false;
    this.pinned = true;
    this.fullOpen = true;
    this.hoveredTickIndex = -1;
    this.resetWaveProps();
    this.syncTickClasses();
    this.syncClasses();
    this.scrollActiveIntoView();
  }

  openModal(): void {
    if (this.disabled) return;
    this.clearTimers();
    this.previewOpen = false;
    this.fullOpen = true;
    this.modalOpen = true;
    this.hoveredTickIndex = -1;
    this.resetWaveProps();
    this.syncTickClasses();
    this.syncClasses();
    this.selectedIndex = Math.max(0, this.activeHeadingIndex);
    this.syncSelectedItem();
    this.itemEls[this.selectedIndex]?.focus();
  }

  toggleModal(): void {
    if (this.disabled) return;
    if (this.modalOpen || this.pinned) {
      this.close(true, true);
      return;
    }
    this.openModal();
  }

  close(refocus = false, unpin = false): boolean {
    this.clearTimers();
    this.cancelWaveRaf();
    const wasVisible =
      this.modalOpen || this.fullOpen || this.previewOpen || (unpin && this.pinned);
    this.previewOpen = false;
    this.modalOpen = false;
    this.hoveredTickIndex = -1;
    this.resetWaveProps();
    if (unpin) {
      this.pinned = false;
    }
    this.fullOpen = this.pinned;
    this.syncTickClasses();
    this.syncClasses();
    if (wasVisible) {
      this.options.onClose?.(refocus);
    }
    return wasVisible;
  }

  isOpen(): boolean {
    return this.modalOpen || this.fullOpen || this.previewOpen;
  }

  isModalOpen(): boolean {
    return this.modalOpen;
  }

  isPinned(): boolean {
    return this.pinned;
  }

  isExpanded(): boolean {
    return this.modalOpen || this.fullOpen || this.pinned;
  }

  contains(target: EventTarget | null): boolean {
    return target instanceof Node && this.hostEl.contains(target);
  }

  scrollActiveIntoView(): void {
    const idx = this.activeHeadingIndex >= 0 ? this.activeHeadingIndex : this.selectedIndex;
    const targetEl = this.itemEls[idx];
    if (targetEl && typeof targetEl.scrollIntoView === "function") {
      targetEl.scrollIntoView({ block: "nearest" });
    }
  }

  setSelected(index: number): void {
    if (this.itemEls.length === 0) return;
    const clamped = ((index % this.itemEls.length) + this.itemEls.length) % this.itemEls.length;
    this.selectedIndex = clamped;
    this.syncSelectedItem();
  }

  private syncSelectedItem(): void {
    for (let i = 0; i < this.itemEls.length; i++) {
      const active = i === this.selectedIndex;
      this.itemEls[i].classList.toggle("is-selected", active);
      this.itemEls[i].setAttribute("aria-selected", active ? "true" : "false");
    }
    const current = this.itemEls[this.selectedIndex];
    if (current && typeof current.scrollIntoView === "function") {
      current.scrollIntoView({ block: "nearest" });
    }
  }

  handleKey(event: KeyboardEvent): boolean {
    const activeDoc = this.hostEl.ownerDocument;
    const focusInside = this.contains(activeDoc.activeElement);
    if (!this.modalOpen && !this.fullOpen && !this.previewOpen && !focusInside) return false;

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close(true, true);
      return true;
    }
    if (!this.modalOpen && !this.fullOpen && !focusInside) return false;

    if (this.activeTab === "bookmarks" && this.bookmarksListEl) {
      const bmBtns = Array.from(this.bookmarksListEl.querySelectorAll<HTMLButtonElement>("button.wf-toc-bookmark-btn"));
      if (bmBtns.length === 0) return false;
      const curIdx = bmBtns.indexOf(activeDoc.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const nextIdx = curIdx === -1 ? 0 : (curIdx + delta + bmBtns.length) % bmBtns.length;
        bmBtns[nextIdx].focus();
        return true;
      }
      if (event.key === "Enter" && curIdx >= 0) {
        event.preventDefault();
        bmBtns[curIdx].click();
        return true;
      }
      return false;
    }

    if (this.itemEls.length === 0) return false;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      this.setSelected(this.selectedIndex + delta);
      return true;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      this.itemEls[this.selectedIndex]?.click();
      return true;
    }
    return false;
  }

  refreshLabels(): void {
    this.railEl.setAttribute("aria-label", t("reader.tocRailLabel"));
    this.previewEl.setAttribute("aria-label", t("reader.tocTitle"));
    this.previewExpandBtn.setAttribute("aria-label", t("reader.tocExpandFull"));
    this.cardEl.setAttribute("aria-label", t("reader.tocTitle"));
    this.cardTitleEl.setText(t("reader.tocTitle"));
    this.closeBtn.setAttribute("aria-label", t("reader.tocClose"));
    this.syncClasses();
  }

  destroy(): void {
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns.length = 0;
    this.hostEl.remove();
  }
}
