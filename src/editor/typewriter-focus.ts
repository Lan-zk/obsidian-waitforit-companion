import { RangeSetBuilder, StateEffect, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { Platform } from "obsidian";
import { shouldPauseParagraphFocus, shouldTriggerTypewriter } from "./zen-core";

/** StateEffect to force re-evaluation of typewriter/paragraph-focus/LP-footnote decorations. */
export const wfRefreshEditorDecorations = StateEffect.define<void>();

/** Returns the inclusive 1-based line range of the paragraph containing `lineNo`. */
export function findParagraphLineRange(
  getLineText: (n: number) => string,
  totalLines: number,
  lineNo: number
): { from: number; to: number } {
  const blank = (n: number) => getLineText(n).trim() === "";
  const cur = Math.max(1, Math.min(lineNo, totalLines));
  if (blank(cur)) return { from: cur, to: cur };
  let from = cur;
  let to = cur;
  while (from > 1 && !blank(from - 1)) from--;
  while (to < totalLines && !blank(to + 1)) to++;
  return { from, to };
}

/** True when the caret sits further than `thresholdPx` from the viewport vertical center. */
export function needsTypewriterScroll(caretY: number, viewportHeight: number, thresholdPx = 24): boolean {
  if (!(viewportHeight > 0)) return false;
  return Math.abs(caretY - viewportHeight / 2) > thresholdPx;
}

function bodyHas(view: EditorView, cls: string): boolean {
  return view.dom.ownerDocument.body.classList.contains(cls);
}

function motionAllowed(view: EditorView): boolean {
  const win = view.dom.ownerDocument.defaultView;
  if (view.dom.ownerDocument.body.classList.contains("e-ink")) return false;
  return !win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
}

function isFindOpenInLeaf(view: EditorView): boolean {
  const container = view.dom.closest(".workspace-leaf-content");
  if (!container) return false;
  const search = container.querySelector(".document-search-container");
  return search instanceof HTMLElement && search.offsetParent !== null;
}

/** CM6 extension: IME-safe typewriter centering and active-paragraph focus decoration. */
export function createTypewriterFocusExtension(): Extension {
  const activeLine = Decoration.line({ class: "wf-para-active" });

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none;
      private raf: number | null = null;
      private userScrolledAway = false;
      private readonly view: EditorView;
      private readonly onScrollIntent: () => void;

      constructor(view: EditorView) {
        this.view = view;
        this.onScrollIntent = () => {
          this.userScrolledAway = true;
        };
        view.scrollDOM.addEventListener("wheel", this.onScrollIntent, { passive: true });
        view.scrollDOM.addEventListener("pointerdown", this.onScrollIntent, { passive: true });
        this.decorations = this.build(view);
      }

      update(update: ViewUpdate): void {
        const refresh = update.transactions.some((tr) =>
          tr.effects.some((e) => e.is(wfRefreshEditorDecorations))
        );
        if (update.docChanged || update.selectionSet || update.viewportChanged || refresh) {
          this.decorations = this.build(update.view);
        }

        const doc = update.state.doc;
        const sel = update.state.selection.main;
        const fromLine = doc.lineAt(sel.from).number;
        const toLine = doc.lineAt(sel.to).number;
        const fromPara = findParagraphLineRange((n) => doc.line(n).text, doc.lines, fromLine);
        const toPara = findParagraphLineRange((n) => doc.line(n).text, doc.lines, toLine);
        const multiParagraphSelection = fromPara.from !== toPara.from;
        const findOpen = isFindOpenInLeaf(update.view);

        const isUserInput = update.transactions.some(
          (tr) => tr.isUserEvent("input") || tr.isUserEvent("delete")
        );
        const pointerSelect = update.transactions.some((tr) => tr.isUserEvent("select.pointer"));

        if (
          shouldTriggerTypewriter({
            docChanged: update.docChanged,
            isUserInput,
            composing: update.view.composing,
            pointerSelect,
            multiParagraphSelection,
            findOpen,
          })
        ) {
          this.userScrolledAway = false;
          this.scheduleCenter(update.view);
        }
      }

      private build(view: EditorView): DecorationSet {
        if (!bodyHas(view, "wf-para-focus")) {
          view.dom.classList.remove("wf-para-focus-paused");
          return Decoration.none;
        }
        const doc = view.state.doc;
        const sel = view.state.selection.main;
        const fromLine = doc.lineAt(sel.from).number;
        const toLine = doc.lineAt(sel.to).number;
        const fromPara = findParagraphLineRange((n) => doc.line(n).text, doc.lines, fromLine);
        const toPara = findParagraphLineRange((n) => doc.line(n).text, doc.lines, toLine);
        const findOpen = isFindOpenInLeaf(view);

        if (
          shouldPauseParagraphFocus({
            fromParaStart: fromPara.from,
            toParaStart: toPara.from,
            findOpen,
          })
        ) {
          view.dom.classList.add("wf-para-focus-paused");
          return Decoration.none;
        }

        view.dom.classList.remove("wf-para-focus-paused");
        const builder = new RangeSetBuilder<Decoration>();
        for (let n = fromPara.from; n <= fromPara.to; n++) {
          builder.add(doc.line(n).from, doc.line(n).from, activeLine);
        }
        return builder.finish();
      }

      private scheduleCenter(view: EditorView): void {
        if (
          Platform.isMobile ||
          !motionAllowed(view) ||
          !bodyHas(view, "wf-typewriter-mode") ||
          this.raf !== null
        ) {
          return;
        }
        const win = view.dom.ownerDocument.defaultView ?? window;
        this.raf = win.requestAnimationFrame(() => {
          this.raf = null;
          if (view.composing || !view.hasFocus || this.userScrolledAway) return;
          const head = view.state.selection.main.head;
          const coords = view.coordsAtPos(head);
          if (!coords) return;
          const scroller = view.scrollDOM;
          const rect = scroller.getBoundingClientRect();
          const caretY = (coords.top + coords.bottom) / 2 - rect.top;
          if (!needsTypewriterScroll(caretY, rect.height)) return;
          const target = scroller.scrollTop + (caretY - rect.height / 2);
          scroller.scrollTo({ top: Math.max(0, target), behavior: motionAllowed(view) ? "smooth" : "auto" });
        });
      }

      destroy(): void {
        this.view.scrollDOM.removeEventListener("wheel", this.onScrollIntent);
        this.view.scrollDOM.removeEventListener("pointerdown", this.onScrollIntent);
        if (this.raf !== null) {
          (this.view.dom.ownerDocument.defaultView ?? window).cancelAnimationFrame(this.raf);
          this.raf = null;
        }
      }
    },
    { decorations: (p) => p.decorations }
  );
}
