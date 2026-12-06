/**
 * Plan A Left-Edge Ink Rail Table of Contents for Markdown views.
 *
 * Stays visually silent along the left paper margin (clear of centered prose and
 * right-side Tufte marginalia), uses Dock-style proximity waves + a clamped
 * section-excerpt hover preview, expands into Waitforit's full editorial TOC
 * card on demand, and tracks/jumps smoothly in both Reading View and Live Preview.
 */
import { MarkdownView, type EventRef } from "obsidian";
import { t } from "../i18n";
import type WaitforitCompanionPlugin from "../main";
import { cleanHeadingLabel } from "./chapters";
import { TocRailWidget, type TocPreviewData } from "./toc-rail";
import { extractSectionExcerpt, findActiveHeadingIndex } from "./toc-ui";

export interface MarkdownHeadingItem {
  text: string;
  level: number;
  line: number;
  span?: number;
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
  widget: TocRailWidget<MarkdownHeadingItem>;
  headings: MarkdownHeadingItem[];
  signature: string;
  spanSignature: string;
  activeIndex: number;
  previewCache: Map<number, TocPreviewData>;
  scrollRaf: number | null;
  jumpLockUntil: number;
  cleanupFns: Array<() => void>;
}

function normalizeHeading(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function prefersInstantScroll(win: Window): boolean {
  if (win.document.body.classList.contains("e-ink")) return true;
  return Boolean(win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

/** Reads at most `windowLines` starting at `startLine` from raw text without splitting the whole file. */
function sliceLinesWindow(raw: string, startLine: number, windowLines: number): string[] {
  let pos = 0;
  let line = 0;
  while (line < startLine && pos < raw.length) {
    const nl = raw.indexOf("\n", pos);
    if (nl === -1) return [];
    pos = nl + 1;
    line++;
  }
  const out: string[] = [];
  while (out.length < windowLines && pos <= raw.length) {
    const nl = raw.indexOf("\n", pos);
    if (nl === -1) {
      out.push(raw.slice(pos));
      break;
    }
    out.push(raw.slice(pos, nl));
    pos = nl + 1;
  }
  return out;
}

export class MarkdownTocController {
  private readonly attached = new Map<MarkdownView, AttachedMdToc>();
  private readonly eventRefs: EventRef[] = [];
  private metadataCacheRef: EventRef | null = null;
  private refreshRaf: number | null = null;

  constructor(private readonly plugin: WaitforitCompanionPlugin) {}

  mount(): void {
    this.eventRefs.push(
      this.plugin.app.workspace.on("layout-change", () => this.scheduleRefreshAll()),
      this.plugin.app.workspace.on("active-leaf-change", () => this.scheduleRefreshAll()),
      this.plugin.app.workspace.on("file-open", () => this.scheduleRefreshAll())
    );
    this.metadataCacheRef = this.plugin.app.metadataCache.on("changed", (file) => {
      for (const [view, entry] of this.attached) {
        if (view.file === file) {
          this.refreshView(view, entry.widget.isModalOpen());
        }
      }
      this.scheduleRefreshAll();
    });
    this.refreshAll();
  }

  syncEnabled(): void {
    const pos = this.plugin.settings.tocPosition;
    if (pos === "hidden") {
      for (const view of Array.from(this.attached.keys())) {
        this.detachView(view);
      }
      return;
    }
    this.refreshAll();
  }

  refreshLocale(): void {
    for (const [view, entry] of Array.from(this.attached.entries())) {
      const keepModal = entry.widget.isModalOpen();
      const keepPinned = entry.widget.isPinned();
      this.detachView(view);
      this.refreshView(view, keepModal);
      const next = this.attached.get(view);
      if (next && keepPinned) {
        next.widget.setPinned(true);
      }
    }
  }

  toggleActiveCard(): boolean {
    if (this.plugin.settings.tocPosition === "hidden") return false;
    const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || !view.file) return false;

    const existing = this.attached.get(view);
    if (existing && (existing.widget.isModalOpen() || existing.widget.isPinned())) {
      this.closeCard(existing);
      return true;
    }

    this.refreshView(view, true);
    const entry = this.attached.get(view);
    if (!entry) return false;
    this.syncActiveHeading(entry);
    entry.widget.openModal();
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
    const pos = this.plugin.settings.tocPosition;
    if (pos === "hidden") {
      for (const view of Array.from(this.attached.keys())) {
        this.detachView(view);
      }
      return;
    }

    const activeViews = new Set<MarkdownView>();
    for (const leaf of this.plugin.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) continue;
      activeViews.add(view);
      const existing = this.attached.get(view);
      const modalOpen = existing?.widget.isModalOpen() ?? false;
      this.refreshView(view, modalOpen);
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
    const sections = cache?.sections;
    const lastLine = sections && sections.length > 0 ? sections[sections.length - 1].position.end.line : 0;
    return raw.map((h, i) => {
      const startLine = h.position.start.line;
      let nextLine = Math.max(lastLine + 1, startLine + 1);
      for (let j = i + 1; j < raw.length; j++) {
        if (raw[j].level <= h.level) {
          nextLine = raw[j].position.start.line;
          break;
        }
      }
      return {
        text: cleanHeadingLabel(h.heading),
        level: h.level,
        line: startLine,
        span: Math.max(1, nextLine - startLine),
      };
    });
  }

  private refreshView(view: MarkdownView, forceMountForModal = false): void {
    if (!view.file || !view.contentEl) {
      this.detachView(view);
      return;
    }
    const pos = this.plugin.settings.tocPosition;
    if (pos === "hidden") {
      this.detachView(view);
      return;
    }

    const headings = this.extractHeadings(view);
    if (headings.length === 0 && !forceMountForModal) {
      this.detachView(view);
      return;
    }

    const sig = `${view.file.path}:${headings.map((h) => `${h.level}:${h.line}:${h.text}`).join("|")}`;
    const spanSig = headings.map((h) => h.span ?? 0).join(",");
    let entry = this.attached.get(view);
    if (entry && !entry.widget.hostEl.isConnected) {
      this.detachView(view);
      entry = undefined;
    }
    if (!entry) {
      entry = this.createEntry(view);
      this.attached.set(view, entry);
    }
    entry.widget.setSide(pos);

    if (entry.signature !== sig) {
      entry.signature = sig;
      entry.spanSignature = spanSig;
      entry.headings = headings;
      entry.previewCache.clear();
      entry.activeIndex = this.computeActiveHeadingIndex(entry);
      entry.widget.setEntries(headings, entry.activeIndex);
    } else {
      if (entry.spanSignature !== spanSig) {
        entry.spanSignature = spanSig;
        entry.headings = headings;
        entry.widget.updateEntrySpans(headings);
      }
      this.syncActiveHeading(entry);
    }
  }

  private createEntry(view: MarkdownView): AttachedMdToc {
    const win = view.containerEl.win;
    const doc = win.document;

    let entry!: AttachedMdToc;
    const widget = new TocRailWidget<MarkdownHeadingItem>({
      parentEl: view.contentEl,
      boundsEl: view.contentEl,
      cardClass: "wf-toc-card",
      listClass: "wf-reader-toc-list",
      side: this.plugin.settings.tocPosition === "right" ? "right" : "left",
      onSelect: (_heading, index) => {
        this.jumpToHeading(entry, index);
        if (entry.widget.isModalOpen()) {
          this.closeCard(entry);
        }
      },
      getPreview: (heading, index) => this.getSectionPreview(entry, heading, index),
      onClose: () => {
        if (this.plugin.settings.tocPosition === "hidden") {
          this.detachView(view);
        }
      },
    });

    entry = {
      view,
      widget,
      headings: [],
      signature: "",
      spanSignature: "",
      activeIndex: -1,
      previewCache: new Map(),
      scrollRaf: null,
      jumpLockUntil: 0,
      cleanupFns: [],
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
      if (!widget.isExpanded()) return;
      widget.handleKey(evt);
    };

    const onDocPointerDown = (evt: PointerEvent) => {
      if (!widget.isModalOpen()) return;
      if (widget.contains(evt.target)) return;
      this.closeCard(entry);
    };

    const onDocKeyDown = (evt: KeyboardEvent) => {
      if (evt.key !== "Escape") return;
      if (widget.isModalOpen() || widget.isPinned()) {
        evt.preventDefault();
        this.closeCard(entry);
      }
    };

    widget.cardEl.addEventListener("keydown", onCardKeyDown);
    view.contentEl.addEventListener("scroll", onScrollCapture, { capture: true, passive: true });
    doc.addEventListener("pointerdown", onDocPointerDown, true);
    doc.addEventListener("keydown", onDocKeyDown, true);

    entry.cleanupFns.push(() => {
      if (entry.scrollRaf !== null) {
        win.cancelAnimationFrame(entry.scrollRaf);
        entry.scrollRaf = null;
      }
      widget.cardEl.removeEventListener("keydown", onCardKeyDown);
      view.contentEl.removeEventListener("scroll", onScrollCapture, { capture: true });
      doc.removeEventListener("pointerdown", onDocPointerDown, true);
      doc.removeEventListener("keydown", onDocKeyDown, true);
    });

    return entry;
  }

  private getSectionPreview(
    entry: AttachedMdToc,
    heading: MarkdownHeadingItem,
    index: number
  ): TocPreviewData {
    const cached = entry.previewCache.get(index);
    if (cached) return cached;

    const title = heading.text.trim() || t("reader.tocUntitled");
    const { view } = entry;
    const editor = view.editor;
    let result: TocPreviewData | null = null;

    if (editor && editor.lineCount() > heading.line) {
      const lineCount = editor.lineCount();
      const extracted = extractSectionExcerpt(
        (n) => (n >= 0 && n < lineCount ? editor.getLine(n) : undefined),
        lineCount,
        heading.line,
        { headingLevel: heading.level }
      );
      result = { title, excerpt: extracted.text, isMuted: extracted.isMuted };
    } else if (typeof view.data === "string" && view.data.length > 0) {
      const windowLines = sliceLinesWindow(view.data, heading.line, 20);
      const extracted = extractSectionExcerpt(
        (n) => windowLines[n - heading.line],
        heading.line + windowLines.length,
        heading.line,
        { headingLevel: heading.level }
      );
      result = { title, excerpt: extracted.text, isMuted: extracted.isMuted };
    } else {
      const el = this.resolvePreviewHeadingEl(view, index, heading);
      if (el) {
        const chunks: string[] = [];
        let cursor = el.nextElementSibling;
        while (cursor && chunks.length < 3) {
          if (/^H[1-6]$/.test(cursor.tagName)) break;
          const txt = (cursor.textContent ?? "").replace(/\s+/g, " ").trim();
          if (txt) chunks.push(txt);
          cursor = cursor.nextElementSibling;
        }
        const joined = chunks.join(" ").trim();
        result = joined
          ? {
              title,
              excerpt: joined.length > 150 ? `${joined.slice(0, 149).trimEnd()}…` : joined,
              isMuted: false,
            }
          : { title, excerpt: t("reader.tocEmptySection"), isMuted: true };
      }
    }

    const finalResult = result ?? {
      title,
      excerpt: t("reader.tocEmptySection"),
      isMuted: true,
    };
    entry.previewCache.set(index, finalResult);
    return finalResult;
  }

  private closeCard(entry: AttachedMdToc): void {
    entry.widget.close(false, true);
    if (this.plugin.settings.tocPosition === "hidden") {
      this.detachView(entry.view);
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
    entry.widget.setActiveIndex(nextIdx);
  }

  private jumpToHeading(entry: AttachedMdToc, index: number): void {
    const heading = entry.headings[index];
    if (!heading) return;

    const { view } = entry;
    const win = view.containerEl.win;
    const behavior: ScrollBehavior = prefersInstantScroll(win) ? "auto" : "smooth";
    entry.jumpLockUntil = Date.now() + (behavior === "smooth" ? 680 : 120);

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
    entry.widget.setActiveIndex(index);
  }

  private detachView(view: MarkdownView): void {
    const entry = this.attached.get(view);
    if (!entry) return;
    this.attached.delete(view);
    for (const fn of entry.cleanupFns) fn();
    entry.widget.destroy();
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
    if (this.metadataCacheRef) {
      this.plugin.app.metadataCache.offref(this.metadataCacheRef);
      this.metadataCacheRef = null;
    }
    for (const view of Array.from(this.attached.keys())) {
      this.detachView(view);
    }
  }
}
