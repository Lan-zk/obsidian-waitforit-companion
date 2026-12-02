/**
 * Pure Markdown source-mapping and annotation engine for BookReaderView and
 * Obsidian's built-in Reading View. Maps rendered DOM selections back to exact
 * byte/UTF-16 offsets in the source note (preserving CRLF/LF line endings) and
 * performs safe, idempotent highlight, underline, and footnote mutations.
 */
import { extractFrontmatter, matchFenceLine, type FenceState } from "./markdown-utils";

export type HighlightColor =
  | "plain"
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "blue"
  | "purple";

export const HIGHLIGHT_COLORS: readonly HighlightColor[] = [
  "plain",
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
];

export const HIGHLIGHT_COLOR_EMOJI: Record<Exclude<HighlightColor, "plain">, string> = {
  red: "🔴",
  orange: "🟠",
  yellow: "🟡",
  green: "🟢",
  blue: "🔵",
  purple: "🟣",
};

const EMOJI_TO_COLOR: Record<string, Exclude<HighlightColor, "plain">> = {
  "🔴": "red",
  "🟠": "orange",
  "🟡": "yellow",
  "🟢": "green",
  "🔵": "blue",
  "🟣": "purple",
};

export interface InlineSpan {
  kind: "highlight" | "underline" | "bold" | "italic" | "strike" | "link" | "code";
  color?: HighlightColor;
  openStart: number;
  openEnd: number;
  closeStart: number;
  closeEnd: number;
  plainStart: number;
  plainEnd: number;
}

export interface MarkdownSourceMap {
  raw: string;
  plain: string;
  sourceStart: number[];
  sourceEnd: number[];
  blockIds: number[];
  compact: string;
  compactToPlain: number[];
  spans: InlineSpan[];
}

export interface SelectionQuery {
  selected: string;
  prefix: string;
  suffix: string;
  hint: number;
}

export interface SourceRangeMatch {
  ok: true;
  rawStart: number;
  rawEnd: number;
  plainStart: number;
  plainEnd: number;
  sameBlock: boolean;
}

export interface SourceMatchFailure {
  ok: false;
  reason: "empty" | "not-found" | "cross-block";
}

export type SourceMatchResult = SourceRangeMatch | SourceMatchFailure;

export interface AnnotationInspection {
  highlightColors: HighlightColor[];
  hasHighlight: boolean;
  hasUnderline: boolean;
  singleHighlight: InlineSpan | null;
  singleUnderline: InlineSpan | null;
}

const FN_DEF_RE = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*(.*)$/;
const BLOCK_START_RE =
  /^ {0,3}(?:#{1,6}(?:\s|$)|>|[-*+][ \t]|\d{1,9}[.)][ \t]|```|~~~|\[\^[^\]\s]+\]:)/;

interface LineEntry {
  text: string;
  start: number;
  eolLen: number;
}

function splitLinesWithOffsets(raw: string): LineEntry[] {
  const lines: LineEntry[] = [];
  let i = 0;
  let lineStart = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "\r" || ch === "\n") {
      const eolLen = ch === "\r" && raw[i + 1] === "\n" ? 2 : 1;
      lines.push({
        text: raw.slice(lineStart, i),
        start: lineStart,
        eolLen,
      });
      i += eolLen;
      lineStart = i;
      continue;
    }
    i += 1;
  }
  if (lineStart < raw.length || lines.length === 0) {
    lines.push({
      text: raw.slice(lineStart),
      start: lineStart,
      eolLen: 0,
    });
  }
  return lines;
}

function detectFrontmatterEndLine(raw: string, lines: readonly LineEntry[]): number {
  const stripped = extractFrontmatter(raw);
  if (stripped.lineOffset === 0) return 0;
  return Math.min(lines.length, stripped.lineOffset);
}

