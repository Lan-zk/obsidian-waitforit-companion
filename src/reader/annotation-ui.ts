import { RovingTabStop } from "./roving-tab-stop";
/**
 * Shared annotation UI & DOM selection helpers for both BookReaderView and
 * Obsidian's built-in Reading View:
 * - Fast O(1) DOM Range -> (selected, prefix, suffix) extraction
 * - Collapsible top brush toolbar (`browse` / `highlight` / `underline` / `note`)
 * - Floating selection action bar
 * - Inline footnote annotation editor popover
 * - Right-click Obsidian context menu
 */
import { Menu, Platform, setIcon } from "obsidian";
import { t, type MessageKey } from "../i18n";
import {
  HIGHLIGHT_COLORS,
  HIGHLIGHT_COLOR_EMOJI,
  type HighlightColor,
  type SelectionQuery,
} from "./annotations";

export type ReaderToolMode = "browse" | "highlight" | "underline" | "note";

export interface ExtractedSelection {
  query: SelectionQuery;
  range: Range;
  rect: DOMRect;
  domHighlightColor: HighlightColor | null;
  domHasUnderline: boolean;
}

export interface AnnotationContextTarget {
  selection: ExtractedSelection | null;
  footnoteTarget: HTMLElement | null;
}

const SKIP_TEXT_SELECTOR = [
  ".wf-reader-doc-title",
  ".wf-reader-fn",
  ".wf-auto-sidenote-toggle",
  ".wf-auto-sidenote-check",
  ".sidenote",
  ".marginnote",
  "sup.footnote-ref",
  "section.footnotes",
  ".metadata-container",
  ".frontmatter",
  ".frontmatter-container",
  ".markdown-embed",
  ".internal-embed",
  ".wf-anno-topbar",
  ".wf-anno-float",
  ".wf-anno-note-pop",
  "script",
  "style",
  "button",
  ".copy-code-button",
  ".callout-icon",
  ".callout-fold",
  ".collapse-indicator",
  ".katex-mathml",
  "svg",
].join(", ");

const BLOCK_SELECTOR = "p, li, h1, h2, h3, h4, h5, h6, pre, td, th, blockquote";

const COLOR_LABEL_KEYS: Record<HighlightColor, MessageKey> = {
  plain: "anno.color.plain",
  red: "anno.color.red",
  orange: "anno.color.orange",
  yellow: "anno.color.yellow",
  green: "anno.color.green",
  blue: "anno.color.blue",
  purple: "anno.color.purple",
};

function isSkippedTextNode(node: Text): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  if (parent.closest(SKIP_TEXT_SELECTOR)) return true;
  if (parent.getClientRects().length === 0) return true;
  return false;
}

function normalizedTextSlice(node: Text, from: number, to: number): string {
  const raw = (node.nodeValue ?? "").slice(from, to);
  if (!raw) return "";
  const inMark = Boolean(node.parentElement?.closest("mark"));
  let start = 0;
  if (inMark && from === 0) {
    const dotPrefix = (node.nodeValue ?? "").match(/^(?:🔴|🟠|🟡|🟢|🔵|🟣)[ \t]*/u);
    if (dotPrefix) start = Math.min(raw.length, dotPrefix[0].length);
  }
  return raw.slice(start).replace(/\s+/g, " ");
}

function findFirstTextNodeInRange(range: Range, containerEl: HTMLElement): Text | null {
  const startNode = range.startContainer;
  if (startNode.nodeType === Node.TEXT_NODE) {
    return isSkippedTextNode(startNode as Text) ? null : (startNode as Text);
  }
  const walker = containerEl.ownerDocument.createTreeWalker(containerEl, NodeFilter.SHOW_TEXT);
  walker.currentNode = startNode;
  let n: Node | null;
  while ((n = walker.nextNode())) {
    if (!range.intersectsNode(n)) break;
    if (!isSkippedTextNode(n as Text)) return n as Text;
  }
  return null;
}

