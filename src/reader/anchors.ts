/**
 * Text-anchor indexing and matching for lossless reading-position restoration
 * across font-scale changes, pane resizing, single/double-page toggles, and
 * live note reloads, plus reverse mapping to source Markdown line numbers.
 * Mirrors the algorithm documented in docs/05-pagination-engine-reference.md
 * (borrowed from obsidian-md-reader, MIT).
 */
import { chapterAtGlobalRatio } from "./chapters";

export interface TextAnchor {
  v: 1;
  /** Up to 96 normalized characters starting at the target reading point. */
  quote: string;
  /** Up to 48 normalized characters immediately preceding `quote`. */
  prefix: string;
  /** Global fraction across the entire note (0..1) used to break ties. */
  hint: number;
}

export interface AnchorMatchResult {
  start: number;
  context: number;
  distance: number;
}

export interface DomTextIndex {
  text: string;
  rangeAt(index: number): Range | null;
  rangeForSpan(start: number, end: number): Range | null;
}

interface TextSegment {
  node: Text;
  start: number;
  offsets: number[];
}

export function normalizeAnchorText(text: string): string {
  return String(text || "").replace(/\s+/g, " ").trim();
}

/** Converts Markdown source into plain normalized text comparable against rendered DOM text. */
export function anchorSourceText(markdown: string): string {
  return normalizeAnchorText(
    String(markdown || "")
      .replace(/^ {0,3}(?:`{3,}|~{3,}).*$/gm, "")
      .replace(/<sup\b[^>]*>.*?<\/sup>/gi, "")
      .replace(/\[\^[^\]\s]+\]/g, "")
      .replace(/!\[\[[^\]]+\]\]/g, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
      .replace(/\[\[([^\]#]+)#([^\]]+)\]\]/g, "$1 > $2")
      .replace(/\[\[([^\]]+)\]\]/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/==\s*[🔴🟠🟡🟢🔵🟣]\s*([^=\n]*?)==/g, "$1")
      .replace(/<[^>]*>/g, "")
      .replace(/==|[*_`~]/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*(?:\[![\w-]+(?:\|[^\]]+)?\][+-]?[ \t]*)?|[-+*]\s+|\d{1,9}[.)]\s+)/gm, "")
  );
}

// Each folded UTF-16 unit retains its offset in the caller's text.
function foldAnchorText(text: string): { value: string; offsets: number[] } {
  let value = "";
  const offsets: number[] = [];
  const marks: Record<string, string> = { "“": '"', "”": '"', "‘": "'", "’": "'", "。": "." };
  for (let i = 0; i < text.length; i++) {
    let ch = text[i];
    if (/\s/.test(ch)) {
      if (value.endsWith(" ")) {
        continue;
      }
      ch = " ";
    } else if (/[！-～]/.test(ch)) {
      ch = String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
    } else {
      ch = marks[ch] ?? ch;
    }
    value += ch;
    offsets.push(i);
  }
  return { value, offsets };
}

/** Finds the occurrence of `anchor.quote` with strongest `prefix` overlap and closest `hint`. */
export function anchorMatch(text: string, anchor: TextAnchor, hint = 0): AnchorMatchResult | null {
  if (!anchor || typeof anchor.quote !== "string" || !anchor.quote || anchor.quote.length > 200) {
    return null;
  }
  let best: AnchorMatchResult | null = null;
  const prefix = typeof anchor.prefix === "string" ? anchor.prefix.slice(-48) : "";
  const denom = Math.max(1, text.length);

  const consider = (start: number): void => {
    let context = 0;
    for (let k = 1; k <= prefix.length && start >= k; k++) {
      if (text[start - k] !== prefix[prefix.length - k]) {
        break;
      }
      context++;
    }
    const distance = Math.abs(start / denom - hint);
    if (!best || context > best.context || (context === best.context && distance < best.distance)) {
      best = { start, context, distance };
    }
  };

  for (let i = text.indexOf(anchor.quote); i >= 0; i = text.indexOf(anchor.quote, i + 1)) {
    consider(i);
  }
  if (best) {
    return best;
  }

  const folded = foldAnchorText(text);
  const quote = foldAnchorText(anchor.quote).value;
  for (let i = folded.value.indexOf(quote); i >= 0; i = folded.value.indexOf(quote, i + 1)) {
    consider(folded.offsets[i]);
  }
  if (best || quote.length < 16) {
    return best;
  }

  // Allow small edits between stable ends, including overlap for short quotes.
  const head = quote.slice(0, 14);
  const tail = quote.slice(-14);
  for (let i = folded.value.indexOf(head); i >= 0; i = folded.value.indexOf(head, i + 1)) {
    const expected = i + quote.length - tail.length;
    const windowStart = Math.max(i, expected - 6);
    const vicinity = folded.value.slice(windowStart, expected + 6 + tail.length);
    const suffix = vicinity.indexOf(tail);
    if (suffix >= 0) {
      const end = folded.offsets[windowStart + suffix + tail.length - 1] + 1;
      if (!/\n\s*\n|\u2029/.test(text.slice(folded.offsets[i], end))) {
        consider(folded.offsets[i]);
      }
    }
  }
  return best;
}

