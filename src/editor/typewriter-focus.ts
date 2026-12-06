import { RangeSetBuilder, StateEffect, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { Platform } from "obsidian";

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

/** CM6 extension: IME-safe typewriter centering and active-paragraph focus decoration. */
export function createTypewriterFocusExtension(): Extension {
  const activeLine = Decoration.line({ class: "wf-para-active" });

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none;
      private raf: number | null = null;
      private readonly view: EditorView;

      constructor(view: EditorView) {
        this.view = view;
        this.decorations = this.build(view);
      }

      update(update: ViewUpdate): void {
        const refresh = update.transactions.some((tr) =>
          tr.effects.some((e) => e.is(wfRefreshEditorDecorations))
        );
        if (update.docChanged || update.selectionSet || update.viewportChanged || refresh) {
          this.decorations = this.build(update.view);
        }
        const pointerSelect = update.transactions.some((tr) => tr.isUserEvent("select.pointer"));
        if ((update.selectionSet || update.docChanged) && !update.view.composing && !pointerSelect) {
          this.scheduleCenter(update.view);
        }
      }

      private build(view: EditorView): DecorationSet {
        if (!bodyHas(view, "wf-para-focus")) return Decoration.none;
        const doc = view.state.doc;
        const head = view.state.selection.main.head;
        const lineNo = doc.lineAt(head).number;
        const range = findParagraphLineRange((n) => doc.line(n).text, doc.lines, lineNo);
        const builder = new RangeSetBuilder<Decoration>();
        for (let n = range.from; n <= range.to; n++) {
          builder.add(doc.line(n).from, doc.line(n).from, activeLine);
        }
        return builder.finish();
      }

      private scheduleCenter(view: EditorView): void {
        if (Platform.isMobile || !motionAllowed(view) || !bodyHas(view, "wf-typewriter-mode") || this.raf !== null) {
          return;
        }
        const win = view.dom.ownerDocument.defaultView ?? window;
        this.raf = win.requestAnimationFrame(() => {
          this.raf = null;
          if (view.composing || !view.hasFocus) return;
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
        if (this.raf !== null) {
          (this.view.dom.ownerDocument.defaultView ?? window).cancelAnimationFrame(this.raf);
          this.raf = null;
        }
      }
    },
    { decorations: (p) => p.decorations }
  );
}
