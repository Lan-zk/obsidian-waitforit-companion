/**
 * Shared Waitforit editorial Table of Contents normalization, rail downsampling,
 * proximity wave math, bounded section-excerpt extraction, and list builder.
 * Pure TypeScript (no Obsidian runtime import) so unit tests run directly in Node.
 */
import { t } from "../i18n";
import { cleanHeadingLabel } from "./chapters";
import { matchFenceLine, type FenceState } from "./markdown-utils";

export const MAX_RAIL_TICKS = 64;
export const WAVE_RADIUS_PX = 54;

export interface TocDisplayEntry {
  text: string;
  level: number;
  /** Optional section length in source lines, used for rail tick weighting. */
  span?: number;
}

/** Maps section line spans to tick length factors in `[0.55, 1]` (sqrt-compressed vs longest section). */
export function computeSectionLengthFactors(spans: ReadonlyArray<number | undefined>): number[] {
  let max = 0;
  for (const s of spans) if (typeof s === "number" && s > max) max = s;
  if (max <= 0) return spans.map(() => 1);
  return spans.map((s) => {
    if (typeof s !== "number" || s <= 0) return 0.55;
    return Math.round((0.55 + 0.45 * Math.sqrt(s / max)) * 1000) / 1000;
  });
}

export interface NormalizedTocRow<T extends TocDisplayEntry> {
  entry: T;
  index: number;
  depth: number;
  label: string;
}

export interface RailTickItem<T extends TocDisplayEntry> {
  row: NormalizedTocRow<T>;
  tickIndex: number;
  startIndex: number;
  endIndex: number;
}

export interface SectionExcerptResult {
  text: string;
  isMuted: boolean;
}

export interface ExtractExcerptOptions {
  headingLevel?: number;
  maxScanLines?: number;
  maxChars?: number;
  emptyText?: string;
}

/** Computes normalized relative indentation depths (`0..4`) across a heading list. */
export function normalizeTocRows<T extends TocDisplayEntry>(
  entries: readonly T[],
  untitledLabel = t("reader.tocUntitled")
): NormalizedTocRow<T>[] {
  if (entries.length === 0) return [];
  let minLevel = 6;
  for (const entry of entries) {
    if (entry.level < minLevel) minLevel = entry.level;
  }
  return entries.map((entry, index) => ({
    entry,
    index,
    depth: Math.max(0, Math.min(4, entry.level - minLevel)),
    label: entry.text.trim() || untitledLabel,
  }));
}

/**
 * Maps headings to rail ticks, preserving 1-to-1 fidelity for normal notes and
 * downsampling ultra-long notes (> `maxTicks`) into evenly spaced buckets that
 * favor shallower-level headings so the rail stays single-screen without scrolling.
 */
export function buildRailTicks<T extends TocDisplayEntry>(
  rows: readonly NormalizedTocRow<T>[],
  maxTicks = MAX_RAIL_TICKS
): RailTickItem<T>[] {
  if (rows.length === 0) return [];
  const cap = Math.max(1, maxTicks);
  if (rows.length <= cap) {
    return rows.map((row, tickIndex) => ({
      row,
      tickIndex,
      startIndex: row.index,
      endIndex: row.index,
    }));
  }

  const ticks: RailTickItem<T>[] = [];
  for (let b = 0; b < cap; b++) {
    const start = Math.floor((b * rows.length) / cap);
    const end = Math.max(start, Math.floor(((b + 1) * rows.length) / cap) - 1);
    let chosen = rows[start];
    let bucketSpan = 0;
    let hasSpan = false;
    for (let i = start; i <= end; i++) {
      if (i > start && rows[i].depth < chosen.depth) {
        chosen = rows[i];
      }
      if (typeof rows[i].entry.span === "number") {
        bucketSpan += rows[i].entry.span!;
        hasSpan = true;
      }
    }
    const row = hasSpan
      ? { ...chosen, entry: { ...chosen.entry, span: bucketSpan } }
      : chosen;
    ticks.push({
      row,
      tickIndex: b,
      startIndex: start,
      endIndex: end,
    });
  }
  return ticks;
}