function findLastTextNodeInRange(range: Range, containerEl: HTMLElement): Text | null {
  const endNode = range.endContainer;
  if (endNode.nodeType === Node.TEXT_NODE) {
    return isSkippedTextNode(endNode as Text) ? null : (endNode as Text);
  }
  const walker = containerEl.ownerDocument.createTreeWalker(containerEl, NodeFilter.SHOW_TEXT);
  walker.currentNode = endNode;
  let last: Text | null = null;
  let n: Node | null;
  while ((n = walker.nextNode())) {
    if (!range.intersectsNode(n)) break;
    if (!isSkippedTextNode(n as Text)) last = n as Text;
  }
  if (last) return last;

  const first = findFirstTextNodeInRange(range, containerEl);
  if (!first) return null;
  walker.currentNode = first;
  last = first;
  while ((n = walker.nextNode())) {
    if (!range.intersectsNode(n)) break;
    if (!isSkippedTextNode(n as Text)) last = n as Text;
  }
  return last;
}

function collectSelectedText(containerEl: HTMLElement, range: Range): string {
  if (range.commonAncestorContainer.nodeType === Node.TEXT_NODE) {
    const tNode = range.commonAncestorContainer as Text;
    if (isSkippedTextNode(tNode)) return "";
    return normalizedTextSlice(tNode, range.startOffset, range.endOffset).trim();
  }

  const doc = containerEl.ownerDocument;
  const walker = doc.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  let out = "";
  let prevBlock: Element | null = null;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (!range.intersectsNode(node)) continue;
    const tNode = node as Text;
    if (isSkippedTextNode(tNode)) continue;
    const len = tNode.nodeValue?.length ?? 0;
    const from = tNode === range.startContainer ? range.startOffset : 0;
    const to = tNode === range.endContainer ? range.endOffset : len;
    if (to <= from) continue;
    const block = tNode.parentElement?.closest(BLOCK_SELECTOR) ?? null;
    if (prevBlock && block !== prevBlock && out && !out.endsWith(" ")) {
      out += " ";
    }
    prevBlock = block;
    out += normalizedTextSlice(tNode, from, to);
  }
  return out.replace(/\s+/g, " ").trim();
}

function collectSurroundingContext(
  containerEl: HTMLElement,
  range: Range
): { prefix: string; suffix: string } {
  const doc = containerEl.ownerDocument;
  let prefix = "";
  const firstNode = findFirstTextNodeInRange(range, containerEl);
  if (firstNode) {
    if (firstNode === range.startContainer && range.startOffset > 0) {
      prefix = normalizedTextSlice(firstNode, 0, range.startOffset);
    }
    const walker = doc.createTreeWalker(containerEl, NodeFilter.SHOW_TEXT);
    walker.currentNode = firstNode;
    let prev: Node | null;
    while (prefix.length < 72 && (prev = walker.previousNode())) {
      const tNode = prev as Text;
      if (isSkippedTextNode(tNode)) continue;
      const piece = normalizedTextSlice(tNode, 0, tNode.nodeValue?.length ?? 0);
      if (piece) prefix = `${piece} ${prefix}`;
    }
  }

  let suffix = "";
  const lastNode = findLastTextNodeInRange(range, containerEl);
  if (lastNode) {
    const len = lastNode.nodeValue?.length ?? 0;
    if (lastNode === range.endContainer && range.endOffset < len) {
      suffix = normalizedTextSlice(lastNode, range.endOffset, len);
    }
    const walker = doc.createTreeWalker(containerEl, NodeFilter.SHOW_TEXT);
    walker.currentNode = lastNode;
    let next: Node | null;
    while (suffix.length < 72 && (next = walker.nextNode())) {
      const tNode = next as Text;
      if (isSkippedTextNode(tNode)) continue;
      const piece = normalizedTextSlice(tNode, 0, tNode.nodeValue?.length ?? 0);
      if (piece) suffix = `${suffix} ${piece}`;
    }
  }

  return {
    prefix: prefix.replace(/\s+/g, " ").trimEnd().slice(-64),
    suffix: suffix.replace(/\s+/g, " ").trimStart().slice(0, 64),
  };
}