function findClosingBackticks(line: string, startAfterOpen: number, tickLen: number): number {
  let i = startAfterOpen;
  while (i < line.length) {
    if (line[i] === "`") {
      let run = 0;
      while (i + run < line.length && line[i + run] === "`") run += 1;
      if (run === tickLen) return i;
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

function findInlineMathEnd(line: string, startAfterDollar: number): number {
  if (startAfterDollar >= line.length || /\s/.test(line[startAfterDollar])) return -1;
  let i = startAfterDollar;
  while (i < line.length) {
    if (line[i] === "\\" && i + 1 < line.length) {
      i += 2;
      continue;
    }
    if (line[i] === "$" && line[i + 1] !== "$") {
      if (i > startAfterDollar && !/\s/.test(line[i - 1])) {
        return i;
      }
      return -1;
    }
    i += 1;
  }
  return -1;
}

function findUnescapedDelimiter(
  line: string,
  from: number,
  delim: string,
  limit = line.length
): number {
  let i = from;
  while (i + delim.length <= limit) {
    if (line[i] === "\\" && i + 1 < limit) {
      i += 2;
      continue;
    }
    if (line[i] === "`") {
      let run = 0;
      while (i + run < limit && line[i + run] === "`") run += 1;
      const close = findClosingBackticks(line, i + run, run);
      if (close >= 0 && close + run <= limit) {
        i = close + run;
        continue;
      }
      i += run;
      continue;
    }
    if (line.startsWith(delim, i)) {
      if (delim.length === 1 && line[i + 1] === delim) {
        i += 2;
        continue;
      }
      return i;
    }
    i += 1;
  }
  return -1;
}

function findClosingUnderlineTag(line: string, from: number, limit = line.length): number {
  const slice = line.slice(from, limit);
  const idx = slice.search(/<\/u\s*>/i);
  return idx >= 0 ? from + idx : -1;
}

function stripLineLeadingMarkers(line: string): { pos: number; newBlock: boolean } {
  let pos = 0;
  let newBlock = false;

  // ATX heading
  const heading = line.match(/^ {0,3}#{1,6}[ \t]+/);
  if (heading) {
    return { pos: heading[0].length, newBlock: true };
  }

  // Blockquote / callout prefixes
  const bq = line.match(/^ {0,3}(?:>[ \t]*)+/);
  if (bq) {
    pos = bq[0].length;
    const callout = line.slice(pos).match(/^\[![\w-]+(?:\|[^\]]+)?\][+-]?[ \t]*/);
    if (callout) {
      pos += callout[0].length;
      newBlock = true;
    }
  }

  // List item / task marker
  const list = line.slice(pos).match(/^(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/);
  if (list) {
    pos += list[0].length;
    newBlock = true;
  }

  return { pos, newBlock };
}

/**
 * Builds a character-level index mapping visible rendered text back to exact
 * offsets in `raw`, skipping frontmatter, fenced code, footnote definitions,
 * and formatting syntax while tracking inline spans.
 */
export function buildMarkdownSourceMap(raw: string): MarkdownSourceMap {
  const lines = splitLinesWithOffsets(raw);
  const plainChars: string[] = [];
  const sourceStart: number[] = [];
  const sourceEnd: number[] = [];
  const blockIds: number[] = [];
  const compactChars: string[] = [];
  const compactToPlain: number[] = [];
  const spans: InlineSpan[] = [];

  let blockId = 0;
  let fence: FenceState | null = null;
  let inMathBlock = false;
  let inFootnoteDef = false;
  let footnoteSawBlank = false;

  const pushVisibleChar = (ch: string, s: number, e: number) => {
    const norm = /\s/.test(ch) ? " " : ch;
    if (norm === " " && (plainChars.length === 0 || plainChars[plainChars.length - 1] === " ")) {
      return;
    }
    const pIdx = plainChars.length;
    plainChars.push(norm);
    sourceStart.push(s);
    sourceEnd.push(e);
    blockIds.push(blockId);
    if (norm !== " ") {
      compactChars.push(norm);
      compactToPlain.push(pIdx);
    }
  };

  const pushPlainString = (text: string, s: number, e: number) => {
    for (let idx = 0; idx < text.length; ) {
      const cp = text.codePointAt(idx)!;
      const len = cp > 0xffff ? 2 : 1;
      pushVisibleChar(text.slice(idx, idx + len), s, e);
      idx += len;
    }
  };

  const pushSpaceBoundary = (posInRaw: number) => {
    if (plainChars.length > 0 && plainChars[plainChars.length - 1] !== " ") {
      pushVisibleChar(" ", posInRaw, posInRaw);
    }
  };

  const scanRange = (line: string, lineStart: number, start: number, end: number): void => {
    let i = start;
    while (i < end) {
      // Escaped punctuation
      if (line[i] === "\\" && i + 1 < end && /[\\`*_{}[\]()#+\-.!~=|<>]/.test(line[i + 1])) {
        pushVisibleChar(line[i + 1], lineStart + i + 1, lineStart + i + 2);
        i += 2;
        continue;
      }

      // Inline code
      if (line[i] === "`") {
        let tickLen = 0;
        while (i + tickLen < end && line[i + tickLen] === "`") tickLen += 1;
        const close = findClosingBackticks(line, i + tickLen, tickLen);
        if (close >= 0 && close + tickLen <= end) {
          const pStart = plainChars.length;
          for (let j = i + tickLen; j < close; ) {
            const cp = line.codePointAt(j)!;
            const len = cp > 0xffff ? 2 : 1;
            pushVisibleChar(line.slice(j, j + len), lineStart + j, lineStart + j + len);
            j += len;
          }
          const pEnd = plainChars.length;
          spans.push({
            kind: "code",
            openStart: lineStart + i,
            openEnd: lineStart + i + tickLen,
            closeStart: lineStart + close,
            closeEnd: lineStart + close + tickLen,
            plainStart: pStart,
            plainEnd: pEnd,
          });
          i = close + tickLen;
          continue;
        }
      }

      // Inline comment %%...%%
      if (line.startsWith("%%", i)) {
        const close = line.indexOf("%%", i + 2);
        if (close >= 0 && close + 2 <= end) {
          i = close + 2;
          continue;
        }
      }

      // Inline math $...$
      if (line[i] === "$" && line[i + 1] !== "$") {
        const close = findInlineMathEnd(line, i + 1);
        if (close >= 0 && close + 1 <= end) {
          i = close + 1;
          continue;
        }
      }

      // Embedded image ![[...]] or ![alt](url)
      if (line.startsWith("![[", i)) {
        const close = line.indexOf("]]", i + 3);
        if (close >= 0 && close + 2 <= end) {
          i = close + 2;
          continue;
        }
      }
      if (line.startsWith("![", i)) {
        const imgMatch = line.slice(i, end).match(/^!\[[^\]]*\]\([^)\n]*\)/);
        if (imgMatch) {
          i += imgMatch[0].length;
          continue;
        }
      }

      // Footnote reference [^label]
      if (line.startsWith("[^", i)) {
        const fnMatch = line.slice(i, end).match(/^\[\^([^\]\s]+)\](?!:)/);
        if (fnMatch) {
          i += fnMatch[0].length;
          continue;
        }
      }

      // Wiki link [[target|alias]] / [[target#sub]] / [[target]]
      if (line.startsWith("[[", i)) {
        const close = line.indexOf("]]", i + 2);
        if (close >= 0 && close + 2 <= end) {
          const inner = line.slice(i + 2, close);
          const pipeIdx = inner.indexOf("|");
          const pStart = plainChars.length;
          let openEnd = i + 2;
          if (pipeIdx >= 0) {
            openEnd = i + 2 + pipeIdx + 1;
            scanRange(line, lineStart, openEnd, close);
          } else {
            const hashIdx = inner.indexOf("#");
            if (hashIdx >= 0) {
              const target = inner.slice(0, hashIdx);
              const sub = inner.slice(hashIdx + 1).replace(/^\^/, "");
              const label = target ? `${target} > ${sub}` : sub;
              pushPlainString(label, lineStart + i, lineStart + close + 2);
            } else {
              scanRange(line, lineStart, i + 2, close);
            }
          }
          const pEnd = plainChars.length;
          spans.push({
            kind: "link",
            openStart: lineStart + i,
            openEnd: lineStart + openEnd,
            closeStart: lineStart + close,
            closeEnd: lineStart + close + 2,
            plainStart: pStart,
            plainEnd: pEnd,
          });
          i = close + 2;
          continue;
        }
      }

      // Markdown link [label](url)
      if (line[i] === "[") {
        const linkMatch = line.slice(i, end).match(/^\[([^\]\n]+)\]\(([^)\n]+)\)/);
        if (linkMatch) {
          const textStart = i + 1;
          const textEnd = textStart + linkMatch[1].length;
          const totalEnd = i + linkMatch[0].length;
          const pStart = plainChars.length;
          scanRange(line, lineStart, textStart, textEnd);
          const pEnd = plainChars.length;
          spans.push({
            kind: "link",
            openStart: lineStart + i,
            openEnd: lineStart + textStart,
            closeStart: lineStart + textEnd,
            closeEnd: lineStart + totalEnd,
            plainStart: pStart,
            plainEnd: pEnd,
          });
          i = totalEnd;
          continue;
        }
      }

      // Highlight ==[emoji]text==
      if (line.startsWith("==", i)) {
        const close = findUnescapedDelimiter(line, i + 2, "==", end);
        if (close > i + 2) {
          const afterOpen = line.slice(i + 2, close);
          const dotMatch = afterOpen.match(/^(🔴|🟠|🟡|🟢|🔵|🟣)[ \t]*/u);
          const color: HighlightColor = dotMatch ? EMOJI_TO_COLOR[dotMatch[1]] ?? "plain" : "plain";
          const contentStart = i + 2 + (dotMatch ? dotMatch[0].length : 0);
          const pStart = plainChars.length;
          scanRange(line, lineStart, contentStart, close);
          const pEnd = plainChars.length;
          spans.push({
            kind: "highlight",
            color,
            openStart: lineStart + i,
            openEnd: lineStart + contentStart,
            closeStart: lineStart + close,
            closeEnd: lineStart + close + 2,
            plainStart: pStart,
            plainEnd: pEnd,
          });
          i = close + 2;
          continue;
        }
      }

      // Underline <u>...</u>
      if (/^<u(?:\s[^>]*)?>/i.test(line.slice(i, end))) {
        const openMatch = line.slice(i, end).match(/^<u(?:\s[^>]*)?>/i)!;
        const closeStart = findClosingUnderlineTag(line, i + openMatch[0].length, end);
        if (closeStart >= 0) {
          const closeMatch = line.slice(closeStart, end).match(/^<\/u\s*>/i)!;
          const contentStart = i + openMatch[0].length;
          const closeEnd = closeStart + closeMatch[0].length;
          const pStart = plainChars.length;
          scanRange(line, lineStart, contentStart, closeStart);
          const pEnd = plainChars.length;
          spans.push({
            kind: "underline",
            openStart: lineStart + i,
            openEnd: lineStart + contentStart,
            closeStart: lineStart + closeStart,
            closeEnd: lineStart + closeEnd,
            plainStart: pStart,
            plainEnd: pEnd,
          });
          i = closeEnd;
          continue;
        }
      }

      // Bold **...** or __...__
      if (line.startsWith("**", i) || line.startsWith("__", i)) {
        const delim = line.slice(i, i + 2);
        const close = findUnescapedDelimiter(line, i + 2, delim, end);
        if (close > i + 2 && !/^\s/.test(line[i + 2]) && !/\s$/.test(line[close - 1])) {
          const pStart = plainChars.length;
          scanRange(line, lineStart, i + 2, close);
          const pEnd = plainChars.length;
          spans.push({
            kind: "bold",
            openStart: lineStart + i,
            openEnd: lineStart + i + 2,
            closeStart: lineStart + close,
            closeEnd: lineStart + close + 2,
            plainStart: pStart,
            plainEnd: pEnd,
          });
          i = close + 2;
          continue;
        }
      }

      // Strikethrough ~~...~~
      if (line.startsWith("~~", i)) {
        const close = findUnescapedDelimiter(line, i + 2, "~~", end);
        if (close > i + 2) {
          const pStart = plainChars.length;
          scanRange(line, lineStart, i + 2, close);
          const pEnd = plainChars.length;
          spans.push({
            kind: "strike",
            openStart: lineStart + i,
            openEnd: lineStart + i + 2,
            closeStart: lineStart + close,
            closeEnd: lineStart + close + 2,
            plainStart: pStart,
            plainEnd: pEnd,
          });
          i = close + 2;
          continue;
        }
      }

      // Italic *...* or _..._
      if (line[i] === "*" || line[i] === "_") {
        const delim = line[i];
        const prev = i > 0 ? line[i - 1] : " ";
        const next = i + 1 < end ? line[i + 1] : " ";
        const allowUnderscore = delim === "*" || !/[A-Za-z0-9]/.test(prev);
        if (allowUnderscore && !/\s/.test(next)) {
          const close = findUnescapedDelimiter(line, i + 1, delim, end);
          const afterClose = close >= 0 && close + 1 < end ? line[close + 1] : " ";
          const validClose =
            close > i + 1 &&
            !/\s/.test(line[close - 1]) &&
            (delim === "*" || !/[A-Za-z0-9]/.test(afterClose));
          if (validClose) {
            const pStart = plainChars.length;
            scanRange(line, lineStart, i + 1, close);
            const pEnd = plainChars.length;
            spans.push({
              kind: "italic",
              openStart: lineStart + i,
              openEnd: lineStart + i + 1,
              closeStart: lineStart + close,
              closeEnd: lineStart + close + 1,
              plainStart: pStart,
              plainEnd: pEnd,
            });
            i = close + 1;
            continue;
          }
        }
      }

      // HTML tags (<br>, <sup>...</sup>, other tags)
      if (line[i] === "<") {
        const brMatch = line.slice(i, end).match(/^<br\s*\/?>/i);
        if (brMatch) {
          pushSpaceBoundary(lineStart + i);
          i += brMatch[0].length;
          continue;
        }
        const supMatch = line.slice(i, end).match(/^<sup\b[^>]*>.*?<\/sup>/i);
        if (supMatch) {
          i += supMatch[0].length;
          continue;
        }
        const tagMatch = line.slice(i, end).match(/^<\/?[A-Za-z][^>\n]*>/);
        if (tagMatch) {
          i += tagMatch[0].length;
          continue;
        }
      }

      // HTML entities
      if (line[i] === "&") {
        const entMatch = line.slice(i, end).match(/^&(nbsp|amp|lt|gt|quot);/);
        if (entMatch) {
          const decoded: Record<string, string> = {
            nbsp: " ",
            amp: "&",
            lt: "<",
            gt: ">",
            quot: '"',
          };
          pushVisibleChar(decoded[entMatch[1]], lineStart + i, lineStart + i + entMatch[0].length);
          i += entMatch[0].length;
          continue;
        }
      }

      // Table pipe cell separator
      if (line[i] === "|" && /^\s*\|/.test(line)) {
        blockId += 1;
        pushSpaceBoundary(lineStart + i);
        i += 1;
        continue;
      }

      const cp = line.codePointAt(i)!;
      const charLen = cp > 0xffff ? 2 : 1;
      pushVisibleChar(line.slice(i, i + charLen), lineStart + i, lineStart + i + charLen);
      i += charLen;
    }
  };

  const startLine = detectFrontmatterEndLine(raw, lines);
  for (let li = startLine; li < lines.length; li++) {
    const { text: line, start: lineStart } = lines[li];

    const fenceStep = matchFenceLine(line, fence);
    if (fenceStep === "close") {
      fence = null;
      blockId += 1;
      continue;
    }
    if (fenceStep) {
      fence = fenceStep;
      blockId += 1;
      continue;
    }
    if (fence) continue;

    // Math block $$ ... $$
    if (/^ {0,3}\$\$/.test(line)) {
      if (!inMathBlock) {
        const trimmed = line.trim();
        if (trimmed.length > 2 && trimmed.endsWith("$$")) {
          blockId += 1;
          continue;
        }
        inMathBlock = true;
      } else {
        inMathBlock = false;
      }
      blockId += 1;
      continue;
    }
    if (inMathBlock) continue;

    // Footnote definition block
    if (FN_DEF_RE.test(line)) {
      inFootnoteDef = true;
      footnoteSawBlank = false;
      blockId += 1;
      continue;
    }
    if (inFootnoteDef) {
      if (/^\s*$/.test(line)) {
        footnoteSawBlank = true;
        continue;
      }
      if (/^(?:\t| {4})\s*\S/.test(line) || (!footnoteSawBlank && !BLOCK_START_RE.test(line))) {
        footnoteSawBlank = false;
        continue;
      }
      inFootnoteDef = false;
    }

    // Blank line or thematic break
    if (/^\s*$/.test(line) || /^ {0,3}(?:[-*_][ \t]*){3,}$/.test(line)) {
      blockId += 1;
      pushSpaceBoundary(lineStart);
      continue;
    }

    // Markdown table delimiter row
    if (/^ {0,3}\|?[\s:|-]+\|[\s:|-]*$/.test(line) && line.includes("-")) {
      blockId += 1;
      continue;
    }

    const { pos, newBlock } = stripLineLeadingMarkers(line);
    if (newBlock) {
      blockId += 1;
      pushSpaceBoundary(lineStart + pos);
    } else if (plainChars.length > 0 && plainChars[plainChars.length - 1] !== " ") {
      pushVisibleChar(" ", lineStart, lineStart);
    }

    scanRange(line, lineStart, pos, line.length);

    if (newBlock && /^ {0,3}#{1,6}[ \t]+/.test(line)) {
      // Headings never merge into following paragraph lines
      blockId += 1;
    }
  }

  return {
    raw,
    plain: plainChars.join(""),
    sourceStart,
    sourceEnd,
    blockIds,
    compact: compactChars.join(""),
    compactToPlain,
    spans,
  };
}

