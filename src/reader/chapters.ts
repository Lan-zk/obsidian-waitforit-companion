/**
 * Pure chapter-splitting logic for the book reader: no DOM, no Obsidian API.
 * Long notes are split into render blocks so column layout stays linear-time:
 * headings mark section boundaries, consecutive sections pack into blocks under
 * a size target, and heading-less notes chunk by paragraph outside code fences.
 * Mirrors the strategy documented in the theme repo's
 * docs/05-pagination-engine-reference.md (borrowed from obsidian-md-reader, MIT).
 */
import {
  extractFrontmatter,
  matchFenceLine,
  normalizeLineEndings,
  stripFrontmatter,
  type FenceState,
} from "./markdown-utils";

export { extractFrontmatter, stripFrontmatter };

export interface HeadingRef {
  /** 0-based line index of the heading inside the note body. */
  line: number;
  level: number;
  text: string;
}

export interface TocEntry {
  text: string;
  level: number;
  /** Index of the render block this heading lives in. */
  chapter: number;
  /** 0-based index of this heading within its render block. */
  headingInChapter: number;
  /** 0-based line index inside the note body (excluding frontmatter). */
  line: number;
  /** Optional section length in source lines for rail tick weighting. */
  span?: number;
  /** Source file path when multiple notes pack into one chapter. */
  filePath?: string;
  /** 0-based index of this heading within its source section. */
  headingInSection?: number;
}

export interface ChapterSplit {
  /** Render blocks, in reading order. */
  chapters: string[];
  toc: TocEntry[];
  /** Character count per block. */
  chars: number[];
  /** Cumulative character count before each block. */
  charsBefore: number[];
  /** Sum of character counts across all blocks. */
  totalChars: number;
}

export interface ChapterTargets {
  /** Notes at or under this size render as one block. */
  split: number;
  /** Packing target for a render block. */
  pack: number;
  /** Chunk target for a single oversized section. */
  chunk: number;
}

export const CHAPTER_TARGETS: ChapterTargets = {
  split: 120_000,
  pack: 60_000,
  chunk: 45_000,
};

/**
 * Computes adaptive block packing targets from observed `scrollWidth` layout
 * throughput (ms per character) so slower devices get smaller single-frame blocks.
 */
export function adaptiveChapterTargets(layoutMsPerChar: number, isMobile: boolean): ChapterTargets {
  let pack = isMobile ? 30_000 : CHAPTER_TARGETS.pack;
  if (layoutMsPerChar > 0 && Number.isFinite(layoutMsPerChar)) {
    const budgetMs = isMobile ? 12 : 16;
    const lo = isMobile ? 12_000 : 20_000;
    const hi = isMobile ? 30_000 : CHAPTER_TARGETS.pack;
    const rounded = Math.round(budgetMs / layoutMsPerChar / 5_000) * 5_000;
    pack = Math.max(lo, Math.min(hi, rounded));
  }
  return {
    split: pack * 2,
    pack,
    chunk: Math.round(pack * 0.75),
  };
}

/** Strip inline reader footnote HTML markers and Markdown formatting when populating TOC labels. */
export function cleanHeadingLabel(raw: string): string {
  return raw
    .replace(/<sup\b[^>]*>.*?<\/sup>/gi, "")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]#]+)#([^\]]+)\]\]/g, "$1 > $2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/==([\s\S]*?)==/g, "$1")
    .replace(/~~([\s\S]*?)~~/g, "$1")
    .replace(/(\*\*|__)([\s\S]*?)\1/g, "$2")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/(^|[\s(\[（【「『])_([^_\n]+)_($|[\s.,;:!?。，；：！？)\]）】」』])/g, "$1$2$3")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Finds headings outside fenced code blocks. Handles ATX (`# …`, up to three
 * leading spaces, optional closing `#`s) and setext (text underlined with
 * `===`/`---`) forms; a blank line before `---` disqualifies it as a thematic break.
 */