function detectMarkColor(markEl: Element): HighlightColor {
  const attr = markEl.getAttribute("data-highlight") ?? markEl.getAttribute("data-color");
  if (
    attr === "red" ||
    attr === "orange" ||
    attr === "yellow" ||
    attr === "green" ||
    attr === "blue" ||
    attr === "purple"
  ) {
    return attr;
  }
  const text = markEl.textContent ?? "";
  if (text.startsWith("🔴")) return "red";
  if (text.startsWith("🟠")) return "orange";
  if (text.startsWith("🟡")) return "yellow";
  if (text.startsWith("🟢")) return "green";
  if (text.startsWith("🔵")) return "blue";
  if (text.startsWith("🟣")) return "purple";
  return "plain";
}

function inspectDomFormatting(
  containerEl: HTMLElement,
  range: Range
): { domHighlightColor: HighlightColor | null; domHasUnderline: boolean } {
  const anchorEl =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;

  const enclosingMark = anchorEl?.closest('mark:not(.wf-reader-hit):not([data-kind="underline"]):not([data-kind="note"])') ?? null;
  let domHighlightColor: HighlightColor | null = enclosingMark ? detectMarkColor(enclosingMark) : null;
  let domHasUnderline = Boolean(anchorEl?.closest('u, [data-kind="underline"]'));

  if (!domHighlightColor || !domHasUnderline) {
    const walker = containerEl.ownerDocument.createTreeWalker(
      range.commonAncestorContainer,
      NodeFilter.SHOW_ELEMENT
    );
    let el: Node | null;
    while ((el = walker.nextNode())) {
      if (!(el instanceof Element) || !range.intersectsNode(el)) continue;
      if (!domHighlightColor && el.matches('mark:not(.wf-reader-hit):not([data-kind="underline"]):not([data-kind="note"])')) {
        domHighlightColor = detectMarkColor(el);
      }
      if (!domHasUnderline && (el.tagName === "U" || el.getAttribute("data-kind") === "underline")) {
        domHasUnderline = true;
      }
    }
  }

  return { domHighlightColor, domHasUnderline };
}

/** Computes a non-zero bounding rect for a DOM `Range`. */
export function getSelectionBoundingRect(range: Range): DOMRect {
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
  if (rects.length === 0) return range.getBoundingClientRect();
  let left = rects[0].left;
  let top = rects[0].top;
  let right = rects[0].right;
  let bottom = rects[0].bottom;
  for (let i = 1; i < rects.length; i++) {
    left = Math.min(left, rects[i].left);
    top = Math.min(top, rects[i].top);
    right = Math.max(right, rects[i].right);
    bottom = Math.max(bottom, rects[i].bottom);
  }
  return new DOMRect(left, top, right - left, bottom - top);
}

/** Extracts normalized selection text, surrounding context, and visual DOM rect from `containerEl`. */
export function extractSelectionFromContainer(
  containerEl: HTMLElement,
  selection: Selection | null,
  hint: number
): ExtractedSelection | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!containerEl.contains(range.commonAncestorContainer)) return null;

  const ancestorEl =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  if (ancestorEl?.closest(SKIP_TEXT_SELECTOR)) return null;

  const selected = collectSelectedText(containerEl, range);
  if (!selected) return null;

  const { prefix, suffix } = collectSurroundingContext(containerEl, range);
  const { domHighlightColor, domHasUnderline } = inspectDomFormatting(containerEl, range);
  const rect = getSelectionBoundingRect(range);

  return {
    query: { selected, prefix, suffix, hint },
    range: range.cloneRange(),
    rect,
    domHighlightColor,
    domHasUnderline,
  };
}

/** Inspects a right-click event inside `containerEl` for selection, mark/underline element, or footnote marker. */
export function inspectContextTarget(
  containerEl: HTMLElement,
  event: MouseEvent,
  hint: number
): AnnotationContextTarget | null {
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (!target || !containerEl.contains(target)) return null;

  const fnMarker = target.closest<HTMLElement>(
    ".wf-reader-fn, .wf-auto-sidenote-toggle, sup.footnote-ref"
  );
  if (fnMarker) {
    return { selection: null, footnoteTarget: fnMarker };
  }

  const win = containerEl.ownerDocument.defaultView;
  const sel = win?.getSelection() ?? null;
  const extracted = extractSelectionFromContainer(containerEl, sel, hint);
  if (extracted) {
    return { selection: extracted, footnoteTarget: null };
  }

  const existingEl = target.closest<HTMLElement>("mark:not(.wf-reader-hit), u");
  if (existingEl && !existingEl.closest(SKIP_TEXT_SELECTOR)) {
    const range = containerEl.ownerDocument.createRange();
    range.selectNodeContents(existingEl);
    const selected = collectSelectedText(containerEl, range);
    if (selected) {
      const { prefix, suffix } = collectSurroundingContext(containerEl, range);
      const { domHighlightColor, domHasUnderline } = inspectDomFormatting(containerEl, range);
      return {
        selection: {
          query: { selected, prefix, suffix, hint },
          range,
          rect: getSelectionBoundingRect(range),
          domHighlightColor,
          domHasUnderline,
        },
        footnoteTarget: null,
      };
    }
  }

  return null;
}

