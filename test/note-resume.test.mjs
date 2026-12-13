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


const { computeScrollRatio, computeRestoreScrollTop } = await loadTs("src/reader/note-resume.ts");
test("restores proportional scroll across viewport sizes and clamps invalid ranges", () => {
  assert.equal(computeScrollRatio(250, 600, 100), 0.5);
  assert.equal(computeRestoreScrollTop(0.5, 900, 100), 400);
  assert.equal(computeRestoreScrollTop(2, 900, 100), 800);
  assert.equal(computeScrollRatio(-20, 600, 100), 0);
  assert.equal(computeScrollRatio(20, 100, 100), 0);
  assert.equal(computeRestoreScrollTop(NaN, 900, 100), 0);
});
