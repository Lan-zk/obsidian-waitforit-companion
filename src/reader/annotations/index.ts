import { scanHeadings } from "../chapters";
import { parseFootnoteMeta } from "../footnotes";
import { matchFenceLine, stripFrontmatter, type FenceState } from "../markdown-utils";
import {
  FN_DEF_RE,
  buildMarkdownSourceMap,
  detectFrontmatterEndLine,
  splitLinesWithOffsets,
} from "./source-map";
import type {
  AnnotationDigestMeta,
  AnnotationRecord,
  HighlightColor,
  MarkdownSourceMap,
} from "./types";

export * from "./types";
export * from "./source-map";
export * from "./mutator";

interface HeadingSpot {
  line: number;
  offset: number;
  text: string;
}

function buildHeadingIndex(raw: string): HeadingSpot[] {
  const lines = splitLinesWithOffsets(raw);
  const offset = detectFrontmatterEndLine(raw, lines);
  const bodyLines = lines.slice(offset).map((l) => l.text);
  const headings = scanHeadings(bodyLines);
  return headings.map((h) => {
    const absLine = offset + h.line;
    return {
      line: absLine,
      offset: lines[absLine]?.start ?? raw.length,
      text: h.text,
    };
  });
}

function findLineForOffset(lines: ReturnType<typeof splitLinesWithOffsets>, offset: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.max(0, hi);
}

function findNearestHeading(headings: readonly HeadingSpot[], offset: number): HeadingSpot | null {
  let active: HeadingSpot | null = null;
  for (const h of headings) {
    if (h.offset <= offset) active = h;
    else break;
  }
  return active;
}

function plainTextAt(map: MarkdownSourceMap, plainStart: number, plainEnd: number): {
  quote: string;
  prefix: string;
  hint: number;
} {
  const quote = map.plain.slice(plainStart, plainEnd).trim();
  const prefix = map.plain.slice(Math.max(0, plainStart - 48), plainStart);
  const hint = map.plain.length > 0 ? plainStart / map.plain.length : 0;
  return { quote, prefix, hint };
}

function findContextQuoteForOffset(raw: string, map: MarkdownSourceMap, offset: number): {
  plainStart: number;
  quote: string;
  prefix: string;
  hint: number;
} {
  let bestIdx = 0;
  for (let i = 0; i < map.sourceEnd.length; i++) {
    if (map.sourceEnd[i] <= offset) bestIdx = i + 1;
    else break;
  }
  const end = Math.min(map.plain.length, Math.max(1, bestIdx));
  const start = Math.max(0, end - 72);
  const rawSnippet = map.plain.slice(start, end).trim();
  const fallback = raw.slice(Math.max(0, offset - 72), offset).replace(/\s+/g, " ").trim();
  return {
    plainStart: start,
    quote: rawSnippet || fallback,
    prefix: map.plain.slice(Math.max(0, start - 48), start),
    hint: map.plain.length > 0 ? start / map.plain.length : 0,
  };
}

/**
 * Extracts a structured annotation index (highlights, underlines, and `[^r-N]` notes)
 * from raw Markdown, attaching nearest heading, color, line number, offsets, and TextAnchor.
 */