function commonSuffixOverlap(a: string, b: string): number {
  let count = 0;
  for (let k = 1; k <= a.length && k <= b.length; k++) {
    if (a[a.length - k] !== b[b.length - k]) break;
    count += 1;
  }
  return count;
}

function commonPrefixOverlap(a: string, b: string): number {
  let count = 0;
  for (let k = 0; k < a.length && k < b.length; k++) {
    if (a[k] !== b[k]) break;
    count += 1;
  }
  return count;
}

function adjustBoundariesForAtomicSpans(
  map: MarkdownSourceMap,
  plainStart: number,
  plainEnd: number
): { rawStart: number; rawEnd: number } {
  let rawStart = map.sourceStart[plainStart];
  let rawEnd = map.sourceEnd[plainEnd - 1];

  // Expand over atomic syntax boundaries (links, inline code) so we never split `[text](url)` or `` `code` ``
  let changed = true;
  while (changed) {
    changed = false;
    for (const span of map.spans) {
      if (span.kind !== "link" && span.kind !== "code") continue;
      if (span.plainEnd <= span.plainStart) continue;
      const overlapsVisible = plainStart < span.plainEnd && plainEnd > span.plainStart;
      if (!overlapsVisible) continue;
      if (rawStart > span.openStart && rawStart < span.closeEnd) {
        rawStart = span.openStart;
        changed = true;
      }
      if (rawEnd > span.openStart && rawEnd < span.closeEnd) {
        rawEnd = span.closeEnd;
        changed = true;
      }
    }
  }

  // If selection covers all visible content of a formatting span (`**`, `*`, `~~`, `==`, `<u>`),
  // prefer wrapping outside its delimiters when exact, or keep interior clean.
  for (const span of map.spans) {
    if (span.kind !== "bold" && span.kind !== "italic" && span.kind !== "strike") continue;
    if (span.plainEnd <= span.plainStart) continue;
    if (plainStart <= span.plainStart && plainEnd >= span.plainEnd) {
      if (rawStart > span.openStart && rawStart <= span.openEnd) {
        rawStart = span.openStart;
      }
      if (rawEnd >= span.closeStart && rawEnd < span.closeEnd) {
        rawEnd = span.closeEnd;
      }
    }
  }

  return { rawStart, rawEnd };
}

