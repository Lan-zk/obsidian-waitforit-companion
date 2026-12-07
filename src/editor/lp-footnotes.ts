/**
 * Live Preview footnote margin projection (`MAR-03`): displays quiet, non-editing
 * side-margin previews for `[^label]` references on inactive CM6 lines without
 * modifying `EditorState.doc`, undo history, or cursor coordinates.
 */
import { RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type WaitforitCompanionPlugin from "../main";
import {
  findFootnoteDefinitionLine,
  formatFootnotePreviewSnippet,
  parseFootnoteMeta,
  scanLivePreviewFootnoteRefs,
  type FootnoteMeta,
  type LpInlineRef,
} from "../reader/footnotes";
import { stripFrontmatter } from "../reader/markdown-utils";
import { closeInlineFootnoteQuickEdit, openInlineFootnoteQuickEdit } from "./marginalia-authoring";
import { wfRefreshEditorDecorations } from "./typewriter-focus";

function estimateAsideLines(text: string): number {
  let units = 3;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 0xff ? 2 : 1;
  }
  return Math.max(1, Math.min(3, Math.ceil(units / 25)));
}

class LpFootnoteWidget extends WidgetType {
  constructor(
    private readonly label: string,
    private readonly ordinal: number,
    private readonly snippet: string,
    private readonly fullText: string,
    private readonly rawBody: string,
    private readonly refPos: number,
    private readonly offsetEm: number
  ) {
    super();
  }

  eq(other: LpFootnoteWidget): boolean {
    return (
      this.label === other.label &&
      this.ordinal === other.ordinal &&
      this.snippet === other.snippet &&
      this.fullText === other.fullText &&
      this.rawBody === other.rawBody &&
      this.refPos === other.refPos &&
      Math.abs(this.offsetEm - other.offsetEm) < 0.01
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const isReaderNote = /^r-\d+$/.test(this.label);
    const wrap = view.dom.createSpan({
      cls: isReaderNote ? "wf-lp-fn-aside is-reader-note" : "wf-lp-fn-aside",
      attr: {
        role: "button",
        tabindex: "0",
        "aria-label": `${this.fullText}`,
        title: this.fullText,
      },
    });
    wrap.remove();
    if (this.offsetEm > 0) {
      wrap.setCssProps({ "--wf-lp-fn-top": `${this.offsetEm.toFixed(2)}em` });
    }
    wrap.createSpan({
      cls: "wf-lp-fn-num",
      text: isReaderNote ? `[^${this.label}] ` : this.ordinal > 0 ? `${this.ordinal}. ` : "↳ ",
    });
    wrap.createSpan({
      cls: "wf-lp-fn-text",
      text: this.snippet,
    });
    wrap.addEventListener("mousedown", (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
    });
    const jumpToDef = () => {
      const lineNo = findFootnoteDefinitionLine(view.state.doc.toString(), this.label);
      if (lineNo === null || lineNo < 1 || lineNo > view.state.doc.lines) return;
      const line = view.state.doc.line(lineNo);
      view.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: "center" }),
      });
      view.focus();
    };
    const activateFn = () => {
      openInlineFootnoteQuickEdit({
        view,
        anchorEl: wrap,
        label: this.label,
        initialBody: this.rawBody,
        isReaderAnnotation: isReaderNote,
        refPos: this.refPos,
        onJumpToDef: jumpToDef,
      });
    };
    wrap.addEventListener("click", (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      if (evt.metaKey || evt.ctrlKey) {
        jumpToDef();
        return;
      }
      activateFn();
    });
    wrap.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter" || evt.key === " ") {
        evt.preventDefault();
        evt.stopPropagation();
        activateFn();
      }
    });
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export function createLpFootnoteExtension(plugin: WaitforitCompanionPlugin): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private cachedDoc: unknown = null;
      private cachedMeta: FootnoteMeta | null = null;
      private cachedRefs: Map<number, LpInlineRef[]> | null = null;

      constructor(view: EditorView) {
        this.decorations = this.buildDecorations(view);
      }

      update(update: ViewUpdate): void {
        const refresh = update.transactions.some((tr) =>
          tr.effects.some((e) => e.is(wfRefreshEditorDecorations))
        );
        if (update.docChanged || update.selectionSet || update.viewportChanged || refresh) {
          this.decorations = this.buildDecorations(update.view);
        }
      }

      private ensureIndex(view: EditorView): {
        meta: FootnoteMeta;
        refs: Map<number, LpInlineRef[]>;
      } {
        const doc = view.state.doc;
        if (this.cachedDoc !== doc || !this.cachedMeta || !this.cachedRefs) {
          this.cachedDoc = doc;
          const raw = doc.toString();
          this.cachedMeta = parseFootnoteMeta(stripFrontmatter(raw));
          this.cachedRefs = scanLivePreviewFootnoteRefs(raw, this.cachedMeta);
        }
        return { meta: this.cachedMeta, refs: this.cachedRefs };
      }

      private buildDecorations(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        if (!plugin.settings.enableSidenotes) return builder.finish();

        const sourceView = view.dom.closest(".markdown-source-view");
        if (!sourceView || !sourceView.classList.contains("is-live-preview")) {
          return builder.finish();
        }

        const doc = view.state.doc;
        const { meta, refs } = this.ensureIndex(view);
        if (refs.size === 0) return builder.finish();

        const activeLines = new Set<number>();
        for (const range of view.state.selection.ranges) {
          const fromLine = doc.lineAt(range.from).number;
          const toLine = doc.lineAt(range.to).number;
          for (let lineNo = fromLine; lineNo <= toLine; lineNo++) {
            activeLines.add(lineNo);
          }
        }

        const seenLines = new Set<number>();
        for (const { from, to } of view.visibleRanges) {
          let pos = from;
          while (pos <= to) {
            const line = doc.lineAt(pos);
            if (!seenLines.has(line.number)) {
              seenLines.add(line.number);
              const lineRefs = !activeLines.has(line.number) ? refs.get(line.number) : undefined;
              if (lineRefs) {
                let stackEm = 0;
                for (const ref of lineRefs) {
                  const noteBody = meta.notes.get(ref.label);
                  if (!noteBody) continue;
                  const ordinal = meta.order.get(ref.label) ?? 0;
                  const snippet = formatFootnotePreviewSnippet(noteBody);
                  const fullText = formatFootnotePreviewSnippet(noteBody, 220);
                  const widgetPos = line.from + ref.endCol;
                  builder.add(
                    widgetPos,
                    widgetPos,
                    Decoration.widget({
                      side: 1,
                      widget: new LpFootnoteWidget(
                        ref.label,
                        ordinal,
                        snippet,
                        fullText,
                        noteBody,
                        line.from + ref.col,
                        stackEm
                      ),
                    })
                  );
                  stackEm += estimateAsideLines(snippet) * 1.5 + 0.45;
                }
              }
            }
            pos = line.to + 1;
          }
        }

        return builder.finish();
      }

      destroy(): void {
        closeInlineFootnoteQuickEdit();
      }
    },
    {
      decorations: (pluginInstance) => pluginInstance.decorations,
    }
  );
}
