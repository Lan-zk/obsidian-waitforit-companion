import { parseBookId, toBookId, type BookIdKind, type BookRecord } from "../storage";
import { normalizeVaultRelPath } from "./digest-core";

export interface ShelfEntry {
  bookId: string;
  kind: BookIdKind;
  path: string;
  title: string;
  progressPct: number;
  lastReadAt: number;
  hasHistory: boolean;
  bookmarkCount: number;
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
  return base.replace(/\.md$/i, "") || relPath;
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
}): ShelfEntry[] {
  const cleanFolder = normalizeVaultRelPath(params.readingFolder.trim());
  const byId = new Map<string, ShelfEntry>();

  for (const rec of params.records) {
    const parsed = parseBookId(rec.bookId);
    if (!parsed || !params.pathExists(parsed.path, parsed.kind)) continue;
    byId.set(rec.bookId, {
      bookId: rec.bookId,
      kind: parsed.kind,
      path: parsed.path,
      title: rec.title?.trim() || basenameWithoutExt(parsed.path),
      progressPct: computeRecordProgressPct(rec),
      lastReadAt: rec.lastReadAt || rec.position?.updatedAt || 0,
      hasHistory: Boolean(rec.position) || rec.lastReadAt > 0,
      bookmarkCount: rec.bookmarks.length,
    });
  }

  if (cleanFolder) {
    for (const file of params.vaultFiles) {
      if (!isPathInsideFolder(file.path, cleanFolder)) continue;
      const bookId = toBookId(file.path, "file");
      if (byId.has(bookId)) continue;
      byId.set(bookId, {
        bookId,
        kind: "file",
        path: file.path,
        title: file.basename,
        progressPct: 0,
        lastReadAt: 0,
        hasHistory: false,
        bookmarkCount: 0,
      });
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (a.hasHistory !== b.hasHistory) return a.hasHistory ? -1 : 1;
    if (a.lastReadAt !== b.lastReadAt) return b.lastReadAt - a.lastReadAt;
    return a.title.localeCompare(b.title);
  });
}

export function filterShelfEntries(entries: readonly ShelfEntry[], query: string): ShelfEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...entries];
  return entries.filter(
    (item) => item.title.toLowerCase().includes(q) || item.path.toLowerCase().includes(q)
  );
}
