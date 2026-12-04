import type { TextAnchor } from "./reader/anchors";
import type { WaitforitCompanionSettings } from "./settings";

export type BookIdKind = "file" | "moc" | "folder";
export type BookId = `${BookIdKind}:${string}`;

export interface SavedReadingPosition {
  chapterIndex: number;
  ratio: number;
  anchor?: TextAnchor;
  updatedAt: number;
}

export interface BookmarkEntry {
  id: string;
  label: string;
  chapterIndex: number;
  pageRatio: number;
  anchor?: TextAnchor;
  createdAt: number;
}

export interface BookStats {
  wordCount?: number;
  totalPages?: number;
  totalChars?: number;
  annotationCount?: number;
  msPerPage?: number;
  lastProgressRatio?: number;
}

export interface BookRecord {
  bookId: BookId;
  title?: string;
  position: SavedReadingPosition | null;
  bookmarks: BookmarkEntry[];
  lastReadAt: number;
  stats?: BookStats;
}

export interface PersistedPluginDataV2 {
  schemaVersion: 2;
  settings: WaitforitCompanionSettings;
  layoutRate?: number;
  books: Record<string, BookRecord>;
}

export const MAX_BOOK_RECORDS = 300;
const BOOK_ID_KINDS: readonly BookIdKind[] = ["file", "moc", "folder"];

export function parseBookId(rawId: string): { kind: BookIdKind; path: string } | null {
  for (const kind of BOOK_ID_KINDS) {
    const prefix = `${kind}:`;
    if (rawId.startsWith(prefix)) {
      const path = rawId.slice(prefix.length);
      return path.length > 0 ? { kind, path } : null;
    }
  }
  return null;
}

