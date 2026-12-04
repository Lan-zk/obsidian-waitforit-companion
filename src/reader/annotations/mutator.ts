import { matchFenceLine, type FenceState } from "../markdown-utils";
import {
  BLOCK_START_RE,
  FN_DEF_RE,
  buildMarkdownSourceMap,
  detectFrontmatterEndLine,
  matchSelectionInSource,
  splitLinesWithOffsets,
} from "./source-map";
import {
  HIGHLIGHT_COLOR_EMOJI,
  type HighlightColor,
  type MarkdownSourceMap,
  type SelectionQuery,
  type SourceRangeMatch,
} from "./types";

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

    if (span.openEnd <= rawStart && rawStart < span.closeStart && span.closeEnd <= rawEnd) {
      preOpen.push(closeMarker);
      postOpen.push(openMarker);
    }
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
    (s) => s.kind === "highlight" && s.openStart < match.rawEnd && s.closeEnd > match.rawStart
  );

  if (overlapping.length === 1) {
    const hl = overlapping[0];
    const oldOpen = formatHighlightOpen(hl.color ?? "plain");

    if (match.rawStart <= hl.openEnd && match.rawEnd >= hl.closeStart) {
      const nextRawStart = Math.min(match.rawStart, hl.openStart);
      const nextRawEnd = Math.max(match.rawEnd, hl.closeEnd);
      if (nextRawStart === hl.openStart && nextRawEnd === hl.closeEnd) {
        return raw.slice(0, hl.openStart) + formatHighlightOpen(color) + raw.slice(hl.openEnd);
      }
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

    if (match.rawStart >= hl.openEnd && match.rawEnd <= hl.closeStart) {
      if ((hl.color ?? "plain") === color) return raw;
      const hasLeft = match.rawStart > hl.openEnd;
      const hasRight = match.rawEnd < hl.closeStart;
      const leftPart = hasLeft ? raw.slice(hl.openEnd, match.rawStart) + "==" : "";
      const midPart = formatHighlightOpen(color) + raw.slice(match.rawStart, match.rawEnd) + "==";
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

  if (overlapping.length > 0) {
    const edits: TextEdit[] = [];
    for (const hl of overlapping) {
      const oldOpen = formatHighlightOpen(hl.color ?? "plain");
      if (hl.openStart < match.rawStart && hl.closeStart > match.rawStart) {
        edits.push({ start: match.rawStart, end: match.rawStart, text: "==" });
        if (hl.closeEnd <= match.rawEnd) {
          edits.push({ start: hl.closeStart, end: hl.closeEnd, text: "" });
        }
      } else if (hl.openStart >= match.rawStart && hl.closeEnd <= match.rawEnd) {
        edits.push({ start: hl.openStart, end: hl.openEnd, text: "" });
        edits.push({ start: hl.closeStart, end: hl.closeEnd, text: "" });
      } else if (hl.openStart < match.rawEnd && hl.closeEnd > match.rawEnd) {
        edits.push({ start: hl.openStart, end: hl.openEnd, text: "" });
        edits.push({ start: match.rawEnd, end: match.rawEnd, text: oldOpen });
      }
    }
    const base = applyTextEdits(raw, edits);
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
    (s) => s.kind === "highlight" && s.openStart < match.rawEnd && s.closeEnd > match.rawStart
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
    (s) => s.kind === "underline" && s.openStart < match.rawEnd && s.closeEnd > match.rawStart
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
    (s) => s.kind === "underline" && s.openStart < match.rawEnd && s.closeEnd > match.rawStart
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

/** Generates the next unused sequential numeric footnote label (`1`, `2`, ...) in `raw`. */
export function nextSequentialFootnoteLabel(raw: string): string {
  const used = new Set<string>();
  const re = /\[\^([^\]\s]+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    used.add(m[1]);
  }
  let idx = 1;
  while (used.has(String(idx))) idx += 1;
  return String(idx);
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

export function formatFootnoteDefinition(label: string, noteText: string, eol: string): string {
  const lines = noteText.replace(/\r\n?/g, "\n").trim().split("\n");
  const formatted = lines.map((line, idx) => {
    if (idx === 0) return `[^${label}]: ${line}`;
    return line.trim() === "" ? "" : `    ${line}`;
  });
  return formatted.join(eol);
}

export function computeAppendFootnoteEdit(
  raw: string,
  label: string,
  noteText: string
): { from: number; to: number; insert: string } {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const defBlock = formatFootnoteDefinition(label, noteText, eol);
  const hadTrailingEol = /(?:\r\n|\n|\r)$/.test(raw);
  const trimmedEnd = raw.replace(/(?:\r\n|\n|\r)+$/, "");
  if (!trimmedEnd) {
    return { from: 0, to: raw.length, insert: `${defBlock}${hadTrailingEol ? eol : ""}` };
  }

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
  return {
    from: trimmedEnd.length,
    to: raw.length,
    insert: `${sep}${defBlock}${hadTrailingEol ? eol : ""}`,
  };
}

function appendFootnoteDefinition(raw: string, label: string, noteText: string): string {
  const edit = computeAppendFootnoteEdit(raw, label, noteText);
  return raw.slice(0, edit.from) + edit.insert + raw.slice(edit.to);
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

export function findFootnoteDefSpan(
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
