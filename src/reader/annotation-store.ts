import type { Vault } from "obsidian";
import { isDetachedAnnotation, type BookRecord, type DetachedAnnotationRecord as Annotation, type NoteWritePolicy } from "../storage";
import { anchorMatch, buildDomTextIndex, normalizeAnchorText } from "./anchors";

type Change = (records: Annotation[]) => Annotation[];

export interface AnnotationBackend {
  list(): Promise<Annotation[]>;
  update(change: Change): Promise<void>;
}

const heading = "# Annotations\n";
function serialize(records: Annotation[]): string {
  return heading + records.map(({ noteText, ...meta }) =>
    "\n## " + meta.kind + "\n\n    " + JSON.stringify(meta) + "\n\n" +
    (noteText === undefined ? "" : noteText.split("\n").map(line => "> " + line).join("\n")) + "\n"
  ).join("");
}

function parse(markdown: string): Annotation[] {
  const [header, ...blocks] = markdown.replace(/\r\n/g, "\n").split("\n## ");
  if (header !== heading) { throw new Error("Unrecognized annotation file"); }
  return blocks.map(block => {
    const match = /^(highlight|underline|note)\n\n    ([^\n]+)\n\n([\s\S]*)\n$/.exec(block);
    if (!match) { throw new Error("Invalid annotation block"); }
    const meta: unknown = JSON.parse(match[2]);
    if (!isDetachedAnnotation(meta) || meta.kind !== match[1]) { throw new Error("Invalid annotation metadata"); }
    if (!match[3]) { return meta; }
    const lines = match[3].split("\n");
    if (lines.some(line => !line.startsWith("> "))) { throw new Error("Invalid annotation body"); }
    return { ...meta, noteText: lines.map(line => line.slice(2)).join("\n") };
  });
}

export function annotationStore(policy: NoteWritePolicy, filePath: string, vault: Vault,
  book: BookRecord, save: () => Promise<void>, inline?: AnnotationBackend): AnnotationBackend {
  if (policy === "inline") { if (!inline) { throw new Error("Missing inline backend"); } return inline; }
  if (policy === "readonly") {
    return {
      list: async () => book.annotations ?? [],
      update: async change => {
        book.annotations = change(book.annotations ?? []);
        await save();
      },
    };
  }
  const path = filePath.replace(/\.md$/i, "") + ".annotations.md";
  return {
    async list() {
      const file = vault.getFileByPath(path);
      return file ? parse(await vault.read(file)) : [];
    },
    async update(change) {
      const file = vault.getFileByPath(path);
      if (file) {
        await vault.process(file, current => serialize(change(parse(current))));
      } else {
        await vault.create(path, serialize(change([])));
      }
    },
  };
}

export function renderDetachedAnnotations(contentEl: HTMLElement, records: Annotation[], onClick?: (record: Annotation, marker: HTMLElement) => void): void {
  for (const mark of Array.from(contentEl.querySelectorAll(".wf-detached-mark"))) {
    mark.replaceWith(...Array.from(mark.childNodes));
  }
  for (const record of records) {
    const index = buildDomTextIndex(contentEl);
    if (!index) { return; }
    const quote = normalizeAnchorText(record.anchor.quote);
    const hit = anchorMatch(index.text, { ...record.anchor, quote: quote.slice(0, 200) }, record.anchor.hint);
    if (!hit || (quote.length > 200 && !index.text.startsWith(quote, hit.start))) { continue; }
    const end = Math.min(index.text.length, hit.start + quote.length);
    // Wrap each text segment separately to preserve links and inline formatting.
    let offset = end - 1;
    while (offset >= hit.start) {
      const range = index.rangeAt(offset--);
      if (!range) { continue; }
      while (offset >= hit.start) {
        const prev = index.rangeAt(offset);
        if (!prev || prev.startContainer !== range.startContainer) { break; }
        range.setStart(prev.startContainer, prev.startOffset);
        offset--;
      }
      const mark = contentEl.createEl("mark", { cls: "wf-detached-mark" });
      mark.dataset.kind = record.kind;
      mark.dataset.color = record.color ?? "plain";
      if (record.kind === "note") {
        mark.addClass("wf-detached-note");
        mark.title = record.noteText ?? "";
      }
      if (onClick) {
        mark.addEventListener("click", event => {
          event.stopPropagation();
          onClick(record, mark);
        });
      }
      range.surroundContents(mark);
    }
  }
}
