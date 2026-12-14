import {
  parseBookId,
  toBookId,
  type BookFormat,
  type BookIdKind,
  type BookRecord,
  type BookStats,
  type ShelfCategory,
} from "../storage";
import { normalizeVaultRelPath } from "./digest-core";

export interface ShelfEntry {
  bookId: string;
  kind: BookIdKind;
  format: BookFormat;
  path: string;
  title: string;
  progressPct: number;
  lastReadAt: number;
  hasHistory: boolean;
  fromReadingFolder: boolean;
  hasRecord: boolean;
  bookmarkCount: number;
  annotationCount: number;
  shelfId: string;
  onDesk: boolean;
  author: string;
  blurb: string;
  coverPath: string;
  spineColor: string;
  addedAt: number;
  canOpenInReader: boolean;
  spineHeight: number;
  spineWidth: number;
  isEmpty?: boolean;
}

export interface ShelfTierGroup {
  id: string;
  name: string;
  isUnclassified: boolean;
  items: ShelfEntry[];
}

const SPINE_PALETTE = [
  "#546358",
  "#52606e",
  "#87735b",
  "#7d564f",
  "#665c6c",
] as const;

export function detectBookFormat(relPath: string, kind: BookIdKind): BookFormat {
  if (kind === "folder") return "folder";
  if (kind === "moc") return "moc";
  const lower = relPath.toLowerCase();
  if (kind === "canvas" || lower.endsWith(".canvas")) { return "canvas"; }
  if (lower.endsWith(".md")) return "md";
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".epub")) return "epub";
  if (lower.endsWith(".txt")) return "txt";
  return "other";
}

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function defaultSpineColorForId(bookId: string): string {
  const idx = hashString(bookId) % SPINE_PALETTE.length;
  return SPINE_PALETTE[idx];
}

export function estimateBookSpineDimensions(
  bookId: string,
  stats?: BookStats
): { heightPx: number; widthPx: number } {
  const h = hashString(bookId);
  const heightPx = 184 + (h % 25);
  let widthPx = 36 + ((h >>> 4) % 13);
  if (typeof stats?.totalPages === "number" && stats.totalPages > 0) {
    widthPx = Math.max(34, Math.min(54, Math.round(34 + Math.min(20, stats.totalPages / 12))));
  } else if (typeof stats?.wordCount === "number" && stats.wordCount > 0) {
    widthPx = Math.max(34, Math.min(54, Math.round(34 + Math.min(20, stats.wordCount / 4000))));
  }
  return { heightPx, widthPx };
}

export function computeRecordProgressPct(record: BookRecord): number {
  const ratio =
    typeof record.stats?.lastProgressRatio === "number"
      ? record.stats.lastProgressRatio
      : record.position?.ratio ?? 0;
  const clamped = Math.max(0, Math.min(1, ratio));
  return Math.round(clamped * 100);
}

export function basenameWithoutExt(relPath: string): string {
  const slash = relPath.lastIndexOf("/");
  const base = slash >= 0 ? relPath.slice(slash + 1) : relPath;
  return base.replace(/\.(md|pdf|epub|txt|canvas)$/i, "") || relPath;
}

export function isPathInsideFolder(relPath: string, folderPath: string): boolean {
  const cleanFolder = normalizeVaultRelPath(folderPath.trim());
  if (!cleanFolder) return true;
  return relPath === cleanFolder || relPath.startsWith(`${cleanFolder}/`);
}

