/**
 * Plan A Left-Edge Ink Rail Table of Contents for Markdown views.
 *
 * Stays visually silent along the left paper margin (clear of centered prose and
 * right-side Tufte marginalia), expands into Waitforit's shared editorial TOC card
 * on hover or pin, and tracks/jumps smoothly in both Reading View and Live Preview.
 */
import { MarkdownView, setIcon, type EventRef } from "obsidian";
import { t } from "../i18n";
import type WaitforitCompanionPlugin from "../main";
import { cleanHeadingLabel } from "./chapters";
import {
  findActiveHeadingIndex,
  normalizeTocRows,
  renderTocList,
  updateTocActiveState,
} from "./toc-ui";

export interface MarkdownHeadingItem {
  text: string;
  level: number;
  line: number;
}

interface CmEditorLike {
  state: {
    doc: {
      lines: number;
      line: (n: number) => { from: number; number: number };
      lineAt: (pos: number) => { number: number };
    };
  };
  lineBlockAt: (pos: number) => { top: number };
  lineBlockAtHeight?: (height: number) => { from: number };
}

interface AttachedMdToc {
  view: MarkdownView;
  host: HTMLDivElement;
  rail: HTMLDivElement;
  card: HTMLDivElement;
  listEl: HTMLDivElement;
  pinBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
  ticks: HTMLButtonElement[];
  itemButtons: HTMLButtonElement[];
  headings: MarkdownHeadingItem[];
  signature: string;
  activeIndex: number;
  selectedIndex: number;
  openTimer: number | null;
  closeTimer: number | null;
  scrollRaf: number | null;
  jumpLockUntil: number;
  cleanupFns: Array<() => void>;
}

const HOVER_OPEN_DELAY_MS = 75;
const HOVER_CLOSE_DELAY_MS = 210;