/** Resolves which rail tick bucket owns `activeHeadingIndex`. */
export function findActiveRailTickIndex<T extends TocDisplayEntry>(
  ticks: readonly RailTickItem<T>[],
  activeHeadingIndex: number
): number {
  if (ticks.length === 0 || activeHeadingIndex < 0) return -1;
  for (let i = 0; i < ticks.length; i++) {
    if (activeHeadingIndex >= ticks[i].startIndex && activeHeadingIndex <= ticks[i].endIndex) {
      return i;
    }
  }
  return Math.max(0, Math.min(ticks.length - 1, activeHeadingIndex));
}

/** Computes Dock-style raised-cosine proximity weights (`0..1`) for each tick center Y. */
export function computeWaveWeights(
  centersY: readonly number[],
  pointerY: number,
  radiusPx = WAVE_RADIUS_PX
): number[] {
  if (centersY.length === 0) return [];
  const radius = Math.max(1, radiusPx);
  const out = new Array<number>(centersY.length);
  for (let i = 0; i < centersY.length; i++) {
    const dist = Math.abs(centersY[i] - pointerY);
    if (dist >= radius) {
      out[i] = 0;
    } else {
      out[i] = 0.5 * (1 + Math.cos(Math.PI * (dist / radius)));
    }
  }
  return out;
}

/** Finds the tick index closest to `pointerY`. */
export function findNearestTickIndex(centersY: readonly number[], pointerY: number): number {
  if (centersY.length === 0) return -1;
  let best = 0;
  let bestDist = Math.abs(centersY[0] - pointerY);
  for (let i = 1; i < centersY.length; i++) {
    const dist = Math.abs(centersY[i] - pointerY);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

function stripExcerptLine(rawLine: string): string {
  let line = rawLine.replace(/\r$/, "").trim();
  if (!line) return "";
  if (/^<!--[\s\S]*-->$/.test(line)) return "";
  if (/^ {0,3}(?:[-*_][ \t]*){3,}$/.test(line)) return "";
  if (/^\^[\w-]+$/.test(line)) return "";
  if (/^ {0,3}\[\^[^\]]+\]:/.test(line)) return "";
  if (/^!?\[\[[^\]]+\]\]$/.test(line) || /^!\[[^\]]*\]\([^)]*\)$/.test(line)) return "";

  // Strip blockquote/callout prefixes and list markers before cleaning inline Markdown.
  line = line.replace(/^(?:>\s*)+/, "");
  if (/^\[![\w-]+\][+-]?\s*/.test(line)) {
    line = line.replace(/^\[![\w-]+\][+-]?\s*/, "");
  }
  line = line
    .replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/^\d{1,9}[.)]\s+/, "")
    .replace(/\[\^[^\]]+\]/g, "")
    .replace(/<[^>]+>/g, "");

  return cleanHeadingLabel(line);
}

/**
 * Lazily extracts a short plain-text excerpt from a bounded line window right
 * after `headingLine`, avoiding whole-document scans on ultra-long notes.
 */
