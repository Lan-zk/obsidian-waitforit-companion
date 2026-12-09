export interface ConvertedBook {
  title: string;
  author?: string;
  description?: string;
  cover?: string;
  blocks: string[];
  assets: Map<string, Uint8Array<ArrayBuffer>>;
}

export function escapeText(text: string): string {
  return text.replace(/[\\`*_\[\]<>~]/g, "\\$&")
    .replace(/^(?:[#>+-](?=\s)|(?:\d+)([.)])(?=\s)|[-=]{3,}$)/gm, (mark, suffix: string | undefined) =>
      suffix ? mark.slice(0, -1) + "\\" + suffix : "\\" + mark);
}

export function imageLink(name: string, assetFolder: string, alt = "", noteFolder = ""): string {
  let rel = assetFolder;
  if (noteFolder && assetFolder.startsWith(noteFolder + "/")) {
    rel = assetFolder.slice(noteFolder.length + 1);
  } else if (noteFolder || !assetFolder.includes("/")) {
    rel = assetFolder.split("/").at(-1) ?? "";
  }
  const encoded = rel
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29")))
    .join("/");
  return `![${escapeText(alt)}](./${encoded}/${name})`;
}

export function bookMarkdown(book: ConvertedBook, assetFolder: string): string {
  const properties = ["title: " + JSON.stringify(book.title)];
  if (book.author) {
    properties.push("author: " + JSON.stringify(book.author));
  }
  if (book.description) {
    properties.push("description: " + JSON.stringify(book.description));
  }
  if (book.cover) {
    properties.push("cover: " + JSON.stringify(`${assetFolder}/${book.cover}`));
  }
  return [
    ["---", ...properties, "---"].join("\n"),
    "# " + escapeText(book.title),
    ...book.blocks,
  ].filter(Boolean).join("\n\n") + "\n";
}

export function parseXml(source: string): Document {
  // Strip declarations that could introduce external resources or custom entities.
  const clean = source.replace(/<!DOCTYPE\s+(?:[^"'\[>]|"[^"]*"|'[^']*')*(?:\[[\s\S]*?\]\s*)?>/i, "")
    .replace(/&(?:nbsp|shy|mdash|ndash|hellip|lsquo|rsquo|ldquo|rdquo|copy|reg|trade);/g, (entity) => {
      const codes: Record<string, number> = {
        nbsp: 160, shy: 173, mdash: 8212, ndash: 8211, hellip: 8230, lsquo: 8216,
        rsquo: 8217, ldquo: 8220, rdquo: 8221, copy: 169, reg: 174, trade: 848,
      };
      return `&#${codes[entity.slice(1, -1)]};`;
    });
  const parsed = new DOMParser().parseFromString(clean, "application/xml");
  if (elements(parsed, "parsererror").length || parsed.doctype) {
    throw new Error("Invalid book XML");
  }
  return parsed;
}

export function elements(parent: Document | Element, name: string): Element[] {
  return Array.from(parent.getElementsByTagNameNS("*", name));
}

