import { extractFrontmatter, matchFenceLine, type FenceState } from "../markdown-utils";
import {
  EMOJI_TO_COLOR,
  type AnnotationInspection,
  type HighlightColor,
  type InlineSpan,
  type MarkdownSourceMap,
  type SelectionQuery,
  type SourceMatchResult,
  type SourceRangeMatch,
} from "./types";

export const FN_DEF_RE = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*(.*)$/;
export const BLOCK_START_RE =
  /^ {0,3}(?:#{1,6}(?:\s|$)|>|[-*+][ \t]|\d{1,9}[.)][ \t]|```|~~~|\[\^[^\]\s]+\]:)/;

export interface LineEntry {
  text: string;
  start: number;
  eolLen: number;
}

export function splitLinesWithOffsets(raw: string): LineEntry[] {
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

export function detectFrontmatterEndLine(raw: string, lines: readonly LineEntry[]): number {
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
    if (line[i] === "\n" || line[i] === "\r") return -1;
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

  const heading = line.match(/^ {0,3}#{1,6}[ \t]+/);
  if (heading) {
    return { pos: heading[0].length, newBlock: true };
  }

  const bq = line.match(/^ {0,3}(?:>[ \t]*)+/);
  if (bq) {
    pos = bq[0].length;
    const callout = line.slice(pos).match(/^\[![\w-]+(?:\|[^\]]+)?\][+-]?[ \t]*/);
    if (callout) {
      pos += callout[0].length;
      newBlock = true;
    }
  }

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
    for (let k = 0; k < norm.length; k++) {
      const unit = norm[k];
      const pIdx = plainChars.length;
      plainChars.push(unit);
      sourceStart.push(s);
      sourceEnd.push(e);
      blockIds.push(blockId);
      if (unit !== " ") {
        compactChars.push(unit);
        compactToPlain.push(pIdx);
      }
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
      if (line[i] === "\r" || line[i] === "\n") {
        if (line[i] === "\r" && line[i + 1] === "\n") i += 2;
        else i += 1;
        const contBq = line.slice(i, end).match(/^ {0,3}(?:>[ \t]*)+/);
        if (contBq) i += contBq[0].length;
        pushSpaceBoundary(lineStart + i);
        continue;
      }

      if (line[i] === "\\" && i + 1 < end && /[\\`*_{}[\]()#+\-.!~=|<>]/.test(line[i + 1])) {
        pushVisibleChar(line[i + 1], lineStart + i + 1, lineStart + i + 2);
        i += 2;
        continue;
      }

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

      if (line.startsWith("%%", i)) {
        const close = line.indexOf("%%", i + 2);
        if (close >= 0 && close + 2 <= end) {
          i = close + 2;
          continue;
        }
      }

      if (line[i] === "$" && line[i + 1] !== "$") {
        const close = findInlineMathEnd(line, i + 1);
        if (close >= 0 && close + 1 <= end) {
          i = close + 1;
          continue;
        }
      }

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

      if (line.startsWith("[^", i)) {
        const fnMatch = line.slice(i, end).match(/^\[\^([^\]\s]+)\](?!:)/);
        if (fnMatch) {
          i += fnMatch[0].length;
          continue;
        }
      }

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

  const isContinuationProse = (liIdx: number): boolean => {
    if (liIdx >= lines.length) return false;
    const t = lines[liIdx].text;
    if (/^\s*$/.test(t) || /^ {0,3}(?:[-*_][ \t]*){3,}$/.test(t)) return false;
    if (/^ {0,3}(?:```|~~~)/.test(t) || /^ {0,3}\$\$/.test(t)) return false;
    if (FN_DEF_RE.test(t)) return false;
    if (/^ {0,3}\|?[\s:|-]+\|[\s:|-]*$/.test(t) && t.includes("-")) return false;
    if (/^ {0,3}#{1,6}[ \t]+/.test(t) || /^\s*\|/.test(t)) return false;
    return !stripLineLeadingMarkers(t).newBlock;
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

    if (/^\s*$/.test(line) || /^ {0,3}(?:[-*_][ \t]*){3,}$/.test(line)) {
      blockId += 1;
      pushSpaceBoundary(lineStart);
      continue;
    }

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

    const isHeadingOrTable = /^ {0,3}#{1,6}[ \t]+/.test(line) || /^\s*\|/.test(line);
    if (isHeadingOrTable) {
      scanRange(line, lineStart, pos, line.length);
      if (newBlock && /^ {0,3}#{1,6}[ \t]+/.test(line)) {
        blockId += 1;
      }
      continue;
    }

    let endLi = li;
    while (isContinuationProse(endLi + 1)) {
      endLi += 1;
    }
    const segStart = lineStart + pos;
    const segEnd = lines[endLi].start + lines[endLi].text.length;
    scanRange(raw, 0, segStart, segEnd);
    li = endLi;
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
  const colors = Array.from(new Set(highlights.map((h) => h.color ?? "plain")));
  return {
    highlightColors: colors,
    hasHighlight: highlights.length > 0,
    hasUnderline: underlines.length > 0,
    singleHighlight: highlights.length === 1 ? highlights[0] : null,
    singleUnderline: underlines.length === 1 ? underlines[0] : null,
  };
}
