/**
 * Pure chapter-splitting logic for the book reader: no DOM, no Obsidian API.
 * Long notes are split into render blocks so column layout stays linear-time:
 * headings mark section boundaries, consecutive sections pack into blocks under
 * a size target, and heading-less notes chunk by paragraph.
 * Mirrors the strategy documented in the theme repo's
 * docs/05-pagination-engine-reference.md (borrowed from obsidian-md-reader, MIT).
 */

export interface HeadingRef {
  /** 0-based line index of the heading (the underlined line for setext). */
  line: number;
  level: number;
  text: string;
}

export interface TocEntry {
  text: string;
  level: number;
  /** Index of the render block this heading lives in. */
  chapter: number;
}

export interface ChapterSplit {
  /** Render blocks, in reading order. */
  chapters: string[];
  toc: TocEntry[];
  /** Character count per block. */
  chars: number[];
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
 * Finds headings outside fenced code blocks. Handles ATX (`# …`, up to three
 * leading spaces) and setext (text underlined with `===`/`---`) forms; a blank
 * line before a `---` underline disqualifies it as a thematic break instead.
 */
export function scanHeadings(lines: readonly string[]): HeadingRef[] {
  const out: HeadingRef[] = [];
  let inFence = false;
  let fenceChar = "";
  let paragraphStart: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^ {0,3}(```+|~~~+)/);
    if (fence) {
      const ch = fence[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      paragraphStart = null;
      continue;
    }
    if (inFence) continue;

    const atx = line.match(/^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*$/);
    if (atx) {
      out.push({ line: i, level: atx[1].length, text: atx[2].trim() });
      paragraphStart = null;
      continue;
    }

    const setext = line.match(/^ {0,3}(=+|-+)[ \t]*$/);
    if (setext && paragraphStart !== null) {
      out.push({
        line: paragraphStart,
        level: setext[1][0] === "=" ? 1 : 2,
        text: lines.slice(paragraphStart, i).join(" ").trim(),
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

/** Splits text into ~target-sized pieces at paragraph boundaries. */
export function chunkBySize(text: string, target: number): string[] {
  const paragraphs = text.split(/\n{2,}/);
  const chunks: string[] = [];
  let buffer = "";
  for (const paragraph of paragraphs) {
    if (buffer && buffer.length + paragraph.length > target) {
      chunks.push(buffer.trim());
      buffer = "";
    }
    buffer += (buffer ? "\n\n" : "") + paragraph;
  }
  if (buffer.trim()) chunks.push(buffer.trim());
  return chunks.length > 0 ? chunks : [text];
}

/** Strips a leading YAML frontmatter block from a note body. */
export function stripFrontmatter(body: string): string {
  return body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

/**
 * Splits a note body into render blocks. Sections start at every heading;
 * consecutive sections pack into blocks up to `pack`, and a single section
 * larger than `pack` chunks by paragraph so no block blows the budget.
 */
export function splitChapters(body: string, targets: ChapterTargets = CHAPTER_TARGETS): ChapterSplit {
  if (body.length <= targets.split) {
    const toc = scanHeadings(body.split("\n")).map((heading) => ({
      text: heading.text,
      level: heading.level,
      chapter: 0,
    }));
    return { chapters: [body], toc, chars: [body.length] };
  }

  const lines = body.split("\n");
  const headings = scanHeadings(lines);
  if (headings.length === 0) {
    const chunks = chunkBySize(body, targets.chunk);
    return { chapters: chunks, toc: [], chars: chunks.map((chunk) => chunk.length) };
  }

  const headingByLine = new Map<number, number>();
  headings.forEach((heading, index) => {
    if (!headingByLine.has(heading.line)) headingByLine.set(heading.line, index);
  });
  const starts = Array.from(new Set([0, ...headings.map((heading) => heading.line)])).sort((a, b) => a - b);
  const sections = starts.map((start, index) => {
    const end = index + 1 < starts.length ? starts[index + 1] : lines.length;
    const text = lines.slice(start, end).join("\n");
    // ponytail: an oversized section chunks whole, so its heading may land mid-chunk;
    // heading-anchored sub-splitting if that ever reads wrong.
    const pieces = text.length > targets.pack ? chunkBySize(text, targets.chunk) : [text];
    return { pieces, heading: headingByLine.has(start) ? headingByLine.get(start)! : -1 };
  });

  const chapters: string[] = [];
  const toc: TocEntry[] = [];
  const chars: number[] = [];
  let buffer = "";
  let bufferedHeading = -1;

  const flush = () => {
    if (buffer === "") return;
    const chapter = chapters.push(buffer.replace(/^\n+/, "").replace(/\n+$/, "")) - 1;
    chars.push(chapters[chapter].length);
    if (bufferedHeading >= 0) {
      const heading = headings[bufferedHeading];
      toc.push({ text: heading.text, level: heading.level, chapter });
    }
    buffer = "";
    bufferedHeading = -1;
  };

  for (const section of sections) {
    section.pieces.forEach((piece, pieceIndex) => {
      if (buffer && buffer.length + piece.length > targets.pack) flush();
      // Only the first piece carries the section's heading; later pieces of an
      // oversized section are continuations, not new headings.
      if (buffer === "" && pieceIndex === 0 && section.heading >= 0) bufferedHeading = section.heading;
      buffer += (buffer ? "\n\n" : "") + piece;
    });
    // A section boundary is always a packing boundary: never merge prose across a heading.
    flush();
  }
  if (buffer) flush();

  return { chapters, toc, chars };
}