export function elementText(el?: Element | null): string {
  return el?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

export function href(el: Element): string {
  return el.getAttribute("href") ?? el.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? "";
}

export function imageExtension(mediaType: string, path = ""): string | undefined {
  const mime: Record<string, string> = {
    "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif",
    "image/webp": "webp", "image/avif": "avif", "image/bmp": "bmp",
  };
  return Object.hasOwn(mime, mediaType) ? mime[mediaType] : path.match(/\.(png|jpe?g|gif|webp|avif|bmp)$/i)?.[1].toLowerCase();
}

export function quote(text: string): string {
  return text.split("\n").map((line) => line ? "> " + line : ">").join("\n");
}

interface RenderOptions {
  image(el: Element): string;
  note(el: Element): string;
  omit(el: Element): boolean;
}

export class MarkdownRenderer {
  constructor(private readonly options: RenderOptions) {}

  render(node: Node): string {
    if (node.nodeType === 3 || node.nodeType === 4) {
      return escapeText((node.nodeValue ?? "").replace(/\s+/g, " "));
    }
    if (node.nodeType !== 1) {
      return "";
    }
    const el = node as Element;
    const tag = el.localName.toLowerCase();
    if (this.options.omit(el) || /^(script|style|iframe|object|audio|video|head|nav|binary)$/.test(tag)) {
      return "";
    }
    if (/^(img|image)$/.test(tag)) {
      return this.options.image(el);
    }
    if (tag === "br") {
      return "  \n";
    }
    const content = () => this.children(el);
    const inline = () => content().trim();
    if (tag === "a") {
      const note = this.options.note(el);
      if (note) {
        return note;
      }
      return el.getAttribute("role") === "doc-backlink" ? "" : content();
    }
    const blockCitation = tag === "cite" && el.children.length > 0 &&
      Array.from(el.children).some((child) => /^(p|poem|text-author)$/.test(child.localName));
    if (!blockCitation && /^(em|i|emphasis|cite|strong|b|strikethrough|del|s)$/.test(tag)) {
      const body = content();
      const mark = /^(strong|b)$/.test(tag) ? "**" : /^(del|s|strikethrough)$/.test(tag) ? "~~" : "*";
      return body.replace(/\S(?:[\s\S]*\S)?/, (value) => mark + value + mark);
    }
    if (/^h[1-6]$/.test(tag) || tag === "title") {
      const level = tag === "title" ? 2 + elementsAbove(el, "section") - 1 : Number(tag[1]) + 1;
      const heading = inline().replace(/\s+/g, " ");
      return heading ? `\n\n${"#".repeat(Math.min(6, Math.max(2, level)))} ${heading}\n\n` : "";
    }
    if (blockCitation || /^(blockquote|epigraph)$/.test(tag) || /(?:^|\s)epigraph(?:\s|$)/i.test(el.getAttribute("class") ?? "")) {
      const body = inline();
      return body ? "\n\n" + quote(body) + "\n\n" : "";
    }
    if (tag === "table") {
      const rows = elements(el, "tr").filter((row) => row.closest("table") === el).map((row) =>
        Array.from(row.children).filter((cell) => /^(td|th)$/.test(cell.localName)).map((cell) =>
          this.children(cell).trim().replace(/\s+/g, " ").replace(/\|/g, "\\|")));
      const width = Math.max(0, ...rows.map((row) => row.length));
      if (!width) {
        return "";
      }
      const header = elements(el, "tr")[0]?.firstElementChild?.localName === "th"
        ? rows.shift() ?? [] : [];
      return "\n\n" + [header, Array<string>(width).fill("---"), ...rows].map((row) =>
        "| " + Array.from({ length: width }, (_, i) => row[i] ?? "").join(" | ") + " |").join("\n") + "\n\n";
    }
    if (tag === "stanza") {
      return "\n\n" + Array.from(el.children).map((line) => this.children(line).trim()).join("  \n") + "\n\n";
    }
    if (tag === "ul" || tag === "ol") {
      const lines = Array.from(el.children).filter((item) => item.localName === "li").map((item, index) =>
        (tag === "ol" ? `${index + 1}. ` : "- ") + this.children(item).trim().replace(/\n(?=.)/g, "\n    "));
      return "\n\n" + lines.join("\n") + "\n\n";
    }
    if (tag === "hr") {
      return "\n\n---\n\n";
    }
    if (/^(p|div|section|article|aside|body|subtitle|poem|text-author)$/.test(tag)) {
      return "\n\n" + inline() + "\n\n";
    }
    return content();
  }

  private children(el: Element): string {
    return Array.from(el.childNodes, (node) => this.render(node)).join("");
  }
}

function elementsAbove(el: Element, name: string): number {
  let count = 0;
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    if (parent.localName === name) {
      count++;
    }
  }
  return count;
}

export function cleanBlocks(markdown: string): string {
  return markdown.trim().replace(/\n[ \t]*\n(?:[ \t]*\n)*/g, "\n\n");
}

export class Footnotes {
  private readonly references = new Map<Element, number>();

  get count(): number {
    return this.references.size;
  }

  ref(target: Element | undefined): string {
    if (!target) {
      return "";
    }
    const number = this.references.get(target) ?? this.references.size + 1;
    this.references.set(target, number);
    return `[^${number}]`;
  }

  definitions(render: (note: Element) => string): string[] {
    const definitions: string[] = [];
    for (const [note, number] of this.references) {
      const body = cleanBlocks(render(note)).replace(/\n/g, "\n    ");
      definitions.push(`[^${number}]: ${body}`);
    }
    return definitions;
  }
}

const CIRCLED_NUMS = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
const PLAIN_DEF_RE = /^(?:\\\[|\[|〔)(\d{1,3})(?:\\\]|\]|〕)\s+([\s\S]+)$/;
const CIRCLED_DEF_RE = /^([①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳])\s+([\s\S]+)$/;