function createSwatchStrip(
  parent: HTMLElement,
  activeColor: HighlightColor | null,
  onPick: (color: HighlightColor) => void
): Map<HighlightColor, HTMLButtonElement> {
  const strip = parent.createDiv({ cls: "wf-anno-swatches" });
  const buttons = new Map<HighlightColor, HTMLButtonElement>();
  for (const color of HIGHLIGHT_COLORS) {
    const btn = strip.createEl("button", {
      cls: `wf-anno-swatch${activeColor === color ? " is-active" : ""}`,
      attr: {
        type: "button",
        "data-color": color,
        "aria-label": t(COLOR_LABEL_KEYS[color]),
      },
    });
    btn.createSpan({ cls: "wf-anno-swatch-dot" });
    btn.addEventListener("mousedown", (evt) => evt.preventDefault());
    btn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      onPick(color);
    });
    buttons.set(color, btn);
  }
  return buttons;
}

export interface AnnotationTopBarCallbacks {
  onToggleExpand: (expanded: boolean) => void;
  onModeChange: (mode: ReaderToolMode) => void;
  onBrushColorChange: (color: HighlightColor) => void;
  onToggleDrawer?: () => void;
  onStateChange?: (state: { enabled: boolean; expanded: boolean; mode: ReaderToolMode }) => void;
}

/** Collapsible top annotation brush bar shared by BookReaderView and Reading View. */
export class AnnotationTopBar {
  private readonly barEl: HTMLDivElement;
  private readonly roving: RovingTabStop;
  private readonly modeButtons = new Map<ReaderToolMode, HTMLButtonElement>();
  private readonly swatchButtons: Map<HighlightColor, HTMLButtonElement>;
  private readonly drawerBtn: HTMLButtonElement | null = null;

  private enabled = true;
  private expanded = false;
  private mode: ReaderToolMode = "browse";
  private brushColor: HighlightColor = "yellow";

