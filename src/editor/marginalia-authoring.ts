import { EditorView } from "@codemirror/view";
import { Modal, type App } from "obsidian";
import { t } from "../i18n";
import {
  computeAppendFootnoteEdit,
  findFootnoteDefSpan,
  formatFootnoteDefinition,
  nextSequentialFootnoteLabel,
} from "../reader/annotations/mutator";

export interface EditorTextChange {
  from: number;
  to: number;
  insert: string;
}

export function planInsertSidenoteTransaction(
  rawDoc: string,
  cursorOffset: number,
  noteText: string,
  preferredLabel?: string
): { changes: EditorTextChange[]; nextCursorPos: number; label: string } | null {
  const trimmed = noteText.trim();
  if (!trimmed) return null;

  const clampedCursor = Math.max(0, Math.min(cursorOffset, rawDoc.length));
  const label = preferredLabel || nextSequentialFootnoteLabel(rawDoc);
  const inlineMarker = `[^${label}]`;
  const appendEdit = computeAppendFootnoteEdit(rawDoc, label, trimmed);

  if (clampedCursor >= appendEdit.from) {
    // Cursor is at/after the trailing whitespace region: combine into one non-overlapping edit
    const eol = rawDoc.includes("\r\n") ? "\r\n" : "\n";
    const beforeTrim = rawDoc.slice(0, clampedCursor).replace(/(?:\r\n|\n|\r)+$/, "");
    const sep = beforeTrim.length > 0 ? `${eol}${eol}` : "";
    const def = formatFootnoteDefinition(label, trimmed, eol);
    const trailing = `${inlineMarker}${sep}${def}${eol}`;
    return {
      changes: [{ from: clampedCursor, to: rawDoc.length, insert: trailing }],
      nextCursorPos: clampedCursor + inlineMarker.length,
      label,
    };
  }

  return {
    changes: [
      { from: clampedCursor, to: clampedCursor, insert: inlineMarker },
      appendEdit,
    ],
    nextCursorPos: clampedCursor + inlineMarker.length,
    label,
  };
}

export function planUpdateFootnoteDefinitionTransaction(
  rawDoc: string,
  label: string,
  newNoteText: string
): EditorTextChange | null {
  const trimmed = newNoteText.trim();
  if (!label || !trimmed) return null;
  const span = findFootnoteDefSpan(rawDoc, label);
  if (!span) return null;
  const eol = rawDoc.includes("\r\n") ? "\r\n" : "\n";
  const nextDef = formatFootnoteDefinition(label, trimmed, eol);
  return {
    from: span.start,
    to: span.end,
    insert: nextDef,
  };
}

export function planInsertMarginCalloutTransaction(
  rawDoc: string,
  selFrom: number,
  selTo: number,
  placeholderText: string
): { change: EditorTextChange; anchor: number; head: number } {
  const from = Math.max(0, Math.min(selFrom, rawDoc.length));
  const to = Math.max(from, Math.min(selTo, rawDoc.length));
  const eol = rawDoc.includes("\r\n") ? "\r\n" : "\n";
  const selected = rawDoc.slice(from, to).trim();
  const bodyLines = (selected || placeholderText)
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join(eol);
  const blockPrefix = "> [!margin]";
  const beforeChar = from > 0 ? rawDoc[from - 1] : "\n";
  const afterChar = to < rawDoc.length ? rawDoc[to] : "\n";
  const beforeIsBlank =
    from === 0 ||
    (beforeChar === "\n" &&
      (from === 1 ||
        rawDoc[from - 2] === "\n" ||
        (from >= 3 && rawDoc[from - 2] === "\r" && rawDoc[from - 3] === "\n")));
  const afterIsNl = afterChar === "\n" || afterChar === "\r";
  const lead = beforeIsBlank ? "" : beforeChar === "\n" ? eol : `${eol}${eol}`;
  const trail = afterIsNl ? "" : `${eol}${eol}`;
  const insert = `${lead}${blockPrefix}${eol}${bodyLines}${trail}`;

  const textStart = from + lead.length + blockPrefix.length + eol.length + 2;
  const textEnd = from + lead.length + blockPrefix.length + eol.length + bodyLines.length;
  return {
    change: { from, to, insert },
    anchor: selected ? textEnd : textStart,
    head: textEnd,
  };
}

