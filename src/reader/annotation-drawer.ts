import { setIcon, type App, type TFile } from "obsidian";
import { t, type MessageKey } from "../i18n";
import {
  addFootnoteAnnotation,
  computeAppendFootnoteEdit,
  deleteFootnoteAnnotation,
  extractAnnotationsIndex,
  filterAnnotationRecords,
  findFootnoteDefSpan,
  groupAnnotationsByHeading,
  HIGHLIGHT_COLORS,
  removeHighlight,
  removeUnderline,
  updateFootnoteAnnotation,
  type AnnotationFilter,
  type AnnotationHostAdapter,
  type AnnotationRecord,
  type HighlightColor,
} from "./annotations";

export interface AnnotationDrawerOptions {
  app: App;
  hostEl: HTMLElement;
  adapter: AnnotationHostAdapter;
  mutateFile: (file: TFile, updater: (raw: string) => string | null) => Promise<boolean>;
  /** All notes backing the current book; defaults to the adapter's single file. */
  detached?: (file: TFile) => import("./annotation-store").AnnotationBackend | null;
  afterDetachedChange?: () => Promise<void>;
  getFiles?: () => readonly TFile[];
  onStateChange?: (open: boolean) => void;
  onExportDigest?: () => void;
}

const COLOR_TITLE_KEYS: Record<HighlightColor, MessageKey> = {
  plain: "anno.color.plain",
  red: "anno.color.red",
  orange: "anno.color.orange",
  yellow: "anno.color.yellow",
  green: "anno.color.green",
  blue: "anno.color.blue",
  purple: "anno.color.purple",
};

function pulseMatchingTarget(containerEl: HTMLElement | null, rec: AnnotationRecord): void {
  if (!containerEl) return;
  const snippet = rec.quote.replace(/\s+/g, " ").trim().slice(0, 48).toLowerCase();
  if (!snippet) return;

  const findMatch = (selector: string): HTMLElement | null => {
    for (const el of Array.from(containerEl.querySelectorAll<HTMLElement>(selector))) {
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
      if (text && text.includes(snippet)) return el;
    }
    return null;
  };
  const target =
    findMatch("mark, u, sup.footnote-ref, .wf-reader-fn") ??
    findMatch("p, li, blockquote");
  if (!target) return;

  target.classList.remove("wf-anno-pulse");
  void target.offsetWidth;
  target.classList.add("wf-anno-pulse");
  const win = target.ownerDocument.defaultView ?? window;
  win.setTimeout(() => target.classList.remove("wf-anno-pulse"), 1400);
}

/**
 * Collapsible Annotations Index Drawer shared between BookReaderView and Reading View.
 * Groups highlights, underlines, and `[^r-N]` notes by heading, supports 6-color + notes
 * filtering, one-click jump, and inline edit/delete against standard Markdown source.
 */
export class AnnotationDrawer {
  private readonly rootEl: HTMLDivElement;
  private readonly countEl: HTMLSpanElement;
  private readonly listEl: HTMLDivElement;
  private readonly exportBtn: HTMLButtonElement;
  private readonly filterButtons = new Map<AnnotationFilter, HTMLButtonElement>();

  private open = false;
  private activeFilter: AnnotationFilter = "all";
  private records: AnnotationRecord[] = [];
  private editingId: string | null = null;
  private mutating = false;

