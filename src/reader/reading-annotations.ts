import { renderDetachedAnnotations } from "./annotation-store";
import type { DetachedAnnotationRecord as Detached } from "../storage";
/**
 * Shared annotation session controller & built-in Reading View integration.
 * Powers selection floating bars, collapsible top brush toolbars, inline
 * footnote note popovers, and right-click context menus in both BookReaderView
 * and Obsidian's built-in Markdown Reading View (`mode === "preview"`).
 */
import { MarkdownView, Notice, Platform, TFile, type EventRef } from "obsidian";
import { t } from "../i18n";
import type WaitforitCompanionPlugin from "../main";
import {
  addFootnoteAnnotation,
  applyHighlight,
  applyUnderline,
  buildMarkdownSourceMap,
  deleteFootnoteAnnotation,
  inspectAnnotationState,
  matchSelectionInSource,
  removeHighlight,
  removeUnderline,
  updateFootnoteAnnotation,
  type AnnotationHostAdapter,
  type HighlightColor,
  type SourceRangeMatch,
} from "./annotations";
import {
  AnnotationFloatBar,
  AnnotationNotePopover,
  AnnotationTopBar,
  extractSelectionFromContainer,
  inspectContextTarget,
  showAnnotationContextMenu,
  type ExtractedSelection,
  type ReaderToolMode,
} from "./annotation-ui";
import { AnnotationDrawer } from "./annotation-drawer";
import { exportAnnotationsDigest } from "./digest-export";
import { parseFootnoteMeta, resolveFootnoteFromMeta } from "./footnotes";
import { stripFrontmatter } from "./markdown-utils";
import { extractFootnoteRefDescriptor } from "./sidenotes";

export interface AnnotationSessionOptions {
  plugin: WaitforitCompanionPlugin;
  hostEl: HTMLElement;
  adapter: AnnotationHostAdapter;
  /** All notes backing the current book; defaults to the adapter's single file. */
  getFiles?: () => readonly TFile[];
  /** Overrides the drawer export button (used for whole-book digests). */
  exportDigest?: () => void;
}

/**
 * Coordinates the top brush bar, floating selection bar, note popover, and
 * right-click menu over a single reading surface.
 */
export class AnnotationSession {
  readonly topBar: AnnotationTopBar;
  readonly floatBar: AnnotationFloatBar;
  readonly notePopover: AnnotationNotePopover;
  readonly drawer: AnnotationDrawer;

  private activeSelection: ExtractedSelection | null = null;
  private selectionTimer: number | null = null;
  private mutating = false;