/** Matches a rendered DOM selection against `raw` using prefix, suffix, and document fraction hint. */
export function matchSelectionInSource(
  rawOrMap: string | MarkdownSourceMap,
  query: SelectionQuery
): SourceMatchResult {
  const selected = query.selected.replace(/\s+/g, " ").trim();
  if (!selected) return { ok: false, reason: "empty" };

  const map = typeof rawOrMap === "string" ? buildMarkdownSourceMap(rawOrMap) : rawOrMap;
  const prefix = query.prefix.replace(/\s+/g, " ").trimEnd().slice(-64);
  const suffix = query.suffix.replace(/\s+/g, " ").trimStart().slice(0, 64);
  const hint = Number.isFinite(query.hint) ? Math.max(0, Math.min(1, query.hint)) : 0;

  interface Candidate {
    plainStart: number;
    plainEnd: number;
    score: number;
    distance: number;
  }

  const candidates: Candidate[] = [];
  const totalPlain = Math.max(1, map.plain.length);

  let pos = map.plain.indexOf(selected);
  while (pos >= 0) {
    const end = pos + selected.length;
    const preScore = commonSuffixOverlap(map.plain.slice(Math.max(0, pos - 64), pos), prefix);
    const sufScore = commonPrefixOverlap(map.plain.slice(end, end + 64), suffix);
    candidates.push({
      plainStart: pos,
      plainEnd: end,
      score: preScore + sufScore,
      distance: Math.abs(pos / totalPlain - hint),
    });
    pos = map.plain.indexOf(selected, pos + 1);
  }

  // Fallback: whitespace-insensitive matching (handles CJK soft line-break differences)
  if (candidates.length === 0) {
    const compactNeedle = selected.replace(/\s+/g, "");
    if (!compactNeedle) return { ok: false, reason: "empty" };
    const compactPrefix = prefix.replace(/\s+/g, "");
    const compactSuffix = suffix.replace(/\s+/g, "");
    const totalCompact = Math.max(1, map.compact.length);

    let cPos = map.compact.indexOf(compactNeedle);
    while (cPos >= 0) {
      const cEnd = cPos + compactNeedle.length;
      const pStart = map.compactToPlain[cPos];
      const pEnd = map.compactToPlain[cEnd - 1] + 1;
      const preScore = commonSuffixOverlap(
        map.compact.slice(Math.max(0, cPos - 64), cPos),
        compactPrefix
      );
      const sufScore = commonPrefixOverlap(map.compact.slice(cEnd, cEnd + 64), compactSuffix);
      candidates.push({
        plainStart: pStart,
        plainEnd: pEnd,
        score: preScore + sufScore,
        distance: Math.abs(cPos / totalCompact - hint),
      });
      cPos = map.compact.indexOf(compactNeedle, cPos + 1);
    }
  }

  if (candidates.length === 0) {
    return { ok: false, reason: "not-found" };
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.distance - b.distance;
  });

  const best = candidates[0];
  const sameBlock = map.blockIds[best.plainStart] === map.blockIds[best.plainEnd - 1];
  if (!sameBlock) {
    return { ok: false, reason: "cross-block" };
  }

  const { rawStart, rawEnd } = adjustBoundariesForAtomicSpans(map, best.plainStart, best.plainEnd);
  return {
    ok: true,
    rawStart,
    rawEnd,
    plainStart: best.plainStart,
    plainEnd: best.plainEnd,
    sameBlock: true,
  };
}