/** Finds which chapter best contains `anchor`, falling back to `fallbackGlobalRatio`. */
export function findAnchorChapter(
  chapters: readonly string[],
  charsBefore: readonly number[],
  chapterChars: readonly number[],
  totalChars: number,
  anchor: TextAnchor | null,
  fallbackGlobalRatio: number
): number {
  const fallback = chapterAtGlobalRatio(charsBefore, chapterChars, totalChars, fallbackGlobalRatio).chapter;
  if (!anchor || chapters.length <= 1) return fallback;

  const hintGlobal = typeof anchor.hint === "number" ? anchor.hint : fallbackGlobalRatio;
  const withinHint = chapterAtGlobalRatio(charsBefore, chapterChars, totalChars, hintGlobal).within;
  let best: { chapter: number; context: number; distance: number } | null = null;

  for (let ch = 0; ch < chapters.length; ch++) {
    const plain = anchorSourceText(chapters[ch]);
    const match = anchorMatch(plain, anchor, withinHint);
    if (!match) continue;
    const global =
      totalChars > 0
        ? ((charsBefore[ch] ?? 0) + (match.start / Math.max(1, plain.length)) * (chapterChars[ch] ?? 0)) / totalChars
        : 0;
    const distance = Math.abs(global - hintGlobal);
    if (
      !best ||
      match.context > best.context ||
      (match.context === best.context && distance < best.distance)
    ) {
      best = { chapter: ch, context: match.context, distance };
    }
  }
  return best ? best.chapter : fallback;
}

/** Maps a rendered reading anchor back to the closest 0-based line index inside `lines`. */
export function findSourceLineForAnchor(
  lines: readonly string[],
  anchor: TextAnchor | null,
  fallbackLine: number
): number {
  if (!anchor || !anchor.quote || lines.length === 0) return Math.max(0, fallbackLine);

  const lineSpans: { start: number; end: number; line: number }[] = [];
  let joined = "";

  for (let i = 0; i < lines.length; i++) {
    const plain = anchorSourceText(lines[i]);
    if (!plain) continue;
    if (joined.length > 0) joined += " ";
    const start = joined.length;
    joined += plain;
    lineSpans.push({ start, end: joined.length, line: i });
  }

  if (!joined || lineSpans.length === 0) return Math.max(0, fallbackLine);

  let match = anchorMatch(joined, anchor, anchor.hint);
  if (!match && anchor.quote.length > 36) {
    match = anchorMatch(
      joined,
      { ...anchor, quote: anchor.quote.slice(0, 36).trim() },
      anchor.hint
    );
  }
  if (!match) return Math.max(0, fallbackLine);

  let lo = 0;
  let hi = lineSpans.length - 1;
  let hit = lineSpans[0].line;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const span = lineSpans[mid];
    if (match.start < span.start) {
      hi = mid - 1;
    } else if (match.start >= span.end) {
      hit = span.line;
      lo = mid + 1;
    } else {
      return span.line;
    }
  }
  return hit;
}

/**
 * Builds a compact normalized-text-to-DOM-Range index across rendered prose inside
 * `contentEl`, ignoring synthetic reader UI, footnote markers, embeds, and MathML.
 */
export function buildDomTextIndex(contentEl: HTMLElement): DomTextIndex | null {
  const doc = contentEl.ownerDocument;
  if (!doc || typeof doc.createTreeWalker !== "function") return null;

  const walker = doc.createTreeWalker(contentEl, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  const chars: string[] = [];
  let node: Node | null;
  let previousBlock: Element | null = null;

  while ((node = walker.nextNode())) {
    const textNode = node as Text;
    const parent = textNode.parentElement;
    if (
      !parent ||
      parent.closest(
        ".wf-reader-doc-title, .wf-reader-fn, .wf-reader-inline-footnote, .wf-reader-colophon, .wf-reader-mentions, .markdown-embed, script, style, button, .copy-code-button, .katex-mathml, svg"
      ) ||
      parent.getClientRects().length === 0
    ) {
      continue;
    }

    const block = parent.closest("p, li, h1, h2, h3, h4, h5, h6, pre, td, th, blockquote");
    if (block !== previousBlock && chars.length > 0 && chars[chars.length - 1] !== " ") {
      chars.push(" ");
    }
    previousBlock = block;

    const raw = textNode.nodeValue ?? "";
    const inMark = Boolean(parent.closest("mark"));
    const dotPrefix = inMark ? raw.match(/^[🔴🟠🟡🟢🔵🟣][ \t]*/) : null;
    const startIdx = dotPrefix ? dotPrefix[0].length : 0;
    const segment: TextSegment = { node: textNode, start: chars.length, offsets: [] };
    for (let i = startIdx; i < raw.length; i++) {
      const ch = /\s/.test(raw[i]) ? " " : raw[i];
      if (ch === " " && (chars.length === 0 || chars[chars.length - 1] === " ")) continue;
      chars.push(ch);
      segment.offsets.push(i);
    }
    if (segment.offsets.length > 0) segments.push(segment);
  }

  const locateChar = (index: number): { node: Text; offset: number } | null => {
    let lo = 0;
    let hi = segments.length - 1;
    let segment: TextSegment | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segments[mid].start <= index) {
        segment = segments[mid];
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (!segment) return null;
    const offset = segment.offsets[index - segment.start];
    if (offset === undefined) return null;
    return { node: segment.node, offset };
  };

  const rangeAt = (index: number): Range | null => {
    const pos = locateChar(index);
    if (!pos) return null;
    const range = doc.createRange();
    range.setStart(pos.node, pos.offset);
    range.setEnd(pos.node, pos.offset + 1);
    return range;
  };

  const rangeForSpan = (start: number, end: number): Range | null => {
    if (end <= start) return null;
    const from = locateChar(start);
    const to = locateChar(end - 1);
    if (!from || !to) return null;
    try {
      const range = doc.createRange();
      range.setStart(from.node, from.offset);
      range.setEnd(to.node, to.offset + 1);
      return range;
    } catch {
      return null;
    }
  };

  return { text: chars.join(""), rangeAt, rangeForSpan };
}
