import { isWaitforitPreset } from "./waitforit-presets";
import { type HighlightColor, HIGHLIGHT_COLORS } from "./reader/annotations/types";
import { CJK_MARGINALIA_PRESET_KEYS, CJK_PROSE_PRESET_KEYS, LATIN_PRESET_KEYS } from "./typography";
import type { TextAnchor } from "./reader/anchors";
import type { WaitforitCompanionSettings } from "./settings";

import { sanitizeReadingCpm } from "./reader/reading-pace";
import { sanitizeSidebarState, type SidebarState } from "./reader/immersive";

export type NoteWritePolicy = "readonly" | "sidecar" | "inline";

export interface DetachedAnnotationRecord {
  id: string;
  kind: "highlight" | "underline" | "note";
  color?: HighlightColor;
  noteText?: string;
  anchor: TextAnchor;
  filePath: string;
  createdAt: number;
  updatedAt: number;
}

export function bookRecordLimit(policy: NoteWritePolicy): number {
  return policy === "sidecar" || policy === "inline" ? Infinity : MAX_BOOK_RECORDS;
}

export function isDetachedAnnotation(value: unknown): value is DetachedAnnotationRecord {
  if (!isPlainRecord(value) || !isPlainRecord(value.anchor)) { return false; }
  const anchor = value.anchor;
  return typeof value.id === "string" && !!value.id && typeof value.filePath === "string"
    && ["highlight", "underline", "note"].includes(String(value.kind))
    && (value.color === undefined || HIGHLIGHT_COLORS.includes(value.color as HighlightColor))
    && (value.noteText === undefined || typeof value.noteText === "string")
    && Number.isFinite(value.createdAt) && Number.isFinite(value.updatedAt)
    && anchor.v === 1 && typeof anchor.quote === "string" && !!anchor.quote
    && typeof anchor.prefix === "string" && Number.isFinite(anchor.hint);
}

export type BookIdKind = "file" | "moc" | "folder" | "canvas";
export type BookId = `${BookIdKind}:${string}`;
export type BookFormat = "md" | "canvas" | "folder" | "moc" | "pdf" | "epub" | "txt" | "other";

export interface ShelfCategory {
  id: string;
  name: string;
}

export interface BookShelfMeta {
  shelfId?: string;
  onDesk?: boolean;
  customTitle?: string;
  customAuthor?: string;
  customBlurb?: string;
  customCoverPath?: string;
  spineColor?: string;
  extractedAuthor?: string;
  extractedBlurb?: string;
  extractedMtime?: number;
  addedAt?: number;
}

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
  annotations?: DetachedAnnotationRecord[];
  bookId: BookId;
  title?: string;
  position: SavedReadingPosition | null;
  bookmarks: BookmarkEntry[];
  lastReadAt: number;
  stats?: BookStats;
  shelf?: BookShelfMeta;
}

export interface PersistedPluginDataV2 {
  schemaVersion: 2;
  settings: WaitforitCompanionSettings;
  layoutRate?: number;
  readingCpm?: number;
  sidebarPrev?: SidebarState;
  shelves?: ShelfCategory[];
  books: Record<string, BookRecord>;
}

export const MAX_BOOK_RECORDS = 300;
const BOOK_ID_KINDS: readonly BookIdKind[] = ["file", "moc", "folder", "canvas"];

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

function sanitizeAnchor(raw: unknown): TextAnchor | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const quote =
    typeof raw.quote === "string" && raw.quote.length > 0
      ? raw.quote
      : typeof raw.snippet === "string" && raw.snippet.length > 0
        ? raw.snippet
        : "";
  if (!quote) return undefined;
  return {
    v: 1,
    quote,
    prefix: typeof raw.prefix === "string" ? raw.prefix : "",
    hint:
      typeof raw.hint === "number" && Number.isFinite(raw.hint)
        ? Math.max(0, Math.min(1, raw.hint))
        : 0,
  };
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
  const anchor = sanitizeAnchor(raw.anchor);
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
    const anchor = sanitizeAnchor(item.anchor);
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

function sanitizeShelfMeta(raw: unknown): BookShelfMeta | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const meta: BookShelfMeta = {};
  if (typeof raw.shelfId === "string" && raw.shelfId.trim()) meta.shelfId = raw.shelfId.trim();
  if (typeof raw.onDesk === "boolean") meta.onDesk = raw.onDesk;
  if (typeof raw.customTitle === "string" && raw.customTitle.trim()) meta.customTitle = raw.customTitle.trim();
  if (typeof raw.customAuthor === "string" && raw.customAuthor.trim()) meta.customAuthor = raw.customAuthor.trim();
  if (typeof raw.customBlurb === "string" && raw.customBlurb.trim()) meta.customBlurb = raw.customBlurb.trim();
  if (typeof raw.customCoverPath === "string" && raw.customCoverPath.trim()) {
    meta.customCoverPath = raw.customCoverPath.trim();
  }
  if (typeof raw.spineColor === "string" && raw.spineColor.trim()) meta.spineColor = raw.spineColor.trim();
  if (typeof raw.extractedAuthor === "string" && raw.extractedAuthor.trim()) {
    meta.extractedAuthor = raw.extractedAuthor.trim();
  }
  if (typeof raw.extractedBlurb === "string" && raw.extractedBlurb.trim()) {
    meta.extractedBlurb = raw.extractedBlurb.trim();
  }
  if (typeof raw.extractedMtime === "number" && Number.isFinite(raw.extractedMtime)) {
    meta.extractedMtime = raw.extractedMtime;
  }
  if (typeof raw.addedAt === "number" && Number.isFinite(raw.addedAt)) {
    meta.addedAt = raw.addedAt;
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}

