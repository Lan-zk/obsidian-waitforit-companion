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


const { extractReferenceMap, findInlineCitationMatches } = await loadTs("src/reader/ai-citations.ts");
test("matches only known numeric citations in prose", () => {
  const refs = extractReferenceMap("正文 [1]\n\n## 参考文献\n1. 来源甲\n续行\n[2]: 来源乙");
  assert.deepEqual([...refs], [["1", "来源甲 续行"], ["2", "来源乙"]]);
  const text = "[1] [1, 2] [1][2] [3] [1, 3] [1](url) ![1](url) [text][1] [^1] [ ] [x]";
  assert.deepEqual(findInlineCitationMatches(text, refs).map(m => [text.slice(m.start, m.end), m.keys]),
    [["[1]", ["1"]], ["[1, 2]", ["1", "2"]], ["[1][2]", ["1", "2"]]]);
  assert.deepEqual(findInlineCitationMatches(text, extractReferenceMap("正文 [1]\n1. 清单")), []);
  assert.deepEqual([...extractReferenceMap("正文\n\n[1] A\n[2]: B")], [["1", "A"], ["2", "B"]]);
});
