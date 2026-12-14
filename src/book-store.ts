import { annotationStore } from "./reader/annotation-store";
import { parseBookId } from "./storage";
import { type SidebarState } from "./reader/immersive";
import { updateReadingCpm } from "./reader/reading-pace";
import { Notice, Plugin, TFile, TFolder } from "obsidian";
import { t } from "./i18n";
import { DEFAULT_SETTINGS, type WaitforitCompanionSettings } from "./settings";
import {
  addBookBookmarkEntry,
  deleteBookPaths,
  garbageCollectBooks,
  listRecentBookRecords,
  bookRecordLimit,
  migrateStorageData,
  normalizeSettings,
  removeBookBookmarkEntry,
  removeBookRecord,
  renameBookPaths,
  toBookId,
  upsertBookRecordPosition,
  upsertBookShelfMeta,
  type BookIdKind,
  type BookmarkEntry,
  type BookRecord,
  type BookShelfMeta,
  type BookStats,
  type PersistedPluginDataV2,
  type SavedReadingPosition,
  type ShelfCategory,
} from "./storage";

const POSITION_SAVE_DEBOUNCE_MS = 1000;

export abstract class BookStore extends Plugin {
  abstract refreshBookshelfViews(): void;
  settings: WaitforitCompanionSettings = { ...DEFAULT_SETTINGS };
  protected layoutRate = 0;
  protected persistedLayoutRate = 0;
  private bookRecords: Record<string, BookRecord> = {};
  private shelves: ShelfCategory[] = [];
  protected positionSaveTimer: number | null = null;

  protected readingCpm?: number;
  protected sidebarPrev?: SidebarState;
  private saveQueue: Promise<void> = Promise.resolve();
  getReadingCpm(): number | undefined {
    return this.readingCpm;
  }

  noteReadingSpeed(chars: number, ms: number): void {
    const next = updateReadingCpm(this.readingCpm, chars, ms);
    if (next !== this.readingCpm) {
      this.readingCpm = next;
      this.schedulePersistedSave();
    }
  }

  protected schedulePersistedSave(flushNow = false): void {
    if (flushNow) {
      if (this.positionSaveTimer !== null) {
        window.clearTimeout(this.positionSaveTimer);
        this.positionSaveTimer = null;
      }
      void this.saveSettings();
      return;
    }

    if (this.positionSaveTimer !== null) {
      return;
    }
    this.positionSaveTimer = window.setTimeout(() => {
      this.positionSaveTimer = null;
      void this.saveSettings();
    }, POSITION_SAVE_DEBOUNCE_MS);
  }

  getBookRecord(target: string): BookRecord | null {
    return this.bookRecords[toBookId(target)] ?? null;
  }

  detachedStore(path: string, policy: "readonly" | "sidecar") {
    const bookId = toBookId(path);
    const book = this.bookRecords[bookId] ?? { bookId, position: null, bookmarks: [], lastReadAt: Date.now() };
    return annotationStore(policy, path, this.app.vault, book, async () => {
      this.bookRecords[bookId] = { ...this.bookRecords[bookId] ?? book, annotations: book.annotations };
      await this.saveSettings();
    });
  }

  getRecentBooks(): BookRecord[] {
    return listRecentBookRecords(this.bookRecords);
  }

  getReadingPosition(target: string): SavedReadingPosition | null {
    return this.getBookRecord(target)?.position ?? null;
  }

