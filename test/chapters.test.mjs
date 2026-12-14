import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadModule(relPath) {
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

test("scanHeadings finds ATX and setext, skips nested fenced code", async () => {
  const { scanHeadings } = await loadModule("src/reader/chapters.ts");
  const lines = [
    "# Title ##",
    "",
    "````markdown",
    "```",
    "# still inside 4-backtick fence",
    "```",
    "````",
    "",
    "Setext heading",
    "===",
    "",
    "---",
    "",
    "- list",
    "text under list",
  ];
  const headings = scanHeadings(lines);
  assert.equal(headings.length, 2);
  assert.deepEqual(headings[0], { line: 0, level: 1, text: "Title" });
  assert.deepEqual(headings[1], { line: 8, level: 1, text: "Setext heading" });
});

test("setext underline after a blank line stays a thematic break", async () => {
  const { scanHeadings } = await loadModule("src/reader/chapters.ts");
  const headings = scanHeadings(["para", "", "---", "after"]);
  assert.equal(headings.length, 0);
});

test("CRLF notes detect headings and chunk paragraphs identically to LF", async () => {
  const { splitChapters, CHAPTER_TARGETS } = await loadModule("src/reader/chapters.ts");
  const lf = "# Chapter 1\n\nFirst paragraph.\n\n## Section 1.1\n\nSecond paragraph.";
  const crlf = lf.replace(/\n/g, "\r\n");
  const split = splitChapters(crlf, { ...CHAPTER_TARGETS, split: 10, pack: 200, chunk: 200 });
  assert.equal(split.toc.length, 2);
  assert.equal(split.toc[0].text, "Chapter 1");
  assert.equal(split.toc[0].line, 0);
  assert.equal(split.toc[1].text, "Section 1.1");
  assert.equal(split.toc[1].line, 4);
  assert.ok(!split.chapters[0].includes("\r"));
});

test("small note stays one chapter with full toc and cumulative offsets", async () => {
  const { splitChapters, CHAPTER_TARGETS } = await loadModule("src/reader/chapters.ts");
  const body = "# A\n\ntext\n\n## B\n\nmore";
  const split = splitChapters(body, { ...CHAPTER_TARGETS, split: 100 });
  assert.equal(split.chapters.length, 1);
  assert.equal(split.chapters[0], body);
  assert.deepEqual(split.charsBefore, [0]);
  assert.equal(split.totalChars, body.length);
  assert.deepEqual(
    split.toc.map((entry) => [entry.text, entry.chapter, entry.headingInChapter, entry.line]),
    [
      ["A", 0, 0, 0],
      ["B", 0, 1, 4],
    ]
  );
});

test("long heading-less note chunks by paragraph under target without splitting code fences", async () => {
  const { splitChapters, CHAPTER_TARGETS } = await loadModule("src/reader/chapters.ts");
  const paragraph = "word ".repeat(40).trim();
  const fencedWithBlankLine = "```ts\nconst a = 1;\n\nconst b = 2;\n```";
  const parts = Array.from({ length: 20 }, (_, i) => (i === 5 ? fencedWithBlankLine : paragraph));
  const body = parts.join("\n\n");
  const split = splitChapters(body, { ...CHAPTER_TARGETS, split: 600, chunk: 600 });
  assert.ok(split.chapters.length > 1);
  assert.equal(split.toc.length, 0);
  const fenceHolders = split.chapters.filter((ch) => ch.includes("const a = 1;"));
  assert.equal(fenceHolders.length, 1);
  assert.ok(fenceHolders[0].includes("const b = 2;\n```"));
});

test("consecutive small sections pack into shared blocks up to pack target", async () => {
  const { splitChapters, CHAPTER_TARGETS } = await loadModule("src/reader/chapters.ts");
  const section = (n) => `## ${n}\n\n${"text ".repeat(60).trim()}`;
  const body = Array.from({ length: 12 }, (_, i) => section(`S${i}`)).join("\n\n");
  const split = splitChapters(body, { ...CHAPTER_TARGETS, split: 1000, pack: 1000, chunk: 800 });
  assert.equal(split.chapters.length, 4);
  for (const chapter of split.chapters) {
    assert.match(chapter, /^## S\d/);
    assert.ok(chapter.length <= 1000);
  }
  assert.equal(split.toc.length, 12);
  assert.deepEqual(
    split.toc.slice(0, 4).map((entry) => [entry.text, entry.chapter, entry.headingInChapter]),
    [
      ["S0", 0, 0],
      ["S1", 0, 1],
      ["S2", 0, 2],
      ["S3", 1, 0],
    ]
  );
  const reassembled = split.chapters.join("\n\n").replace(/\s+/g, " ");
  const original = body.replace(/\s+/g, " ");
  assert.equal(reassembled, original);
});

test("a single oversized section chunks instead of blowing the budget", async () => {
  const { splitChapters, CHAPTER_TARGETS } = await loadModule("src/reader/chapters.ts");
  const body = `# Only heading\n\n${Array.from({ length: 20 }, () => "long paragraph. ".repeat(15).trim()).join("\n\n")}`;
  const split = splitChapters(body, { ...CHAPTER_TARGETS, split: 1000, pack: 1000, chunk: 1000 });
  assert.ok(split.chapters.length > 1);
  assert.deepEqual(
    split.toc.map((entry) => [entry.text, entry.chapter]),
    [["Only heading", 0]]
  );
});

test("adaptiveChapterTargets tightens blocks for slow layout rates and mobile", async () => {
  const { adaptiveChapterTargets } = await loadModule("src/reader/chapters.ts");
  const mobileDefault = adaptiveChapterTargets(0, true);
  assert.equal(mobileDefault.pack, 30_000);
  const slowDesktop = adaptiveChapterTargets(0.0008, false); // 16 / 0.0008 = 20_000
  assert.equal(slowDesktop.pack, 20_000);
  assert.equal(slowDesktop.split, 40_000);
  assert.equal(slowDesktop.chunk, 15_000);
  const fastDesktop = adaptiveChapterTargets(0.00001, false);
  assert.deepEqual(fastDesktop, adaptiveChapterTargets(0, false));
  const fastMobile = adaptiveChapterTargets(0.00001, true);
  assert.deepEqual(fastMobile, adaptiveChapterTargets(0, true));
});

test("extractFrontmatter reports exact stripped line count", async () => {
  const { extractFrontmatter, hasMatchingLeadingH1 } = await loadModule("src/reader/chapters.ts");
  const extracted = extractFrontmatter("---\r\ntitle: Essay\r\ntags: [a]\r\n---\r\n# Essay\n\nBody");
  assert.equal(extracted.lineOffset, 4);
  assert.equal(extracted.body, "# Essay\n\nBody");
  assert.equal(hasMatchingLeadingH1(extracted.body, "essay"), true);
});

test("scanHeadings strips inline Markdown syntax and footnote superscripts from TOC labels", async () => {
  const { scanHeadings, cleanHeadingLabel } = await loadModule("src/reader/chapters.ts");
  const headings = scanHeadings([
    "# **Bold** and `code` heading<sup class=\"wf-reader-fn\" data-fn=\"1\">1</sup>",
    "## [[Long Path/Note|Alias]] & [Ext](https://example.com) ==🔴 Accent==",
    "### [[Note#Subheading]] _italics_ snake_case_ok",
  ]);
  assert.deepEqual(
    headings.map((h) => h.text),
    [
      "Bold and code heading",
      "Alias & Ext 🔴 Accent",
      "Note > Subheading italics snake_case_ok",
    ]
  );
  assert.equal(cleanHeadingLabel("~~Old~~ Title"), "Old Title");
});
