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
    plugins: [{ name: "stub", setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "stub" }));
      build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "module.exports = {}" }));
    } }],
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}


const { collectUniqueOutlinks, formatBacklinkMarginaliaEntries } = await loadTs("src/reader/link-marginalia.ts");
test("collects distinct prose links up to the limit", () => {
  assert.deepEqual(collectUniqueOutlinks("[[A|alias]] [[A#Heading]]\n~~~\n[[B]]\n~~~\n![[C]] [[D]] [[E]]", 2), ["A", "D"]);
  assert.deepEqual(formatBacklinkMarginaliaEntries([{ markdown: " first\nsecond ", line: 7 }]), [{ excerpt: "first second", line: 7 }]);
});