  constructor(private readonly opts: AnnotationSessionOptions) {
    this.topBar = new AnnotationTopBar(
      opts.hostEl,
      {
        onToggleExpand: (expanded) => {
          opts.plugin.settings.annotationToolbarExpanded = expanded;
          void opts.plugin.saveSettings();
          opts.plugin.syncAnnotationToolbars();
        },
        onModeChange: () => {
          this.floatBar.hide();
        },
        onBrushColorChange: (color) => {
          opts.plugin.settings.annotationBrushColor = color;
          void opts.plugin.saveSettings();
          opts.plugin.syncAnnotationToolbars();
        },
        onToggleDrawer: () => {
          this.toggleDrawer();
        },
        onStateChange: ({ enabled, expanded, mode }) => {
          opts.adapter.onToolbarStateChange?.(enabled && (expanded || mode !== "browse"), enabled);
        },
      },
      {
        enabled: opts.plugin.settings.enableReadingAnnotations,
        expanded: opts.plugin.settings.annotationToolbarExpanded,
        brushColor: opts.plugin.settings.annotationBrushColor,
      }
    );

    this.floatBar = new AnnotationFloatBar(opts.hostEl, {
      onCopy: () => {
        const sel = this.activeSelection;
        if (sel) void this.copySelection(sel);
      },
      onHighlight: (color, activeColor) => {
        const sel = this.activeSelection;
        if (!sel) return;
        if (activeColor === color) void this.clearHighlight(sel);
        else void this.highlightSelection(sel, color);
      },
      onUnderline: (active) => {
        const sel = this.activeSelection;
        if (!sel) return;
        void this.toggleUnderline(sel, active);
      },
      onAnnotate: () => {
        const sel = this.activeSelection;
        if (sel) this.openCreateNotePopover(sel);
      },
      onClear: () => {
        const sel = this.activeSelection;
        if (sel) void this.clearAllMarks(sel);
      },
    });

    this.notePopover = new AnnotationNotePopover(opts.hostEl);
    this.drawer = new AnnotationDrawer({
      app: opts.plugin.app,
      hostEl: opts.hostEl,
      adapter: opts.adapter,
      mutateFile: async (file, updater) => this.mutateFile(file, (raw) => updater(raw) ?? raw),
      getFiles: opts.getFiles,
      detached: file => opts.plugin.settings.noteWritePolicy === "inline" ? null : opts.plugin.detachedStore(file.path, opts.plugin.settings.noteWritePolicy),
      afterDetachedChange: () => this.renderDetached(),
      onExportDigest: () => {
        if (opts.exportDigest) {
          opts.exportDigest();
          return;
        }
        const file = opts.adapter.getFile();
        if (file) void exportAnnotationsDigest(opts.plugin.app, file, opts.plugin.settings.digestFolder);
      },
      onStateChange: (open) => {
        this.topBar.setDrawerOpen(open);
      },
    });
  }

  async renderDetached(): Promise<void> {
    const root = this.opts.adapter.getContainerEl();
    if (!root) { return; }
    const sections = Array.from(root.querySelectorAll<HTMLElement>(".wf-book-section"));
    for (const el of sections.length ? sections : [root]) {
      const file = this.opts.adapter.getFile(el);
      const policy = this.opts.plugin.settings.noteWritePolicy;
      const records = file && policy !== "inline" ? await this.opts.plugin.detachedStore(file.path, policy).list() : [];
      if (file !== this.opts.adapter.getFile(el) || policy !== this.opts.plugin.settings.noteWritePolicy) { return; }
      renderDetachedAnnotations(el, records, (record, marker) => {
        if (!file || policy === "inline") { return; }
        const change = async (text?: string) => {
          if (policy !== this.opts.plugin.settings.noteWritePolicy) { return; }
          await this.opts.plugin.detachedStore(file.path, policy).update(items => items.flatMap(item =>
            item.id !== record.id ? [item] : text === undefined ? [] : [{ ...item, noteText: text, updatedAt: Date.now() }]));
          await this.renderDetached();
          await this.drawer.refreshIfOpen();
        };
        this.notePopover.open({ mode: "edit", anchorRect: marker.getBoundingClientRect(), quote: record.anchor.quote,
          initialText: record.noteText ?? "", onSave: text => change(text), onDelete: () => change(), onClose: () => this.opts.adapter.focus?.() });
      });
    }
  }

  private async detachedSelection(sel: ExtractedSelection, kind: Detached["kind"] | "all", remove = false,
    color?: HighlightColor, noteText?: string, alsoHighlight?: HighlightColor): Promise<boolean> {
    const policy = this.opts.plugin.settings.noteWritePolicy;
    if (policy === "inline") { return false; }
    const file = this.opts.adapter.getFile(sel.range.startContainer);
    if (!file) { return true; }
    const { selected: quote, prefix, hint } = sel.query;
    const anchor = { v: 1 as const, quote, prefix, hint };
    const now = Date.now();
    await this.opts.plugin.detachedStore(file.path, policy).update(items => {
      const next = items.filter(item => !(item.anchor.quote === quote && item.anchor.prefix === prefix &&
        (item.kind === kind || (kind === "all" && item.kind !== "note"))));
      if (!remove && kind !== "all") {
        next.push({ id: crypto.randomUUID(), kind, color, noteText, filePath: file.path, anchor, createdAt: now, updatedAt: now });
      }
      if (alsoHighlight) {
        next.push({ id: crypto.randomUUID(), kind: "highlight", color: alsoHighlight, filePath: file.path, anchor, createdAt: now, updatedAt: now });
      }
      return next;
    });
    this.floatBar.hide();
    this.clearBrowserSelection();
    await this.renderDetached();
    await this.drawer.refreshIfOpen();
    return true;
  }

