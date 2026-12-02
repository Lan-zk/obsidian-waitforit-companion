import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadSearchModule() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "reader", "search.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("searchChapters finds cross-chapter hits with clean snippets and per-chapter ordinals", async () => {
  const { searchChapters } = await loadSearchModule();
  const chapters = [
    "# Chapter One\n\nMineral ink on warm paper<sup class=\"wf-reader-fn\" data-fn=\"1\">1</sup> keeps **Mineral** calm.",
    "# Chapter Two\n\nAnother [[Mineral|mineral]] wash here.",
  ];
  const chars = chapters.map((c) => c.length);
  const charsBefore = [0, chars[0]];
  const total = chars[0] + chars[1];

  const hits = searchChapters(chapters, charsBefore, chars, total, "mineral");
  assert.equal(hits.length, 3);
  assert.equal(hits[0].chapter, 0);
  assert.equal(hits[0].ordinal, 0);
  assert.equal(hits[1].chapter, 0);
  assert.equal(hits[1].ordinal, 1);
  assert.equal(hits[2].chapter, 1);
  assert.equal(hits[2].ordinal, 0);
  assert.ok(!hits[0].before.includes("<sup"), "footnote HTML markup must not pollute snippets");
});

test("searchChapters strips embed syntax, code fences, and six-color highlight sentinels consistently", async () => {
  const { searchChapters, normalizeChapterSearchText } = await loadSearchModule();
  const chapter = [
    "```ts",
    "const tsToken = 1;",
    "```",
    "![[diagram.png|400]]",
    "==🔴 Key pigment== inside [[Paper#Margin]]",
  ].join("\n\n");

  const plain = normalizeChapterSearchText(chapter);
  assert.ok(!plain.includes("diagram.png"), "image embed filename must not pollute searchable text");
  assert.ok(!plain.includes("🔴"), "Waitforit six-color highlight sentinel emoji must normalize out");
  assert.ok(plain.includes("Paper > Margin"), "subpath wikilinks must normalize to Title > Sub");
  assert.equal(searchChapters([chapter], [0], [chapter.length], chapter.length, "tsToken").length, 1);
  assert.equal(searchChapters([chapter], [0], [chapter.length], chapter.length, "Key pigment").length, 1);
});
