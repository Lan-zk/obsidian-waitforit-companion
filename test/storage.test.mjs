import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadStorageModule() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "storage.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

const DEFAULT_TEST_SETTINGS = {
  noteWritePolicy: "readonly",
  syncFrontmatterStatus: false,
  waitforitPreset: "",
  autoCollapsePropertiesInReadingView: false,
  enableMeadow: true,
  fpsCap: 24,
  grassDensity: 1.0,
  windStrength: 1.0,
  enableScrollFade: true,
  enableSidenotes: true,
  hideBottomFootnotesWhenFloated: false,
  latinFontPreset: "default",
  latinFontCustom: "",
  cjkFontPreset: "default",
  cjkFontCustom: "",
  marginaliaFontPreset: "default",
  marginaliaFontCustom: "",
  bookPageMode: "auto",
  bookFontScale: 1.0,
  bookLineHeight: 1.72,
  bookMarginScale: 1,
  bookJustify: false,
  bookFootnoteMode: "popover",
  autoCollapseSidebarsInReader: false,
  bookAnimate: true,
  bookPageStyle: "curl",
  readingFolder: "",
  shelfViewMode: "hybrid",
  shelfMaterial: "hinoki",
  showRemainingReadingTime: true,
  tocPosition: "left",
  enableReadingAnnotations: true,
  annotationToolbarExpanded: false,
  annotationBrushColor: "yellow",
  annotationAlsoHighlight: false,
  digestFolder: "Reading Notes",
  typewriterMode: false,
  paragraphFocus: false,
};

test("migrateStorageData losslessly migrates v1 _readingPositions and _layoutRate to v2", async () => {
  const { migrateStorageData } = await loadStorageModule();
  const legacy = {
    enableMeadow: false,
    bookPageStyle: "slide",
    _layoutRate: 0.0042,
    _readingPositions: {
      "Notes/Essay.md": {
        chapterIndex: 2,
        ratio: 0.45,
        anchor: { snippet: "exact quote", prefix: "before", chapterIndex: 2 },
        updatedAt: 1700000123456,
      },
      "moc:Books/Index.md": {
        chapterIndex: 1,
        ratio: 0.12,
        updatedAt: 1700000123999,
      },
    },
  };

  const { data, migrated } = migrateStorageData(legacy, DEFAULT_TEST_SETTINGS);
  assert.equal(migrated, true);
  assert.equal(data.schemaVersion, 2);
  assert.equal(data.settings.enableMeadow, false);
  assert.equal(data.settings.bookPageStyle, "cover");
  assert.equal(data.layoutRate, 0.0042);

  const essay = data.books["file:Notes/Essay.md"];
  assert.ok(essay);
  assert.equal(essay.bookId, "file:Notes/Essay.md");
  assert.equal(essay.position.chapterIndex, 2);
  assert.equal(essay.position.ratio, 0.45);
  assert.equal(essay.position.anchor.quote, "exact quote");
  assert.deepEqual(essay.bookmarks, []);
  assert.equal(essay.lastReadAt, 1700000123456);

  const moc = data.books["moc:Books/Index.md"];
  assert.ok(moc);
  assert.equal(moc.bookId, "moc:Books/Index.md");
  assert.equal(moc.position.chapterIndex, 1);

  // Idempotent on second migration
  const second = migrateStorageData(data, DEFAULT_TEST_SETTINGS);
  assert.equal(second.migrated, false);
  assert.deepEqual(second.data, data);
});

test("renameBookPaths and deleteBookPaths handle files, moc/folder books, and nested folders", async () => {
  const { renameBookPaths, deleteBookPaths, upsertBookRecordPosition } = await loadStorageModule();
  let books = {};
  books = upsertBookRecordPosition(books, "Library/Alpha.md", { chapterIndex: 0, ratio: 0.2, updatedAt: 100 });
  books = upsertBookRecordPosition(books, "moc:Library/Alpha.md", { chapterIndex: 1, ratio: 0.5, updatedAt: 200 });
  books = upsertBookRecordPosition(books, "folder:Library", { chapterIndex: 0, ratio: 0.1, updatedAt: 300 });
  books = upsertBookRecordPosition(books, "Other/Keep.md", { chapterIndex: 0, ratio: 0.9, updatedAt: 400 });

  const renamedFile = renameBookPaths(books, "Library/Alpha.md", "Library/Beta.md", false);
  assert.equal(renamedFile.changed, true);
  assert.equal(renamedFile.books["file:Library/Alpha.md"], undefined);
  assert.ok(renamedFile.books["file:Library/Beta.md"]);
  assert.ok(renamedFile.books["moc:Library/Beta.md"]);
  assert.ok(renamedFile.books["folder:Library"]);

  const renamedFolder = renameBookPaths(renamedFile.books, "Library", "Archive", true);
  assert.equal(renamedFolder.changed, true);
  assert.ok(renamedFolder.books["file:Archive/Beta.md"]);
  assert.ok(renamedFolder.books["moc:Archive/Beta.md"]);
  assert.ok(renamedFolder.books["folder:Archive"]);
  assert.ok(renamedFolder.books["file:Other/Keep.md"]);

  const deleted = deleteBookPaths(renamedFolder.books, "Archive", true);
  assert.equal(deleted.changed, true);
  assert.deepEqual(Object.keys(deleted.books), ["file:Other/Keep.md"]);
});

