import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadTsWithObsidianStub(relPath) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, relPath)],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
    plugins: [
      {
        name: "obsidian-stub",
        setup(build) {
          build.onResolve({ filter: /^obsidian$/ }, () => ({
            path: "obsidian",
            namespace: "obsidian-stub",
          }));
          build.onLoad({ filter: /.*/, namespace: "obsidian-stub" }, () => ({
            contents: `
              export class Component {}
              export const MarkdownRenderer = { render: async () => {} };
              export const Platform = { isDesktop: true, isMobile: false };
              export class Scope { register() {} }
              export function parseLinktext(s) { return { path: s, subpath: "" }; }
              export function setIcon() {}
            `,
            loader: "js",
          }));
        },
      },
    ],
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("SingleFileBookSource loads frontmatter, footnotes, chapters, and resolves metadata", async () => {
  const { SingleFileBookSource } = await loadTsWithObsidianStub("src/reader/book-source.ts");
  const fakeFile = { path: "notes/sample.md", basename: "sample" };
  let modifyCb = null;
  const fakeApp = {
    vault: {
      cachedRead: async () => "---\ntitle: Demo\n---\n\nBody paragraph[^1].\n\n[^1]: Footnote text\n",
      on: (_evt, cb) => {
        modifyCb = cb;
        return { id: "ref-1" };
      },
      offref: () => {
        modifyCb = null;
      },
    },
  };

  const source = new SingleFileBookSource(fakeApp, fakeFile);
  assert.equal(source.id, "file:notes/sample.md");
  assert.equal(source.title, "sample");

  const split = await source.load({ split: 120000, pack: 60000, chunk: 45000 });
  assert.equal(split.chapters.length, 1);
  assert.equal(source.getChapters().length, 1);
  assert.equal(source.getBodyLineOffset(0), 3);
  assert.equal(source.resolveFile(0), fakeFile);
  assert.equal(source.shouldShowInlineTitle(0), true);
  assert.ok(source.getFootnotes(0)?.labels.includes("1"));

  let modifiedCalled = 0;
  const unsub = source.onModify(() => {
    modifiedCalled++;
  });
  modifyCb?.({ path: "other.md" });
  assert.equal(modifiedCalled, 0);
  modifyCb?.(fakeFile);
  assert.equal(modifiedCalled, 1);
  unsub();
  assert.equal(modifyCb, null);
});

test("computeColumnMetrics switches cleanly between two-page spread and narrow single-page", async () => {
  const { computeColumnMetrics } = await loadTsWithObsidianStub("src/reader/paginator.ts");

  const wide = computeColumnMetrics({
    viewportWidth: 1280,
    viewportHeight: 800,
    columnGap: 48,
    mode: "auto",
    fontScale: 1,
    isDesktop: true,
  });
  assert.equal(wide.columns, 2);
  assert.equal(wide.canSpread, true);
  assert.equal(wide.singlePad, 0);
  assert.equal(wide.pageHeight, 720);

  const narrow = computeColumnMetrics({
    viewportWidth: 390,
    viewportHeight: 740,
    columnGap: 0,
    mode: "auto",
    fontScale: 1,
    isDesktop: false,
  });
  assert.equal(narrow.columns, 1);
  assert.equal(narrow.canSpread, false);
  assert.equal(narrow.singlePad, 0);

  const tabletSingle = computeColumnMetrics({
    viewportWidth: 740,
    viewportHeight: 900,
    columnGap: 32,
    mode: "single",
    fontScale: 1,
    isDesktop: true,
  });
  assert.equal(tabletSingle.columns, 1);
  assert.equal(tabletSingle.singlePad, 28);
});

test("computePinchScale snaps to 0.05 increments within [0.7, 1.6]", async () => {
  const { computePinchScale } = await loadTsWithObsidianStub("src/reader/gestures.ts");
  assert.equal(computePinchScale(1.0, 100, 113), 1.15);
  assert.equal(computePinchScale(1.0, 100, 300), 1.6);
  assert.equal(computePinchScale(1.0, 100, 20), 0.7);
});