export function scanHeadings(lines: readonly string[]): HeadingRef[] {
  const out: HeadingRef[] = [];
  let fence: FenceState | null = null;
  let paragraphStart: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "");
    const fenceStep = matchFenceLine(line, fence);
    if (fenceStep === "close") {
      fence = null;
      paragraphStart = null;
      continue;
    }
    if (fenceStep) {
      fence = fenceStep;
      paragraphStart = null;
      continue;
    }
    if (fence) continue;

    const atx = line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/);
    if (atx && (line.length === atx[1].length + (line.match(/^ */)?.[0].length ?? 0) || /^ {0,3}#{1,6}[ \t]/.test(line))) {
      out.push({ line: i, level: atx[1].length, text: cleanHeadingLabel(atx[2] ?? "") });
      paragraphStart = null;
      continue;
    }

    const setext = line.match(/^ {0,3}(=+|-+)[ \t]*$/);
    if (setext && paragraphStart !== null) {
      const text = lines
        .slice(paragraphStart, i)
        .map((item) => item.replace(/\r$/, ""))
        .join(" ");
      out.push({
        line: paragraphStart,
        level: setext[1][0] === "=" ? 1 : 2,
        text: cleanHeadingLabel(text),
      });
      paragraphStart = null;
      continue;
    }

    if (/^\s*$/.test(line) || /^ {0,3}([>*+-]|\d{1,9}[.)])(\s|$)/.test(line) || /^(\t| {4,})/.test(line)) {
      paragraphStart = null;
    } else if (paragraphStart === null) {
      paragraphStart = i;
    }
  }
  return out;
}

/**
 * Splits Markdown into paragraph-level blocks without cutting inside fenced
 * code blocks that contain internal blank lines.
 */
function splitParagraphBlocks(text: string): string[] {
  const lines = normalizeLineEndings(text).split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: FenceState | null = null;

  const flushBlock = () => {
    if (current.length === 0) return;
    const joined = current.join("\n").trim();
    if (joined) blocks.push(joined);
    current = [];
  };

  for (const line of lines) {
    const fenceStep = matchFenceLine(line, fence);
    if (fenceStep === "close") {
      current.push(line);
      fence = null;
      continue;
    }
    if (fenceStep) {
      fence = fenceStep;
      current.push(line);
      continue;
    }
    if (!fence && /^\s*$/.test(line)) {
      flushBlock();
      continue;
    }
    current.push(line);
  }
  flushBlock();
  return blocks;
}

/** Splits text into ~target-sized pieces at fence-safe paragraph boundaries. */
export function chunkBySize(text: string, target: number): string[] {
  const normalized = normalizeLineEndings(text);
  const paragraphs = splitParagraphBlocks(normalized);
  const chunks: string[] = [];
  let buffer = "";
  for (const paragraph of paragraphs) {
    if (buffer && buffer.length + paragraph.length + 2 > target) {
      chunks.push(buffer.trim());
      buffer = "";
    }
    buffer += (buffer ? "\n\n" : "") + paragraph;
  }
  if (buffer.trim()) chunks.push(buffer.trim());
  return chunks.length > 0 ? chunks : [normalized];
}

export function buildSplitResult(chapters: string[], toc: TocEntry[]): ChapterSplit {
  const chars = chapters.map((chapter) => chapter.length);
  const charsBefore: number[] = [];
  let totalChars = 0;
  for (const len of chars) {
    charsBefore.push(totalChars);
    totalChars += len;
  }
  return { chapters, toc, chars, charsBefore, totalChars };
}

/**
 * Splits a note body into render blocks. Sections start at every heading;
 * consecutive sections pack into blocks up to `pack`, and a single section
 * larger than `pack` chunks by paragraph so no block blows the budget.
 */