  saveReadingPosition(
    target: string,
    pos: SavedReadingPosition,
    flushNow = false,
    meta?: { title?: string; stats?: BookStats; kind?: BookIdKind }
  ): void {
    this.bookRecords = upsertBookRecordPosition(this.bookRecords, target, pos, {
      ...meta,
      maxEntries: bookRecordLimit(this.settings.noteWritePolicy),
    });
    const file = this.app.vault.getFileByPath(parseBookId(target)?.path ?? target);
    if (file?.extension === "md" && this.settings.noteWritePolicy === "inline" && this.settings.syncFrontmatterStatus) {
      const progress = Math.round(100 * (meta?.stats?.lastProgressRatio ?? pos.ratio));
      const status = progress >= 100 ? "finished" : "reading";
      const cached = this.app.metadataCache.getFileCache(file)?.frontmatter;
      if (cached?.["wf-progress"] !== progress || cached?.["wf-status"] !== status) {
        void this.app.fileManager.processFrontMatter(file, fm => {
          fm["wf-progress"] = progress;
          fm["wf-status"] = status;
        }).catch(error => new Notice(String(error)));
      }
    }
    this.schedulePersistedSave(flushNow);
  }

  saveBookBookmarks(
    target: string,
    bookmark: BookmarkEntry,
    meta?: { title?: string; kind?: BookIdKind },
    flushNow = false
  ): void {
    this.bookRecords = addBookBookmarkEntry(this.bookRecords, target, bookmark, {
      ...meta,
      maxEntries: bookRecordLimit(this.settings.noteWritePolicy),
    });
    this.schedulePersistedSave(flushNow);
  }

  deleteBookBookmark(target: string, bookmarkId: string, flushNow = false): void {
    const res = removeBookBookmarkEntry(this.bookRecords, target, bookmarkId);
    if (!res.removed) {
      return;
    }
    this.bookRecords = res.books;
    this.schedulePersistedSave(flushNow);
  }

  renameReadingPosition(oldPath: string, newPath: string, isFolder = false): void {
    const res = renameBookPaths(this.bookRecords, oldPath, newPath, isFolder);
    if (!res.changed) {
      return;
    }
    this.bookRecords = res.books;
    this.schedulePersistedSave(false);
    this.refreshBookshelfViews();
  }

  deleteReadingPosition(filePath: string, isFolder = false): void {
    const res = deleteBookPaths(this.bookRecords, filePath, isFolder);
    if (!res.changed) {
      return;
    }
    this.bookRecords = res.books;
    this.schedulePersistedSave(false);
    this.refreshBookshelfViews();
  }

  protected runBookRecordsGc(): void {
    if (this.app.vault.getFiles().length === 0) {
      return;
    }
    const res = garbageCollectBooks(this.bookRecords, (targetPath, kind) => {
      const file = this.app.vault.getAbstractFileByPath(targetPath);
      if (kind === "folder") {
        return file instanceof TFolder;
      }
      if (kind === "canvas") { return file instanceof TFile && file.extension.toLowerCase() === "canvas"; }
      if (kind === "moc") {
        return file instanceof TFile && file.extension === "md";
      }
      return file instanceof TFile;
    });
    if (res.removed > 0) {
      this.bookRecords = res.books;
      this.schedulePersistedSave(false);
      this.refreshBookshelfViews();
    }
  }

  protected recordNativeBookOpen(bookId: string): void {
    this.bookRecords = upsertBookShelfMeta(
      this.bookRecords,
      bookId,
      { addedAt: this.bookRecords[bookId]?.shelf?.addedAt ?? Date.now() },
      { maxEntries: bookRecordLimit(this.settings.noteWritePolicy) }
    );
    if (this.bookRecords[bookId]) {
      this.bookRecords[bookId] = { ...this.bookRecords[bookId], lastReadAt: Date.now() };
    }
    this.schedulePersistedSave(false);
  }

  getShelves(): readonly ShelfCategory[] {
    return this.shelves;
  }

  async addShelfCategory(name: string): Promise<ShelfCategory> {
    const clean = name.trim();
    const cat: ShelfCategory = { id: `shelf-${Date.now()}`, name: clean };
    this.shelves = [...this.shelves, cat];
    await this.saveSettings();
    this.refreshBookshelfViews();
    return cat;
  }

