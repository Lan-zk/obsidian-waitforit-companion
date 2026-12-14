import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadShelfCore() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "reader", "shelf-core.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("buildShelfEntries sorts recent reads descending, removes dead links, and merges readingFolder", async () => {
  const { buildShelfEntries, filterShelfEntries } = await loadShelfCore();
  const records = [
    {
      bookId: "file:Library/OldBook.md",
      title: "Old Book",
      position: { chapterIndex: 0, ratio: 0.25, updatedAt: 1000 },
      bookmarks: [],
      lastReadAt: 1000,
    },
    {
      bookId: "file:Deleted/Gone.md",
      title: "Ghost Book",
      position: { chapterIndex: 0, ratio: 0.5, updatedAt: 9000 },
      bookmarks: [],
      lastReadAt: 9000,
    },
    {
      bookId: "file:Notes/Latest.md",
      title: "Latest Essay",
      position: { chapterIndex: 2, ratio: 0.8, updatedAt: 5000 },
      bookmarks: [],
      lastReadAt: 5000,
      stats: { lastProgressRatio: 0.72 },
    },
  ];
  const vaultFiles = [
    { path: "Library/OldBook.md", basename: "OldBook" },
    { path: "Library/Unread.md", basename: "Unread" },
    { path: "Other/Skip.md", basename: "Skip" },
  ];
  const existing = new Set(["Library/OldBook.md", "Library/Unread.md", "Notes/Latest.md", "Other/Skip.md"]);

  const items = buildShelfEntries({
    records,
    vaultFiles,
    readingFolder: "Library",
    pathExists: (p) => existing.has(p),
  });

  assert.equal(items.length, 3);
  assert.equal(items[0].path, "Notes/Latest.md");
  assert.equal(items[0].progressPct, 72);
  assert.equal(items[0].fromReadingFolder, false);
  assert.equal(items[0].hasRecord, true);
  assert.equal(items[1].path, "Library/OldBook.md");
  assert.equal(items[1].progressPct, 25);
  assert.equal(items[1].fromReadingFolder, true);
  assert.equal(items[1].hasRecord, true);
  assert.equal(items[2].path, "Library/Unread.md");
  assert.equal(items[2].hasHistory, false);
  assert.equal(items[2].fromReadingFolder, true);
  assert.equal(items[2].hasRecord, false);

  assert.equal(filterShelfEntries(items, "unread").length, 1);
  assert.equal(filterShelfEntries(items, "library/").length, 2);
});

test("only Markdown file entries can be auto-included from the bookshelf folder", async () => {
  const { buildShelfEntries } = await loadShelfCore();
  const entries = buildShelfEntries({
    records: ["file:Library/Book.pdf", "folder:Library/Chapters", "moc:Library/Index.md"].map((bookId) => ({
      bookId,
      position: null,
      bookmarks: [],
      lastReadAt: 0,
    })),
    vaultFiles: [],
    readingFolder: "Library",
    pathExists: () => true,
  });

  assert.equal(entries.length, 3);
  for (const entry of entries) {
    assert.equal(entry.fromReadingFolder, false, entry.bookId);
    assert.equal(entry.hasRecord, true, entry.bookId);
  }
});