class SidenotePromptModal extends Modal {
  private noteValue = "";
  private submitted = false;

  constructor(
    app: App,
    private readonly previewLabel: string,
    private readonly onSubmit: (text: string) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.classList.add("wf-sidenote-modal");
    contentEl.empty();

    contentEl.createEl("h3", {
      text: t("editor.insertSidenoteTitle", { label: `[^${this.previewLabel}]` }),
    });
    const textarea = contentEl.createEl("textarea", {
      cls: "wf-anno-note-input wf-sidenote-modal-input",
      attr: { placeholder: t("anno.notePlaceholder"), rows: "4" },
    });
    textarea.addEventListener("input", () => {
      this.noteValue = textarea.value;
    });
    textarea.addEventListener("keydown", (evt) => {
      if ((evt.metaKey || evt.ctrlKey) && evt.key === "Enter") {
        evt.preventDefault();
        if (textarea.value.trim()) {
          this.submitted = true;
          this.close();
          this.onSubmit(textarea.value);
        }
      }
    });

    const actions = contentEl.createDiv({ cls: "wf-digest-modal-actions" });
    const cancelBtn = actions.createEl("button", {
      text: t("anno.noteCancel"),
      attr: { type: "button" },
    });
    cancelBtn.addEventListener("click", () => this.close());

    const saveBtn = actions.createEl("button", {
      cls: "mod-cta",
      text: t("anno.noteSave"),
      attr: { type: "button" },
    });
    saveBtn.addEventListener("click", () => {
      if (!textarea.value.trim()) return;
      this.submitted = true;
      this.close();
      this.onSubmit(textarea.value);
    });

    const win = textarea.ownerDocument.defaultView ?? window;
    win.setTimeout(() => textarea.focus(), 15);
  }

  onClose(): void {
    this.contentEl.empty();
    void this.submitted;
    void this.noteValue;
  }
}

export function promptAndInsertSidenote(app: App, view: EditorView): void {
  const raw = view.state.doc.toString();
  const label = nextSequentialFootnoteLabel(raw);
  const cursorOffset = view.state.selection.main.to;

  new SidenotePromptModal(app, label, (noteText) => {
    const freshDoc = view.state.doc.toString();
    const safeOffset = Math.min(cursorOffset, freshDoc.length);
    const plan = planInsertSidenoteTransaction(freshDoc, safeOffset, noteText, label);
    if (!plan) return;
    view.dispatch({
      changes: plan.changes,
      selection: { anchor: plan.nextCursorPos },
    });
    view.focus();
  }).open();
}

export function insertMarginCalloutInEditor(view: EditorView): void {
  const raw = view.state.doc.toString();
  const sel = view.state.selection.main;
  const plan = planInsertMarginCalloutTransaction(
    raw,
    sel.from,
    sel.to,
    t("editor.marginCalloutPlaceholder")
  );
  view.dispatch({
    changes: plan.change,
    selection: { anchor: plan.anchor, head: plan.head },
  });
  view.focus();
}

let activeInlinePopover: HTMLDivElement | null = null;
let activeInlineCleanup: (() => void) | null = null;

export function closeInlineFootnoteQuickEdit(): void {
  activeInlineCleanup?.();
  activeInlineCleanup = null;
  activeInlinePopover?.remove();
  activeInlinePopover = null;
}

