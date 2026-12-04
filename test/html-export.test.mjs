import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadHtmlExport() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "export", "html-book.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
    plugins: [
      {
        name: "obsidian-stub",
        setup(build) {
          build.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "obsidian-stub" }));
          build.onLoad({ filter: /.*/, namespace: "obsidian-stub" }, () => ({
            contents: `
              export class Component { unload() {} }
              export class Notice {}
              export class TFile {}
              export const MarkdownRenderer = { render: async () => {} };
              export function normalizePath(p) { return p.replace(/\\\\/g, "/").replace(/\\/+/g, "/").replace(/^\\/+|\\/+$/g, ""); }
            `,
            loader: "js",
          }));
        },
      },
    ],
  });
  const code = built.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`);
}

test("assembleHtmlBook emits a standalone print-ready page with escaped prose and anatomy", async () => {
  const { assembleHtmlBook } = await loadHtmlExport();
  const html = assembleHtmlBook({
    title: "Paper <Book>",
    chapters: [
      { title: "Chapter One", html: "<p>Ink &amp; paper</p>" },
      { title: "", html: "<p>Second block</p>" },
    ],
    digest: [{ heading: "Chapter One", quote: "Quoted line", note: "Reflection", badge: "yellow" }],
    digestTitle: "Annotations digest",
  });

  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes("<title>Paper &lt;Book&gt;</title>"));
  assert.ok(html.includes("<h2>Chapter One</h2>"));
  assert.ok(html.includes("<p>Ink &amp; paper</p>"));
  assert.ok(html.includes("<p>Second block</p>"));
  assert.ok(html.includes("@media print"));
  assert.ok(html.includes("break-before: page"));
  assert.ok(html.includes("Annotations digest"));
  assert.ok(html.includes("Quoted line"));
  assert.ok(html.includes("Reflection"));
});

test("collectDigestItems keeps quoted/annotated records and labels their kind", async () => {
  const { collectDigestItems } = await loadHtmlExport();
  const items = collectDigestItems(
    [
      { kind: "highlight", color: "green", heading: "Deep Dive", quote: "Green quote", noteText: null },
      { kind: "note", color: null, heading: null, quote: "", noteText: "Margin thought" },
      { kind: "highlight", color: "red", heading: "Skipped", quote: "", noteText: "  " },
    ],
    "Overview"
  );
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], { heading: "Deep Dive", quote: "Green quote", note: "", badge: "green" });
  assert.deepEqual(items[1], { heading: "Overview", quote: "", note: "Margin thought", badge: "note" });
});
