/**
 * Pure footnote extractor and rewriter for the book reader: extracts all
 * `[^label]: definition` blocks globally while preserving source line numbers,
 * and replaces `[^label]` references outside code spans with numbered superscript
 * triggers that open inline popovers inside the reader.
 */
import {
  extractFrontmatter,
  matchFenceLine,
  normalizeLineEndings,
  type FenceState,
} from "./markdown-utils";

export interface PreparedFootnotes {
  body: string;
  /** Footnote definitions keyed by label (already normalized). */
  notes: Map<string, string>;
  /** 1-based display number assigned per footnote label in first-appearance order. */
  order: Map<string, number>;
  /** Reverse lookup: 0-based (number - 1) -> footnote label. */
  labels: string[];
}

export interface FootnoteMeta {
  notes: Map<string, string>;
  order: Map<string, number>;
  labels: string[];
}

export interface FootnoteRefDescriptor {
  rawId: string | null;
  href: string | null;
  ordinalText: string | null;
  /** Obsidian's `data-footref` attribute holding the original Markdown footnote label. */
  footref?: string | null;
}

export interface LpInlineRef {
  col: number;
  endCol: number;
  label: string;
}

const FN_DEF_RE = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*(.*)$/;
const FN_REF_RE = /\[\^([^\]\s]+)\]/g;
const INLINE_REF_RE = /\[\^([^\]\s]+)\](?!:)/g;
const BLOCK_START_RE = /^ {0,3}(?:#{1,6}(?:\s|$)|>|[-*+][ \t]|\d{1,9}[.)][ \t]|```|~~~|\[\^[^\]\s]+\]:)/;

/** Strips Obsidian's `#fn-` / `fnref-` prefixes and trailing random render hash. */
export function extractFootnoteKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^#/, "").replace(/^fn(?:ref)?-/, "");
  if (!cleaned) return null;
  return cleaned.replace(/-[0-9a-f]{6,}$/i, "");
}

/** Extracts Obsidian's per-render hex suffix from `fn-*` / `fnref-*` DOM identifiers. */
export function extractRenderHash(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^#/, "");
  if (!/^fn(?:ref)?-/.test(cleaned)) return null;
  const match = cleaned.match(/-([0-9a-f]{6,})$/i);
  return match ? match[1].toLowerCase() : null;
}