  private get win(): Window {
    return this.opts.hostEl.ownerDocument.defaultView ?? window;
  }

  isEnabled(): boolean {
    return this.opts.plugin.settings.enableReadingAnnotations;
  }

  isPenMode(): boolean {
    return this.isEnabled() && this.topBar.getMode() !== "browse";
  }

  isToolbarActive(): boolean {
    return this.isEnabled() && (this.topBar.isExpanded() || this.topBar.getMode() !== "browse");
  }

  getAdapter(): AnnotationHostAdapter {
    return this.opts.adapter;
  }

  isNotePopoverOpen(): boolean {
    return this.notePopover.isOpen();
  }

  isDrawerOpen(): boolean {
    return this.drawer.isOpen();
  }

  closeDrawer(refocus = false): void {
    this.drawer.close(refocus);
  }

  async refreshDrawerIfOpen(): Promise<void> {
    await this.drawer.refreshIfOpen();
  }

  toggleDrawer(): void {
    if (!this.isEnabled()) return;
    this.drawer.toggle();
  }

  contains(target: EventTarget | null): boolean {
    return (
      this.topBar.contains(target) ||
      this.floatBar.contains(target) ||
      this.notePopover.contains(target) ||
      this.drawer.contains(target)
    );
  }

  syncFromSettings(): void {
    void this.renderDetached();
    this.topBar.setEnabled(this.opts.plugin.settings.enableReadingAnnotations);
    this.topBar.setExpanded(this.opts.plugin.settings.annotationToolbarExpanded, false);
    this.topBar.setBrushColor(this.opts.plugin.settings.annotationBrushColor, false);
    if (!this.opts.plugin.settings.enableReadingAnnotations) {
      this.floatBar.hide();
      this.notePopover.close();
      this.drawer.close(false);
    }
  }

  toggleToolbarExpanded(): void {
    if (!this.isEnabled()) return;
    this.topBar.setExpanded(!this.topBar.isExpanded(), true);
  }

  setToolbarExpanded(expanded: boolean): void {
    if (!this.isEnabled()) return;
    if (this.topBar.isExpanded() !== expanded) {
      this.topBar.setExpanded(expanded, true);
    }
  }

  setToolMode(mode: ReaderToolMode): void {
    this.topBar.setMode(mode, true);
  }

  hideTransient(): void {
    this.clearSelectionTimer();
    this.floatBar.hide();
  }

  handleEscape(): boolean {
    if (this.notePopover.isOpen()) {
      this.notePopover.close();
      this.opts.adapter.focus?.();
      return true;
    }
    if (this.drawer.isOpen()) {
      this.drawer.close(true);
      return true;
    }
    if (this.floatBar.isOpen()) {
      this.floatBar.hide();
      this.clearBrowserSelection();
      this.opts.adapter.focus?.();
      return true;
    }
    if (this.topBar.getMode() !== "browse") {
      this.topBar.setMode("browse", true);
      this.opts.adapter.focus?.();
      return true;
    }
    return false;
  }

  scheduleSelectionEvaluation(fromPointerOrKey = false): void {
    if (!this.isEnabled()) return;
    this.clearSelectionTimer();
    const delay = fromPointerOrKey ? 18 : 60;
    this.selectionTimer = this.win.setTimeout(() => {
      this.selectionTimer = null;
      this.evaluateCurrentSelection(fromPointerOrKey);
    }, delay);
  }

