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
              export class Component { load() {} unload() {} }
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

test("assembleHtmlBook emits standalone print-ready HTML5 with TOC, sidenotes CSS, and dark mode", async () => {
  const { assembleHtmlBook } = await loadHtmlExport();
  const html = assembleHtmlBook({
    title: "Paper <Book>",
    lang: "en",
    chapters: [
      { id: "ch-0", title: "Chapter One", html: "<p>Ink &amp; paper</p>" },
      { id: "ch-1", title: "Chapter Two", html: "<p>Second block</p>" },
    ],
    digest: [{ heading: "Chapter One", quote: "Quoted line", note: "Reflection", badge: "Celadon green" }],
    digestTitle: "Annotations digest",
  });

  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes('<html lang="en">'));
  assert.ok(html.includes("<title>Paper &lt;Book&gt;</title>"));
  assert.ok(html.includes('<nav class="toc">'));
  assert.ok(html.includes('<a href="#ch-0">Chapter One</a>'));
  assert.ok(html.includes("<h2>Chapter One</h2>"));
  assert.ok(html.includes("<p>Ink &amp; paper</p>"));
  assert.ok(html.includes('.callout[data-callout="margin"]'));
  assert.ok(html.includes('mark[data-highlight="purple"]'));
  assert.ok(html.includes("@media (prefers-color-scheme: dark)"));
  assert.ok(html.includes("@media print"));
  assert.ok(html.includes("break-before: page"));
  assert.ok(html.includes("Annotations digest"));
  assert.ok(html.includes("Quoted line"));
  assert.ok(html.includes("Reflection"));
});

test("collectDigestItems keeps quoted/annotated records and localizes badges", async () => {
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
  assert.equal(items[0].heading, "Deep Dive");
  assert.equal(items[0].quote, "Green quote");
  assert.ok(items[0].badge.length > 0);
  assert.equal(items[1].heading, "Overview");
  assert.equal(items[1].note, "Margin thought");
  assert.ok(items[1].badge.length > 0);
});

test("serializeHtmlNode emits clean HTML5 void tags and escaped attributes/text", async () => {
  const { serializeHtmlChildren } = await loadHtmlExport();
  const fakeRoot = {
    childNodes: [
      { nodeType: 3, textContent: "Hello <world> & " },
      {
        nodeType: 1,
        tagName: "BR",
        attributes: [],
        childNodes: [],
      },
      {
        nodeType: 1,
        tagName: "SPAN",
        attributes: [{ name: "data-q", value: 'a"b' }],
        childNodes: [{ nodeType: 3, textContent: "ok" }],
      },
      {
        nodeType: 1,
        tagName: "SCRIPT",
        attributes: [],
        childNodes: [{ nodeType: 3, textContent: "alert(1)" }],
      },
    ],
  };
  const out = serializeHtmlChildren(fakeRoot);
  assert.equal(out, 'Hello &lt;world&gt; &amp; <br><span data-q="a&quot;b">ok</span>');
});