/** Inspects whether `[plainStart, plainEnd)` overlaps existing highlights or underlines. */
export function inspectAnnotationState(
  map: MarkdownSourceMap,
  match: SourceRangeMatch
): AnnotationInspection {
  const highlights = map.spans.filter(
    (s) =>
      s.kind === "highlight" &&
      match.plainStart < s.plainEnd &&
      match.plainEnd > s.plainStart
  );
  const underlines = map.spans.filter(
    (s) =>
      s.kind === "underline" &&
      match.plainStart < s.plainEnd &&
      match.plainEnd > s.plainStart
  );
  const colors = Array.from(
    new Set(highlights.map((h) => h.color ?? "plain"))
  );
  return {
    highlightColors: colors,
    hasHighlight: highlights.length > 0,
    hasUnderline: underlines.length > 0,
    singleHighlight: highlights.length === 1 ? highlights[0] : null,
    singleUnderline: underlines.length === 1 ? underlines[0] : null,
  };
}

function formatHighlightOpen(color: HighlightColor): string {
  return color === "plain" ? "==" : `==${HIGHLIGHT_COLOR_EMOJI[color]}`;
}

interface TextEdit {
  start: number;
  end: number;
  text: string;
}

function applyTextEdits(raw: string, edits: TextEdit[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let cursor = 0;
  for (const edit of sorted) {
    if (edit.start < cursor) continue;
    out += raw.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  out += raw.slice(cursor);
  return out;
}

function collectPartialFormattingSplits(
  map: MarkdownSourceMap,
  rawStart: number,
  rawEnd: number,
  skipKind: "highlight" | "underline"
): TextEdit[] {
  const edits: TextEdit[] = [];
  for (const span of map.spans) {
    if (span.kind !== "bold" && span.kind !== "italic" && span.kind !== "strike" && span.kind !== "underline") {
      continue;
    }
    if (span.kind === skipKind) continue;
    const closeMarker = map.raw.slice(span.closeStart, span.closeEnd);
    const openMarker = map.raw.slice(span.openStart, span.openEnd);

    // Opened before selection, closes inside selection
    if (span.openEnd <= rawStart && rawStart < span.closeStart && span.closeEnd <= rawEnd) {
      edits.push({ start: rawStart, end: rawStart, text: `${closeMarker}` });
      // Ensure opening marker appears inside our wrap if needed — simpler: rebalance around rawStart
      // Insert closeMarker before our wrapper and openMarker right after our wrapper start
      edits.pop();
      edits.push({ start: rawStart, end: rawStart, text: openMarker });
      // Wait: handled cleanly by closing before wrapper and reopening inside -> handled below!
      edits.pop();
    }
    void openMarker;
  }
  return edits;
}

function wrapRangeSafely(
  raw: string,
  map: MarkdownSourceMap,
  rawStart: number,
  rawEnd: number,
  openTag: string,
  closeTag: string,
  skipKind: "highlight" | "underline"
): string {
  const preOpen: string[] = [];
  const postOpen: string[] = [];
  const preClose: string[] = [];
  const postClose: string[] = [];

  for (const span of map.spans) {
    if (
      span.kind !== "bold" &&
      span.kind !== "italic" &&
      span.kind !== "strike" &&
      span.kind !== "underline" &&
      span.kind !== "highlight"
    ) {
      continue;
    }
    if (span.kind === skipKind) continue;
    const openMarker =
      span.kind === "highlight"
        ? formatHighlightOpen(span.color ?? "plain")
        : raw.slice(span.openStart, span.openEnd);
    const closeMarker = raw.slice(span.closeStart, span.closeEnd);

    // Span starts before rawStart and ends inside (rawStart, rawEnd)
    if (span.openEnd <= rawStart && rawStart < span.closeStart && span.closeEnd <= rawEnd) {
      preOpen.push(closeMarker);
      postOpen.push(openMarker);
    }
    // Span starts inside [rawStart, rawEnd) and ends after rawEnd
    if (rawStart <= span.openStart && span.openEnd < rawEnd && rawEnd < span.closeEnd) {
      preClose.unshift(closeMarker);
      postClose.push(openMarker);
    }
  }

  return (
    raw.slice(0, rawStart) +
    preOpen.join("") +
    openTag +
    postOpen.join("") +
    raw.slice(rawStart, rawEnd) +
    preClose.join("") +
    closeTag +
    postClose.join("") +
    raw.slice(rawEnd)
  );
}

/** Applies or updates a highlight over `match` in `raw`. */
export function applyHighlight(
  raw: string,
  match: SourceRangeMatch,
  color: HighlightColor
): string {
  const map = buildMarkdownSourceMap(raw);
  const overlapping = map.spans.filter(
    (s) =>
      s.kind === "highlight" &&
      s.openStart < match.rawEnd &&
      s.closeEnd > match.rawStart
  );

  // Single highlight covering or enclosing the match
  if (overlapping.length === 1) {
    const hl = overlapping[0];
    const oldOpen = formatHighlightOpen(hl.color ?? "plain");

    // Covers the whole existing highlight -> recolor in place
    if (match.rawStart <= hl.openEnd && match.rawEnd >= hl.closeStart) {
      const nextRawStart = Math.min(match.rawStart, hl.openStart);
      const nextRawEnd = Math.max(match.rawEnd, hl.closeEnd);
      if (nextRawStart === hl.openStart && nextRawEnd === hl.closeEnd) {
        return raw.slice(0, hl.openStart) + formatHighlightOpen(color) + raw.slice(hl.openEnd);
      }
      // Expanded beyond single highlight -> strip old delimiters and wrap expanded range
      const stripped = applyTextEdits(raw, [
        { start: hl.openStart, end: hl.openEnd, text: "" },
        { start: hl.closeStart, end: hl.closeEnd, text: "" },
      ]);
      const removedBeforeStart = nextRawStart > hl.openStart ? hl.openEnd - hl.openStart : 0;
      const removedTotal = hl.openEnd - hl.openStart + (hl.closeEnd - hl.closeStart);
      const adjStart = nextRawStart - removedBeforeStart;
      const adjEnd = nextRawEnd - removedTotal;
      return wrapRangeSafely(
        stripped,
        buildMarkdownSourceMap(stripped),
        adjStart,
        adjEnd,
        formatHighlightOpen(color),
        "==",
        "highlight"
      );
    }

    // Strictly inside existing highlight -> split cleanly if different color
    if (match.rawStart >= hl.openEnd && match.rawEnd <= hl.closeStart) {
      if ((hl.color ?? "plain") === color) return raw;
      const hasLeft = match.rawStart > hl.openEnd;
      const hasRight = match.rawEnd < hl.closeStart;
      const leftPart = hasLeft ? raw.slice(hl.openEnd, match.rawStart) + "==" : "";
      const midPart =
        (hasLeft ? "" : "") +
        formatHighlightOpen(color) +
        raw.slice(match.rawStart, match.rawEnd) +
        "==";
      const rightPart = hasRight ? oldOpen + raw.slice(match.rawEnd, hl.closeStart) : "";
      return (
        raw.slice(0, hasLeft ? hl.openEnd : hl.openStart) +
        leftPart +
        midPart +
        rightPart +
        raw.slice(hasRight ? hl.closeStart : hl.closeEnd)
      );
    }
  }

  // Multiple or partial overlaps -> trim/strip overlapping highlight markers and wrap target
  if (overlapping.length > 0) {
    const edits: TextEdit[] = [];
    for (const hl of overlapping) {
      const oldOpen = formatHighlightOpen(hl.color ?? "plain");
      if (hl.openStart < match.rawStart && hl.closeStart > match.rawStart) {
        // Keep left tail before match.rawStart
        edits.push({ start: match.rawStart, end: match.rawStart, text: "==" });
        if (hl.closeEnd <= match.rawEnd) {
          edits.push({ start: hl.closeStart, end: hl.closeEnd, text: "" });
        }
      } else if (hl.openStart >= match.rawStart && hl.closeEnd <= match.rawEnd) {
        edits.push({ start: hl.openStart, end: hl.openEnd, text: "" });
        edits.push({ start: hl.closeStart, end: hl.closeEnd, text: "" });
      } else if (hl.openStart < match.rawEnd && hl.closeEnd > match.rawEnd) {
        // Keep right tail after match.rawEnd
        edits.push({ start: hl.openStart, end: hl.openEnd, text: "" });
        edits.push({ start: match.rawEnd, end: match.rawEnd, text: oldOpen });
      }
    }
    const base = applyTextEdits(raw, edits);
    // Re-locate selection in `base` using plain text from original match
    const targetPlain = map.plain.slice(match.plainStart, match.plainEnd);
    const prefixPlain = map.plain.slice(Math.max(0, match.plainStart - 64), match.plainStart);
    const suffixPlain = map.plain.slice(match.plainEnd, match.plainEnd + 64);
    const rematched = matchSelectionInSource(base, {
      selected: targetPlain,
      prefix: prefixPlain,
      suffix: suffixPlain,
      hint: match.plainStart / Math.max(1, map.plain.length),
    });
    if (rematched.ok) {
      return wrapRangeSafely(
        base,
        buildMarkdownSourceMap(base),
        rematched.rawStart,
        rematched.rawEnd,
        formatHighlightOpen(color),
        "==",
        "highlight"
      );
    }
  }

  void collectPartialFormattingSplits;
  return wrapRangeSafely(
    raw,
    map,
    match.rawStart,
    match.rawEnd,
    formatHighlightOpen(color),
    "==",
    "highlight"
  );
}

/** Removes highlight markup intersecting `match`, splitting cleanly if only a sub-range was selected. */
export function removeHighlight(raw: string, match: SourceRangeMatch): string {
  const map = buildMarkdownSourceMap(raw);
  const overlapping = map.spans.filter(
    (s) =>
      s.kind === "highlight" &&
      s.openStart < match.rawEnd &&
      s.closeEnd > match.rawStart
  );
  if (overlapping.length === 0) return raw;

  const edits: TextEdit[] = [];
  for (const hl of overlapping) {
    const oldOpen = formatHighlightOpen(hl.color ?? "plain");
    if (match.rawStart <= hl.openEnd && match.rawEnd >= hl.closeStart) {
      edits.push({ start: hl.openStart, end: hl.openEnd, text: "" });
      edits.push({ start: hl.closeStart, end: hl.closeEnd, text: "" });
    } else if (match.rawStart >= hl.openEnd && match.rawEnd <= hl.closeStart) {
      const hasLeft = match.rawStart > hl.openEnd;
      const hasRight = match.rawEnd < hl.closeStart;
      if (!hasLeft) edits.push({ start: hl.openStart, end: hl.openEnd, text: "" });
      else edits.push({ start: match.rawStart, end: match.rawStart, text: "==" });
      if (!hasRight) edits.push({ start: hl.closeStart, end: hl.closeEnd, text: "" });
      else edits.push({ start: match.rawEnd, end: match.rawEnd, text: oldOpen });
    } else if (hl.openStart < match.rawStart && hl.closeStart > match.rawStart) {
      edits.push({ start: match.rawStart, end: match.rawStart, text: "==" });
      edits.push({ start: hl.closeStart, end: hl.closeEnd, text: "" });
    } else if (hl.openStart < match.rawEnd && hl.closeEnd > match.rawEnd) {
      edits.push({ start: hl.openStart, end: hl.openEnd, text: "" });
      edits.push({ start: match.rawEnd, end: match.rawEnd, text: oldOpen });
    }
  }
  return applyTextEdits(raw, edits);
}

/** Applies `<u>...</u>` underline over `match` in `raw`. */
export function applyUnderline(raw: string, match: SourceRangeMatch): string {
  const map = buildMarkdownSourceMap(raw);
  const overlapping = map.spans.filter(
    (s) =>
      s.kind === "underline" &&
      s.openStart < match.rawEnd &&
      s.closeEnd > match.rawStart
  );
  if (overlapping.length === 1) {
    const u = overlapping[0];
    if (match.rawStart >= u.openStart && match.rawEnd <= u.closeEnd) {
      return raw;
    }
  }

  let base = raw;
  if (overlapping.length > 0) {
    const edits: TextEdit[] = [];
    for (const u of overlapping) {
      if (u.openStart >= match.rawStart && u.closeEnd <= match.rawEnd) {
        edits.push({ start: u.openStart, end: u.openEnd, text: "" });
        edits.push({ start: u.closeStart, end: u.closeEnd, text: "" });
      }
    }
    if (edits.length > 0) {
      base = applyTextEdits(raw, edits);
      const rematched = matchSelectionInSource(base, {
        selected: map.plain.slice(match.plainStart, match.plainEnd),
        prefix: map.plain.slice(Math.max(0, match.plainStart - 64), match.plainStart),
        suffix: map.plain.slice(match.plainEnd, match.plainEnd + 64),
        hint: match.plainStart / Math.max(1, map.plain.length),
      });
      if (rematched.ok) {
        return wrapRangeSafely(
          base,
          buildMarkdownSourceMap(base),
          rematched.rawStart,
          rematched.rawEnd,
          "<u>",
          "</u>",
          "underline"
        );
      }
    }
  }

  return wrapRangeSafely(raw, map, match.rawStart, match.rawEnd, "<u>", "</u>", "underline");
}

/** Removes `<u>...</u>` underline intersecting `match`. */
export function removeUnderline(raw: string, match: SourceRangeMatch): string {
  const map = buildMarkdownSourceMap(raw);
  const overlapping = map.spans.filter(
    (s) =>
      s.kind === "underline" &&
      s.openStart < match.rawEnd &&
      s.closeEnd > match.rawStart
  );
  if (overlapping.length === 0) return raw;

  const edits: TextEdit[] = [];
  for (const u of overlapping) {
    if (match.rawStart <= u.openEnd && match.rawEnd >= u.closeStart) {
      edits.push({ start: u.openStart, end: u.openEnd, text: "" });
      edits.push({ start: u.closeStart, end: u.closeEnd, text: "" });
    } else if (match.rawStart >= u.openEnd && match.rawEnd <= u.closeStart) {
      const hasLeft = match.rawStart > u.openEnd;
      const hasRight = match.rawEnd < u.closeStart;
      if (!hasLeft) edits.push({ start: u.openStart, end: u.openEnd, text: "" });
      else edits.push({ start: match.rawStart, end: match.rawStart, text: "</u>" });
      if (!hasRight) edits.push({ start: u.closeStart, end: u.closeEnd, text: "" });
      else edits.push({ start: match.rawEnd, end: match.rawEnd, text: "<u>" });
    } else if (u.openStart < match.rawStart && u.closeStart > match.rawStart) {
      edits.push({ start: match.rawStart, end: match.rawStart, text: "</u>" });
      edits.push({ start: u.closeStart, end: u.closeEnd, text: "" });
    } else if (u.openStart < match.rawEnd && u.closeEnd > match.rawEnd) {
      edits.push({ start: u.openStart, end: u.openEnd, text: "" });
      edits.push({ start: match.rawEnd, end: match.rawEnd, text: "<u>" });
    }
  }
  return applyTextEdits(raw, edits);
}

/** Generates the next unused `r-N` footnote label in `raw`. */
export function nextAnnotationFootnoteLabel(raw: string): string {
  const used = new Set<string>();
  const re = /\[\^([^\]\s]+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    used.add(m[1]);
  }
  let idx = 1;
  while (used.has(`r-${idx}`)) idx += 1;
  return `r-${idx}`;
}

function formatFootnoteDefinition(label: string, noteText: string, eol: string): string {
  const lines = noteText.replace(/\r\n?/g, "\n").trim().split("\n");
  const formatted = lines.map((line, idx) => {
    if (idx === 0) return `[^${label}]: ${line}`;
    return line.trim() === "" ? "" : `    ${line}`;
  });
  return formatted.join(eol);
}

function appendFootnoteDefinition(raw: string, label: string, noteText: string): string {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const defBlock = formatFootnoteDefinition(label, noteText, eol);
  const hadTrailingEol = /(?:\r\n|\n|\r)$/.test(raw);
  const trimmedEnd = raw.replace(/(?:\r\n|\n|\r)+$/, "");
  if (!trimmedEnd) {
    return `${defBlock}${hadTrailingEol ? eol : ""}`;
  }

  // Group adjacent footnote definitions with a single newline if file already ends with one
  const lines = trimmedEnd.split(/\r\n|\n|\r/);
  let endsInFootnoteDef = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (/^\s*$/.test(line)) break;
    if (FN_DEF_RE.test(line)) {
      endsInFootnoteDef = true;
      break;
    }
    if (/^(?:\t| {4})\s*\S/.test(line)) continue;
    if (!BLOCK_START_RE.test(line)) continue;
    break;
  }

  const sep = endsInFootnoteDef ? eol : `${eol}${eol}`;
  return `${trimmedEnd}${sep}${defBlock}${hadTrailingEol ? eol : ""}`;
}

/**
 * Adds a standard Markdown footnote annotation (`[^r-N]` + `[^r-N]: ...`) at the end of `match`,
 * optionally applying a highlight over the annotated selection first.
 */
export function addFootnoteAnnotation(
  raw: string,
  match: SourceRangeMatch,
  noteText: string,
  options: { alsoHighlight?: HighlightColor | null } = {}
): { content: string; label: string } {
  const trimmedNote = noteText.trim();
  if (!trimmedNote) return { content: raw, label: "" };

  let nextRaw = raw;
  let insertAt = match.rawEnd;

  if (options.alsoHighlight) {
    const origMap = buildMarkdownSourceMap(raw);
    const query: SelectionQuery = {
      selected: origMap.plain.slice(match.plainStart, match.plainEnd),
      prefix: origMap.plain.slice(Math.max(0, match.plainStart - 64), match.plainStart),
      suffix: origMap.plain.slice(match.plainEnd, match.plainEnd + 64),
      hint: match.plainStart / Math.max(1, origMap.plain.length),
    };
    nextRaw = applyHighlight(raw, match, options.alsoHighlight);
    const rematched = matchSelectionInSource(nextRaw, query);
    if (rematched.ok) {
      const updatedMap = buildMarkdownSourceMap(nextRaw);
      const enclosingHl = updatedMap.spans.find(
        (s) =>
          s.kind === "highlight" &&
          rematched.rawStart >= s.openStart &&
          rematched.rawEnd <= s.closeEnd
      );
      insertAt = enclosingHl && rematched.rawEnd >= enclosingHl.closeStart
        ? enclosingHl.closeEnd
        : rematched.rawEnd;
    }
  } else {
    const map = buildMarkdownSourceMap(nextRaw);
    // Place [^r-N] outside immediately enclosing `==...==` or `<u>...</u>` or link end
    for (const span of map.spans) {
      if (
        (span.kind === "highlight" || span.kind === "underline" || span.kind === "link") &&
        insertAt >= span.closeStart &&
        insertAt < span.closeEnd
      ) {
        insertAt = span.closeEnd;
      }
    }
  }

  const label = nextAnnotationFootnoteLabel(nextRaw);
  const withRef = `${nextRaw.slice(0, insertAt)}[^${label}]${nextRaw.slice(insertAt)}`;
  const withDef = appendFootnoteDefinition(withRef, label, trimmedNote);
  return { content: withDef, label };
}

function findFootnoteDefSpan(
  raw: string,
  label: string
): { start: number; end: number } | null {
  const lines = splitLinesWithOffsets(raw);
  const startLine = detectFrontmatterEndLine(raw, lines);
  let fence: FenceState | null = null;

  for (let i = startLine; i < lines.length; i++) {
    const line = lines[i].text;
    const step = matchFenceLine(line, fence);
    if (step === "close") {
      fence = null;
      continue;
    }
    if (step) {
      fence = step;
      continue;
    }
    if (fence) continue;

    const m = line.match(FN_DEF_RE);
    if (!m || m[1] !== label) continue;

    const defStart = lines[i].start;
    let lastContentLine = i;
    let sawBlank = false;
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].text;
      if (/^\s*$/.test(next)) {
        sawBlank = true;
        continue;
      }
      if (/^(?:\t| {4})\s*\S/.test(next)) {
        lastContentLine = j;
        sawBlank = false;
        continue;
      }
      if (!sawBlank && !BLOCK_START_RE.test(next)) {
        lastContentLine = j;
        continue;
      }
      break;
    }

    const endLine = lines[lastContentLine];
    return {
      start: defStart,
      end: endLine.start + endLine.text.length,
    };
  }
  return null;
}