export function openInlineFootnoteQuickEdit(params: {
  view: EditorView;
  anchorEl: HTMLElement;
  label: string;
  initialBody: string;
  isReaderAnnotation: boolean;
  refPos: number;
  onJumpToDef: () => void;
}): void {
  closeInlineFootnoteQuickEdit();

  const { view, anchorEl, label, initialBody, isReaderAnnotation, refPos, onJumpToDef } = params;
  const doc = anchorEl.ownerDocument;
  const container = view.dom.closest<HTMLElement>(".markdown-source-view") ?? doc.body;
  const pop = container.createDiv({
    cls: `wf-lp-fn-editor-pop${isReaderAnnotation ? " is-reader-note" : ""}`,
    attr: { role: "dialog", "aria-label": t("anno.noteTitleEdit") },
  });

  const rect = anchorEl.getBoundingClientRect();
  const hostRect = container.getBoundingClientRect();
  const left = Math.max(12, Math.min(rect.left - hostRect.left, Math.max(12, hostRect.width - 332)));
  const top = Math.max(12, Math.min(rect.bottom - hostRect.top + 6, Math.max(12, hostRect.height - 210)));
  pop.setCssProps({
    "--wf-lp-pop-left": `${Math.round(left)}px`,
    "--wf-lp-pop-top": `${Math.round(top)}px`,
  });

  const head = pop.createDiv({ cls: "wf-anno-note-head" });
  head.createSpan({
    text: isReaderAnnotation
      ? t("editor.readerAnnoBadge", { label: `[^${label}]` })
      : `[^${label}]`,
  });

  const jumpBtns = head.createDiv({ cls: "wf-lp-fn-jump-actions" });
  const jumpRefBtn = jumpBtns.createEl("button", {
    cls: "wf-lp-fn-jump-btn",
    text: t("editor.jumpRef"),
    attr: { type: "button" },
  });
  jumpRefBtn.addEventListener("click", () => {
    closeInlineFootnoteQuickEdit();
    const safePos = Math.max(0, Math.min(refPos, view.state.doc.length));
    view.dispatch({
      selection: { anchor: safePos },
      effects: EditorView.scrollIntoView(safePos, { y: "center" }),
    });
    view.focus();
  });

  const jumpDefBtn = jumpBtns.createEl("button", {
    cls: "wf-lp-fn-jump-btn",
    text: t("editor.jumpDef"),
    attr: { type: "button" },
  });
  jumpDefBtn.addEventListener("click", () => {
    closeInlineFootnoteQuickEdit();
    onJumpToDef();
  });

  const textarea = pop.createEl("textarea", {
    cls: "wf-anno-note-input wf-lp-fn-editor-input",
    attr: { placeholder: t("anno.notePlaceholder"), rows: "3" },
  });
  textarea.value = initialBody;

  const actions = pop.createDiv({ cls: "wf-anno-note-actions" });
  const cancelBtn = actions.createEl("button", {
    text: t("anno.noteCancel"),
    attr: { type: "button" },
  });
  cancelBtn.addEventListener("click", () => {
    closeInlineFootnoteQuickEdit();
    view.focus();
  });

  const saveBtn = actions.createEl("button", {
    cls: "is-primary",
    text: t("anno.noteSave"),
    attr: { type: "button" },
  });
  const submit = () => {
    const change = planUpdateFootnoteDefinitionTransaction(
      view.state.doc.toString(),
      label,
      textarea.value
    );
    closeInlineFootnoteQuickEdit();
    if (change) {
      view.dispatch({ changes: change });
    }
    view.focus();
  };
  saveBtn.addEventListener("click", submit);
  textarea.addEventListener("keydown", (evt) => {
    if (evt.key === "Escape") {
      evt.preventDefault();
      evt.stopPropagation();
      closeInlineFootnoteQuickEdit();
      view.focus();
    } else if ((evt.metaKey || evt.ctrlKey) && evt.key === "Enter") {
      evt.preventDefault();
      submit();
    }
  });

  const onOutside = (evt: PointerEvent) => {
    if (evt.target instanceof Node && (pop.contains(evt.target) || anchorEl.contains(evt.target))) {
      return;
    }
    closeInlineFootnoteQuickEdit();
  };
  const onScroll = () => closeInlineFootnoteQuickEdit();
  doc.addEventListener("pointerdown", onOutside, true);
  view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });

  activeInlinePopover = pop;
  activeInlineCleanup = () => {
    doc.removeEventListener("pointerdown", onOutside, true);
    view.scrollDOM.removeEventListener("scroll", onScroll);
  };
  const win = textarea.ownerDocument.defaultView ?? window;
  win.setTimeout(() => textarea.focus(), 10);
}
