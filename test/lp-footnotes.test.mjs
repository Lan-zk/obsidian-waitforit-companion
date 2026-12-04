import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadFootnotesModule() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "reader", "footnotes.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("formatFootnotePreviewSnippet strips links/formatting and truncates cleanly", async () => {
  const { formatFootnotePreviewSnippet } = await loadFootnotesModule();
  const out = formatFootnotePreviewSnippet(
    "See [[Target Note|Alias]] and *emphasized* [site](https://example.com) for context.",
    40
  );
  assert.ok(!out.includes("[[") && !out.includes("https://"));
  assert.ok(out.length <= 40);
  assert.ok(out.startsWith("See Alias and emphasized site"));
});

test("scanLivePreviewFootnoteRefs ignores YAML, code fences, and inline code", async () => {
  const { parseFootnoteMeta, scanLivePreviewFootnoteRefs } = await loadFootnotesModule();
  const raw = [
    "---",
    "note: [^1]",
    "---",
    "Visible line[^1] and `[^1]`.",
    "",
    "```md",
    "Inside fence[^1]",
    "```",
    "",
    "[^1]: Real definition.",
  ].join("\n");

  const body = raw.split("\n").slice(3).join("\n");
  const meta = parseFootnoteMeta(body);
  const refs = scanLivePreviewFootnoteRefs(raw, meta);
  assert.deepEqual(Array.from(refs.keys()), [4]);
  assert.equal(refs.get(4)?.[0]?.label, "1");
});

test("prose horizontal rules, definition-line self-refs, and jump lookup behave cleanly", async () => {
  const { parseFootnoteMeta, scanLivePreviewFootnoteRefs, findFootnoteDefinitionLine } =
    await loadFootnotesModule();
  const raw = [
    "---",
    "",
    "Paragraph referencing first[^a] after a thematic break.",
    "",
    "---",
    "",
    "Another line[^b] with second ref.",
    "",
    "[^a]: Note A referencing [^b].",
    "    Continuation line referencing [^b].",
    "[^b]: Note B body.",
  ].join("\n");

  const meta = parseFootnoteMeta(raw);
  const refs = scanLivePreviewFootnoteRefs(raw, meta);
  assert.deepEqual(Array.from(refs.keys()), [3, 7]);
  assert.equal(refs.get(3)?.[0]?.label, "a");
  assert.equal(refs.get(7)?.[0]?.label, "b");
  assert.equal(findFootnoteDefinitionLine(raw, "a"), 9);
  assert.equal(findFootnoteDefinitionLine(raw, "b"), 11);
  assert.equal(findFootnoteDefinitionLine(raw, "missing"), null);
});

test("src/editor/lp-footnotes bundles cleanly and exports createLpFootnoteExtension", async () => {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "editor", "lp-footnotes.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
    external: ["obsidian", "@codemirror/state", "@codemirror/view"],
  });
  const code = built.outputFiles[0].text;
  assert.ok(code.includes("createLpFootnoteExtension"), "expected createLpFootnoteExtension export");
});