function parsePlainNoteDef(block: string): { key: string; body: string } | null {
  const trimmed = block.trim();
  const bracketMatch = trimmed.match(PLAIN_DEF_RE);
  if (bracketMatch) {
    return { key: `n:${bracketMatch[1]}`, body: bracketMatch[2].trim() };
  }
  const circledMatch = trimmed.match(CIRCLED_DEF_RE);
  if (circledMatch) {
    const idx = CIRCLED_NUMS.indexOf(circledMatch[1]) + 1;
    if (idx > 0) return { key: `c:${idx}`, body: circledMatch[2].trim() };
  }
  return null;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Promotes chapter-end plain-text numbered notes (e.g. `\[1\] ...` after `---` or at chapter end)
 * into globally unique standard Markdown `[^N]` footnotes when matching inline markers exist.
 */
export function promotePlainTextFootnotes(blocks: readonly string[], startIndex = 1): string[] {
  const sections: string[][] = [];
  let current: string[] = [];
  for (const block of blocks) {
    if (/^##\s/.test(block) && current.length > 0) {
      sections.push(current);
      current = [block];
    } else {
      current.push(block);
    }
  }
  if (current.length > 0) sections.push(current);

  let nextId = Math.max(1, startIndex);
  const out: string[] = [];
  const globalDefs: string[] = [];

  for (const section of sections) {
    const defsByKey = new Map<string, { body: string; blockIdx: number }>();
    const defBlockIndices = new Set<number>();

    let idx = section.length - 1;
    while (idx >= 0) {
      const b = section[idx].trim();
      if (b === "---") {
        idx--;
        continue;
      }
      const parsed = parsePlainNoteDef(b);
      if (!parsed) break;
      if (!defsByKey.has(parsed.key)) {
        defsByKey.set(parsed.key, { body: parsed.body, blockIdx: idx });
      }
      defBlockIndices.add(idx);
      idx--;
    }

    if (defsByKey.size === 0) {
      out.push(...section);
      continue;
    }

    const firstDefIdx = Math.min(...defBlockIndices);
    const proseBlocks = section.slice(0, firstDefIdx);
    const proseJoined = proseBlocks.join("\n\n");

    const promotedKeys = new Map<string, number>();
    for (const key of [...defsByKey.keys()].reverse()) {
      let markerRe: RegExp;
      if (key.startsWith("n:")) {
        const num = escapeRegex(key.slice(2));
        markerRe = new RegExp(`(?:\\\\\\[|\\[|〔)${num}(?:\\\\\\]|\\]|〕)`);
      } else {
        const ch = CIRCLED_NUMS[Number(key.slice(2)) - 1] ?? "";
        markerRe = new RegExp(escapeRegex(ch));
      }
      if (markerRe.test(proseJoined)) {
        promotedKeys.set(key, nextId++);
      }
    }

    if (promotedKeys.size === 0) {
      out.push(...section);
      continue;
    }

    const rewrittenSection: string[] = [];
    for (let i = 0; i < section.length; i++) {
      if (defBlockIndices.has(i)) continue;
      if (section[i].trim() === "---" && i > firstDefIdx - 2) {
        // Drop the separator rule that only introduced promoted definitions.
        const hasRemainingAfter = section.slice(i + 1).some((_, offset) => !defBlockIndices.has(i + 1 + offset) && section[i + 1 + offset].trim() !== "---");
        if (!hasRemainingAfter) continue;
      }
      let text = section[i];
      if (i < firstDefIdx) {
        for (const [key, fnId] of promotedKeys) {
          if (key.startsWith("n:")) {
            const num = escapeRegex(key.slice(2));
            const re = new RegExp(`[ \\t]*(?:\\\\\\[|\\[|〔)${num}(?:\\\\\\]|\\]|〕)[ \\t]*`, "g");
            text = text.replace(re, `[^${fnId}]`);
          } else {
            const ch = CIRCLED_NUMS[Number(key.slice(2)) - 1] ?? "";
            const re = new RegExp(`[ \\t]*${escapeRegex(ch)}[ \\t]*`, "g");
            text = text.replace(re, `[^${fnId}]`);
          }
        }
      }
      rewrittenSection.push(text);
    }

    out.push(...rewrittenSection);
    for (const [key, fnId] of promotedKeys) {
      const def = defsByKey.get(key);
      if (def) {
        const formattedBody = def.body.replace(/\n/g, "\n    ");
        globalDefs.push(`[^${fnId}]: ${formattedBody}`);
      }
    }
  }

  out.push(...globalDefs);
  return out;
}