  scheduleMobilePenEvaluation(): void {
    if (!this.isEnabled() || !this.isPenMode()) return;
    this.clearSelectionTimer();
    this.selectionTimer = this.win.setTimeout(() => {
      this.selectionTimer = null;
      this.evaluateCurrentSelection(true);
    }, 320);
  }

  evaluateCurrentSelection(triggerPenAction: boolean): void {
    if (!this.isEnabled() || this.mutating || this.notePopover.isOpen()) return;
    const contentEl = this.opts.adapter.getContainerEl();
    if (!contentEl) {
      this.floatBar.hide();
      this.activeSelection = null;
      return;
    }

    const sel = this.win.getSelection();
    const extracted = extractSelectionFromContainer(contentEl, sel, this.opts.adapter.getHint());
    if (!extracted) {
      this.activeSelection = null;
      this.floatBar.hide();
      return;
    }

    this.activeSelection = extracted;
    const mode = this.topBar.getMode();
    if (mode !== "browse") {
      this.floatBar.hide();
      if (!triggerPenAction) return;
      if (mode === "highlight") {
        void this.highlightSelection(extracted, this.topBar.getBrushColor());
      } else if (mode === "underline") {
        void this.toggleUnderline(extracted, extracted.domHasUnderline);
      } else if (mode === "note") {
        this.openCreateNotePopover(extracted);
      }
      return;
    }

    this.floatBar.show(extracted);
  }

  handleContextMenu(event: MouseEvent): boolean {
    if (!this.isEnabled()) return false;
    const contentEl = this.opts.adapter.getContainerEl();
    if (!contentEl) return false;
    const target = inspectContextTarget(contentEl, event, this.opts.adapter.getHint());
    if (!target) return false;

    event.preventDefault();
    event.stopPropagation();
    this.floatBar.hide();

    showAnnotationContextMenu(event, target, {
      onCopy: (sel) => void this.copySelection(sel),
      onHighlight: (sel, color) => void this.highlightSelection(sel, color),
      onRemoveHighlight: (sel) => void this.clearHighlight(sel),
      onToggleUnderline: (sel, active) => void this.toggleUnderline(sel, active),
      onAnnotate: (sel) => this.openCreateNotePopover(sel),
      onClearAll: (sel) => void this.clearAllMarks(sel),
      onEditFootnote: (marker) => void this.openEditFootnoteForMarker(marker),
      onDeleteFootnote: (marker) => void this.deleteFootnoteForMarker(marker),
    });
    return true;
  }

  async copySelection(sel: ExtractedSelection): Promise<void> {
    const rawText = sel.range.toString().trim() || sel.query.selected;
    if (!rawText) return;
    try {
      await this.win.navigator.clipboard.writeText(rawText);
      new Notice(t("anno.copied"));
    } catch {
      // Clipboard API unavailable in restricted context
    }
    this.floatBar.hide();
  }

  async highlightSelection(sel: ExtractedSelection, color: HighlightColor): Promise<void> {
    if (await this.detachedSelection(sel, "highlight", false, color)) { return; }
    await this.mutateWithSelection(sel, (raw, match) => applyHighlight(raw, match, color));
  }

  async clearHighlight(sel: ExtractedSelection): Promise<void> {
    if (await this.detachedSelection(sel, "highlight", true)) { return; }
    await this.mutateWithSelection(sel, (raw, match) => removeHighlight(raw, match));
  }

  async toggleUnderline(sel: ExtractedSelection, currentlyActive: boolean): Promise<void> {
    if (await this.detachedSelection(sel, "underline", currentlyActive)) { return; }
    await this.mutateWithSelection(sel, (raw, match) =>
      currentlyActive ? removeUnderline(raw, match) : applyUnderline(raw, match)
    );
  }

