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

test("normalizeTocRows normalizes minimum heading level to depth 0 and caps at 4", async () => {
  const { normalizeTocRows } = await loadModule("src/reader/toc-ui.ts");

  const rows = normalizeTocRows(
    [
      { text: "Chapter", level: 2 },
      { text: "Sub", level: 3 },
      { text: "", level: 6 },
    ],
    "Untitled section"
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map((r) => [r.depth, r.label]),
    [
      [0, "Chapter"],
      [1, "Sub"],
      [4, "Untitled section"],
    ]
  );
});

test("findActiveHeadingIndex locates active heading from scroll top line", async () => {
  const { findActiveHeadingIndex } = await loadModule("src/reader/toc-ui.ts");

  assert.equal(findActiveHeadingIndex([], 10), -1);

  const headings = [{ line: 5 }, { line: 24 }, { line: 80 }];
  assert.equal(findActiveHeadingIndex(headings, 0), 0);
  assert.equal(findActiveHeadingIndex(headings, 5), 0);
  assert.equal(findActiveHeadingIndex(headings, 23), 0);
  assert.equal(findActiveHeadingIndex(headings, 24), 1);
  assert.equal(findActiveHeadingIndex(headings, 60), 1);
  assert.equal(findActiveHeadingIndex(headings, 150), 2);
});

test("buildRailTicks downsamples ultra-long heading lists and prioritizes shallower headings", async () => {
  const { normalizeTocRows, buildRailTicks, findActiveRailTickIndex, MAX_RAIL_TICKS } =
    await loadModule("src/reader/toc-ui.ts");

  const smallRows = normalizeTocRows(
    [
      { text: "One", level: 1 },
      { text: "Two", level: 2 },
    ],
    "Untitled"
  );
  const smallTicks = buildRailTicks(smallRows);
  assert.equal(smallTicks.length, 2);
  assert.equal(smallTicks[1].startIndex, 1);

  const manyHeadings = Array.from({ length: 400 }, (_, i) => ({
    text: `Heading ${i}`,
    level: i % 10 === 4 ? 1 : 3,
  }));
  const largeRows = normalizeTocRows(manyHeadings, "Untitled");
  const ticks = buildRailTicks(largeRows);
  assert.equal(ticks.length, MAX_RAIL_TICKS);
  assert.equal(ticks[0].startIndex, 0);
  assert.equal(ticks[ticks.length - 1].endIndex, 399);

  // Every bucket picks an H1 (depth 0) when that bucket contains an H1.
  for (const tick of ticks) {
    const hasH1 = largeRows
      .slice(tick.startIndex, tick.endIndex + 1)
      .some((r) => r.depth === 0);
    if (hasH1) {
      assert.equal(tick.row.depth, 0);
    }
  }

  const owned = findActiveRailTickIndex(ticks, 250);
  assert.ok(owned >= 0 && owned < ticks.length);
  assert.ok(250 >= ticks[owned].startIndex && 250 <= ticks[owned].endIndex);
});

test("computeWaveWeights and findNearestTickIndex produce smooth cosine falloff", async () => {
  const { computeWaveWeights, findNearestTickIndex } = await loadModule("src/reader/toc-ui.ts");

  const centers = [100, 120, 140, 160, 220];
  assert.equal(findNearestTickIndex(centers, 138), 2);

  const weights = computeWaveWeights(centers, 140, 50);
  assert.equal(weights[2], 1);
  assert.ok(weights[1] > 0.5 && weights[1] < 1);
  assert.equal(weights[1], weights[3]);
  assert.ok(weights[0] > 0 && weights[0] < weights[1]);
  assert.equal(weights[4], 0);
});

test("extractSectionExcerpt skips fences/markers, strips Markdown, and bounds scanning", async () => {
  const { extractSectionExcerpt } = await loadModule("src/reader/toc-ui.ts");

  const lines = [
    "# Chapter One",
    "",
    "```ts",
    "const ignored = true;",
    "```",
    "> [!note] Callout lead",
    "- First **bold** item with [[Page|alias]] and [^fn1].",
    "Second sentence continues cleanly.",
    "",
    "Second paragraph ignored.",
    "## Empty Parent",
    "### Nested Child",
    "Nested prose starts here.",
    "## Truly Empty",
    "## Next Sibling",
  ];
  const readLine = (idx) => lines[idx];

  const first = extractSectionExcerpt(readLine, lines.length, 0, { headingLevel: 1 });
  assert.equal(first.isMuted, false);
  assert.match(first.text, /^Callout lead First bold item with alias/);
  assert.doesNotMatch(first.text, /const ignored/);
  assert.doesNotMatch(first.text, /\[\^fn1\]/);
  assert.doesNotMatch(first.text, /Second paragraph ignored/);

  const nested = extractSectionExcerpt(readLine, lines.length, 10, { headingLevel: 2 });
  assert.equal(nested.isMuted, false);
  assert.equal(nested.text, "↳ Nested Child — Nested prose starts here.");

  const empty = extractSectionExcerpt(readLine, lines.length, 13, {
    headingLevel: 2,
    emptyText: "Empty",
  });
  assert.equal(empty.isMuted, true);
  assert.equal(empty.text, "Empty");
});