export function extractSectionExcerpt(
  readLine: (lineIndex: number) => string | undefined,
  lineCount: number,
  headingLine: number,
  options: ExtractExcerptOptions = {}
): SectionExcerptResult {
  const maxScanLines = options.maxScanLines ?? 18;
  const maxChars = options.maxChars ?? 150;
  const headingLevel = options.headingLevel ?? 6;
  const emptyText = options.emptyText ?? t("reader.tocEmptySection");

  const start = Math.max(0, headingLine + 1);
  const end = Math.min(lineCount, start + maxScanLines);
  const parts: string[] = [];
  let charCount = 0;
  let fence: FenceState | null = null;
  let subheadingNote: string | null = null;

  for (let i = start; i < end; i++) {
    const raw = readLine(i);
    if (raw === undefined) break;

    const fenceStep = matchFenceLine(raw, fence);
    if (fenceStep === "close") {
      fence = null;
      continue;
    }
    if (fenceStep) {
      fence = fenceStep;
      continue;
    }
    if (fence) continue;

    const trimmed = raw.replace(/\r$/, "").trim();
    if (!trimmed) {
      if (parts.length > 0) break;
      continue;
    }

    const headingMatch = trimmed.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/);
    if (headingMatch) {
      const nextLevel = headingMatch[1].length;
      if (parts.length > 0 || nextLevel <= headingLevel) break;
      if (!subheadingNote) {
        const subTitle = cleanHeadingLabel(headingMatch[2] ?? "");
        if (subTitle) subheadingNote = `↳ ${subTitle}`;
      }
      continue;
    }

    const cleaned = stripExcerptLine(trimmed);
    if (!cleaned) continue;

    parts.push(cleaned);
    charCount += cleaned.length + 1;
    if (charCount >= maxChars) break;
  }

  if (parts.length > 0) {
    const prose = parts.join(" ").replace(/\s+/g, " ").trim();
    const combined = subheadingNote ? `${subheadingNote} — ${prose}` : prose;
    const clipped =
      combined.length > maxChars ? `${combined.slice(0, maxChars - 1).trimEnd()}…` : combined;
    return { text: clipped, isMuted: false };
  }

  if (subheadingNote) {
    return { text: subheadingNote, isMuted: true };
  }
  return { text: emptyText, isMuted: true };
}

export interface RenderTocListOptions {
  selectedIndex?: number;
  emptyText?: string;
}

/**
 * Renders Waitforit editorial TOC rows inside `listEl` and returns the created buttons.
 */
export function renderTocList<T extends TocDisplayEntry>(
  listEl: HTMLElement,
  entries: readonly T[],
  activeIndex: number,
  onSelect: (entry: T, index: number, event: MouseEvent) => void,
  options: RenderTocListOptions = {}
): HTMLButtonElement[] {
  listEl.empty();
  const rows = normalizeTocRows(entries);
  if (rows.length === 0) {
    listEl.createDiv({
      cls: "wf-reader-toc-empty",
      text: options.emptyText ?? t("reader.tocEmpty"),
    });
    return [];
  }

  const hasActive = activeIndex >= 0 && activeIndex < rows.length;
  const selectedIndex =
    typeof options.selectedIndex === "number"
      ? Math.max(0, Math.min(options.selectedIndex, rows.length - 1))
      : hasActive
        ? activeIndex
        : 0;

  const buttons: HTMLButtonElement[] = [];
  for (const row of rows) {
    const item = listEl.createEl("button", {
      cls: "wf-reader-toc-item wf-toc-card-item",
      text: row.label,
      attr: {
        type: "button",
        role: "option",
        "aria-selected": row.index === selectedIndex ? "true" : "false",
      },
    });
    item.setCssProps({ "--wf-toc-depth": String(row.depth) });
    if (hasActive && row.index === activeIndex) item.classList.add("is-active");
    if (row.index === selectedIndex) item.classList.add("is-selected");
    item.addEventListener("click", (evt) => {
      evt.stopPropagation();
      onSelect(row.entry, row.index, evt);
    });
    buttons.push(item);
  }
  return buttons;
}

/** Updates `.is-active` across existing TOC buttons without rebuilding DOM nodes. */
export function updateTocActiveState(
  buttons: readonly HTMLButtonElement[],
  activeIndex: number
): void {
  for (let i = 0; i < buttons.length; i++) {
    buttons[i].classList.toggle("is-active", i === activeIndex);
  }
}

/**
 * Finds the index of the active heading given a 0-based visible top `line`.
 * Returns `-1` when `headings` is empty, or `0` when scrolled above the first heading.
 */
export function findActiveHeadingIndex(
  headings: readonly { line: number }[],
  topLine: number
): number {
  if (headings.length === 0) return -1;
  let active = 0;
  for (let i = 0; i < headings.length; i++) {
    if (headings[i].line <= topLine) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}
