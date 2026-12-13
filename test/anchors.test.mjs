import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadAnchorsModule() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "reader", "anchors.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("anchorMatch resolves repeated quotes via prefix context and hint distance", async () => {
  const { anchorMatch } = await loadAnchorsModule();
  const haystack =
    "Alpha preamble. Repeated sentence on page one. Middle prose. Beta preamble. Repeated sentence on page one. Ending prose.";
  const anchor = {
    v: 1,
    quote: "Repeated sentence on page one.",
    prefix: "Beta preamble. ",
    hint: 0.5,
  };
  const hit = anchorMatch(haystack, anchor, 0.5);
  assert.ok(hit);
  assert.equal(hit.start, haystack.lastIndexOf("Repeated sentence on page one."));
  assert.equal(hit.context, "Beta preamble. ".length);
});

test("findAnchorChapter locates the right chapter after re-splitting", async () => {
  const { findAnchorChapter, anchorSourceText } = await loadAnchorsModule();
  const chapters = [
    "# One\n\nFirst chapter with [[note|linked label]] and ==highlight==.",
    "# Two\n\nSecond chapter with *emphasized passage* that we want to restore.",
    "# Three\n\nThird chapter.",
  ];
  const chars = chapters.map((c) => c.length);
  const charsBefore = [0, chars[0], chars[0] + chars[1]];
  const total = chars.reduce((a, b) => a + b, 0);
  const anchor = {
    v: 1,
    quote: "emphasized passage that we want to restore.",
    prefix: anchorSourceText("Second chapter with "),
    hint: 0.6,
  };
  const ch = findAnchorChapter(chapters, charsBefore, chars, total, anchor, 0.1);
  assert.equal(ch, 1);
});

test("findSourceLineForAnchor maps rendered anchor text back to Markdown line index", async () => {
  const { findSourceLineForAnchor } = await loadAnchorsModule();
  const lines = [
    "# Essay",
    "",
    "Opening paragraph with **bold** words.",
    "",
    "## Second Section",
    "",
    "Target paragraph containing [[Target|custom alias]] and ==mineral wash==.",
    "",
    "Closing remarks.",
  ];
  const anchor = {
    v: 1,
    quote: "Target paragraph containing custom alias and mineral wash.",
    prefix: "Second Section ",
    hint: 0.7,
  };
  const line = findSourceLineForAnchor(lines, anchor, 0);
  assert.equal(line, 6);
});

test("anchor relocation matrix achieves >= 90% hit rate under non-destructive edits", async () => {
  const { anchorMatch, anchorSourceText } = await loadAnchorsModule();
  const q = "潮位观测员每天清晨都会来到旧码头，仔细核对水位读数，再把当天的结果写进航海日志。";
  const intro = "沿岸记录。";
  const expand = "沿岸居民还保留着往年的记录。\n\n";
  const matrix = [
    [intro, expand.repeat(3) + intro],
    [intro, intro + expand.repeat(2)],
    [intro, intro, q, q, "旧附录已经过时。", ""],
    [intro, intro, q, q, "初稿。补记。", "补记。"],
    ["# 潮汐", "# 港口观测"],
    ["## 每日记录", "## 冬季记录"],
    ["乙港：", "甲港：" + q + "乙港："],
    ["实测值：", "旧版：" + q + "附录：" + q + "实测值："],
    [intro, intro, q, q.replace("清晨", "**清晨**")],
    [intro, intro, q.replace("码头", "*码头*"), q],
    [intro, intro, q.replace("水位", "[[潮汐|水位]]"), q.replace("水位", "[[潮汐|潮位]]")],
    ["[[港口|旧港]]", "[[港口|新港]]"],
    [intro, intro, 'She said "wait here".', 'She said “wait here”.'],
    [intro, intro, "Today's tide is low.", "Today’s tide is low."],
    [intro, intro, "Tide: steady, low.", "Tide：　steady，\nlow."],
    [intro, intro, q.replace("水位", "水立"), q],
    [intro, intro, q.replace("水位", "水平").replace("读数", "度数"), q],
    [intro, expand + intro, q, q, "船已靠岸。", "雾散了。船已靠岸。"],
    ["前言".repeat(10), "前言".repeat(95), q, q, "附注".repeat(20), "附注".repeat(20)],
    [intro, intro, "tide   chart", "tide　\nchart"],
  ];
  const misses = [];
  for (const [i, [before, after, old = q, edited = q, tail = "", newTail = tail]] of matrix.entries()) {
    // Keep raw whitespace in the last case to exercise original-offset mapping.
    const plain = i === 19 ? (s) => s : anchorSourceText;
    const quote = plain(old);
    const prefix = plain(before) + " ";
    const hint = prefix.length / (prefix.length + quote.length + tail.length);
    const head = plain(after) + " ";
    const result = anchorMatch(head + plain(edited) + newTail, { v: 1, quote, prefix, hint }, hint);
    if (result?.start !== head.length) {
      misses.push(i + 1);
    }
  }
  assert.equal(matrix.length, 20);
  const hits = matrix.length - misses.length;
  console.log(`[anchors-matrix] ${hits}/20 (${(hits * 5).toFixed(1)}%)`);
  assert.ok(hits >= 18, `missed scenarios: ${misses.join(", ")}`);
});

test("deleted passage does not relocate to unrelated prose", async () => {
  const { anchorMatch } = await loadAnchorsModule();
  const quote = "The harbour master recorded every arrival before closing the office.";
  const anchor = { v: 1, quote, prefix: "Log: ", hint: 0.4 };
  assert.equal(anchorMatch("Log: Sunday market opens at noon.", anchor), null);
  assert.equal(anchorMatch(quote.slice(0, 20) + "\n\n" + quote.slice(22), anchor), null);
});
