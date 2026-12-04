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
  // Missing link, duplicate, self-link, embed, and empty note are all skipped
  assert.equal(split.chapters.length, 2);
  assert.deepEqual(source.getFiles().map((f) => f.path), ["Book/01 Intro.md", "Book/02 Body.md"]);
  assert.equal(split.totalChars, split.chars[0] + split.chars[1]);
  assert.equal(split.charsBefore[1], split.chars[0]);

  // TOC headings from the second note are remapped onto the merged chapter index
  assert.deepEqual(split.toc.map((e) => [e.text, e.chapter]), [
    ["01 Intro", 0],
    ["Section A", 1],
    ["Section B", 1],
  ]);

  assert.equal(source.getSourcePath(0), "Book/01 Intro.md");
  assert.equal(source.resolveFile(1).path, "Book/02 Body.md");
  assert.equal(source.getChapterTitle(1), "02 Body");
  assert.equal(source.getBodyLineOffset(0), 3);
  assert.deepEqual(source.getFootnotes(0)?.labels, ["1"]);
  assert.deepEqual(source.getFootnotes(1)?.labels, []);
  assert.equal(source.shouldShowInlineTitle(0), false);
  assert.equal(source.shouldShowInlineTitle(1), true);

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
  assert.equal(split.chapters.length, 3);
  assert.equal(source.getSourcePath(2), "Book/10 End.md");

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