test("pruneBooksLru evicts oldest read records above cap and garbageCollectBooks removes missing paths", async () => {
  const { pruneBooksLru, garbageCollectBooks, upsertBookRecordPosition } = await loadStorageModule();
  let books = {};
  for (let i = 1; i <= 5; i++) {
    books = upsertBookRecordPosition(
      books,
      `Note-${i}.md`,
      { chapterIndex: 0, ratio: i / 10, updatedAt: i * 100 },
      { maxEntries: 10 }
    );
  }
  const pruned = pruneBooksLru(books, 3);
  assert.deepEqual(Object.keys(pruned).sort(), [
    "file:Note-3.md",
    "file:Note-4.md",
    "file:Note-5.md",
  ]);

  const gc = garbageCollectBooks(pruned, (p) => p !== "Note-4.md");
  assert.equal(gc.removed, 1);
  assert.deepEqual(Object.keys(gc.books).sort(), ["file:Note-3.md", "file:Note-5.md"]);
});

test("migrateStorageData preserves TextAnchor { v, quote, prefix, hint } for positions and bookmarks", async () => {
  const { migrateStorageData } = await loadStorageModule();
  const v2Payload = {
    schemaVersion: 2,
    settings: DEFAULT_TEST_SETTINGS,
    books: {
      "file:Book.md": {
        bookId: "file:Book.md",
        title: "Book",
        position: {
          chapterIndex: 1,
          ratio: 0.42,
          anchor: { v: 1, quote: "some prose", prefix: "before ", hint: 0.42 },
          updatedAt: 1700000123000,
        },
        bookmarks: [
          {
            id: "bm-1",
            label: "Ch 1",
            chapterIndex: 1,
            pageRatio: 0.4,
            anchor: { v: 1, quote: "mark here", prefix: "", hint: 0.4 },
            createdAt: 1700000123001,
          },
        ],
        lastReadAt: 1700000123000,
      },
    },
  };
  const { data } = migrateStorageData(v2Payload, DEFAULT_TEST_SETTINGS);
  const rec = data.books["file:Book.md"];
  assert.deepEqual(rec.position.anchor, { v: 1, quote: "some prose", prefix: "before ", hint: 0.42 });
  assert.deepEqual(rec.bookmarks[0].anchor, { v: 1, quote: "mark here", prefix: "", hint: 0.4 });
});

test("migrateStorageData maps legacy enableMarkdownToc to tocPosition and preserves right/hidden", async () => {
  const { migrateStorageData } = await loadStorageModule();
  const legacyDisabled = migrateStorageData({ schemaVersion: 2, settings: { enableMarkdownToc: false } }, DEFAULT_TEST_SETTINGS);
  assert.equal(legacyDisabled.data.settings.tocPosition, "hidden");
  assert.equal("enableMarkdownToc" in legacyDisabled.data.settings, false);

  const legacyEnabled = migrateStorageData({ schemaVersion: 2, settings: { enableMarkdownToc: true } }, DEFAULT_TEST_SETTINGS);
  assert.equal(legacyEnabled.data.settings.tocPosition, "left");

  const rightPos = migrateStorageData({ schemaVersion: 2, settings: { tocPosition: "right" } }, DEFAULT_TEST_SETTINGS);
  assert.equal(rightPos.data.settings.tocPosition, "right");
});

test("upsertBookShelfMeta, removeBookRecord, and renameBookPaths preserve shelf metadata for non-md files", async () => {
  const {
    upsertBookShelfMeta,
    removeBookRecord,
    renameBookPaths,
    migrateStorageData,
  } = await loadStorageModule();

  let books = {};
  books = upsertBookShelfMeta(
    books,
    "file:Books/OldName.epub",
    { shelfId: "design", onDesk: true, customBlurb: "A book" },
    { title: "OldName" }
  );
  assert.equal(books["file:Books/OldName.epub"].shelf.shelfId, "design");

  const renamed = renameBookPaths(books, "Books/OldName.epub", "Books/NewName.epub", false);
  assert.equal(renamed.changed, true);
  const rec = renamed.books["file:Books/NewName.epub"];
  assert.ok(rec);
  assert.equal(rec.title, "NewName");
  assert.equal(rec.shelf.customBlurb, "A book");

  const migrated = migrateStorageData(
    {
      schemaVersion: 2,
      settings: DEFAULT_TEST_SETTINGS,
      shelves: [{ id: "design", name: "Design" }],
      books: renamed.books,
    },
    DEFAULT_TEST_SETTINGS
  );
  assert.equal(migrated.migrated, false);
  assert.equal(migrated.data.shelves.length, 1);
  assert.equal(migrated.data.books["file:Books/NewName.epub"].shelf.onDesk, true);

  const removed = removeBookRecord(migrated.data.books, "file:Books/NewName.epub");
  assert.equal(removed.removed, true);
  assert.deepEqual(Object.keys(removed.books), []);
});

