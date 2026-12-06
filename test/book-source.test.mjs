import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadTs(relPath) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, relPath)],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

const TARGETS = { split: 120000, pack: 60000, chunk: 45000 };

const RAW = {
  "MOC.md": [
    "---",
    "title: My Book",
    "---",
    "",
    "# My Book",
    "",
    "1. [[01 Intro|Start here]]",
    "2. [[02 Body#Section A]]",
    "3. [[Missing Note]]",
    "4. [[02 Body]]",
    "5. [[MOC]]",
    "6. ![[03 End]]",
    "7. [[Empty]]",
    "",
    "```md",
    "[[Not A Chapter]]",
    "```",
    "",
  ].join("\n"),
  "Book/01 Intro.md": [
    "---",
    "order: 1",
    "---",
    "",
    "# 01 Intro",
    "",
    "Opening paragraph[^1].",
    "",
    "[^1]: A margin note",
    "",
  ].join("\n"),
  "Book/02 Body.md": [
    "## Section A",
    "",
    "Body text.",
    "",
    "## Section B",
    "",
    "More text.",
    "",
  ].join("\n"),
  "Book/03 End.md": "# 03 End\n\nEmbed only.\n",
  "Book/10 End.md": "# 10 End\n\nLast chapter.\n",
  "Book/Empty.md": "---\norder: 9\n---\n\n",
};

function mdFile(filePath) {
  return {
    path: filePath,
    basename: filePath.split("/").pop().replace(/\.md$/, ""),
    extension: "md",
  };
}

function fakeApp(files) {
  return {
    vault: { cachedRead: async (file) => RAW[file.path] },
    metadataCache: {
      getFirstLinkpathDest: (link) =>
        files.find((f) => f.path.replace(/\.md$/, "") === link || f.basename === link) ?? null,
      getFileCache: (file) =>
        /^---\norder: (\d+)/.test(RAW[file.path] ?? "")
          ? { frontmatter: { order: Number(RAW[file.path].match(/^---\norder: (\d+)/)[1]) } }
          : null,
    },
  };
}

test("parseMocChapterLinks keeps link order and drops aliases, anchors, embeds, duplicates, and fenced code", async () => {
  const { parseMocChapterLinks } = await loadTs("src/reader/book-source.ts");
  assert.deepEqual(parseMocChapterLinks(RAW["MOC.md"]), [
    "01 Intro",
    "02 Body",
    "Missing Note",
    "MOC",
    "Empty",
  ]);
});

test("VirtualBookSource (MOC) merges linked notes into one book with per-chapter file mapping", async () => {
  const { VirtualBookSource } = await loadTs("src/reader/book-source.ts");
  const files = [
    mdFile("MOC.md"),
    mdFile("Book/01 Intro.md"),
    mdFile("Book/02 Body.md"),
    mdFile("Book/03 End.md"),
    mdFile("Book/Empty.md"),
  ];
  const moc = files[0];
  const source = new VirtualBookSource(fakeApp(files), "moc", moc);

  assert.equal(source.id, "moc:MOC.md");
  assert.equal(source.title, "MOC");
  assert.equal(source.primaryFile, moc);

  const split = await source.load(TARGETS);
  // Missing link, duplicate, self-link, embed, and empty note are all skipped;
  // short consecutive notes pack into one continuous multi-section chapter.
  assert.equal(split.chapters.length, 1);
  assert.deepEqual(source.getFiles().map((f) => f.path), ["Book/01 Intro.md", "Book/02 Body.md"]);

  const sections = source.getSections(0);
  assert.equal(sections.length, 2);
  assert.equal(sections[0].sourcePath, "Book/01 Intro.md");
  assert.equal(sections[1].sourcePath, "Book/02 Body.md");
  assert.equal(sections[0].title, "01 Intro");
  assert.equal(sections[1].title, "02 Body");
  assert.equal(sections[0].bodyLineOffset, 3);
  assert.deepEqual(sections[0].footnotes.labels, ["1"]);
  assert.deepEqual(sections[1].footnotes.labels, []);
  assert.equal(sections[0].showInlineTitle, false);
  assert.equal(sections[1].showInlineTitle, true);

  // TOC headings from both notes map onto the packed chapter with per-section provenance
  assert.deepEqual(split.toc.map((e) => [e.text, e.chapter, e.filePath, e.headingInSection]), [
    ["01 Intro", 0, "Book/01 Intro.md", 0],
    ["Section A", 0, "Book/02 Body.md", 0],
    ["Section B", 0, "Book/02 Body.md", 1],
  ]);

  assert.equal(source.getSourcePath(0), "Book/01 Intro.md");
  assert.equal(source.resolveFile(0).path, "Book/01 Intro.md");
  assert.deepEqual(source.findChaptersForFile("Book/02 Body.md"), [0]);

  assert.equal(source.isRootFile(moc), true);
  assert.equal(source.isRootFile(mdFile("Book/02 Body.md")), false);
  assert.equal(source.matchesFile(mdFile("Book/02 Body.md")), true);
  assert.equal(source.matchesFile(mdFile("Book/03 End.md")), false);
});

test("VirtualBookSource (folder) orders notes by order frontmatter then natural path order", async () => {
  const { VirtualBookSource, sortFolderChapters } = await loadTs("src/reader/book-source.ts");
  const files = [
    mdFile("Book/10 End.md"),
    mdFile("Book/01 Intro.md"),
    mdFile("Book/02 Body.md"),
    { path: "Book/cover.png", basename: "cover", extension: "png" },
  ];
  const folder = { path: "Book", name: "Book", children: files };
  const source = new VirtualBookSource(fakeApp(files), "folder", folder);

  assert.equal(source.id, "folder:Book");
  assert.equal(source.title, "Book");
  assert.equal(source.primaryFile, null);

  const split = await source.load(TARGETS);
  // 01 Intro has `order: 1`; the rest fall back to natural order (02 before 10)
  assert.deepEqual(source.getFiles().map((f) => f.basename), ["01 Intro", "02 Body", "10 End"]);
  assert.equal(split.chapters.length, 1);
  assert.deepEqual(
    source.getSections(0).map((s) => s.sourcePath),
    ["Book/01 Intro.md", "Book/02 Body.md", "Book/10 End.md"]
  );

  // When combined notes exceed targets.pack, VirtualBookSource splits into multiple chapters
  const smallSplit = await source.load({ split: 160, pack: 80, chunk: 60 });
  assert.ok(smallSplit.chapters.length >= 2);
  assert.deepEqual(source.findChaptersForFile("Book/10 End.md"), [smallSplit.chapters.length - 1]);

  assert.deepEqual(
    sortFolderChapters([{ path: "a/2.md" }, { path: "a/10.md" }, { path: "a/1.md" }], () => null).map(
      (f) => f.path
    ),
    ["a/1.md", "a/2.md", "a/10.md"]
  );
});

test("virtual book ids round-trip through storage as moc:/folder: namespaces", async () => {
  const { toBookId, parseBookId } = await loadTs("src/storage.ts");
  for (const id of ["moc:MOC.md", "folder:Book"]) {
    assert.equal(toBookId(id), id);
    assert.deepEqual(parseBookId(id), { kind: id.split(":")[0], path: id.slice(id.indexOf(":") + 1) });
  }
});
