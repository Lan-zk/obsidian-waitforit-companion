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
