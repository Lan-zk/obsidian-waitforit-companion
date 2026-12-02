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

test("prepareFootnotes preserves line numbers and replaces inline refs outside code", async () => {
  const { prepareFootnotes, renderFootnoteMarkdown } = await loadFootnotesModule();
  const source = [
    "# Intro",
    "",
    "Claim one[^alpha] and code `[^alpha]` stay distinct.",
    "",
    "```md",
    "[^alpha]: fake inside fence",
    "```",
    "",
    "## Second Chapter",
    "",
    "Second claim[^beta].",
    "",
    "[^alpha]: First footnote line one",
    "    continuation paragraph.",
    "",
    "[^beta]: Refers back to[^alpha].",
  ].join("\n");

  const prep = prepareFootnotes(source);
  const outLines = prep.body.split("\n");
  // Line count and heading line index must stay invariant!
  assert.equal(outLines.length, source.split("\n").length);
  assert.equal(outLines[8], "## Second Chapter");

  assert.ok(outLines[2].includes('<sup class="wf-reader-fn" data-fn="1" role="button" tabindex="0">1</sup>'));
  assert.ok(outLines[2].includes("`[^alpha]`"));
  assert.ok(outLines[10].includes('<sup class="wf-reader-fn" data-fn="2" role="button" tabindex="0">2</sup>'));
  assert.deepEqual(prep.labels, ["alpha", "beta"]);
  assert.match(prep.notes.get("alpha"), /First footnote line one\ncontinuation paragraph\./);

  const nestedPopoverMd = renderFootnoteMarkdown("beta", prep.notes, prep.order, prep.labels);
  assert.ok(nestedPopoverMd.includes('data-fn="1"'));
});