  constructor(private readonly opts: AnnotationDrawerOptions) {
    this.rootEl = opts.hostEl.createDiv({
      cls: "wf-anno-drawer",
      attr: {
        role: "complementary",
        "aria-label": t("anno.drawerTitle"),
      },
    });
    this.rootEl.hidden = true;
    this.rootEl.addEventListener("pointerdown", (evt) => evt.stopPropagation());

    const head = this.rootEl.createDiv({ cls: "wf-anno-drawer-head" });
    const titleWrap = head.createDiv({ cls: "wf-anno-drawer-title-wrap" });
    titleWrap.createSpan({ cls: "wf-anno-drawer-title", text: t("anno.drawerTitle") });
    this.countEl = titleWrap.createSpan({ cls: "wf-anno-drawer-count", text: "0" });

    const headActions = head.createDiv({ cls: "wf-anno-drawer-head-actions" });
    this.exportBtn = headActions.createEl("button", {
      cls: "wf-anno-drawer-icon-btn",
      attr: {
        type: "button",
        "aria-label": t("anno.exportDigest"),
        title: t("anno.exportDigest"),
      },
    });
    setIcon(this.exportBtn, "file-output");
    this.exportBtn.hidden = !opts.onExportDigest;
    this.exportBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.opts.onExportDigest?.();
    });

    const closeBtn = headActions.createEl("button", {
      cls: "wf-reader-overlay-close",
      text: "×",
      attr: { type: "button", "aria-label": t("anno.drawerClose") },
    });
    closeBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.close(true);
    });

    const filtersBar = this.rootEl.createDiv({ cls: "wf-anno-drawer-filters" });
    this.addFilterChip(filtersBar, "all", t("anno.filterAll"));
    this.addFilterChip(filtersBar, "notes", t("anno.filterNotes"));
    for (const color of HIGHLIGHT_COLORS) {
      this.addColorFilterChip(filtersBar, color);
    }

    this.listEl = this.rootEl.createDiv({ cls: "wf-anno-drawer-list" });
  }

  private addFilterChip(parent: HTMLElement, filter: AnnotationFilter, label: string): void {
    const btn = parent.createEl("button", {
      cls: "wf-anno-filter-chip",
      text: label,
      attr: { type: "button", "data-filter": filter },
    });
    btn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.setFilter(filter);
    });
    this.filterButtons.set(filter, btn);
  }

  private addColorFilterChip(parent: HTMLElement, color: HighlightColor): void {
    const btn = parent.createEl("button", {
      cls: "wf-anno-swatch wf-anno-filter-swatch",
      attr: {
        type: "button",
        "data-filter": color,
        "data-color": color,
        "aria-label": t(COLOR_TITLE_KEYS[color]),
        title: t(COLOR_TITLE_KEYS[color]),
      },
    });
    btn.createSpan({ cls: "wf-anno-swatch-dot" });
    btn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.setFilter(this.activeFilter === color ? "all" : color);
    });
    this.filterButtons.set(color, btn);
  }

  isOpen(): boolean {
    return this.open;
  }

  contains(target: EventTarget | null): boolean {
    return target instanceof Node && this.rootEl.contains(target);
  }

  setExportHandler(handler?: () => void): void {
    this.opts.onExportDigest = handler;
    this.exportBtn.hidden = !handler;
  }

  setFilter(filter: AnnotationFilter): void {
    this.activeFilter = filter;
    this.editingId = null;
    this.syncFilterButtons();
    this.renderList();
  }

  toggle(): boolean {
    if (this.open) {
      this.close(true);
      return false;
    }
    void this.openDrawer();
    return true;
  }

  async openDrawer(): Promise<void> {
    this.open = true;
    this.rootEl.hidden = false;
    this.rootEl.classList.add("is-open");
    this.syncFilterButtons();
    this.opts.onStateChange?.(true);
    await this.refresh();
  }

  close(refocus = false): void {
    if (!this.open) return;
    this.open = false;
    this.editingId = null;
    this.rootEl.classList.remove("is-open");
    this.rootEl.hidden = true;
    this.opts.onStateChange?.(false);
    if (refocus) this.opts.adapter.focus?.();
  }

  async refreshIfOpen(): Promise<void> {
    if (!this.open) return;
    await this.refresh();
  }

  private collectFiles(): TFile[] {
    const files = this.opts.getFiles?.() ?? [];
    if (files.length > 0) return [...files];
    const file = this.opts.adapter.getFile();
    return file ? [file] : [];
  }

  private fileForRecord(rec: AnnotationRecord): TFile | null {
    if (rec.filePath) {
      return this.collectFiles().find((file) => file.path === rec.filePath) ?? null;
    }
    return this.opts.adapter.getFile();
  }

  async refresh(): Promise<void> {
    const files = this.collectFiles();
    const records: AnnotationRecord[] = [];
    for (const file of files) {
      const detached = this.opts.detached?.(file);
      if (detached) {
        for (const item of await detached.list()) {
          records.push({ ...item, quote: item.anchor.quote, hint: item.anchor.hint, heading: null, headingLine: null,
            line: 0, rawStart: 0, rawEnd: 0, color: item.color ?? null, footnoteLabel: null, noteText: item.noteText ?? null });
        }
      }
      const raw = await this.opts.app.vault.cachedRead(file);
      for (const rec of extractAnnotationsIndex(raw, { filePath: file.path })) {
        records.push({ ...rec, id: `${file.path}#${rec.id}` });
      }
    }
    this.records = records;
    this.countEl.setText(String(this.records.length));
    this.syncFilterButtons();
    this.renderList();
  }

  private syncFilterButtons(): void {
    for (const [filter, btn] of this.filterButtons.entries()) {
      const active = filter === this.activeFilter;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
  }

  private renderList(): void {
    this.listEl.empty();
    if (this.records.length === 0) {
      this.listEl.createDiv({ cls: "wf-anno-drawer-empty", text: t("anno.drawerEmpty") });
      return;
    }

    const filtered = filterAnnotationRecords(this.records, this.activeFilter);
    if (filtered.length === 0) {
      this.listEl.createDiv({ cls: "wf-anno-drawer-empty", text: t("anno.filterEmpty") });
      return;
    }

    const multiFile = this.collectFiles().length > 1;
    const groups = groupAnnotationsByHeading(filtered, t("reader.tocUntitled"));
    for (const group of groups) {
      const groupEl = this.listEl.createDiv({ cls: "wf-anno-drawer-group" });
      const firstPath = group.items[0]?.filePath;
      const prefix =
        multiFile && firstPath ? `${firstPath.split("/").pop()?.replace(/\.md$/i, "") ?? ""} · ` : "";
      groupEl.createDiv({ cls: "wf-anno-drawer-heading", text: `${prefix}${group.heading}` });

      for (const rec of group.items) {
        this.renderItem(groupEl, rec);
      }
    }
  }

  private renderItem(parent: HTMLElement, rec: AnnotationRecord): void {
    const card = parent.createDiv({ cls: "wf-anno-drawer-item" });

    const topRow = card.createDiv({ cls: "wf-anno-drawer-item-top" });
    const badgeWrap = topRow.createDiv({ cls: "wf-anno-drawer-badges" });
    if (rec.kind === "highlight" && rec.color) {
      const dot = badgeWrap.createSpan({
        cls: "wf-anno-drawer-color-dot",
        attr: { "data-color": rec.color },
      });
      dot.setAttribute("title", t(COLOR_TITLE_KEYS[rec.color]));
    } else if (rec.kind === "underline") {
      badgeWrap.createSpan({ cls: "wf-anno-drawer-tag", text: "U" });
    } else if (rec.kind === "note") {
      badgeWrap.createSpan({ cls: "wf-anno-drawer-tag", text: rec.footnoteLabel ? `^${rec.footnoteLabel}` : t("anno.modeNote") });
    }
    badgeWrap.createSpan({ cls: "wf-anno-drawer-meta", text: t("anno.drawerLine", { n: rec.line + 1 }) });

    const actions = topRow.createDiv({ cls: "wf-anno-drawer-item-actions" });
    const editBtn = actions.createEl("button", {
      cls: "wf-anno-drawer-act",
      attr: {
        type: "button",
        "aria-label": rec.footnoteLabel ? t("anno.editNote") : t("anno.drawerAddNote"),
        title: rec.footnoteLabel ? t("anno.editNote") : t("anno.drawerAddNote"),
      },
    });
    setIcon(editBtn, rec.footnoteLabel ? "pencil" : "message-square-plus");
    editBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.editingId = this.editingId === rec.id ? null : rec.id;
      this.renderList();
    });

    const delBtn = actions.createEl("button", {
      cls: "wf-anno-drawer-act is-danger",
      attr: {
        type: "button",
        "aria-label": t("anno.noteDelete"),
        title: t("anno.noteDelete"),
      },
    });
    setIcon(delBtn, "trash-2");
    delBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      void this.deleteRecord(rec);
    });

    if (rec.quote || (this.editingId !== rec.id && rec.noteText?.trim())) {
      const jumpBtn = card.createEl("button", {
        cls: "wf-anno-drawer-jump",
        attr: { type: "button" },
      });
      if (rec.quote) {
        jumpBtn.createDiv({ cls: "wf-anno-drawer-quote", text: rec.quote });
      }
      if (this.editingId !== rec.id && rec.noteText?.trim()) {
        jumpBtn.createDiv({ cls: "wf-anno-drawer-note", text: rec.noteText.trim() });
      }
      jumpBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        void this.jumpToRecord(rec);
      });
    }

    if (this.editingId === rec.id) {
      this.renderInlineEditor(card, rec);
    }
  }

  private renderInlineEditor(card: HTMLElement, rec: AnnotationRecord): void {
    const form = card.createDiv({ cls: "wf-anno-drawer-editor" });
    form.addEventListener("click", (evt) => evt.stopPropagation());
    const textarea = form.createEl("textarea", {
      cls: "wf-anno-note-input wf-anno-drawer-textarea",
      attr: { placeholder: t("anno.notePlaceholder"), rows: "3" },
    });
    textarea.value = rec.noteText?.trim() ?? "";

    const btns = form.createDiv({ cls: "wf-anno-note-actions" });
    const cancelBtn = btns.createEl("button", { text: t("anno.noteCancel"), attr: { type: "button" } });
    cancelBtn.addEventListener("click", () => {
      this.editingId = null;
      this.renderList();
    });
    const saveBtn = btns.createEl("button", {
      cls: "is-primary",
      text: t("anno.noteSave"),
      attr: { type: "button" },
    });
    saveBtn.addEventListener("click", () => {
      const nextText = textarea.value.trim();
      if (!nextText) return;
      void this.saveInlineNote(rec, nextText);
    });
    textarea.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape") {
        evt.preventDefault();
        evt.stopPropagation();
        this.editingId = null;
        this.renderList();
      } else if ((evt.metaKey || evt.ctrlKey) && evt.key === "Enter") {
        evt.preventDefault();
        const nextText = textarea.value.trim();
        if (nextText) void this.saveInlineNote(rec, nextText);
      }
    });
    const win = textarea.ownerDocument.defaultView ?? window;
    win.setTimeout(() => textarea.focus(), 10);
  }

  private async jumpToRecord(rec: AnnotationRecord): Promise<void> {
    await this.opts.adapter.scrollToLine?.(rec.line, rec.anchor, rec.filePath ?? null);
    const win = this.opts.hostEl.ownerDocument.defaultView ?? window;
    win.setTimeout(() => {
      pulseMatchingTarget(this.opts.adapter.getContainerEl(), rec);
    }, 60);
    if (this.opts.hostEl.clientWidth < 760) {
      this.close(false);
    }
  }

  private async saveInlineNote(rec: AnnotationRecord, noteText: string): Promise<void> {
    if (this.mutating) return;
    const file = this.fileForRecord(rec);
    if (!file) return;
    this.mutating = true;
    try {
      const detached = this.opts.detached?.(file);
      if (detached && (await detached.list()).some(item => item.id === rec.id)) {
        await detached.update(items => items.map(item => item.id === rec.id ? { ...item, noteText, updatedAt: Date.now() } : item));
        this.editingId = null;
        await this.opts.afterDetachedChange?.();
        await this.refresh();
        return;
      }
      const changed = await this.opts.mutateFile(file, (raw) => {
        if (rec.footnoteLabel) {
          if (findFootnoteDefSpan(raw, rec.footnoteLabel)) {
            const updated = updateFootnoteAnnotation(raw, rec.footnoteLabel, noteText);
            return updated === raw ? null : updated;
          }
          const edit = computeAppendFootnoteEdit(raw, rec.footnoteLabel, noteText);
          return raw.slice(0, edit.from) + edit.insert + raw.slice(edit.to);
        }
        const added = addFootnoteAnnotation(raw, {
          ok: true,
          rawStart: rec.rawStart,
          rawEnd: rec.rawEnd,
          plainStart: 0,
          plainEnd: 0,
          sameBlock: true,
        }, noteText);
        return added.label ? added.content : null;
      });
      this.editingId = null;
      if (changed) {
        await this.refresh();
      }
    } finally {
      this.mutating = false;
    }
  }

  private async deleteRecord(rec: AnnotationRecord): Promise<void> {
    if (this.mutating) return;
    const file = this.fileForRecord(rec);
    if (!file) return;
    this.mutating = true;
    try {
      const detached = this.opts.detached?.(file);
      if (detached && (await detached.list()).some(item => item.id === rec.id)) {
        await detached.update(items => items.filter(item => item.id !== rec.id));
        this.editingId = null;
        await this.opts.afterDetachedChange?.();
        await this.refresh();
        return;
      }
      const changed = await this.opts.mutateFile(file, (raw) => {
        let next = raw;
        if (rec.kind === "highlight") {
          next = removeHighlight(next, {
            ok: true,
            rawStart: rec.rawStart,
            rawEnd: rec.rawEnd,
            plainStart: 0,
            plainEnd: 0,
            sameBlock: true,
          });
        } else if (rec.kind === "underline") {
          next = removeUnderline(next, {
            ok: true,
            rawStart: rec.rawStart,
            rawEnd: rec.rawEnd,
            plainStart: 0,
            plainEnd: 0,
            sameBlock: true,
          });
        }
        if (rec.footnoteLabel) {
          next = deleteFootnoteAnnotation(next, rec.footnoteLabel);
        }
        return next === raw ? null : next;
      });
      this.editingId = null;
      if (changed) {
        await this.refresh();
      }
    } finally {
      this.mutating = false;
    }
  }

  destroy(): void {
    this.rootEl.remove();
  }
}
