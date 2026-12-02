/**
 * In-reader search across split chapters (`BKR-05`): pure multi-chapter
 * source matching (no DOM) plus safe DOM Range locating and highlight wrapping.
 */
import { anchorSourceText, buildDomTextIndex } from "./anchors";

export interface SearchHit {
  query: string;
  chapter: number;
  /** 0-based non-overlapping match ordinal within `chapter` rendered text. */
  ordinal: number;
  /** Approximate fraction inside `chapter` for fallback positioning. */
  fraction: number;
  /** Global percentage 0..100 across the whole note. */
  pct: number;
  before: string;
  match: string;
  after: string;
}

const MAX_HITS = 200;
const SKIP_HIGHLIGHT_SELECTOR = ".wf-reader-fn, button, .copy-code-button, script, style, svg";

/**
 * Strips inline reader footnote markup and Markdown syntax from chapter source
 * so match ordinals align closely with rendered text nodes.
 */
export function normalizeChapterSearchText(chapterMarkdown: string): string {
  return anchorSourceText(chapterMarkdown);
}

/** Searches across all split chapters for `query` (minimum 1 non-whitespace character). */
export function searchChapters(
  chapters: readonly string[],
  charsBefore: readonly number[],
  chapterChars: readonly number[],
  totalChars: number,
  rawQuery: string
): SearchHit[] {
  const query = rawQuery.trim();
  const needle = query.toLowerCase();
  if (!needle || chapters.length === 0) return [];

  const hits: SearchHit[] = [];
  for (let ch = 0; ch < chapters.length && hits.length < MAX_HITS; ch++) {
    const plain = normalizeChapterSearchText(chapters[ch] ?? "");
    const hay = plain.toLowerCase();
    let index = hay.indexOf(needle);
    let ordinal = 0;

    while (index >= 0 && hits.length < MAX_HITS) {
      const from = Math.max(0, index - 28);
      const to = Math.min(plain.length, index + needle.length + 48);
      const frac = plain.length > 0 ? index / plain.length : 0;
      const globalFrac =
        totalChars > 0
          ? ((charsBefore[ch] ?? 0) + frac * (chapterChars[ch] ?? 0)) / totalChars
          : frac;

      hits.push({
        query,
        chapter: ch,
        ordinal,
        fraction: frac,
        pct: Math.round(globalFrac * 100),
        before: (from > 0 ? "…" : "") + plain.slice(from, index),
        match: plain.slice(index, index + needle.length),
        after: plain.slice(index + needle.length, to) + (to < plain.length ? "…" : ""),
      });

      ordinal += 1;
      index = hay.indexOf(needle, index + needle.length);
    }
  }
  return hits;
}

/** Locates the `ordinal`-th occurrence of `query` inside rendered `contentEl`. */
export function findRangeInContent(
  contentEl: HTMLElement,
  query: string,
  ordinal: number
): Range | null {
  const needle = query.replace(/\s+/g, " ").trim().toLowerCase();
  if (!needle) return null;

  const index = buildDomTextIndex(contentEl);
  if (!index || !index.text) return null;

  const hay = index.text.toLowerCase();
  let pos = hay.indexOf(needle);
  for (let i = 0; i < ordinal && pos >= 0; i++) {
    pos = hay.indexOf(needle, pos + needle.length);
  }
  if (pos < 0) return null;

  return index.rangeForSpan(pos, pos + needle.length);
}

/** Wraps single-node or split inline-tag `Range` slices with `<mark class="wf-reader-hit">` safely. */
export function highlightSearchRange(contentEl: HTMLElement, range: Range): void {
  clearSearchHighlights(contentEl);
  const doc = contentEl.ownerDocument;
  const targets: { node: Text; from: number; to: number }[] = [];

  const pushNode = (textNode: Text) => {
    const parent = textNode.parentElement;
    if (!parent || parent.closest(SKIP_HIGHLIGHT_SELECTOR)) return;
    const len = textNode.nodeValue?.length ?? 0;
    const from = textNode === range.startContainer ? range.startOffset : 0;
    const to = textNode === range.endContainer ? range.endOffset : len;
    if (to > from) targets.push({ node: textNode, from, to });
  };

  if (range.commonAncestorContainer.nodeType === Node.TEXT_NODE) {
    pushNode(range.commonAncestorContainer as Text);
  } else {
    const walker = doc.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (range.intersectsNode(node)) {
        pushNode(node as Text);
      }
    }
  }

  for (const { node, from, to } of targets) {
    try {
      const subRange = doc.createRange();
      subRange.setStart(node, from);
      subRange.setEnd(node, to);
      const mark = contentEl.createEl("mark", { cls: "wf-reader-hit" });
      mark.remove();
      subRange.surroundContents(mark);
    } catch {
      // Skip malformed text slice gracefully while preserving valid sibling slices.
    }
  }
}

/** Removes any active `.wf-reader-hit` highlights and normalizes split text nodes. */
export function clearSearchHighlights(contentEl: HTMLElement): void {
  contentEl.querySelectorAll("mark.wf-reader-hit").forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  });
}