export function buildShelfEntries(params: {
  records: readonly BookRecord[];
  vaultFiles: ReadonlyArray<{ path: string; basename: string }>;
  readingFolder: string;
  pathExists: (path: string, kind: BookIdKind) => boolean;
  isBookEmpty?: (path: string, kind: BookIdKind) => boolean;
}): ShelfEntry[] {
  const cleanFolder = normalizeVaultRelPath(params.readingFolder.trim());
  const byId = new Map<string, ShelfEntry>();

  for (const rec of params.records) {
    const parsed = parseBookId(rec.bookId);
    if (!parsed || !params.pathExists(parsed.path, parsed.kind)) continue;
    const format = detectBookFormat(parsed.path, parsed.kind);
    const dims = estimateBookSpineDimensions(rec.bookId, rec.stats);
    const shelfMeta = rec.shelf;
    byId.set(rec.bookId, {
      bookId: rec.bookId,
      kind: parsed.kind,
      format,
      path: parsed.path,
      title: shelfMeta?.customTitle?.trim() || rec.title?.trim() || basenameWithoutExt(parsed.path),
      progressPct: computeRecordProgressPct(rec),
      lastReadAt: rec.lastReadAt || rec.position?.updatedAt || 0,
      hasHistory: Boolean(rec.position) || rec.lastReadAt > 0,
      fromReadingFolder: Boolean(cleanFolder) && (parsed.kind === "canvas" || (parsed.kind === "file" && format === "md"))
        && isPathInsideFolder(parsed.path, cleanFolder),
      hasRecord: true,
      bookmarkCount: rec.bookmarks.length,
      annotationCount: rec.stats?.annotationCount ?? 0,
      shelfId: shelfMeta?.shelfId?.trim() || "",
      onDesk: Boolean(shelfMeta?.onDesk),
      author: shelfMeta?.customAuthor?.trim() || shelfMeta?.extractedAuthor?.trim() || "",
      blurb: shelfMeta?.customBlurb?.trim() || shelfMeta?.extractedBlurb?.trim() || "",
      coverPath: shelfMeta?.customCoverPath?.trim() || "",
      spineColor: shelfMeta?.spineColor?.trim() || defaultSpineColorForId(rec.bookId),
      addedAt: shelfMeta?.addedAt ?? 0,
      canOpenInReader: format === "canvas" || format === "md" || format === "folder" || format === "moc",
      spineHeight: dims.heightPx,
      spineWidth: dims.widthPx,
      ...(params.isBookEmpty?.(parsed.path, parsed.kind) ? { isEmpty: true } : {}),
    });
  }

  if (cleanFolder) {
    for (const file of params.vaultFiles) {
      if (!isPathInsideFolder(file.path, cleanFolder)) continue;
      const kind = file.path.toLowerCase().endsWith(".canvas") ? "canvas" : "file";
      const bookId = toBookId(file.path, kind);
      if (byId.has(bookId)) continue;
      const format = detectBookFormat(file.path, "file");
      const dims = estimateBookSpineDimensions(bookId);
      byId.set(bookId, {
        bookId,
        kind,
        format,
        path: file.path,
        title: file.basename,
        progressPct: 0,
        lastReadAt: 0,
        hasHistory: false,
        fromReadingFolder: format === "md" || format === "canvas",
        hasRecord: false,
        bookmarkCount: 0,
        annotationCount: 0,
        shelfId: "",
        onDesk: false,
        author: "",
        blurb: "",
        coverPath: "",
        spineColor: defaultSpineColorForId(bookId),
        addedAt: 0,
        canOpenInReader: format === "md" || format === "canvas",
        spineHeight: dims.heightPx,
        spineWidth: dims.widthPx,
      });
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (a.hasHistory !== b.hasHistory) return a.hasHistory ? -1 : 1;
    if (a.lastReadAt !== b.lastReadAt) return b.lastReadAt - a.lastReadAt;
    if (a.addedAt !== b.addedAt) return b.addedAt - a.addedAt;
    return a.title.localeCompare(b.title);
  });
}

export function pickReadingNowEntries(entries: readonly ShelfEntry[]): {
  hero: ShelfEntry | null;
  companions: ShelfEntry[];
  hasRecentDesk: boolean;
} {
  const readable = entries.filter((e) => !e.isEmpty);
  const deskBooks = readable.filter((e) => e.onDesk);
  return {
    hero: deskBooks[0] ?? readable[0] ?? null,
    companions: deskBooks.slice(1, 3),
    hasRecentDesk: deskBooks.length > 0,
  };
}

export function filterShelfEntries(
  entries: readonly ShelfEntry[],
  query: string,
  formatFilter: BookFormat | "all" = "all"
): ShelfEntry[] {
  const q = query.trim().toLowerCase();
  return entries.filter((item) => {
    if (formatFilter !== "all" && item.format !== formatFilter) return false;
    if (!q) return true;
    return (
      item.title.toLowerCase().includes(q) ||
      item.path.toLowerCase().includes(q) ||
      item.author.toLowerCase().includes(q)
    );
  });
}

export function groupEntriesByShelves(
  entries: readonly ShelfEntry[],
  shelves: readonly ShelfCategory[],
  unclassifiedLabel: string,
  allLabel: string
): ShelfTierGroup[] {
  if (shelves.length === 0) {
    return [{ id: "all", name: allLabel, isUnclassified: false, items: [...entries] }];
  }
  const shelfIds = new Set(shelves.map((s) => s.id));
  const groups: ShelfTierGroup[] = shelves.map((s) => ({
    id: s.id,
    name: s.name,
    isUnclassified: false,
    items: [],
  }));
  const byId = new Map(groups.map((g) => [g.id, g]));
  const unclassified: ShelfEntry[] = [];

  for (const entry of entries) {
    if (entry.shelfId && shelfIds.has(entry.shelfId)) {
      byId.get(entry.shelfId)?.items.push(entry);
    } else {
      unclassified.push(entry);
    }
  }

  if (unclassified.length > 0) {
    groups.push({
      id: "unclassified",
      name: unclassifiedLabel,
      isUnclassified: true,
      items: unclassified,
    });
  }

  return groups;
}

export interface ScrollEdgeState {
  start: boolean;
  end: boolean;
}

/**
 * Compute whether a scrollable container has overflowing content before/after the current viewport.
 */
export function computeScrollEdgeState(params: {
  scrollPos: number;
  clientSize: number;
  scrollSize: number;
  threshold?: number;
}): ScrollEdgeState {
  const threshold = params.threshold ?? 4;
  if (params.clientSize <= 0 || params.scrollSize <= params.clientSize + threshold) {
    return { start: false, end: false };
  }
  return {
    start: params.scrollPos > threshold,
    end: params.scrollPos + params.clientSize < params.scrollSize - threshold,
  };
}