test("detectBookFormat and groupEntriesByShelves support multi-format books and custom categories", async () => {
  const {
    detectBookFormat,
    buildShelfEntries,
    filterShelfEntries,
    groupEntriesByShelves,
  } = await loadShelfCore();

  assert.equal(detectBookFormat("Books/Design.epub", "file"), "epub");
  assert.equal(detectBookFormat("Papers/Grid.pdf", "file"), "pdf");
  assert.equal(detectBookFormat("Novels/Story.txt", "file"), "txt");
  assert.equal(detectBookFormat("30-showcase", "folder"), "folder");
  assert.equal(detectBookFormat("30-showcase/00-index.md", "moc"), "moc");

  const records = [
    {
      bookId: "file:Books/Design.epub",
      title: "Design",
      position: null,
      bookmarks: [],
      lastReadAt: 5000,
      shelf: { shelfId: "design", onDesk: true, customAuthor: "Kenya Hara" },
    },
    {
      bookId: "file:Papers/Grid.pdf",
      title: "Grid",
      position: null,
      bookmarks: [],
      lastReadAt: 3000,
      shelf: { shelfId: "design" },
    },
    {
      bookId: "file:Novels/Story.txt",
      title: "Story",
      position: null,
      bookmarks: [],
      lastReadAt: 1000,
      shelf: {},
    },
  ];

  const entries = buildShelfEntries({
    records,
    vaultFiles: [],
    readingFolder: "",
    pathExists: () => true,
  });

  assert.equal(entries.length, 3);
  assert.equal(entries[0].format, "epub");
  assert.equal(entries[0].canOpenInReader, false);
  assert.equal(entries[0].onDesk, true);
  assert.equal(entries[0].author, "Kenya Hara");

  assert.equal(filterShelfEntries(entries, "", "pdf").length, 1);
  assert.equal(filterShelfEntries(entries, "kenya").length, 1);

  const flat = groupEntriesByShelves(entries, [], "Uncategorized", "All");
  assert.equal(flat.length, 1);
  assert.equal(flat[0].items.length, 3);

  const grouped = groupEntriesByShelves(
    entries,
    [{ id: "design", name: "Design" }],
    "Uncategorized",
    "All"
  );
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].name, "Design");
  assert.equal(grouped[0].items.length, 2);
  assert.equal(grouped[1].isUnclassified, true);
  assert.equal(grouped[1].items.length, 1);
});

test("computeScrollEdgeState detects overflow edges accurately", async () => {
  const { computeScrollEdgeState } = await loadShelfCore();

  assert.deepEqual(computeScrollEdgeState({ scrollPos: 0, clientSize: 0, scrollSize: 300 }), {
    start: false,
    end: false,
  });
  assert.deepEqual(computeScrollEdgeState({ scrollPos: 0, clientSize: 400, scrollSize: 404 }), {
    start: false,
    end: false,
  });
  assert.deepEqual(computeScrollEdgeState({ scrollPos: 0, clientSize: 400, scrollSize: 800 }), {
    start: false,
    end: true,
  });
  assert.deepEqual(computeScrollEdgeState({ scrollPos: 4, clientSize: 400, scrollSize: 800 }), {
    start: false,
    end: true,
  });
  assert.deepEqual(computeScrollEdgeState({ scrollPos: 120, clientSize: 400, scrollSize: 800 }), {
    start: true,
    end: true,
  });
  assert.deepEqual(computeScrollEdgeState({ scrollPos: 396, clientSize: 400, scrollSize: 800 }), {
    start: true,
    end: false,
  });
  assert.deepEqual(computeScrollEdgeState({ scrollPos: 400, clientSize: 400, scrollSize: 800 }), {
    start: true,
    end: false,
  });
});

test("pickReadingNowEntries skips empty folder books and selects the next readable book", async () => {
  const { buildShelfEntries, pickReadingNowEntries } = await loadShelfCore();
  const entries = buildShelfEntries({
    records: [
      {
        bookId: "folder:Empty",
        position: null,
        bookmarks: [],
        lastReadAt: 200,
        shelf: { onDesk: true },
      },
      {
        bookId: "file:Notes/Essay.md",
        position: null,
        bookmarks: [],
        lastReadAt: 100,
        shelf: { onDesk: false },
      },
    ],
    vaultFiles: [{ path: "Notes/Essay.md", basename: "Essay" }],
    readingFolder: "",
    pathExists: () => true,
    isBookEmpty: (p, k) => k === "folder" && p === "Empty",
  });
  const picked = pickReadingNowEntries(entries);
  assert.equal(picked.hero?.bookId, "file:Notes/Essay.md");
  assert.equal(picked.hasRecentDesk, false);
});
