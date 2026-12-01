import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadChaptersModule() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "reader", "chapters.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("scanHeadings finds ATX and setext, skips fenced code", async () => {
  const { scanHeadings } = await loadChaptersModule();
  const lines = [
    "# Title",
    "",
    "```",
    "# not a heading",
    "```",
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
  assert.deepEqual(headings[1], { line: 6, level: 1, text: "Setext heading" });
});

test("setext underline after a blank line stays a thematic break", async () => {
  const { scanHeadings } = await loadChaptersModule();
  const headings = scanHeadings(["para", "", "---", "after"]);
  assert.equal(headings.length, 0);
});

test("small note stays one chapter with a full toc", async () => {
  const { splitChapters, CHAPTER_TARGETS } = await loadChaptersModule();
  const body = "# A\n\ntext\n\n## B\n\nmore";
  const split = splitChapters(body, { ...CHAPTER_TARGETS, split: 100 });
  assert.equal(split.chapters.length, 1);
  assert.equal(split.chapters[0], body);
  assert.deepEqual(
    split.toc.map((entry) => [entry.text, entry.chapter]),
    [["A", 0], ["B", 0]]
  );
});

test("long heading-less note chunks by paragraph under the target", async () => {
  const { splitChapters, CHAPTER_TARGETS } = await loadChaptersModule();
  const paragraph = "word ".repeat(40).trim(); // ~200 chars
  const body = Array.from({ length: 40 }, () => paragraph).join("\n\n"); // ~8k chars
  const split = splitChapters(body, { ...CHAPTER_TARGETS, split: 1000, chunk: 1000 });
  assert.ok(split.chapters.length > 1);
  for (const chapter of split.chapters) {
    assert.ok(chapter.length <= 1000 + paragraph.length);
  }
  assert.equal(split.toc.length, 0);
  assert.equal(split.chapters.join("\n\n").length > 0, true);
});

test("sections pack into blocks and never merge across headings", async () => {
  const { splitChapters, CHAPTER_TARGETS } = await loadChaptersModule();
  const section = (n) => `## ${n}\n\n${"text ".repeat(60).trim()}`; // ~300 chars
  const body = Array.from({ length: 12 }, (_, i) => section(`S${i}`)).join("\n\n");
  const split = splitChapters(body, { ...CHAPTER_TARGETS, split: 1000, pack: 1000, chunk: 800 });
  assert.ok(split.chapters.length >= 2, "sections should have been packed into several blocks");
  // Every packed chapter starts with its heading, not with the previous section's prose.
  for (const chapter of split.chapters) {
    assert.match(chapter, /^## S\d/);
  }
  assert.equal(split.toc.length, 12);
  assert.equal(split.chapters.length, new Set(split.toc.map((entry) => entry.chapter)).size);
  // Reassembly preserves all content.
  const reassembled = split.chapters.join("\n\n").replace(/\s+/g, " ");
  const original = body.replace(/\s+/g, " ");
  assert.equal(reassembled, original);
});

test("a single oversized section chunks instead of blowing the budget", async () => {
  const { splitChapters, CHAPTER_TARGETS } = await loadChaptersModule();
  const body = `# Only heading\n\n${"long paragraph. ".repeat(2000)}`; // ~30k chars, no headings after
  const split = splitChapters(body, { ...CHAPTER_TARGETS, split: 1000, pack: 1000, chunk: 1000 });
  assert.ok(split.chapters.length > 1);
  assert.deepEqual(
    split.toc.map((entry) => [entry.text, entry.chapter]),
    [["Only heading", 0]]
  );
});

test("stripFrontmatter removes a leading YAML block only", async () => {
  const { stripFrontmatter } = await loadChaptersModule();
  assert.equal(stripFrontmatter("---\ntitle: x\n---\nbody"), "body");
  assert.equal(stripFrontmatter("para\n\n---\nnot frontmatter"), "para\n\n---\nnot frontmatter");
});