  async clearAllMarks(sel: ExtractedSelection): Promise<void> {
    if (await this.detachedSelection(sel, "all", true)) { return; }
    await this.mutateWithSelection(sel, (raw, match) => {
      const noHl = removeHighlight(raw, match);
      const map = buildMarkdownSourceMap(noHl);
      const rematch = matchSelectionInSource(map, sel.query);
      if (!rematch.ok) return noHl;
      return removeUnderline(noHl, rematch);
    });
  }

  openCreateNotePopover(sel: ExtractedSelection): void {
    this.floatBar.hide();
    this.notePopover.open({
      mode: "create",
      anchorRect: sel.rect,
      quote: sel.query.selected,
      alsoHighlightDefault: this.opts.plugin.settings.annotationAlsoHighlight,
      onSave: async (noteText, alsoHighlight) => {
        if (this.opts.plugin.settings.annotationAlsoHighlight !== alsoHighlight) {
          this.opts.plugin.settings.annotationAlsoHighlight = alsoHighlight;
          await this.opts.plugin.saveSettings();
        }
        if (await this.detachedSelection(sel, "note", false, undefined, noteText, alsoHighlight ? this.topBar.getBrushColor() : undefined)) {
          return;
        }
        await this.mutateWithSelection(sel, (raw, match) => {
          const res = addFootnoteAnnotation(raw, match, noteText, {
            alsoHighlight: alsoHighlight ? this.topBar.getBrushColor() : null,
          });
          return res.content;
        });
      },
      onClose: () => {
        this.opts.adapter.focus?.();
      },
    });
  }

  async openEditFootnoteForMarker(marker: HTMLElement): Promise<void> {
    const file = this.opts.adapter.getFile(marker);
    if (!file) {
      new Notice(t("anno.readOnlyNotice"));
      return;
    }
    const raw = await this.opts.plugin.app.vault.cachedRead(file);
    const label = this.opts.adapter.resolveFootnoteLabel(marker, raw);
    if (!label) return;

    const meta = parseFootnoteMeta(stripFrontmatter(raw));
    const currentText = meta.notes.get(label) ?? "";
    const rect = marker.getBoundingClientRect();

    this.floatBar.hide();
    this.notePopover.open({
      mode: "edit",
      anchorRect: rect,
      initialText: currentText,
      onSave: async (nextText) => {
        await this.mutateFile(file, (latestRaw) =>
          updateFootnoteAnnotation(latestRaw, label, nextText)
        );
      },
      onDelete: async () => {
        await this.mutateFile(file, (latestRaw) => deleteFootnoteAnnotation(latestRaw, label));
      },
      onClose: () => {
        this.opts.adapter.focus?.();
      },
    });
  }

  async deleteFootnoteForMarker(marker: HTMLElement): Promise<void> {
    const file = this.opts.adapter.getFile(marker);
    if (!file) {
      new Notice(t("anno.readOnlyNotice"));
      return;
    }
    const raw = await this.opts.plugin.app.vault.cachedRead(file);
    const label = this.opts.adapter.resolveFootnoteLabel(marker, raw);
    if (!label) return;
    await this.mutateFile(file, (latestRaw) => deleteFootnoteAnnotation(latestRaw, label));
  }

  private async mutateWithSelection(
    sel: ExtractedSelection,
    transform: (raw: string, match: SourceRangeMatch) => string
  ): Promise<void> {
    const file = this.opts.adapter.getFile(sel.range.startContainer);
    if (!file) {
      new Notice(t("anno.readOnlyNotice"));
      return;
    }

    let failureReason: "empty" | "not-found" | "cross-block" | null = null;
    await this.mutateFile(file, (raw) => {
      const map = buildMarkdownSourceMap(raw);
      const match = matchSelectionInSource(map, sel.query);
      if (!match.ok) {
        failureReason = match.reason;
        return raw;
      }
      return transform(raw, match);
    });

    if (failureReason === "cross-block") {
      new Notice(t("anno.crossBlockNotice"));
      return;
    }
    if (failureReason === "not-found") {
      new Notice(t("anno.notMatchedNotice"));
      return;
    }

    this.activeSelection = null;
    this.floatBar.hide();
    this.clearBrowserSelection();
  }