  constructor(
    private readonly hostEl: HTMLElement,
    private readonly callbacks: AnnotationTopBarCallbacks,
    initial: { enabled?: boolean; expanded?: boolean; brushColor?: HighlightColor } = {}
  ) {
    this.enabled = initial.enabled ?? true;
    this.expanded = initial.expanded ?? false;
    this.brushColor = initial.brushColor ?? "yellow";

    this.barEl = hostEl.createDiv({
      cls: "wf-anno-topbar",
      attr: { role: "toolbar", "aria-label": t("action.annotationToolbar") },
    });
    this.barEl.addEventListener("pointerdown", (evt) => evt.stopPropagation());

    const modes: Array<{ mode: ReaderToolMode; icon: string; label: MessageKey }> = [
      { mode: "browse", icon: "mouse-pointer", label: "anno.modeBrowse" },
      { mode: "highlight", icon: "highlighter", label: "anno.modeHighlight" },
      { mode: "underline", icon: "underline", label: "anno.modeUnderline" },
      { mode: "note", icon: "message-square-plus", label: "anno.modeNote" },
    ];

    for (const item of modes) {
      const btn = this.barEl.createEl("button", {
        cls: "wf-anno-btn",
        attr: {
          type: "button",
          "aria-label": t(item.label),
        },
      });
      const iconEl = btn.createSpan();
      setIcon(iconEl, item.icon);
      btn.createSpan({ cls: "wf-anno-btn-label", text: t(item.label) });
      btn.addEventListener("mousedown", (evt) => evt.preventDefault());
      btn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.setMode(item.mode, true);
      });
      this.modeButtons.set(item.mode, btn);
    }

    this.barEl.createDiv({ cls: "wf-anno-sep" });
    this.swatchButtons = createSwatchStrip(this.barEl, this.brushColor, (color) => {
      this.setBrushColor(color, true);
      if (this.mode === "browse") {
        this.setMode("highlight", true);
      }
    });
    this.barEl.createDiv({ cls: "wf-anno-sep" });

    if (callbacks.onToggleDrawer) {
      this.drawerBtn = this.barEl.createEl("button", {
        cls: "wf-anno-btn",
        attr: {
          type: "button",
          "aria-label": t("action.annotationsDrawer"),
          title: t("action.annotationsDrawer"),
        },
      });
      setIcon(this.drawerBtn, "notebook-text");
      this.drawerBtn.addEventListener("mousedown", (evt) => evt.preventDefault());
      this.drawerBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.callbacks.onToggleDrawer?.();
      });
    }

    const collapseBtn = this.barEl.createEl("button", {
      cls: "wf-anno-btn",
      attr: {
        type: "button",
        "aria-label": t("anno.toolsCollapse"),
      },
    });
    setIcon(collapseBtn, "chevron-up");
    collapseBtn.addEventListener("mousedown", (evt) => evt.preventDefault());
    collapseBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.setExpanded(false, true);
    });

    this.roving = new RovingTabStop(this.barEl);
    this.syncDom();
  }

  getMode(): ReaderToolMode {
    return this.enabled ? this.mode : "browse";
  }

  getBrushColor(): HighlightColor {
    return this.brushColor;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  contains(target: EventTarget | null): boolean {
    return target instanceof Node && this.barEl.contains(target);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.mode = "browse";
    this.syncDom();
  }

  setExpanded(expanded: boolean, notify = false): void {
    this.expanded = expanded;
    if (!expanded && this.mode !== "browse") {
      this.mode = "browse";
      if (notify) this.callbacks.onModeChange("browse");
    }
    this.syncDom();
    if (notify) this.callbacks.onToggleExpand(expanded);
  }

  setMode(mode: ReaderToolMode, notify = false): void {
    this.mode = mode;
    this.syncDom();
    if (notify) this.callbacks.onModeChange(mode);
  }

  setBrushColor(color: HighlightColor, notify = false): void {
    this.brushColor = color;
    this.syncDom();
    if (notify) this.callbacks.onBrushColorChange(color);
  }

  setDrawerOpen(open: boolean): void {
    if (!this.drawerBtn) return;
    this.drawerBtn.classList.toggle("is-active", open);
    this.drawerBtn.setAttribute("aria-pressed", open ? "true" : "false");
  }

  private syncDom(): void {
    this.barEl.hidden = !this.enabled || !this.expanded;
    this.roving.ensure();
    this.hostEl.classList.toggle("wf-pen-active", this.enabled && this.mode !== "browse");
    for (const [m, btn] of this.modeButtons.entries()) {
      const active = m === this.mode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
    for (const [c, btn] of this.swatchButtons.entries()) {
      const active = c === this.brushColor;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
    this.callbacks.onStateChange?.({
      enabled: this.enabled,
      expanded: this.expanded,
      mode: this.mode,
    });
  }

  destroy(): void {
    this.hostEl.classList.remove("wf-pen-active");
    this.barEl.remove();
  }
}

export interface AnnotationFloatBarCallbacks {
  onCopy: () => void;
  onHighlight: (color: HighlightColor, activeColor: HighlightColor | null) => void;
  onUnderline: (active: boolean) => void;
  onAnnotate: () => void;
  onClear: () => void;
}

/** Floating selection toolbar anchored near selected prose. */
export class AnnotationFloatBar {
  private rootEl: HTMLDivElement | null = null;

  constructor(
    private readonly hostEl: HTMLElement,
    private readonly callbacks: AnnotationFloatBarCallbacks
  ) {}

  isOpen(): boolean {
    return this.rootEl !== null;
  }

  contains(target: EventTarget | null): boolean {
    return target instanceof Node && this.rootEl !== null && this.rootEl.contains(target);
  }

  show(selection: ExtractedSelection): void {
    this.hide();
    const bar = this.hostEl.createDiv({
      cls: "wf-anno-float",
      attr: { role: "toolbar", "aria-label": t("action.annotationToolbar") },
    });
    bar.addEventListener("pointerdown", (evt) => evt.stopPropagation());

    const copyBtn = bar.createEl("button", {
      cls: "wf-anno-btn",
      attr: { type: "button", "aria-label": t("anno.copy") },
    });
    setIcon(copyBtn, "copy");
    copyBtn.addEventListener("mousedown", (evt) => evt.preventDefault());
    copyBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.callbacks.onCopy();
    });

    bar.createDiv({ cls: "wf-anno-sep" });
    createSwatchStrip(bar, selection.domHighlightColor, (color) => {
      this.callbacks.onHighlight(color, selection.domHighlightColor);
    });
    bar.createDiv({ cls: "wf-anno-sep" });

    const underlineBtn = bar.createEl("button", {
      cls: `wf-anno-btn${selection.domHasUnderline ? " is-active" : ""}`,
      attr: { type: "button", "aria-label": t("anno.underline") },
    });
    setIcon(underlineBtn, "underline");
    underlineBtn.addEventListener("mousedown", (evt) => evt.preventDefault());
    underlineBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.callbacks.onUnderline(selection.domHasUnderline);
    });

    const noteBtn = bar.createEl("button", {
      cls: "wf-anno-btn",
      attr: { type: "button", "aria-label": t("anno.annotate") },
    });
    setIcon(noteBtn, "message-square-plus");
    noteBtn.addEventListener("mousedown", (evt) => evt.preventDefault());
    noteBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.callbacks.onAnnotate();
    });

    if (selection.domHighlightColor !== null || selection.domHasUnderline) {
      const clearBtn = bar.createEl("button", {
        cls: "wf-anno-btn",
        attr: { type: "button", "aria-label": t("anno.clearFormat") },
      });
      setIcon(clearBtn, "eraser");
      clearBtn.addEventListener("mousedown", (evt) => evt.preventDefault());
      clearBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.callbacks.onClear();
      });
    }

    this.rootEl = bar;
    this.positionNear(selection.rect);
  }

  private positionNear(rect: DOMRect): void {
    if (!this.rootEl) return;
    const hostRect = this.hostEl.getBoundingClientRect();
    const isNarrow = Platform.isMobile || hostRect.width < 520;
    this.rootEl.classList.toggle("is-mobile-sheet", isNarrow);
    if (isNarrow) return;

    const barWidth = this.rootEl.offsetWidth || 320;
    const barHeight = this.rootEl.offsetHeight || 36;
    const margin = 12;
    const gap = 8;

    const centerX = rect.left - hostRect.left + rect.width / 2;
    const left = Math.max(
      margin,
      Math.min(centerX - barWidth / 2, hostRect.width - barWidth - margin)
    );
    let top = rect.top - hostRect.top - barHeight - gap;
    if (top < 46) {
      top = Math.min(hostRect.height - barHeight - 44, rect.bottom - hostRect.top + gap);
    }

    this.rootEl.setCssProps({
      "--wf-anno-left": `${Math.round(left)}px`,
      "--wf-anno-top": `${Math.round(Math.max(margin, top))}px`,
    });
  }

  hide(): void {
    if (!this.rootEl) return;
    this.rootEl.remove();
    this.rootEl = null;
  }
}