export function extractAnnotationsIndex(
  rawMarkdown: string,
  options: { filePath?: string; includeAllFootnotes?: boolean } = {}
): AnnotationRecord[] {
  const map = buildMarkdownSourceMap(rawMarkdown);
  const lines = splitLinesWithOffsets(rawMarkdown);
  const headings = buildHeadingIndex(rawMarkdown);
  const fnMeta = parseFootnoteMeta(stripFrontmatter(rawMarkdown));
  const startLine = detectFrontmatterEndLine(rawMarkdown, lines);

  const attachedLabels = new Set<string>();
  const records: AnnotationRecord[] = [];
  let seq = 0;

  for (const span of map.spans) {
    if (span.kind !== "highlight" && span.kind !== "underline") continue;
    const { quote, prefix, hint } = plainTextAt(map, span.plainStart, span.plainEnd);
    if (!quote) continue;

    // Check if an annotation footnote `[^r-N]` is immediately attached after this span
    let attachedLabel: string | null = null;
    let attachedNote: string | null = null;
    const afterSpan = rawMarkdown.slice(span.closeEnd);
    const fnAfter = afterSpan.match(/^\[\^(r-\d+)\](?!:)/);
    if (fnAfter && !attachedLabels.has(fnAfter[1])) {
      const lbl = fnAfter[1];
      attachedLabel = lbl;
      attachedNote = fnMeta.notes.get(lbl) ?? null;
      attachedLabels.add(lbl);
    }

    const line = findLineForOffset(lines, span.openStart);
    const heading = findNearestHeading(headings, span.openStart);
    seq += 1;
    records.push({
      id: `ann-${seq}`,
      kind: span.kind,
      color: span.kind === "highlight" ? (span.color ?? "plain") : null,
      quote,
      noteText: attachedNote,
      footnoteLabel: attachedLabel,
      heading: heading?.text ?? null,
      headingLine: heading?.line ?? null,
      line,
      rawStart: span.openStart,
      rawEnd: attachedLabel ? span.closeEnd + fnAfter![0].length : span.closeEnd,
      hint,
      anchor: { v: 1, quote: quote.slice(0, 96), prefix, hint },
      ...(options.filePath ? { filePath: options.filePath } : {}),
    });
  }

  // Scan standalone `[^r-N]` (or all footnotes if requested) outside code fences / math / footnote defs
  let fence: FenceState | null = null;
  let inMathBlock = false;
  let inFootnoteDef = false;
  let footnoteSawBlank = false;
  for (let li = startLine; li < lines.length; li++) {
    const lineObj = lines[li];
    const lineText = lineObj.text;
    const step = matchFenceLine(lineText, fence);
    if (step === "close") {
      fence = null;
      continue;
    }
    if (step) {
      fence = step;
      continue;
    }
    if (fence) continue;

    if (/^ {0,3}\$\$/.test(lineText)) {
      const trimmed = lineText.trim();
      if (!inMathBlock && trimmed.length > 2 && trimmed.endsWith("$$")) continue;
      inMathBlock = !inMathBlock;
      continue;
    }
    if (inMathBlock) continue;

    if (FN_DEF_RE.test(lineText)) {
      inFootnoteDef = true;
      footnoteSawBlank = false;
      continue;
    }
    if (inFootnoteDef) {
      if (/^\s*$/.test(lineText)) {
        footnoteSawBlank = true;
        continue;
      }
      if (/^(?:\t| {4})\s*\S/.test(lineText) || (!footnoteSawBlank && !/^\s*(?:#{1,6}\s|>|[-*+]\s|\d{1,9}[.)]\s)/.test(lineText))) {
        footnoteSawBlank = false;
        continue;
      }
      inFootnoteDef = false;
    }
    if (!lineText.includes("[^")) continue;

    let pos = 0;
    while (pos < lineText.length) {
      if (lineText[pos] === "\\") {
        pos += 2;
        continue;
      }
      if (lineText[pos] === "`") {
        let run = 0;
        while (pos + run < lineText.length && lineText[pos + run] === "`") run += 1;
        let close = pos + run;
        let found = -1;
        while (close <= lineText.length - run) {
          if (lineText.slice(close, close + run) === "`".repeat(run) && lineText[close + run] !== "`") {
            found = close;
            break;
          }
          close += 1;
        }
        pos = found >= 0 ? found + run : pos + run;
        continue;
      }
      if (lineText.startsWith("%%", pos)) {
        const close = lineText.indexOf("%%", pos + 2);
        if (close >= 0) {
          pos = close + 2;
          continue;
        }
      }
      if (lineText.startsWith("[^", pos)) {
        const m = lineText.slice(pos).match(/^\[\^([^\]\s]+)\](?!:)/);
        if (m) {
          const label = m[1];
          const isReaderNote = /^r-\d+$/.test(label);
          if ((isReaderNote || options.includeAllFootnotes) && !attachedLabels.has(label)) {
            const noteText = fnMeta.notes.get(label) ?? "";
            if (noteText.trim()) {
              attachedLabels.add(label);
              const rawStart = lineObj.start + pos;
              const rawEnd = rawStart + m[0].length;
              const ctx = findContextQuoteForOffset(rawMarkdown, map, rawStart);
              const heading = findNearestHeading(headings, rawStart);
              seq += 1;
              records.push({
                id: `ann-${seq}`,
                kind: "note",
                color: null,
                quote: ctx.quote,
                noteText,
                footnoteLabel: label,
                heading: heading?.text ?? null,
                headingLine: heading?.line ?? null,
                line: li,
                rawStart,
                rawEnd,
                hint: ctx.hint,
                anchor: {
                  v: 1,
                  quote: ctx.quote.slice(0, 96),
                  prefix: ctx.prefix,
                  hint: ctx.hint,
                },
                ...(options.filePath ? { filePath: options.filePath } : {}),
              });
            }
          }
          pos += m[0].length;
          continue;
        }
      }
      pos += 1;
    }
  }

  records.sort((a, b) => a.rawStart - b.rawStart);
  return records;
}

export type AnnotationFilter = "all" | "notes" | HighlightColor;

export function filterAnnotationRecords(
  records: readonly AnnotationRecord[],
  filter: AnnotationFilter
): AnnotationRecord[] {
  if (filter === "all") return [...records];
  if (filter === "notes") {
    return records.filter(
      (r) => r.kind === "note" || Boolean(r.footnoteLabel) || Boolean(r.noteText?.trim())
    );
  }
  return records.filter((r) => r.kind === "highlight" && r.color === filter);
}

export function groupAnnotationsByHeading(
  records: readonly AnnotationRecord[],
  untitledLabel: string
): Array<{ heading: string; line: number | null; items: AnnotationRecord[] }> {
  const groups = new Map<string, { heading: string; line: number | null; items: AnnotationRecord[] }>();
  for (const rec of records) {
    const title = rec.heading?.trim() || untitledLabel;
    const key = `${rec.filePath ?? ""}:${rec.headingLine ?? -1}:${title}`;
    const existing = groups.get(key);
    if (existing) {
      existing.items.push(rec);
    } else {
      groups.set(key, { heading: title, line: rec.headingLine, items: [rec] });
    }
  }
  return Array.from(groups.values());
}

const DEFAULT_COLOR_LABELS: Record<HighlightColor, string> = {
  plain: "Plain",
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  blue: "Blue",
  purple: "Purple",
};

/** Formats an annotation index into a clean standard Markdown reading digest with frontmatter and backlinks. */
export function renderAnnotationsDigest(
  records: readonly AnnotationRecord[],
  meta: AnnotationDigestMeta
): string {
  const exportedAt = meta.exportedAt ?? new Date().toISOString();
  const colorNames = meta.colorNames ?? DEFAULT_COLOR_LABELS;
  const untitled = meta.untitledSection ?? "Overview";
  const underlineLabel = meta.underlineLabel ?? "Underline";
  const noteLabel = meta.noteLabel ?? "Note";

  const lines: string[] = [
    "---",
    `source: "${meta.sourceLink.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ")}"`,
    `exported_at: "${exportedAt}"`,
    `annotation_count: ${records.length}`,
    "waitforit_digest: true",
    "---",
    "",
    `# ${meta.title}`,
    "",
  ];

  if (records.length === 0) {
    return lines.join("\n");
  }

  const multiFile = Boolean(meta.multiFile) || new Set(records.map((rec) => rec.filePath ?? "")).size > 1;
  const groups = new Map<string, { title: string; items: AnnotationRecord[] }>();
  for (const rec of records) {
    const heading = rec.heading?.trim() || "";
    const key = `${rec.filePath ?? ""}:${rec.headingLine ?? -1}:${heading}`;
    const sectionTitle = heading || untitled;
    const title = multiFile
      ? `${(rec.filePath ?? "").split("/").pop()?.replace(/\.md$/i, "") ?? ""} · ${sectionTitle}`
      : sectionTitle;
    const group = groups.get(key) ?? { title, items: [] };
    group.items.push(rec);
    groups.set(key, group);
  }

  const linkBase = (rec: AnnotationRecord): string =>
    multiFile && rec.filePath
      ? rec.filePath.replace(/\.md$/i, "")
      : meta.sourceLink.replace(/^\[\[|\]\]$/g, "").split("|")[0];

  for (const { title, items } of groups.values()) {
    lines.push(`## ${title}`, "");

    for (const rec of items) {
      const badges: string[] = [];
      if (rec.kind === "highlight" && rec.color) {
        badges.push(colorNames[rec.color]);
      } else if (rec.kind === "underline") {
        badges.push(underlineLabel);
      } else if (rec.kind === "note") {
        badges.push(noteLabel);
      }
      if (rec.footnoteLabel && rec.kind !== "note") {
        badges.push(`${noteLabel} ^${rec.footnoteLabel}`);
      }

      const tagSuffix = badges.length > 0 ? ` *(${badges.join(" · ")})*` : "";
      const baseTarget = linkBase(rec);
      const linkTarget = rec.heading?.trim() ? `[[${baseTarget}#${rec.heading.trim()}]]` : `[[${baseTarget}]]`;
      if (rec.quote) {
        lines.push(`> ${rec.quote.replace(/\n+/g, "\n> ")}`);
        lines.push(`> — ${linkTarget}${tagSuffix}`);
      } else {
        lines.push(`- ${linkTarget}${tagSuffix}`);
      }

      if (rec.noteText?.trim()) {
        lines.push("", rec.noteText.trim());
      }
      lines.push("");
    }
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}
