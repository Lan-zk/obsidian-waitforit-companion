import { t } from "../i18n";
import { type TextAnchor } from "./anchors";
import { type TocEntry } from "./chapters";
import type { BookmarkEntry } from "../storage";

export interface HeadingPageEntry {
  page: number;
  tocIndex: number;
}

export interface PendingHeadingTarget {
  index: number;
  text: string;
}

export interface PendingSearchTarget {
  query: string;
  ordinal: number;
  fraction: number;
  highlighted: boolean;
}

export interface HistoryEntry {
  sourceId?: string;
  filePath: string;
  chapterIndex: number;
  pageRatio: number;
  anchor: TextAnchor | null;
}

export function createBookmarkEntry(params: {
  label: string;
  chapterIndex: number;
  pageRatio: number;
  anchor?: TextAnchor | null;
  createdAt?: number;
}): BookmarkEntry {
  const createdAt = params.createdAt ?? Date.now();
  const ratioKey = Math.round(Math.max(0, Math.min(1, params.pageRatio)) * 1000);
  return {
    id: `bm-${createdAt}-${params.chapterIndex}-${ratioKey}`,
    label: params.label.trim() || t("reader.chapterFallback", { n: params.chapterIndex + 1 }),
    chapterIndex: Math.max(0, params.chapterIndex),
    pageRatio: Math.max(0, Math.min(1, params.pageRatio)),
    ...(params.anchor ? { anchor: params.anchor } : {}),
    createdAt,
  };
}

export function findNearbyBookmark(
  bookmarks: readonly BookmarkEntry[],
  chapterIndex: number,
  pageRatio: number,
  anchor?: TextAnchor | null
): BookmarkEntry | null {
  for (const bm of bookmarks) {
    if (bm.chapterIndex !== chapterIndex) continue;
    if (anchor?.quote && bm.anchor?.quote && bm.anchor.quote === anchor.quote) {
      return bm;
    }
    if (Math.abs(bm.pageRatio - pageRatio) < 0.04) {
      return bm;
    }
  }
  return null;
}

export type ChapterStepTarget =
  | { kind: "heading"; entry: TocEntry }
  | { kind: "chapter"; chapterIndex: number }
  | { kind: "page"; page: number };

export function computeChapterStepTarget(params: {
  direction: -1 | 1;
  chapterIndex: number;
  chapterCount: number;
  page: number;
  toc: readonly TocEntry[];
  currentTocIndex: number;
  currentHeadingPage?: number | null;
}): ChapterStepTarget | null {
  const { direction, chapterIndex, chapterCount, page, toc, currentTocIndex, currentHeadingPage } = params;
  if (direction > 0) {
    if (currentTocIndex + 1 < toc.length) {
      const nextEntry = toc[currentTocIndex + 1];
      if (nextEntry.chapter > chapterIndex + 1 && chapterIndex + 1 < chapterCount) {
        return { kind: "chapter", chapterIndex: chapterIndex + 1 };
      }
      return { kind: "heading", entry: nextEntry };
    }
    if (chapterIndex + 1 < chapterCount) {
      return { kind: "chapter", chapterIndex: chapterIndex + 1 };
    }
    return null;
  }

  if (currentTocIndex >= 0 && currentTocIndex < toc.length) {
    if (typeof currentHeadingPage === "number" && currentHeadingPage >= 0 && page > currentHeadingPage) {
      return { kind: "page", page: currentHeadingPage };
    }
    if (toc[currentTocIndex].chapter < chapterIndex) {
      if (page > 0) return { kind: "page", page: 0 };
      return { kind: "heading", entry: toc[currentTocIndex] };
    }
    if (toc[currentTocIndex].chapter === chapterIndex && page > 0 && currentHeadingPage == null) {
      return { kind: "page", page: 0 };
    }
    if (currentTocIndex > 0) {
      return { kind: "heading", entry: toc[currentTocIndex - 1] };
    }
    if (page > 0) {
      return { kind: "page", page: 0 };
    }
    if (chapterIndex > 0) {
      return { kind: "chapter", chapterIndex: chapterIndex - 1 };
    }
    return null;
  }

  if (page > 0) {
    return { kind: "page", page: 0 };
  }
  if (chapterIndex > 0) {
    return { kind: "chapter", chapterIndex: chapterIndex - 1 };
  }
  return null;
}

export function normalizeHeading(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

export function firstClientRect(range: Range): DOMRect {
  const rects = range.getClientRects();
  return rects.length > 0 ? rects[0] : range.getBoundingClientRect();
}