/** Parses footnote definitions and first-appearance ordinal labels from a note body. */
export function parseFootnoteMeta(bodyWithoutFrontmatter: string): FootnoteMeta {
  const { body: strippedBody, notes } = extractFootnotes(bodyWithoutFrontmatter);
  const order = new Map<string, number>();
  const labels: string[] = [];

  if (notes.size === 0 || !strippedBody.includes("[^")) {
    return { notes, order, labels };
  }

  const lines = strippedBody.split("\n");
  let fence: FenceState | null = null;
  for (const line of lines) {
    const step = matchFenceLine(line, fence);
    if (step === "close") {
      fence = null;
      continue;
    }
    if (step) {
      fence = step;
      continue;
    }
    if (fence || !line.includes("[^")) continue;

    const parts = line.split(/(`+[^`]*`+)/);
    for (let i = 0; i < parts.length; i += 2) {
      FN_REF_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = FN_REF_RE.exec(parts[i])) !== null) {
        const label = match[1];
        if (!notes.has(label) || order.has(label)) continue;
        const num = order.size + 1;
        order.set(label, num);
        labels[num - 1] = label;
      }
    }
  }

  return { notes, order, labels };
}

/** Resolves an Obsidian footnote DOM reference against parsed Markdown metadata. */
export function resolveFootnoteFromMeta(
  ref: FootnoteRefDescriptor,
  meta: FootnoteMeta
): { key: string; markdown: string; ordinal: number } | null {
  // Obsidian stores the true Markdown label in `data-footref` while numbering `href` (`#fn-1-...`).
  const footref = ref.footref?.trim();
  if (footref) {
    const direct = meta.notes.get(footref);
    if (direct) {
      return { key: footref, markdown: direct, ordinal: meta.order.get(footref) ?? 0 };
    }
    const lower = footref.toLowerCase();
    for (const [label, md] of meta.notes.entries()) {
      if (label.toLowerCase() === lower) {
        return { key: label, markdown: md, ordinal: meta.order.get(label) ?? 0 };
      }
    }
    return null;
  }

  const candidates = [extractFootnoteKey(ref.href), extractFootnoteKey(ref.rawId)].filter(
    (item): item is string => Boolean(item)
  );

  for (const key of candidates) {
    const direct = meta.notes.get(key);
    if (direct) {
      return { key, markdown: direct, ordinal: meta.order.get(key) ?? 0 };
    }
  }

  const parsedNum = parseInt(ref.ordinalText ?? candidates[0] ?? "", 10);
  if (Number.isFinite(parsedNum) && parsedNum >= 1) {
    const byOrdinal = meta.labels[parsedNum - 1];
    if (byOrdinal && meta.notes.has(byOrdinal)) {
      return {
        key: byOrdinal,
        markdown: meta.notes.get(byOrdinal)!,
        ordinal: parsedNum,
      };
    }
  }

  for (const key of candidates) {
    const lower = key.toLowerCase();
    for (const [label, md] of meta.notes.entries()) {
      if (label.toLowerCase() === lower) {
        return { key: label, markdown: md, ordinal: meta.order.get(label) ?? 0 };
      }
    }
  }

  return null;
}

/**
 * Removes footnote definition blocks from `body`, replacing consumed lines
 * with empty lines so all remaining line indices match the original note.
 */
export function extractFootnotes(rawBody: string): { body: string; notes: Map<string, string> } {
  const normalized = normalizeLineEndings(rawBody);
  const notes = new Map<string, string>();
  if (!normalized.includes("[^")) return { body: normalized, notes };

  const lines = normalized.split("\n");
  const drafts = new Map<string, string[][]>();
  let fence: FenceState | null = null;
  let currentParas: string[][] | null = null;
  let sawBlank = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceStep = matchFenceLine(line, fence);
    if (fenceStep === "close") {
      fence = null;
      currentParas = null;
      continue;
    }
    if (fenceStep) {
      fence = fenceStep;
      currentParas = null;
      continue;
    }
    if (fence) continue;

    const defMatch = line.match(FN_DEF_RE);
    if (defMatch) {
      const label = defMatch[1];
      const firstLine = defMatch[2].trim();
      const paras: string[][] = firstLine ? [[firstLine]] : [[]];
      sawBlank = false;
      if (!drafts.has(label)) {
        drafts.set(label, paras);
        currentParas = paras;
      } else {
        // First definition wins (matches Obsidian); consume duplicate cleanly.
        currentParas = paras;
      }
      lines[i] = "";
      continue;
    }

    if (!currentParas) continue;

    if (/^\s*$/.test(line)) {
      sawBlank = true;
      continue;
    }
    if (/^(?:\t| {4})\s*\S/.test(line)) {
      if (sawBlank) currentParas.push([]);
      currentParas[currentParas.length - 1].push(line.trim());
      sawBlank = false;
      lines[i] = "";
      continue;
    }
    if (!sawBlank && !BLOCK_START_RE.test(line)) {
      currentParas[currentParas.length - 1].push(line.trim());
      lines[i] = "";
      continue;
    }
    currentParas = null;
  }

  drafts.forEach((paras, label) => {
    const joined = paras
      .map((para) => para.join("\n").trim())
      .filter(Boolean)
      .join("\n\n");
    if (joined) notes.set(label, joined);
  });

  return { body: lines.join("\n"), notes };
}

/**
 * Rewrites `[^label]` references outside code fences and inline code backticks
 * into clickable superscript triggers, tracking sequential numbering across calls.
 */
export function rewriteFootnoteRefs(
  markdown: string,
  notes: ReadonlyMap<string, string>,
  order: Map<string, number>,
  labels: string[]
): string {
  if (notes.size === 0 || !markdown.includes("[^")) return markdown;
  const lines = normalizeLineEndings(markdown).split("\n");
  let fence: FenceState | null = null;

  const replaceRef = (raw: string, label: string): string => {
    if (!notes.has(label)) return raw;
    let num = order.get(label);
    if (!num) {
      num = order.size + 1;
      order.set(label, num);
      labels[num - 1] = label;
    }
    return `<sup class="wf-reader-fn" data-fn="${num}" role="button" tabindex="0">${num}</sup>`;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceStep = matchFenceLine(line, fence);
    if (fenceStep === "close") {
      fence = null;
      continue;
    }
    if (fenceStep) {
      fence = fenceStep;
      continue;
    }
    if (fence || !line.includes("[^")) continue;

    lines[i] = line
      .split(/(`+[^`]*`+)/)
      .map((segment, index) => (index % 2 === 1 ? segment : segment.replace(FN_REF_RE, replaceRef)))
      .join("");
  }
  return lines.join("\n");
}

/** Extracts definitions and replaces references in one pass over a note body. */
export function prepareFootnotes(body: string): PreparedFootnotes {
  const { body: strippedBody, notes } = extractFootnotes(body);
  const order = new Map<string, number>();
  const labels: string[] = [];
  if (notes.size === 0) {
    return { body: strippedBody, notes, order, labels };
  }
  return {
    body: rewriteFootnoteRefs(strippedBody, notes, order, labels),
    notes,
    order,
    labels,
  };
}

/** Formats one footnote body for popover rendering, keeping nested references clickable. */
export function renderFootnoteMarkdown(
  label: string,
  notes: ReadonlyMap<string, string>,
  order: Map<string, number>,
  labels: string[]
): string {
  const raw = notes.get(label);
  if (!raw) return "";
  return rewriteFootnoteRefs(raw, notes, order, labels);
}

/** Extracts a concise single-line preview snippet from a footnote Markdown body. */
export function formatFootnotePreviewSnippet(markdown: string, maxChars = 64): string {
  const flat = markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, maxChars - 1).trim()}…`;
}

/** Finds the 1-based line number of footnote definition `[^label]:` outside frontmatter and fences. */
export function findFootnoteDefinitionLine(rawText: string, label: string): number | null {
  if (!label) return null;
  const { body, lineOffset } = extractFrontmatter(rawText);
  const lines = body.split("\n");
  let fence: FenceState | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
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
    const match = line.match(FN_DEF_RE);
    if (match && match[1] === label) {
      return lineOffset + i + 1;
    }
  }
  return null;
}

/** Scans 1-based lines in `rawText` for `[^label]` refs outside fences, YAML frontmatter, definitions, and inline code. */
export function scanLivePreviewFootnoteRefs(
  rawText: string,
  meta: FootnoteMeta
): Map<number, LpInlineRef[]> {
  const refsByLine = new Map<number, LpInlineRef[]>();
  if (meta.notes.size === 0 || !rawText.includes("[^")) return refsByLine;

  const { body, lineOffset } = extractFrontmatter(rawText);
  const lines = normalizeLineEndings(body).split("\n");

  let fence: FenceState | null = null;
  let inDefinition = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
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

    if (FN_DEF_RE.test(line)) {
      inDefinition = true;
      continue;
    }
    if (inDefinition) {
      if (/^\s*$/.test(line) || /^(?: {2,}|\t)/.test(line)) {
        continue;
      }
      inDefinition = false;
    }

    if (!line.includes("[^")) continue;

    const segments = line.split(/(`+[^`]*`+)/);
    let colOffset = 0;
    const found: LpInlineRef[] = [];
    for (let s = 0; s < segments.length; s++) {
      const segment = segments[s];
      if (s % 2 === 0) {
        INLINE_REF_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = INLINE_REF_RE.exec(segment)) !== null) {
          const label = match[1];
          if (!meta.notes.has(label)) continue;
          found.push({
            col: colOffset + match.index,
            endCol: colOffset + match.index + match[0].length,
            label,
          });
        }
      }
      colOffset += segment.length;
    }
    if (found.length > 0) {
      refsByLine.set(lineOffset + i + 1, found);
    }
  }
  return refsByLine;
}