  async mutateFile(file: TFile, updater: (raw: string) => string): Promise<boolean> {
    if (this.opts.plugin.settings.noteWritePolicy !== "inline" || file.extension !== "md") {
      new Notice(t("anno.readOnlyNotice"));
      return false;
    }
    if (this.mutating) return false;
    this.mutating = true;
    try {
      this.opts.adapter.beforeMutation?.();
      let changed = false;
      await this.opts.plugin.app.vault.process(file, (raw) => {
        const next = updater(raw);
        changed = next !== raw;
        return next;
      });
      if (changed) {
        await this.opts.adapter.refreshAfterMutation(file);
        void this.drawer.refreshIfOpen();
      }
      return changed;
    } finally {
      this.mutating = false;
    }
  }

  private clearBrowserSelection(): void {
    try {
      this.win.getSelection()?.removeAllRanges();
    } catch {
      // Ignore selection clear failures
    }
  }

  private clearSelectionTimer(): void {
    if (this.selectionTimer !== null) {
      this.win.clearTimeout(this.selectionTimer);
      this.selectionTimer = null;
    }
  }

  destroy(): void {
    this.clearSelectionTimer();
    this.floatBar.hide();
    this.notePopover.close();
    this.drawer.destroy();
    this.topBar.destroy();
  }
}

interface AttachedReadingView {
  view: MarkdownView;
  readingViewEl: HTMLElement;
  lastFilePath: string;
  session: AnnotationSession;
  cleanup: () => void;
}

/** Resolves a Reading View footnote marker (`.wf-auto-sidenote-toggle` or `sup.footnote-ref`) back to its source label. */
function resolveReadingViewFootnoteLabel(marker: HTMLElement, rawMarkdown: string): string | null {
  const sup = marker.matches("sup.footnote-ref")
    ? marker
    : marker.previousElementSibling instanceof HTMLElement &&
        marker.previousElementSibling.matches("sup.footnote-ref")
      ? marker.previousElementSibling
      : null;
  if (!sup) return null;

  const meta = parseFootnoteMeta(stripFrontmatter(rawMarkdown));
  const resolved = resolveFootnoteFromMeta(extractFootnoteRefDescriptor(sup), meta);
  return resolved?.key ?? null;
}

/**
 * Mounts `AnnotationSession` onto Obsidian's built-in Reading View (`MarkdownView`
 * in `"preview"` mode), syncing cleanly across tab/mode/window changes.
 */
export class ReadingAnnotationController {
  private readonly attached = new Map<MarkdownView, AttachedReadingView>();
  private readonly eventRefs: EventRef[] = [];
  private readonly vaultRefs: EventRef[] = [];
  private refreshRaf: number | null = null;

  constructor(private readonly plugin: WaitforitCompanionPlugin) {}

  mount(): void {
    this.eventRefs.push(
      this.plugin.app.workspace.on("layout-change", () => this.scheduleRefreshAll()),
      this.plugin.app.workspace.on("active-leaf-change", () => this.scheduleRefreshAll()),
      this.plugin.app.workspace.on("file-open", () => this.scheduleRefreshAll())
    );
    this.vaultRefs.push(
      this.plugin.app.vault.on("modify", (file) => {
        for (const entry of this.attached.values()) {
          if (entry.view.file?.path === file.path) {
            entry.session.refreshDrawerIfOpen();
          }
        }
      })
    );
    this.refreshAll();
  }

  syncEnabled(): void {
    if (!this.plugin.settings.enableReadingAnnotations) {
      for (const view of Array.from(this.attached.keys())) {
        this.detachView(view);
      }
      return;
    }
    for (const entry of this.attached.values()) {
      entry.session.syncFromSettings();
    }
    this.refreshAll();
  }