  async renameShelfCategory(id: string, name: string): Promise<boolean> {
    const clean = name.trim();
    if (!clean) {
      return false;
    }
    let changed = false;
    this.shelves = this.shelves.map((cat) => {
      if (cat.id !== id) {
        return cat;
      }
      if (cat.name !== clean) {
        changed = true;
      }
      return { ...cat, name: clean };
    });
    if (!changed) {
      return false;
    }
    await this.saveSettings();
    this.refreshBookshelfViews();
    return true;
  }

  async deleteShelfCategory(id: string): Promise<boolean> {
    const nextShelves = this.shelves.filter((cat) => cat.id !== id);
    if (nextShelves.length === this.shelves.length) {
      return false;
    }
    this.shelves = nextShelves;
    for (const [bookId, rec] of Object.entries(this.bookRecords)) {
      if (rec.shelf?.shelfId === id) {
        const nextShelf = { ...rec.shelf };
        delete nextShelf.shelfId;
        this.bookRecords[bookId] = { ...rec, shelf: nextShelf };
      }
    }
    await this.saveSettings();
    this.refreshBookshelfViews();
    return true;
  }

  async addBookToShelf(bookId: string, title: string, shelfId = ""): Promise<void> {
    const parsed = parseBookId(bookId);
    if (parsed?.kind === "folder") {
      const folder = this.app.vault.getAbstractFileByPath(parsed.path);
      if (!(folder instanceof TFolder) || !folder.children.some((c) => c instanceof TFile && c.extension === "md")) {
        new Notice(t("book.emptyVirtualNotice"));
        return;
      }
    }
    this.bookRecords = upsertBookShelfMeta(
      this.bookRecords,
      bookId,
      {
        ...(shelfId ? { shelfId } : {}),
        addedAt: Date.now(),
      },
      { title, maxEntries: bookRecordLimit(this.settings.noteWritePolicy) }
    );
    await this.saveSettings();
    new Notice(t("shelf.addedNotice", { title }));
    this.refreshBookshelfViews();
  }

  async updateBookShelfMeta(bookId: string, patch: Partial<BookShelfMeta>): Promise<void> {
    this.bookRecords = upsertBookShelfMeta(this.bookRecords, bookId, patch, {
      maxEntries: bookRecordLimit(this.settings.noteWritePolicy),
    });
    await this.saveSettings();
  }

  async removeBookFromShelf(bookId: string): Promise<boolean> {
    const res = removeBookRecord(this.bookRecords, bookId);
    if (!res.removed) {
      return false;
    }
    this.bookRecords = res.books;
    await this.saveSettings();
    this.refreshBookshelfViews();
    return true;
  }

  async loadSettings(): Promise<void> {
    const raw = await this.loadData();
    const { data, migrated } = migrateStorageData(raw, DEFAULT_SETTINGS);
    this.settings = normalizeSettings(data.settings as unknown as Record<string, unknown>, DEFAULT_SETTINGS);
    if (typeof data.layoutRate === "number" && data.layoutRate > 0) {
      this.layoutRate = data.layoutRate;
      this.persistedLayoutRate = data.layoutRate;
    }
    this.readingCpm = data.readingCpm;
    this.sidebarPrev = data.sidebarPrev;
    this.bookRecords = data.books;
    this.shelves = data.shelves ?? [];
    if (migrated) {
      await this.saveSettings();
    }
  }

  async saveSettings(): Promise<void> {
    const payload: PersistedPluginDataV2 = {
      schemaVersion: 2,
      settings: { ...this.settings },
      ...(this.readingCpm === undefined ? {} : { readingCpm: this.readingCpm }),
      ...(this.sidebarPrev ? { sidebarPrev: this.sidebarPrev } : {}),
      ...(this.layoutRate > 0 ? { layoutRate: this.layoutRate } : {}),
      ...(this.shelves.length > 0 ? { shelves: this.shelves } : {}),
      books: this.bookRecords,
    };
    const save = this.saveQueue.then(() => this.saveData(payload));
    this.saveQueue = save.catch(() => undefined);
    await save;
  }
}