export function sanitizeShelves(raw: unknown): ShelfCategory[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ShelfCategory[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out;
}

export function normalizeSettings(
  rawSettings: Record<string, unknown> | null | undefined,
  defaults: WaitforitCompanionSettings
): WaitforitCompanionSettings {
  const raw = rawSettings ?? {};
  const merged = { ...defaults };

  // Use the defaults as the allowlist and reject values of the wrong primitive type.
  for (const key of Object.keys(defaults) as Array<keyof WaitforitCompanionSettings>) {
    const value = raw[key];
    if (Object.hasOwn(raw, key) && typeof value === typeof defaults[key]) {
      Object.assign(merged, { [key]: value });
    }
  }

  if (!["readonly", "sidecar", "inline"].includes(merged.noteWritePolicy)) {
    merged.noteWritePolicy = defaults.noteWritePolicy;
  }

  if (!isWaitforitPreset(merged.waitforitPreset)) {
    merged.waitforitPreset = defaults.waitforitPreset;
  }

  const clamp = (key: "fpsCap" | "grassDensity" | "windStrength" | "bookFontScale" | "bookLineHeight" | "bookMarginScale", min: number, max: number) => {
    const value = merged[key];
    return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : defaults[key];
  };
  // The frame-rate selector supports only two caps.
  merged.fpsCap = clamp("fpsCap", 12, 24) < 18 ? 12 : 24;
  merged.grassDensity = clamp("grassDensity", 0.6, 2);
  merged.windStrength = clamp("windStrength", 0.2, 1.8);
  merged.bookFontScale = clamp("bookFontScale", 0.7, 1.6);

  merged.bookLineHeight = clamp("bookLineHeight", 1.5, 2);
  merged.bookMarginScale = clamp("bookMarginScale", 0.5, 1.5);
  if (!["popover", "inline", "hidden"].includes(merged.bookFootnoteMode)) {
    merged.bookFootnoteMode = defaults.bookFootnoteMode;
  }

  switch (raw.bookPageStyle) {
    case "cover":
    case "slide":
    case "dissolve":
      merged.bookPageStyle = "cover";
      break;
    case "curl":
      merged.bookPageStyle = "curl";
      break;
    default:
      merged.bookPageStyle = defaults.bookPageStyle;
  }
  const rawToc = raw.tocPosition;
  if (rawToc === "left" || rawToc === "right" || rawToc === "hidden") {
    merged.tocPosition = rawToc;
  } else {
    merged.tocPosition = raw.enableMarkdownToc === false ? "hidden" : defaults.tocPosition;
  }
  if (
    Object.hasOwn(defaults, "importOrganization") &&
    !["book-folder", "author-folder", "flat"].includes(merged.importOrganization)
  ) {
    merged.importOrganization = defaults.importOrganization;
  }
  if (!["hybrid", "front", "spine"].includes(merged.shelfViewMode)) {
    merged.shelfViewMode = defaults.shelfViewMode;
  }
  if (!["hinoki", "walnut", "paper"].includes(merged.shelfMaterial)) {
    merged.shelfMaterial = defaults.shelfMaterial;
  }
  if (!["auto", "single", "double"].includes(merged.bookPageMode)) {
    merged.bookPageMode = defaults.bookPageMode;
  }
  if (!LATIN_PRESET_KEYS.some(({ value }) => value === merged.latinFontPreset)) {
    merged.latinFontPreset = defaults.latinFontPreset;
  }
  if (!CJK_PROSE_PRESET_KEYS.some(({ value }) => value === merged.cjkFontPreset)) {
    merged.cjkFontPreset = defaults.cjkFontPreset;
  }
  if (!CJK_MARGINALIA_PRESET_KEYS.some(({ value }) => value === merged.marginaliaFontPreset)) {
    merged.marginaliaFontPreset = defaults.marginaliaFontPreset;
  }
  if (!HIGHLIGHT_COLORS.includes(merged.annotationBrushColor)) {
    merged.annotationBrushColor = defaults.annotationBrushColor;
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

  const readingCpm = sanitizeReadingCpm(raw.readingCpm);
  const sidebarPrev = sanitizeSidebarState(raw.sidebarPrev);
  const readerState = {
    ...(readingCpm === undefined ? {} : { readingCpm }),
    ...(sidebarPrev ? { sidebarPrev } : {}),
  };
  if (isPlainRecord(raw.settings)) {
    const settings = normalizeSettings({ noteWritePolicy: "inline", ...raw.settings }, defaults);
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
        const shelf = sanitizeShelfMeta(rawVal.shelf);
        books[bookId] = {
          bookId,
          ...(typeof rawVal.title === "string" && rawVal.title ? { title: rawVal.title } : {}),
          ...(Array.isArray(rawVal.annotations) ? { annotations: rawVal.annotations.filter(isDetachedAnnotation) } : {}),
          position,
          bookmarks,
          lastReadAt,
          ...(stats ? { stats } : {}),
          ...(shelf ? { shelf } : {}),
        };
      }
    }
    const shelves = sanitizeShelves(raw.shelves);
    const layoutRate =
      typeof raw.layoutRate === "number" && Number.isFinite(raw.layoutRate) && raw.layoutRate > 0
        ? raw.layoutRate
        : undefined;
    return {
      data: {
        schemaVersion: 2,
        settings,
        ...readerState,
      ...(layoutRate ? { layoutRate } : {}),
        ...(shelves.length > 0 ? { shelves } : {}),
        books: pruneBooksLru(books, bookRecordLimit(settings.noteWritePolicy)),
      },
      migrated: !Object.hasOwn(raw.settings, "noteWritePolicy"),
    };
  }

  // Legacy v1 schema migration
  const { _layoutRate, _readingPositions, schemaVersion: _v, ...restSettings } = raw;
  const settings = normalizeSettings({ ...(Object.keys(raw).length ? { noteWritePolicy: "inline" } : {}), ...restSettings }, defaults);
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
      ...readerState,
      ...(layoutRate ? { layoutRate } : {}),
      books: pruneBooksLru(books, bookRecordLimit(settings.noteWritePolicy)),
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
    ...(existing?.annotations ? { annotations: existing.annotations } : {}),
    bookId,
    ...(opts.title ? { title: opts.title } : existing?.title ? { title: existing.title } : {}),
    position: pos,
    bookmarks: existing?.bookmarks ?? [],
    lastReadAt: Math.max(pos.updatedAt || 0, existing?.lastReadAt ?? 0) || Date.now(),
    ...(mergedStats && Object.keys(mergedStats).length > 0 ? { stats: mergedStats } : {}),
    ...(existing?.shelf ? { shelf: existing.shelf } : {}),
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
    ...(existing?.annotations ? { annotations: existing.annotations } : {}),
    bookId,
    ...(opts.title ? { title: opts.title } : existing?.title ? { title: existing.title } : {}),
    position: existing?.position ?? null,
    bookmarks,
    lastReadAt: Math.max(existing?.lastReadAt ?? 0, bookmark.createdAt || Date.now()),
    ...(existing?.stats ? { stats: existing.stats } : {}),
    ...(existing?.shelf ? { shelf: existing.shelf } : {}),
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

export function upsertBookShelfMeta(
  books: Record<string, BookRecord>,
  target: string,
  patch: Partial<BookShelfMeta>,
  opts: { title?: string; kind?: BookIdKind; maxEntries?: number } = {}
): Record<string, BookRecord> {
  const bookId = toBookId(target, opts.kind ?? "file");
  const existing = books[bookId];
  const mergedShelf: BookShelfMeta = { ...(existing?.shelf ?? {}), ...patch };
  const cleanedShelf = sanitizeShelfMeta(mergedShelf);
  const nextRecord: BookRecord = {
    ...(existing?.annotations ? { annotations: existing.annotations } : {}),
    bookId,
    ...(opts.title ? { title: opts.title } : existing?.title ? { title: existing.title } : {}),
    position: existing?.position ?? null,
    bookmarks: existing?.bookmarks ?? [],
    lastReadAt: existing?.lastReadAt ?? 0,
    ...(existing?.stats ? { stats: existing.stats } : {}),
    ...(cleanedShelf ? { shelf: cleanedShelf } : {}),
  };
  return pruneBooksLru(
    {
      ...books,
      [bookId]: nextRecord,
    },
    opts.maxEntries ?? MAX_BOOK_RECORDS
  );
}

export function removeBookRecord(
  books: Record<string, BookRecord>,
  target: string
): { books: Record<string, BookRecord>; removed: boolean } {
  const bookId = toBookId(target, "file");
  if (!(bookId in books)) return { books, removed: false };
  const next: Record<string, BookRecord> = {};
  for (const [k, v] of Object.entries(books)) {
    if (k !== bookId) next[k] = v;
  }
  return { books: next, removed: true };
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
      const oldStem = (oldPath.split("/").pop() ?? oldPath).replace(/\.(md|pdf|epub|txt|canvas)$/i, "");
      const newStem = (nextPath.split("/").pop() ?? nextPath).replace(/\.(md|pdf|epub|txt|canvas)$/i, "");
      const nextTitle = record.title === oldStem ? newStem : record.title;
      next[nextId] = {
        ...record,
        bookId: nextId,
        ...(nextTitle !== undefined ? { title: nextTitle } : {}),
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