  syncFromSettings(): void {
    for (const entry of this.attached.values()) {
      entry.session.syncFromSettings();
    }
  }

  toggleActiveToolbar(): boolean {
    const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) return false;
    return this.toggleToolbarForView(view);
  }

  toggleToolbarForView(view: MarkdownView): boolean {
    if (!this.plugin.settings.enableReadingAnnotations || view.getMode() !== "preview") {
      return false;
    }
    let entry = this.attached.get(view);
    if (!entry) {
      this.refreshAll();
      entry = this.attached.get(view);
    }
    if (!entry) return false;
    entry.session.toggleToolbarExpanded();
    return true;
  }

  isToolbarActive(view: MarkdownView): boolean {
    return this.attached.get(view)?.session.isToolbarActive() ?? false;
  }

  toggleActiveDrawer(): boolean {
    const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || view.getMode() !== "preview") return false;
    let entry = this.attached.get(view);
    if (!entry) {
      this.refreshAll();
      entry = this.attached.get(view);
    }
    if (!entry) return false;
    entry.session.toggleDrawer();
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
    if (!this.plugin.settings.enableReadingAnnotations) {
      for (const view of Array.from(this.attached.keys())) {
        this.detachView(view);
      }
      return;
    }

    const activePreviewViews = new Set<MarkdownView>();
    for (const leaf of this.plugin.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView) || !view.file) continue;
      if (view.getMode() !== "preview") continue;
      const readingViewEl = view.contentEl.querySelector<HTMLElement>(".markdown-reading-view");
      if (!readingViewEl) continue;

      activePreviewViews.add(view);
      const existing = this.attached.get(view);
      if (existing && existing.readingViewEl === readingViewEl && readingViewEl.isConnected) {
        if (existing.lastFilePath !== view.file.path) {
          existing.lastFilePath = view.file.path;
          void existing.session.renderDetached();
          existing.session.refreshDrawerIfOpen();
        }
        continue;
      }
      if (existing) this.detachView(view);
      this.attachView(view, readingViewEl);
    }

    for (const view of Array.from(this.attached.keys())) {
      if (!activePreviewViews.has(view)) {
        this.detachView(view);
      }
    }
  }

  private attachView(view: MarkdownView, readingViewEl: HTMLElement): void {
    const win = view.containerEl.win;
    const doc = win.document;
    let savedScrollTop: number | null = null;

    const getScroller = () =>
      readingViewEl.querySelector<HTMLElement>(":scope > .markdown-preview-view");
    const getSizer = () =>
      readingViewEl.querySelector<HTMLElement>(".markdown-preview-view > .markdown-preview-sizer");

    const adapter: AnnotationHostAdapter = {
      getFile: () => view.file,
      getContainerEl: getSizer,
      getHint: () => {
        const scroller = getScroller();
        if (!scroller) return 0;
        const max = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
        return Math.max(0, Math.min(1, scroller.scrollTop / max));
      },
      resolveFootnoteLabel: resolveReadingViewFootnoteLabel,
      beforeMutation: () => {
        if (view.file) this.plugin.invalidateSidenotes(view.file.path);
        const scroller = getScroller();
        savedScrollTop = scroller ? scroller.scrollTop : null;
      },
      refreshAfterMutation: (mutatedFile) => {
        this.plugin.invalidateSidenotes(mutatedFile.path);
        if (savedScrollTop === null) return;
        const targetTop = savedScrollTop;
        savedScrollTop = null;
        win.setTimeout(() => {
          const scroller = getScroller();
          if (scroller && Math.abs(scroller.scrollTop - targetTop) > 40 && scroller.scrollTop === 0) {
            scroller.scrollTop = targetTop;
          }
        }, 60);
      },
      scrollToLine: (line) => {
        view.previewMode?.applyScroll?.(line);
      },
      onToolbarStateChange: () => {
        this.plugin.syncMarkdownHeaderActions();
      },
    };

    const session = new AnnotationSession({
      plugin: this.plugin,
      hostEl: readingViewEl,
      adapter,
    });

    // Obsidian mounts preview sections incrementally as the reader scrolls.
    const observer = new MutationObserver(changes => {
      if (changes.some(change => Array.from(change.addedNodes).some(node =>
        node instanceof HTMLElement && (node.matches(".markdown-preview-section, .markdown-preview-sizer, [class^=el-]") ||
          node.querySelector(".markdown-preview-section, .markdown-preview-sizer"))))) {
        void session.renderDetached();
      }
    });
    observer.observe(readingViewEl, { childList: true, subtree: true });
    void session.renderDetached();
    const onPointerUp = (evt: PointerEvent) => {
      if (session.contains(evt.target)) return;
      session.scheduleSelectionEvaluation(true);
    };

    const onKeyUp = (evt: KeyboardEvent) => {
      if (evt.shiftKey || evt.key.startsWith("Arrow")) {
        session.scheduleSelectionEvaluation(false);
      }
    };

    const onContextMenu = (evt: MouseEvent) => {
      session.handleContextMenu(evt);
    };

    const onScroll = () => {
      session.hideTransient();
    };

    const onDocSelectionChange = () => {
      const sel = win.getSelection();
      if (!sel || sel.isCollapsed) {
        session.hideTransient();
      } else if (!session.isPenMode()) {
        session.scheduleSelectionEvaluation(false);
      } else if (Platform.isMobile) {
        session.scheduleMobilePenEvaluation();
      }
    };

    const onDocPointerDown = (evt: PointerEvent) => {
      if (session.contains(evt.target)) return;
      if (session.isNotePopoverOpen()) {
        session.notePopover.close();
      }
      session.hideTransient();
    };

    const onDocKeyDown = (evt: KeyboardEvent) => {
      if (evt.key !== "Escape") return;
      const activeLeaf = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (activeLeaf !== view) return;
      if (session.handleEscape()) {
        evt.preventDefault();
        evt.stopPropagation();
      }
    };

    readingViewEl.addEventListener("pointerup", onPointerUp);
    readingViewEl.addEventListener("keyup", onKeyUp);
    readingViewEl.addEventListener("contextmenu", onContextMenu);
    readingViewEl.addEventListener("scroll", onScroll, { capture: true, passive: true });
    doc.addEventListener("selectionchange", onDocSelectionChange);
    doc.addEventListener("pointerdown", onDocPointerDown, true);
    doc.addEventListener("keydown", onDocKeyDown, true);

    const cleanup = () => {
      readingViewEl.removeEventListener("pointerup", onPointerUp);
      readingViewEl.removeEventListener("keyup", onKeyUp);
      readingViewEl.removeEventListener("contextmenu", onContextMenu);
      readingViewEl.removeEventListener("scroll", onScroll, { capture: true });
      doc.removeEventListener("selectionchange", onDocSelectionChange);
      doc.removeEventListener("pointerdown", onDocPointerDown, true);
      doc.removeEventListener("keydown", onDocKeyDown, true);
      observer.disconnect();
      session.destroy();
    };

    this.attached.set(view, {
      view,
      readingViewEl,
      lastFilePath: view.file?.path ?? "",
      session,
      cleanup,
    });
  }

  private detachView(view: MarkdownView): void {
    const entry = this.attached.get(view);
    if (!entry) return;
    this.attached.delete(view);
    entry.cleanup();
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
    for (const ref of this.vaultRefs) {
      this.plugin.app.vault.offref(ref);
    }
    this.vaultRefs.length = 0;
    for (const view of Array.from(this.attached.keys())) {
      this.detachView(view);
    }
  }
}