function normalizeHeading(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function prefersInstantScroll(win: Window): boolean {
  if (document.body.classList.contains("e-ink")) return true;
  return Boolean(win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

export class MarkdownTocController {
  private readonly attached = new Map<MarkdownView, AttachedMdToc>();
  private readonly eventRefs: EventRef[] = [];
  private refreshRaf: number | null = null;

  constructor(private readonly plugin: WaitforitCompanionPlugin) {}

  mount(): void {
    this.eventRefs.push(
      this.plugin.app.workspace.on("layout-change", () => this.scheduleRefreshAll()),
      this.plugin.app.workspace.on("active-leaf-change", () => this.scheduleRefreshAll()),
      this.plugin.app.workspace.on("file-open", () => this.scheduleRefreshAll()),
      this.plugin.app.metadataCache.on("changed", (file) => {
        for (const [view, entry] of this.attached) {
          if (view.file === file) {
            this.refreshView(view, entry.host.classList.contains("is-modal-open"));
          }
        }
        this.scheduleRefreshAll();
      })
    );
    this.refreshAll();
  }

  syncEnabled(): void {
    if (!this.plugin.settings.enableMarkdownToc) {
      for (const [view, entry] of Array.from(this.attached.entries())) {
        if (!entry.host.classList.contains("is-modal-open")) {
          this.detachView(view);
        }
      }
      return;
    }
    this.refreshAll();
  }

  refreshLocale(): void {
    for (const [view, entry] of Array.from(this.attached.entries())) {
      const keepOpen = entry.host.classList.contains("is-modal-open");
      const keepPinned = entry.host.classList.contains("is-pinned");
      this.detachView(view);
      this.refreshView(view, keepOpen);
      const next = this.attached.get(view);
      if (next && keepPinned) {
        this.setPinned(next, true);
      }
    }
  }

  toggleActiveCard(): boolean {
    const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || !view.file) return false;

    const existing = this.attached.get(view);
    if (existing && (existing.host.classList.contains("is-modal-open") || existing.host.classList.contains("is-pinned"))) {
      this.closeCard(existing);
      return true;
    }

    this.refreshView(view, true);
    const entry = this.attached.get(view);
    if (!entry) return false;
    entry.host.classList.add("is-modal-open", "is-open");
    this.syncActiveHeading(entry);
    entry.selectedIndex = Math.max(0, entry.activeIndex);
    this.syncSelectedItem(entry);
    entry.itemButtons[entry.selectedIndex]?.focus();
    return true;
  }

  scheduleRefreshAll(): void {
    if (this.refreshRaf !== null) return;
    this.refreshRaf = window.requestAnimationFrame(() => {
      this.refreshRaf = null;
      this.refreshAll();
    });
  }

  refreshAll(): void {
    const activeViews = new Set<MarkdownView>();
    for (const leaf of this.plugin.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) continue;
      activeViews.add(view);
      const existing = this.attached.get(view);
      const modalOpen = existing?.host.classList.contains("is-modal-open") ?? false;
      if (this.plugin.settings.enableMarkdownToc || modalOpen) {
        this.refreshView(view, modalOpen);
      }
    }

    for (const view of Array.from(this.attached.keys())) {
      if (!activeViews.has(view)) {
        this.detachView(view);
      }
    }
  }

  private extractHeadings(view: MarkdownView): MarkdownHeadingItem[] {
    if (!view.file) return [];
    const cache = this.plugin.app.metadataCache.getFileCache(view.file);
    const raw = cache?.headings;
    if (!raw || raw.length === 0) return [];
    return raw.map((h) => ({
      text: cleanHeadingLabel(h.heading),
      level: h.level,
      line: h.position.start.line,
    }));
  }

  private refreshView(view: MarkdownView, forceMountForModal = false): void {
    if (!view.file || !view.contentEl) {
      this.detachView(view);
      return;
    }
    if (!this.plugin.settings.enableMarkdownToc && !forceMountForModal) {
      this.detachView(view);
      return;
    }

    const headings = this.extractHeadings(view);
    if (headings.length === 0 && !forceMountForModal) {
      this.detachView(view);
      return;
    }

    const sig = `${view.file.path}:${headings.map((h) => `${h.level}:${h.line}:${h.text}`).join("|")}`;
    let entry = this.attached.get(view);
    if (entry && !entry.host.isConnected) {
      this.detachView(view);
      entry = undefined;
    }
    if (!entry) {
      entry = this.createEntry(view);
      this.attached.set(view, entry);
    }

    if (entry.signature !== sig) {
      entry.signature = sig;
      entry.headings = headings;
      this.rebuildRailAndCard(entry);
    }
    this.syncActiveHeading(entry);
  }

  private createEntry(view: MarkdownView): AttachedMdToc {
    const win = view.containerEl.win;
    const doc = win.document;
    const host = view.contentEl.createDiv({ cls: "wf-md-toc-host" });
    const rail = host.createDiv({
      cls: "wf-md-toc-rail",
      attr: { role: "navigation", "aria-label": t("reader.tocRailLabel") },
    });

    const card = host.createDiv({
      cls: "wf-md-toc-card wf-toc-card",
      attr: { role: "dialog", "aria-label": t("reader.tocTitle") },
    });
    const head = card.createDiv({ cls: "wf-toc-card-head" });
    head.createSpan({ cls: "wf-toc-card-title", text: t("reader.tocTitle") });

    const headActions = head.createDiv({ cls: "wf-md-toc-head-actions" });
    const pinBtn = headActions.createEl("button", {
      cls: "wf-md-toc-pin clickable-icon",
      attr: { type: "button", "aria-label": t("reader.tocPin"), "aria-pressed": "false" },
    });
    setIcon(pinBtn, "pin");

    const closeBtn = headActions.createEl("button", {
      cls: "wf-reader-overlay-close clickable-icon",
      text: "×",
      attr: { type: "button", "aria-label": t("reader.tocClose") },
    });

    const listEl = card.createDiv({
      cls: "wf-reader-toc-list wf-toc-list",
      attr: { role: "listbox" },
    });

    const entry: AttachedMdToc = {
      view,
      host,
      rail,
      card,
      listEl,
      pinBtn,
      closeBtn,
      ticks: [],
      itemButtons: [],
      headings: [],
      signature: "",
      activeIndex: -1,
      selectedIndex: 0,
      openTimer: null,
      closeTimer: null,
      scrollRaf: null,
      jumpLockUntil: 0,
      cleanupFns: [],
    };

    const clearHoverTimers = () => {
      if (entry.openTimer !== null) {
        win.clearTimeout(entry.openTimer);
        entry.openTimer = null;
      }
      if (entry.closeTimer !== null) {
        win.clearTimeout(entry.closeTimer);
        entry.closeTimer = null;
      }
    };

    const onMouseEnter = () => {
      clearHoverTimers();
      if (host.classList.contains("is-open")) return;
      entry.openTimer = win.setTimeout(() => {
        entry.openTimer = null;
        this.syncActiveHeading(entry);
        host.classList.add("is-open");
        this.scrollActiveIntoCard(entry);
      }, HOVER_OPEN_DELAY_MS);
    };

    const onMouseLeave = () => {
      clearHoverTimers();
      if (host.classList.contains("is-pinned") || host.classList.contains("is-modal-open")) return;
      entry.closeTimer = win.setTimeout(() => {
        entry.closeTimer = null;
        host.classList.remove("is-open");
      }, HOVER_CLOSE_DELAY_MS);
    };

    const onPinClick = (evt: MouseEvent) => {
      evt.stopPropagation();
      const nextPinned = !host.classList.contains("is-pinned");
      this.setPinned(entry, nextPinned);
    };

    const onCloseClick = (evt: MouseEvent) => {
      evt.stopPropagation();
      this.closeCard(entry);
    };

    const onScrollCapture = (evt: Event) => {
      const target = evt.target instanceof HTMLElement ? evt.target : null;
      if (!target || !target.matches(".markdown-preview-view, .cm-scroller")) return;
      if (target.closest(".markdown-embed, .hover-popover, .popover")) return;
      if (Date.now() < entry.jumpLockUntil) return;
      if (entry.scrollRaf !== null) return;
      entry.scrollRaf = win.requestAnimationFrame(() => {
        entry.scrollRaf = null;
        this.syncActiveHeading(entry);
      });
    };

    const onCardKeyDown = (evt: KeyboardEvent) => {
      if (!host.classList.contains("is-open")) return;
      if (evt.key === "Escape") {
        evt.preventDefault();
        evt.stopPropagation();
        this.closeCard(entry);
        return;
      }
      if (entry.itemButtons.length === 0) return;
      if (evt.key === "ArrowDown" || evt.key === "ArrowUp") {
        evt.preventDefault();
        const delta = evt.key === "ArrowDown" ? 1 : -1;
        entry.selectedIndex =
          (entry.selectedIndex + delta + entry.itemButtons.length) % entry.itemButtons.length;
        this.syncSelectedItem(entry);
      } else if (evt.key === "Enter") {
        evt.preventDefault();
        entry.itemButtons[entry.selectedIndex]?.click();
      }
    };

    const onDocPointerDown = (evt: PointerEvent) => {
      if (!host.classList.contains("is-modal-open")) return;
      const target = evt.target instanceof Node ? evt.target : null;
      if (target && host.contains(target)) return;
      this.closeCard(entry);
    };

    const onDocKeyDown = (evt: KeyboardEvent) => {
      if (evt.key !== "Escape") return;
      if (host.classList.contains("is-modal-open") || host.classList.contains("is-pinned")) {
        evt.preventDefault();
        this.closeCard(entry);
      }
    };

    host.addEventListener("mouseenter", onMouseEnter);
    host.addEventListener("mouseleave", onMouseLeave);
    pinBtn.addEventListener("click", onPinClick);
    closeBtn.addEventListener("click", onCloseClick);
    card.addEventListener("keydown", onCardKeyDown);
    view.contentEl.addEventListener("scroll", onScrollCapture, { capture: true, passive: true });
    doc.addEventListener("pointerdown", onDocPointerDown, true);
    doc.addEventListener("keydown", onDocKeyDown, true);

    entry.cleanupFns.push(() => {
      clearHoverTimers();
      if (entry.scrollRaf !== null) {
        win.cancelAnimationFrame(entry.scrollRaf);
        entry.scrollRaf = null;
      }
      host.removeEventListener("mouseenter", onMouseEnter);
      host.removeEventListener("mouseleave", onMouseLeave);
      pinBtn.removeEventListener("click", onPinClick);
      closeBtn.removeEventListener("click", onCloseClick);
      card.removeEventListener("keydown", onCardKeyDown);
      view.contentEl.removeEventListener("scroll", onScrollCapture, { capture: true });
      doc.removeEventListener("pointerdown", onDocPointerDown, true);
      doc.removeEventListener("keydown", onDocKeyDown, true);
    });

    return entry;
  }

  private setPinned(entry: AttachedMdToc, pinned: boolean): void {
    entry.host.classList.toggle("is-pinned", pinned);
    entry.host.classList.toggle("is-open", pinned || entry.host.classList.contains("is-modal-open"));
    entry.pinBtn.classList.toggle("is-active", pinned);
    entry.pinBtn.setAttribute("aria-pressed", pinned ? "true" : "false");
    entry.pinBtn.setAttribute("aria-label", pinned ? t("reader.tocUnpin") : t("reader.tocPin"));
    if (pinned) this.scrollActiveIntoCard(entry);
  }

  private closeCard(entry: AttachedMdToc): void {
    entry.host.classList.remove("is-modal-open", "is-open");
    this.setPinned(entry, false);
    if (!this.plugin.settings.enableMarkdownToc) {
      this.detachView(entry.view);
    }
  }

  private rebuildRailAndCard(entry: AttachedMdToc): void {
    entry.rail.empty();
    entry.ticks = [];
    const normalized = normalizeTocRows(entry.headings);
    entry.rail.classList.toggle("is-dense", normalized.length > 22);

    for (const row of normalized) {
      const tick = entry.rail.createEl("button", {
        cls: "wf-md-toc-tick",
        attr: {
          type: "button",
          "data-depth": String(row.depth),
          "aria-label": row.label,
        },
      });
      tick.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.jumpToHeading(entry, row.index);
      });
      entry.ticks.push(tick);
    }

    entry.itemButtons = renderTocList(
      entry.listEl,
      entry.headings,
      entry.activeIndex,
      (_item, index) => {
        this.jumpToHeading(entry, index);
        if (entry.host.classList.contains("is-modal-open")) {
          this.closeCard(entry);
        }
      },
      { selectedIndex: entry.activeIndex >= 0 ? entry.activeIndex : 0 }
    );
  }

  private syncSelectedItem(entry: AttachedMdToc): void {
    for (let i = 0; i < entry.itemButtons.length; i++) {
      const active = i === entry.selectedIndex;
      entry.itemButtons[i].classList.toggle("is-selected", active);
      entry.itemButtons[i].setAttribute("aria-selected", active ? "true" : "false");
    }
    const target = entry.itemButtons[entry.selectedIndex];
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  }

  private scrollActiveIntoCard(entry: AttachedMdToc): void {
    const idx = entry.activeIndex >= 0 ? entry.activeIndex : 0;
    const target = entry.itemButtons[idx];
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  }

  private getRenderedPreviewHeadings(view: MarkdownView): HTMLElement[] {
    const sizer = view.contentEl.querySelector<HTMLElement>(
      ".markdown-reading-view .markdown-preview-sizer"
    );
    if (!sizer) return [];
    return Array.from(sizer.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")).filter(
      (el) => !el.closest(".markdown-embed, .callout, blockquote")
    );
  }

  private resolvePreviewHeadingEl(
    view: MarkdownView,
    index: number,
    heading: MarkdownHeadingItem
  ): HTMLElement | null {
    const els = this.getRenderedPreviewHeadings(view);
    if (els.length === 0) return null;
    const want = normalizeHeading(heading.text);
    if (want) {
      let best: HTMLElement | null = null;
      let bestDistance = Infinity;
      for (let i = 0; i < els.length; i++) {
        if (normalizeHeading(els[i].textContent ?? "") !== want) continue;
        const dist = Math.abs(i - index);
        if (dist < bestDistance) {
          bestDistance = dist;
          best = els[i];
        }
      }
      if (best) return best;
    }
    return els[index] ?? null;
  }

  private computeActiveHeadingIndex(entry: AttachedMdToc): number {
    if (entry.headings.length === 0) return -1;
    const { view, headings } = entry;
    const mode = view.getMode();

    if (mode === "preview") {
      const scroller = view.contentEl.querySelector<HTMLElement>(
        ".markdown-reading-view .markdown-preview-view"
      );
      if (scroller) {
        const scrollerRect = scroller.getBoundingClientRect();
        const rendered = this.getRenderedPreviewHeadings(view);
        if (rendered.length === headings.length && rendered.length > 0) {
          let active = 0;
          for (let i = 0; i < rendered.length; i++) {
            if (rendered[i].getBoundingClientRect().top <= scrollerRect.top + 96) {
              active = i;
            } else {
              break;
            }
          }
          return active;
        }
        const totalScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
        const ratio = Math.max(0, Math.min(1, scroller.scrollTop / totalScroll));
        const maxLine = headings[headings.length - 1]?.line ?? 0;
        return findActiveHeadingIndex(headings, Math.round(ratio * maxLine));
      }
    }

    // Live Preview / Source mode
    const scroller = view.contentEl.querySelector<HTMLElement>(
      ".markdown-source-view .cm-scroller"
    );
    const editor = view.editor;
    if (editor && scroller) {
      const cm = (editor as unknown as { cm?: CmEditorLike }).cm;
      if (cm && typeof cm.lineBlockAtHeight === "function") {
        try {
          const block = cm.lineBlockAtHeight(scroller.scrollTop + 48);
          const topLine = cm.state.doc.lineAt(block.from).number - 1;
          return findActiveHeadingIndex(headings, topLine + 1);
        } catch {
          // Fall through to scroll ratio estimate
        }
      }
      const totalScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
      const ratio = Math.max(0, Math.min(1, scroller.scrollTop / totalScroll));
      const approxLine = Math.round(ratio * Math.max(1, editor.lineCount() - 1));
      return findActiveHeadingIndex(headings, approxLine + 1);
    }

    return 0;
  }

  private syncActiveHeading(entry: AttachedMdToc): void {
    const nextIdx = this.computeActiveHeadingIndex(entry);
    if (nextIdx === entry.activeIndex) return;
    entry.activeIndex = nextIdx;
    for (let i = 0; i < entry.ticks.length; i++) {
      entry.ticks[i].classList.toggle("is-active", i === nextIdx);
    }
    updateTocActiveState(entry.itemButtons, nextIdx);
  }

  private jumpToHeading(entry: AttachedMdToc, index: number): void {
    const heading = entry.headings[index];
    if (!heading) return;

    const { view } = entry;
    const win = view.containerEl.win;
    const behavior: ScrollBehavior = prefersInstantScroll(win) ? "auto" : "smooth";
    entry.jumpLockUntil = Date.now() + (behavior === "smooth" ? 420 : 120);

    if (view.getMode() === "preview") {
      const scroller = view.contentEl.querySelector<HTMLElement>(
        ".markdown-reading-view .markdown-preview-view"
      );
      const targetEl = this.resolvePreviewHeadingEl(view, index, heading);
      if (scroller && targetEl) {
        const scrollerRect = scroller.getBoundingClientRect();
        const elRect = targetEl.getBoundingClientRect();
        const targetTop = Math.max(0, scroller.scrollTop + (elRect.top - scrollerRect.top) - 24);
        scroller.scrollTo({ top: targetTop, behavior });
      } else if (view.file) {
        void view.leaf.openFile(view.file, { eState: { line: heading.line } });
      }
    } else if (view.editor) {
      const editor = view.editor;
      const scroller = view.contentEl.querySelector<HTMLElement>(
        ".markdown-source-view .cm-scroller"
      );
      const cm = (editor as unknown as { cm?: CmEditorLike }).cm;
      const targetPos = { line: heading.line, ch: 0 };
      editor.setCursor(targetPos);
      // Scroll via Obsidian/CM6 first so virtualized tall embeds/SVGs measure accurately.
      editor.scrollIntoView({ from: targetPos, to: targetPos }, true);
      if (scroller && cm) {
        win.requestAnimationFrame(() => {
          try {
            const lineNum = Math.max(1, Math.min(cm.state.doc.lines, heading.line + 1));
            const block = cm.lineBlockAt(cm.state.doc.line(lineNum).from);
            scroller.scrollTo({ top: Math.max(0, block.top - 24), behavior });
          } catch {
            // Keep scrollIntoView position
          }
        });
      }
    }

    entry.activeIndex = index;
    entry.selectedIndex = index;
    for (let i = 0; i < entry.ticks.length; i++) {
      entry.ticks[i].classList.toggle("is-active", i === index);
    }
    updateTocActiveState(entry.itemButtons, index);
    this.syncSelectedItem(entry);
  }

  private detachView(view: MarkdownView): void {
    const entry = this.attached.get(view);
    if (!entry) return;
    this.attached.delete(view);
    for (const fn of entry.cleanupFns) fn();
    entry.host.remove();
  }

  destroy(): void {
    if (this.refreshRaf !== null) {
      window.cancelAnimationFrame(this.refreshRaf);
      this.refreshRaf = null;
    }
    for (const ref of this.eventRefs) {
      this.plugin.app.workspace.offref(ref);
    }
    this.eventRefs.length = 0;
    for (const view of Array.from(this.attached.keys())) {
      this.detachView(view);
    }
  }
}
