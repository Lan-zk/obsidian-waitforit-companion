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