export interface NotePopoverOpenOptions {
  mode: "create" | "edit";
  anchorRect: DOMRect;
  quote?: string;
  initialText?: string;
  alsoHighlightDefault?: boolean;
  onSave: (noteText: string, alsoHighlight: boolean) => void | Promise<void>;
  onDelete?: () => void | Promise<void>;
  onClose?: () => void;
}

/** Inline footnote annotation editor popover anchored near the selection or footnote trigger. */
export class AnnotationNotePopover {
  private rootEl: HTMLDivElement | null = null;
  private onCloseCb: (() => void) | null = null;
  private vvCleanup: (() => void) | null = null;

  constructor(private readonly hostEl: HTMLElement) {}

  isOpen(): boolean {
    return this.rootEl !== null;
  }

  contains(target: EventTarget | null): boolean {
    return target instanceof Node && this.rootEl !== null && this.rootEl.contains(target);
  }

  open(opts: NotePopoverOpenOptions): void {
    this.close();
    this.onCloseCb = opts.onClose ?? null;

    const pop = this.hostEl.createDiv({
      cls: "wf-anno-note-pop",
      attr: {
        role: "dialog",
        "aria-label": t(opts.mode === "create" ? "anno.noteTitleNew" : "anno.noteTitleEdit"),
      },
    });
    pop.addEventListener("pointerdown", (evt) => evt.stopPropagation());

    const head = pop.createDiv({ cls: "wf-anno-note-head" });
    head.createSpan({
      text: t(opts.mode === "create" ? "anno.noteTitleNew" : "anno.noteTitleEdit"),
    });
    const closeBtn = head.createEl("button", {
      cls: "wf-reader-overlay-close clickable-icon",
      text: "×",
      attr: { type: "button", "aria-label": t("anno.noteCancel") },
    });
    closeBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.close();
    });

    if (opts.quote) {
      pop.createEl("blockquote", { cls: "wf-anno-note-quote", text: opts.quote });
    }

    const input = pop.createEl("textarea", {
      cls: "wf-anno-note-input",
      attr: { placeholder: t("anno.notePlaceholder") },
    });
    if (opts.initialText) input.value = opts.initialText;

    const foot = pop.createDiv({ cls: "wf-anno-note-foot" });
    let highlightCheck: HTMLInputElement | null = null;
    if (opts.mode === "create") {
      const label = foot.createEl("label", { cls: "wf-anno-note-opt" });
      highlightCheck = label.createEl("input", { attr: { type: "checkbox" } });
      highlightCheck.checked = Boolean(opts.alsoHighlightDefault);
      label.createSpan({ text: t("anno.noteAlsoHighlight") });
    }

    const actions = foot.createDiv({ cls: "wf-anno-note-actions" });
    if (opts.mode === "edit" && opts.onDelete) {
      const delBtn = actions.createEl("button", {
        cls: "is-danger",
        text: t("anno.noteDelete"),
        attr: { type: "button" },
      });
      delBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        const fn = opts.onDelete!;
        this.close();
        void fn();
      });
    }

    const cancelBtn = actions.createEl("button", {
      text: t("anno.noteCancel"),
      attr: { type: "button" },
    });
    cancelBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.close();
    });

    const saveBtn = actions.createEl("button", {
      cls: "is-primary",
      text: t("anno.noteSave"),
      attr: { type: "button" },
    });

    const commit = () => {
      const val = input.value.trim();
      if (!val) {
        input.focus();
        return;
      }
      const alsoHl = Boolean(highlightCheck?.checked);
      this.close();
      void opts.onSave(val, alsoHl);
    };

    saveBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      commit();
    });

    input.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape") {
        evt.preventDefault();
        evt.stopPropagation();
        this.close();
      } else if (evt.key === "Enter" && (evt.metaKey || evt.ctrlKey)) {
        evt.preventDefault();
        evt.stopPropagation();
        commit();
      }
    });

    this.rootEl = pop;
    this.positionNear(opts.anchorRect);

    const win = this.hostEl.ownerDocument.defaultView ?? window;
    if (Platform.isMobile && win.visualViewport) {
      const vv = win.visualViewport;
      const syncKeyboardOffset = () => {
        if (this.rootEl !== pop) return;
        const kb = Math.max(0, Math.round(win.innerHeight - vv.height - vv.offsetTop));
        pop.setCssProps({ "--wf-kb-offset": `${kb}px` });
      };
      vv.addEventListener("resize", syncKeyboardOffset);
      vv.addEventListener("scroll", syncKeyboardOffset);
      syncKeyboardOffset();
      this.vvCleanup = () => {
        vv.removeEventListener("resize", syncKeyboardOffset);
        vv.removeEventListener("scroll", syncKeyboardOffset);
      };
    }

    win.requestAnimationFrame(() => {
      if (this.rootEl !== pop) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }

  private positionNear(rect: DOMRect): void {
    if (!this.rootEl) return;
    const hostRect = this.hostEl.getBoundingClientRect();
    const isNarrow = Platform.isMobile || hostRect.width < 560;
    this.rootEl.classList.toggle("is-sheet", isNarrow);
    if (isNarrow) return;

    const width = this.rootEl.offsetWidth || 340;
    const height = this.rootEl.offsetHeight || 190;
    const margin = 12;
    const gap = 8;

    const left = Math.max(
      margin,
      Math.min(rect.left - hostRect.left + rect.width / 2 - width / 2, hostRect.width - width - margin)
    );
    let top = rect.bottom - hostRect.top + gap;
    if (top + height > hostRect.height - 44) {
      top = Math.max(margin, rect.top - hostRect.top - height - gap);
    }

    this.rootEl.setCssProps({
      "--wf-anno-left": `${Math.round(left)}px`,
      "--wf-anno-top": `${Math.round(top)}px`,
    });
  }

  close(): void {
    if (!this.rootEl) return;
    this.vvCleanup?.();
    this.vvCleanup = null;
    const cb = this.onCloseCb;
    this.onCloseCb = null;
    this.rootEl.remove();
    this.rootEl = null;
    cb?.();
  }
}