export function splitChapters(body: string, targets: ChapterTargets = CHAPTER_TARGETS): ChapterSplit {
  const normalized = normalizeLineEndings(body);
  const lines = normalized.split("\n");

  if (normalized.length <= targets.split) {
    const toc = scanHeadings(lines).map((heading, index) => ({
      text: heading.text,
      level: heading.level,
      chapter: 0,
      headingInChapter: index,
      line: heading.line,
    }));
    return buildSplitResult([normalized], toc);
  }

  const headings = scanHeadings(lines);
  if (headings.length === 0) {
    const chunks = chunkBySize(normalized, targets.chunk);
    return buildSplitResult(chunks, []);
  }

  const headingByLine = new Map<number, number>();
  headings.forEach((heading, index) => {
    if (!headingByLine.has(heading.line)) headingByLine.set(heading.line, index);
  });

  const starts = Array.from(new Set([0, ...headings.map((heading) => heading.line)])).sort((a, b) => a - b);
  const sections = starts.map((start, index) => {
    const end = index + 1 < starts.length ? starts[index + 1] : lines.length;
    return {
      text: lines.slice(start, end).join("\n"),
      heading: headingByLine.get(start) ?? -1,
    };
  });

  const chapters: string[] = [];
  const toc: TocEntry[] = [];
  let buffer = "";
  let currentChapter = 0;
  let headingsInCurrent = 0;

  const flush = () => {
    const trimmed = buffer.replace(/^\n+/, "").replace(/\n+$/, "");
    buffer = "";
    if (trimmed === "") {
      headingsInCurrent = 0;
      return;
    }
    chapters.push(trimmed);
    currentChapter = chapters.length;
    headingsInCurrent = 0;
  };

  for (const section of sections) {
    if (section.text.trim() === "" && section.heading < 0) continue;

    if (section.text.length > targets.pack) {
      if (buffer !== "") flush();
      const pieces = chunkBySize(section.text, targets.chunk);
      pieces.forEach((piece, pieceIndex) => {
        buffer = piece;
        if (pieceIndex === 0 && section.heading >= 0) {
          const heading = headings[section.heading];
          toc.push({
            text: heading.text,
            level: heading.level,
            chapter: currentChapter,
            headingInChapter: 0,
            line: heading.line,
          });
        }
        flush();
      });
      continue;
    }

    const nextLen = buffer === "" ? section.text.length : buffer.length + 1 + section.text.length;
    if (buffer !== "" && nextLen > targets.pack) {
      flush();
    }

    if (section.heading >= 0) {
      const heading = headings[section.heading];
      toc.push({
        text: heading.text,
        level: heading.level,
        chapter: currentChapter,
        headingInChapter: headingsInCurrent,
        line: heading.line,
      });
      headingsInCurrent++;
    }
    buffer += (buffer ? "\n" : "") + section.text;
  }
  if (buffer !== "") flush();

  if (chapters.length === 0) {
    return buildSplitResult([normalized], []);
  }

  return buildSplitResult(chapters, toc);
}

/** Resolves which chapter and relative within-chapter fraction correspond to global ratio `g`. */
export function chapterAtGlobalRatio(
  charsBefore: readonly number[],
  chars: readonly number[],
  totalChars: number,
  g: number
): { chapter: number; within: number } {
  if (chars.length <= 1 || totalChars <= 0) {
    return { chapter: 0, within: Math.max(0, Math.min(1, g)) };
  }
  const target = Math.max(0, Math.min(1, g)) * totalChars;
  for (let i = 0; i < chars.length; i++) {
    const start = charsBefore[i] ?? 0;
    const len = chars[i] ?? 0;
    if (target <= start + len || i === chars.length - 1) {
      const within = len > 0 ? Math.max(0, Math.min(1, (target - start) / len)) : 0;
      return { chapter: i, within };
    }
  }
  return { chapter: 0, within: 0 };
}

/** Checks whether the chapter already starts with an H1 matching `basename`. */
export function hasMatchingLeadingH1(chapter: string, basename: string): boolean {
  const lines = normalizeLineEndings(chapter).split("\n");
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "") continue;
    const atx = lines[i].match(/^ {0,3}#(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/);
    if (atx) {
      return cleanHeadingLabel(atx[1] ?? "").toLowerCase() === basename.trim().toLowerCase();
    }
    if (i + 1 < lines.length && /^ {0,3}=+[ \t]*$/.test(lines[i + 1])) {
      return cleanHeadingLabel(trimmed).toLowerCase() === basename.trim().toLowerCase();
    }
    return false;
  }
  return false;
}