/** Updates an existing footnote definition `[^label]: ...` in `raw`. */
export function updateFootnoteAnnotation(raw: string, label: string, newNoteText: string): string {
  const trimmed = newNoteText.trim();
  if (!label || !trimmed) return raw;
  const span = findFootnoteDefSpan(raw, label);
  if (!span) return raw;
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const nextDef = formatFootnoteDefinition(label, trimmed, eol);
  return raw.slice(0, span.start) + nextDef + raw.slice(span.end);
}

/** Removes both inline `[^label]` references (outside fences/code) and `[^label]: ...` definition. */
export function deleteFootnoteAnnotation(raw: string, label: string): string {
  if (!label) return raw;
  const defSpan = findFootnoteDefSpan(raw, label);
  const lines = splitLinesWithOffsets(raw);
  const startLine = detectFrontmatterEndLine(raw, lines);
  let fence: FenceState | null = null;
  const edits: TextEdit[] = [];

  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const refRe = new RegExp(`\\[\\^${escaped}\\](?!:)`, "g");

  for (let i = startLine; i < lines.length; i++) {
    const lineObj = lines[i];
    const line = lineObj.text;
    const step = matchFenceLine(line, fence);
    if (step === "close") {
      fence = null;
      continue;
    }
    if (step) {
      fence = step;
      continue;
    }
    if (fence || FN_DEF_RE.test(line) || !line.includes(`[^${label}]`)) continue;

    // Split by inline code backticks so we don't strip inside `[^label]`
    const parts = line.split(/(`+[^`]*`+)/);
    let col = 0;
    for (let p = 0; p < parts.length; p++) {
      const part = parts[p];
      if (p % 2 === 0) {
        refRe.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = refRe.exec(part)) !== null) {
          edits.push({
            start: lineObj.start + col + m.index,
            end: lineObj.start + col + m.index + m[0].length,
            text: "",
          });
        }
      }
      col += part.length;
    }
  }

  if (defSpan) {
    let removeStart = defSpan.start;
    let removeEnd = defSpan.end;
    // Also consume adjacent newline cleanly
    const afterMatch = raw.slice(removeEnd).match(/^(?:\r\n|\n|\r)/);
    if (afterMatch) {
      removeEnd += afterMatch[0].length;
    } else {
      const beforeMatch = raw.slice(0, removeStart).match(/(?:\r\n|\n|\r)+$/);
      if (beforeMatch) removeStart -= beforeMatch[0].length;
    }
    edits.push({ start: removeStart, end: removeEnd, text: "" });
  }

  const out = applyTextEdits(raw, edits);
  return out.replace(/(?:\r\n|\n|\r){3,}$/, (m) => (m.includes("\r\n") ? "\r\n" : "\n"));
}