export interface ContextMenuHandlers {
  onCopy: (sel: ExtractedSelection) => void;
  onHighlight: (sel: ExtractedSelection, color: HighlightColor) => void;
  onRemoveHighlight: (sel: ExtractedSelection) => void;
  onToggleUnderline: (sel: ExtractedSelection, active: boolean) => void;
  onAnnotate: (sel: ExtractedSelection) => void;
  onClearAll: (sel: ExtractedSelection) => void;
  onEditFootnote?: (marker: HTMLElement) => void;
  onDeleteFootnote?: (marker: HTMLElement) => void;
}

/** Shows Obsidian's native context menu with copy, highlight colors, underline, and annotation actions. */
export function showAnnotationContextMenu(
  event: MouseEvent,
  target: AnnotationContextTarget,
  handlers: ContextMenuHandlers
): void {
  const menu = new Menu();

  if (target.footnoteTarget) {
    const marker = target.footnoteTarget;
    if (handlers.onEditFootnote) {
      menu.addItem((item) =>
        item
          .setTitle(t("anno.editNote"))
          .setIcon("pencil")
          .onClick(() => handlers.onEditFootnote!(marker))
      );
    }
    if (handlers.onDeleteFootnote) {
      menu.addItem((item) =>
        item
          .setTitle(t("anno.deleteNote"))
          .setIcon("trash-2")
          .setWarning(true)
          .onClick(() => handlers.onDeleteFootnote!(marker))
      );
    }
    menu.showAtMouseEvent(event);
    return;
  }

  const sel = target.selection;
  if (!sel) return;

  menu.addItem((item) =>
    item
      .setTitle(t("anno.copy"))
      .setIcon("copy")
      .onClick(() => handlers.onCopy(sel))
  );
  menu.addSeparator();

  for (const color of HIGHLIGHT_COLORS) {
    const prefix = color === "plain" ? "" : `${HIGHLIGHT_COLOR_EMOJI[color]} `;
    const isCurrent = sel.domHighlightColor === color;
    menu.addItem((item) =>
      item
        .setTitle(`${prefix}${t(COLOR_LABEL_KEYS[color])}`)
        .setIcon("highlighter")
        .setChecked(isCurrent)
        .onClick(() => {
          if (isCurrent) handlers.onRemoveHighlight(sel);
          else handlers.onHighlight(sel, color);
        })
    );
  }

  menu.addSeparator();
  menu.addItem((item) =>
    item
      .setTitle(sel.domHasUnderline ? t("anno.removeUnderline") : t("anno.underline"))
      .setIcon("underline")
      .setChecked(sel.domHasUnderline)
      .onClick(() => handlers.onToggleUnderline(sel, sel.domHasUnderline))
  );

  menu.addItem((item) =>
    item
      .setTitle(t("anno.annotate"))
      .setIcon("message-square-plus")
      .onClick(() => handlers.onAnnotate(sel))
  );

  if (sel.domHighlightColor !== null || sel.domHasUnderline) {
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle(t("anno.clearFormat"))
        .setIcon("eraser")
        .onClick(() => handlers.onClearAll(sel))
    );
  }

  menu.showAtMouseEvent(event);
}