test("normalizeSettings keeps known keys, validates types, and bounds numeric settings", async () => {
  const { normalizeSettings } = await loadStorageModule();
  const raw = JSON.parse('{"__proto__":{"polluted":true},"stale":true,"fpsCap":999,"grassDensity":0,"windStrength":5,"bookFontScale":0.1,"enableMeadow":"false","bookPageMode":"unsupported","digestFolder":"Excerpts"}');
  const settings = normalizeSettings(raw, DEFAULT_TEST_SETTINGS);
  assert.deepEqual(Object.keys(settings), Object.keys(DEFAULT_TEST_SETTINGS));
  assert.equal(Object.getPrototypeOf(settings), Object.prototype);
  assert.equal(settings.fpsCap, 24);
  assert.equal(settings.grassDensity, 0.6);
  assert.equal(settings.windStrength, 1.8);
  assert.equal(settings.bookFontScale, 0.7);
  assert.equal(settings.enableMeadow, true);
  assert.equal(settings.bookPageMode, "auto");
  assert.equal(settings.digestFolder, "Excerpts");

  const invalid = normalizeSettings({
    fpsCap: 0, grassDensity: NaN, windStrength: Infinity, bookFontScale: 4,
    waitforitPreset: "unsupported", autoCollapsePropertiesInReadingView: true,
  }, DEFAULT_TEST_SETTINGS);
  assert.equal(invalid.waitforitPreset, "");
  assert.equal(invalid.autoCollapsePropertiesInReadingView, true);
  assert.equal(invalid.fpsCap, 12);
  assert.equal(invalid.grassDensity, DEFAULT_TEST_SETTINGS.grassDensity);
  assert.equal(invalid.windStrength, DEFAULT_TEST_SETTINGS.windStrength);
  assert.equal(invalid.bookFontScale, 1.6);
});

test("storage round-trips user pace and pre-focus sidebars in v2, with safe legacy normalization", async () => {
  const { migrateStorageData } = await loadStorageModule();
  const prior = { left: true, right: false };
  const data = migrateStorageData({ readingCpm: 1150, sidebarPrev: prior }, DEFAULT_TEST_SETTINGS).data;
  const saved = JSON.parse(JSON.stringify(data));
  assert.equal(saved.schemaVersion, 2);
  assert.equal(saved.readingCpm, 1150);
  assert.deepEqual(saved.sidebarPrev, prior);
  assert.deepEqual(migrateStorageData(saved, DEFAULT_TEST_SETTINGS).data, saved);
  for (const readingCpm of [-1, 0, "1150", Infinity, NaN]) {
    assert.equal(migrateStorageData({ ...saved, readingCpm }, DEFAULT_TEST_SETTINGS).data.readingCpm, undefined);
  }
  assert.equal(migrateStorageData({ ...saved, readingCpm: 99999 }, DEFAULT_TEST_SETTINGS).data.readingCpm, 12000);
  assert.equal(migrateStorageData({ ...saved, readingCpm: 1 }, DEFAULT_TEST_SETTINGS).data.readingCpm, 200);
  assert.equal(migrateStorageData({ ...saved, sidebarPrev: { left: false } }, DEFAULT_TEST_SETTINGS).data.sidebarPrev, undefined);
});

test("Aa normalization clamps numeric controls and preserves only valid modes and booleans", async () => {
  const { normalizeSettings } = await loadStorageModule();
  const malformed = normalizeSettings({
    bookLineHeight: Infinity, bookMarginScale: -1, bookJustify: "true",
    bookFootnoteMode: "endnotes", autoCollapseSidebarsInReader: 1,
  }, DEFAULT_TEST_SETTINGS);
  assert.equal(malformed.bookLineHeight, 1.72);
  assert.equal(malformed.bookMarginScale, 0.5);
  assert.equal(malformed.bookJustify, false);
  assert.equal(malformed.bookFootnoteMode, "popover");
  assert.equal(malformed.autoCollapseSidebarsInReader, false);
  const valid = normalizeSettings({
    bookLineHeight: 3, bookMarginScale: 4, bookJustify: true,
    bookFootnoteMode: "inline", autoCollapseSidebarsInReader: true,
  }, DEFAULT_TEST_SETTINGS);
  assert.equal(valid.bookLineHeight, 2);
  assert.equal(valid.bookMarginScale, 1.5);
  assert.equal(valid.bookJustify, true);
  assert.equal(valid.bookFootnoteMode, "inline");
  assert.equal(valid.autoCollapseSidebarsInReader, true);
  assert.equal(normalizeSettings({ bookFootnoteMode: "hidden" }, DEFAULT_TEST_SETTINGS).bookFootnoteMode, "hidden");
});