export function toBookId(target: string, kind: BookIdKind = "file"): BookId {
  const parsed = parseBookId(target);
  if (parsed) return `${parsed.kind}:${parsed.path}`;
  return `${kind}:${target}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizePosition(raw: unknown): SavedReadingPosition | null {
  if (!isPlainRecord(raw)) return null;
  const chapterIndex = typeof raw.chapterIndex === "number" && Number.isFinite(raw.chapterIndex)
    ? Math.max(0, Math.floor(raw.chapterIndex))
    : 0;
  const ratio = typeof raw.ratio === "number" && Number.isFinite(raw.ratio)
    ? Math.max(0, Math.min(1, raw.ratio))
    : 0;
  const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt)
    ? raw.updatedAt
    : 0;
  const anchor = isPlainRecord(raw.anchor) && typeof raw.anchor.snippet === "string"
    ? (raw.anchor as unknown as TextAnchor)
    : undefined;
  return {
    chapterIndex,
    ratio,
    ...(anchor ? { anchor } : {}),
    updatedAt,
  };
}

function sanitizeBookmarks(raw: unknown): BookmarkEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: BookmarkEntry[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const id = typeof item.id === "string" && item.id ? item.id : `bm-${out.length + 1}`;
    const label = typeof item.label === "string" ? item.label : "";
    const chapterIndex = typeof item.chapterIndex === "number" && Number.isFinite(item.chapterIndex)
      ? Math.max(0, Math.floor(item.chapterIndex))
      : 0;
    const pageRatio = typeof item.pageRatio === "number" && Number.isFinite(item.pageRatio)
      ? Math.max(0, Math.min(1, item.pageRatio))
      : 0;
    const createdAt = typeof item.createdAt === "number" && Number.isFinite(item.createdAt)
      ? item.createdAt
      : 0;
    const anchor = isPlainRecord(item.anchor) && typeof item.anchor.snippet === "string"
      ? (item.anchor as unknown as TextAnchor)
      : undefined;
    out.push({
      id,
      label,
      chapterIndex,
      pageRatio,
      ...(anchor ? { anchor } : {}),
      createdAt,
    });
  }
  return out;
}

function sanitizeStats(raw: unknown): BookStats | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const stats: BookStats = {};
  if (typeof raw.wordCount === "number" && Number.isFinite(raw.wordCount)) stats.wordCount = raw.wordCount;
  if (typeof raw.totalPages === "number" && Number.isFinite(raw.totalPages)) stats.totalPages = raw.totalPages;
  if (typeof raw.totalChars === "number" && Number.isFinite(raw.totalChars)) stats.totalChars = raw.totalChars;
  if (typeof raw.annotationCount === "number" && Number.isFinite(raw.annotationCount)) {
    stats.annotationCount = raw.annotationCount;
  }
  if (typeof raw.msPerPage === "number" && Number.isFinite(raw.msPerPage)) stats.msPerPage = raw.msPerPage;
  if (typeof raw.lastProgressRatio === "number" && Number.isFinite(raw.lastProgressRatio)) {
    stats.lastProgressRatio = Math.max(0, Math.min(1, raw.lastProgressRatio));
  }
  return Object.keys(stats).length > 0 ? stats : undefined;
}

export function normalizeSettings(
  rawSettings: Record<string, unknown> | null | undefined,
  defaults: WaitforitCompanionSettings
): WaitforitCompanionSettings {
  const merged: WaitforitCompanionSettings = { ...defaults, ...(rawSettings ?? {}) };
  const rawPageStyle = (merged as { bookPageStyle?: string }).bookPageStyle;
  if (rawPageStyle !== "curl" && rawPageStyle !== "cover") {
    merged.bookPageStyle = rawPageStyle === "slide" || rawPageStyle === "dissolve" ? "cover" : "curl";
  }
  return merged;
}

export function pruneBooksLru(
  books: Record<string, BookRecord>,
  maxEntries = MAX_BOOK_RECORDS
): Record<string, BookRecord> {
  const keys = Object.keys(books);
  if (keys.length <= maxEntries) return books;
  const keepKeys = new Set(
    keys
      .sort((a, b) => {
        const ra = books[a];
        const rb = books[b];
        const ta = ra?.lastReadAt ?? ra?.position?.updatedAt ?? 0;
        const tb = rb?.lastReadAt ?? rb?.position?.updatedAt ?? 0;
        return tb - ta;
      })
      .slice(0, maxEntries)
  );
  const next: Record<string, BookRecord> = {};
  for (const key of keys) {
    if (keepKeys.has(key)) next[key] = books[key];
  }
  return next;
}

/**
 * Losslessly normalizes raw plugin `data.json` into `PersistedPluginDataV2`.
 * Preserves legacy v1 top-level settings, `_layoutRate`, and `_readingPositions[filePath]`.
 */
export function migrateStorageData(
  raw: unknown,
  defaults: WaitforitCompanionSettings
): { data: PersistedPluginDataV2; migrated: boolean } {
  if (!isPlainRecord(raw)) {
    return {
      data: {
        schemaVersion: 2,
        settings: { ...defaults },
        books: {},
      },
      migrated: false,
    };
  }

  if (raw.schemaVersion === 2 && isPlainRecord(raw.settings)) {
    const settings = normalizeSettings(raw.settings, defaults);
    const books: Record<string, BookRecord> = {};
    if (isPlainRecord(raw.books)) {
      for (const [rawKey, rawVal] of Object.entries(raw.books)) {
        if (!isPlainRecord(rawVal) || !rawKey) continue;
        const bookId = toBookId(typeof rawVal.bookId === "string" && rawVal.bookId ? rawVal.bookId : rawKey);
        const position = sanitizePosition(rawVal.position);
        const bookmarks = sanitizeBookmarks(rawVal.bookmarks);
        const lastReadAt =
          typeof rawVal.lastReadAt === "number" && Number.isFinite(rawVal.lastReadAt)
            ? rawVal.lastReadAt
            : position?.updatedAt ?? 0;
        const stats = sanitizeStats(rawVal.stats);
        books[bookId] = {
          bookId,
          ...(typeof rawVal.title === "string" && rawVal.title ? { title: rawVal.title } : {}),
          position,
          bookmarks,
          lastReadAt,
          ...(stats ? { stats } : {}),
        };
      }
    }
    const layoutRate =
      typeof raw.layoutRate === "number" && Number.isFinite(raw.layoutRate) && raw.layoutRate > 0
        ? raw.layoutRate
        : undefined;
    return {
      data: {
        schemaVersion: 2,
        settings,
        ...(layoutRate ? { layoutRate } : {}),
        books: pruneBooksLru(books),
      },
      migrated: false,
    };
  }

  // Legacy v1 schema migration
  const { _layoutRate, _readingPositions, schemaVersion: _v, ...restSettings } = raw;
  const settings = normalizeSettings(restSettings, defaults);
  const layoutRate =
    typeof _layoutRate === "number" && Number.isFinite(_layoutRate) && _layoutRate > 0
      ? _layoutRate
      : undefined;

  const books: Record<string, BookRecord> = {};
  if (isPlainRecord(_readingPositions)) {
    for (const [filePath, rawPos] of Object.entries(_readingPositions)) {
      if (!filePath) continue;
      const position = sanitizePosition(rawPos);
      if (!position) continue;
      const bookId = toBookId(filePath, "file");
      books[bookId] = {
        bookId,
        position,
        bookmarks: [],
        lastReadAt: position.updatedAt,
      };
    }
  }

  return {
    data: {
      schemaVersion: 2,
      settings,
      ...(layoutRate ? { layoutRate } : {}),
      books: pruneBooksLru(books),
    },
    migrated: true,
  };
}

export function upsertBookRecordPosition(
  books: Record<string, BookRecord>,
  target: string,
  pos: SavedReadingPosition,
  opts: { title?: string; stats?: BookStats; kind?: BookIdKind; maxEntries?: number } = {}
): Record<string, BookRecord> {
  const bookId = toBookId(target, opts.kind ?? "file");
  const existing = books[bookId];
  const mergedStats = opts.stats
    ? { ...(existing?.stats ?? {}), ...opts.stats }
    : existing?.stats;
  const nextRecord: BookRecord = {
    bookId,
    ...(opts.title ? { title: opts.title } : existing?.title ? { title: existing.title } : {}),
    position: pos,
    bookmarks: existing?.bookmarks ?? [],
    lastReadAt: Math.max(pos.updatedAt || 0, existing?.lastReadAt ?? 0) || Date.now(),
    ...(mergedStats && Object.keys(mergedStats).length > 0 ? { stats: mergedStats } : {}),
  };
  return pruneBooksLru(
    {
      ...books,
      [bookId]: nextRecord,
    },
    opts.maxEntries ?? MAX_BOOK_RECORDS
  );
}

export function addBookBookmarkEntry(
  books: Record<string, BookRecord>,
  target: string,
  bookmark: BookmarkEntry,
  opts: { title?: string; kind?: BookIdKind; maxEntries?: number } = {}
): Record<string, BookRecord> {
  const bookId = toBookId(target, opts.kind ?? "file");
  const existing = books[bookId];
  const bookmarks = [...(existing?.bookmarks ?? []).filter((b) => b.id !== bookmark.id), bookmark];
  const nextRecord: BookRecord = {
    bookId,
    ...(opts.title ? { title: opts.title } : existing?.title ? { title: existing.title } : {}),
    position: existing?.position ?? null,
    bookmarks,
    lastReadAt: Math.max(existing?.lastReadAt ?? 0, bookmark.createdAt || Date.now()),
    ...(existing?.stats ? { stats: existing.stats } : {}),
  };
  return pruneBooksLru(
    {
      ...books,
      [bookId]: nextRecord,
    },
    opts.maxEntries ?? MAX_BOOK_RECORDS
  );
}

export function removeBookBookmarkEntry(
  books: Record<string, BookRecord>,
  target: string,
  bookmarkId: string
): { books: Record<string, BookRecord>; removed: boolean } {
  const bookId = toBookId(target, "file");
  const existing = books[bookId];
  if (!existing) return { books, removed: false };
  const filtered = existing.bookmarks.filter((b) => b.id !== bookmarkId);
  if (filtered.length === existing.bookmarks.length) return { books, removed: false };
  return {
    books: {
      ...books,
      [bookId]: {
        ...existing,
        bookmarks: filtered,
      },
    },
    removed: true,
  };
}

export function renameBookPaths(
  books: Record<string, BookRecord>,
  oldPath: string,
  newPath: string,
  isFolder = false
): { books: Record<string, BookRecord>; changed: boolean } {
  if (!oldPath || !newPath || oldPath === newPath) return { books, changed: false };
  const prefixOld = oldPath.endsWith("/") ? oldPath : `${oldPath}/`;
  const prefixNew = newPath.endsWith("/") ? newPath : `${newPath}/`;
  let changed = false;
  const next: Record<string, BookRecord> = {};

  for (const [key, record] of Object.entries(books)) {
    const parsed = parseBookId(key);
    if (!parsed) {
      next[key] = record;
      continue;
    }
    let nextPath: string | null = null;
    if (parsed.path === oldPath) {
      nextPath = newPath;
    } else if (isFolder && parsed.path.startsWith(prefixOld)) {
      nextPath = `${prefixNew}${parsed.path.slice(prefixOld.length)}`;
    }

    if (nextPath !== null) {
      const nextId: BookId = `${parsed.kind}:${nextPath}`;
      next[nextId] = {
        ...record,
        bookId: nextId,
      };
      changed = true;
    } else {
      next[key] = record;
    }
  }

  return { books: changed ? next : books, changed };
}

export function deleteBookPaths(
  books: Record<string, BookRecord>,
  targetPath: string,
  isFolder = false
): { books: Record<string, BookRecord>; changed: boolean } {
  if (!targetPath) return { books, changed: false };
  const prefix = targetPath.endsWith("/") ? targetPath : `${targetPath}/`;
  let changed = false;
  const next: Record<string, BookRecord> = {};

  for (const [key, record] of Object.entries(books)) {
    const parsed = parseBookId(key);
    if (parsed && (parsed.path === targetPath || (isFolder && parsed.path.startsWith(prefix)))) {
      changed = true;
      continue;
    }
    next[key] = record;
  }

  return { books: changed ? next : books, changed };
}

export function garbageCollectBooks(
  books: Record<string, BookRecord>,
  exists: (path: string, kind: BookIdKind) => boolean
): { books: Record<string, BookRecord>; removed: number } {
  let removed = 0;
  const next: Record<string, BookRecord> = {};
  for (const [key, record] of Object.entries(books)) {
    const parsed = parseBookId(key);
    if (parsed && !exists(parsed.path, parsed.kind)) {
      removed++;
      continue;
    }
    next[key] = record;
  }
  return { books: removed > 0 ? next : books, removed };
}

export function listRecentBookRecords(books: Record<string, BookRecord>): BookRecord[] {
  return Object.values(books).sort((a, b) => {
    const ta = a.lastReadAt || a.position?.updatedAt || 0;
    const tb = b.lastReadAt || b.position?.updatedAt || 0;
    return tb - ta;
  });
}
