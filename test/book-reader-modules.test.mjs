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
              export class Notice {}
              export class TFile {}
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

test("createBookmarkEntry, findNearbyBookmark, and computeChapterStepTarget behave accurately", async () => {
  const { createBookmarkEntry, findNearbyBookmark, computeChapterStepTarget } =
    await loadTsWithObsidianStub("src/reader/navigation.ts");

  const bm1 = createBookmarkEntry({
    label: "Ch.1 Sec A (20%)",
    chapterIndex: 0,
    pageRatio: 0.2,
    anchor: { v: 1, quote: "Opening thesis line", prefix: "", hint: 0.2 },
    createdAt: 1000,
  });
  const nearby = findNearbyBookmark([bm1], 0, 0.22);
  assert.equal(nearby?.id, bm1.id);
  assert.equal(findNearbyBookmark([bm1], 0, 0.7), null);

  const toc = [
    { chapter: 0, level: 1, line: 0, text: "One", headingInChapter: 0 },
    { chapter: 0, level: 2, line: 20, text: "One.A", headingInChapter: 1 },
    { chapter: 1, level: 1, line: 0, text: "Two", headingInChapter: 0 },
  ];

  // Forward steps through TOC entries sequentially
  assert.deepEqual(
    computeChapterStepTarget({
      direction: 1,
      chapterIndex: 0,
      chapterCount: 2,
      page: 1,
      toc,
      currentTocIndex: 0,
      currentHeadingPage: 0,
    }),
    { kind: "heading", entry: toc[1] }
  );

  // Backward from mid-section jumps to section start first
  assert.deepEqual(
    computeChapterStepTarget({
      direction: -1,
      chapterIndex: 0,
      chapterCount: 2,
      page: 4,
      toc,
      currentTocIndex: 1,
      currentHeadingPage: 2,
    }),
    { kind: "page", page: 2 }
  );

  // Backward when already at section start moves to previous TOC section
  assert.deepEqual(
    computeChapterStepTarget({
      direction: -1,
      chapterIndex: 0,
      chapterCount: 2,
      page: 2,
      toc,
      currentTocIndex: 1,
      currentHeadingPage: 2,
    }),
    { kind: "heading", entry: toc[0] }
  );
});

test("countReadableWords counts English words and CJK characters accurately", async () => {
  const { countReadableWords } = await loadTsWithObsidianStub("src/reader/overlays.ts");
  const sample = [
    "---",
    "title: Ignore Frontmatter Words",
    "---",
    "",
    "Hello world! 这是中文正文。",
    "",
    "```ts",
    "const ignoredCode = 123;",
    "```",
  ].join("\n");
  assert.equal(countReadableWords(sample), 8); // Hello, world + 6 CJK chars ("这是中文正文" = 6)
});

test("clampLightboxScale and stepLightboxScale bound zoom smoothly", async () => {
  const { clampLightboxScale, stepLightboxScale } = await loadTsWithObsidianStub("src/reader/lightbox.ts");
  assert.equal(clampLightboxScale(0.1), 0.5);
  assert.equal(clampLightboxScale(9), 4);
  assert.equal(clampLightboxScale(1.25), 1.25);
  assert.ok(stepLightboxScale(1, -120) > 1);
  assert.ok(stepLightboxScale(1, 120) < 1);
});

test("computeReadingPace filters skims, idle gaps, backward turns, and jumps; estimate projects remainder", async () => {
  const { computeReadingPace, estimateRemainingMinutes } = await loadTsWithObsidianStub("src/reader/navigation.ts");

  assert.equal(computeReadingPace([]), null);
  assert.equal(computeReadingPace([{ t: 0, g: 0.1 }]), null);

  const healthy = [{ t: 0, g: 0.1 }, { t: 10000, g: 0.12 }];
  assert.equal(computeReadingPace(healthy), (0.12 - 0.1) / 10000);

  const noisy = [
    { t: 0, g: 0.1 },
    { t: 1000, g: 0.11 },        // skim: gap < 2s
    { t: 11000, g: 0.12 },       // counted: 10s, +0.01
    { t: 211000, g: 0.2 },       // idle: gap > 180s
    { t: 221000, g: 0.19 },      // backward
    { t: 231000, g: 0.6 },       // jump: delta > 0.25
    { t: 241000, g: 0.62 },      // counted: 10s, +0.02
  ];
  assert.equal(computeReadingPace(noisy), ((0.12 - 0.11) + (0.62 - 0.6)) / 20000);

  assert.equal(estimateRemainingMinutes(0.5, null), null);
  assert.equal(estimateRemainingMinutes(0.5, 0), null);
  assert.equal(estimateRemainingMinutes(1, 0.001), 0);
  assert.equal(estimateRemainingMinutes(0.75, 0.001), 0.25 / 0.001 / 60000);
});

test("extractMentionExcerpt finds the first prose paragraph linking a book and skips fenced code", async () => {
  const { extractMentionExcerpt, lineLinkTargets } = await loadTsWithObsidianStub("src/reader/backlinks.ts");

  assert.deepEqual(lineLinkTargets("See [[Folder/Book|alias]] and [[Book#Heading]] and ![[Embed]]"), [
    "Folder/Book",
    "Book",
  ]);

  const raw = [
    "---",
    "title: Reference note",
    "---",
    "",
    "```md",
    "[[Book]] inside code is ignored",
    "```",
    "",
    "A paragraph that opens with context",
    "and cites [[Folder/Book|the book]] mid-sentence.",
    "",
    "A later paragraph links [[Book]] again.",
  ].join("\n");

  const excerpt = extractMentionExcerpt(raw, new Set(["Book"]));
  assert.equal(excerpt, "A paragraph that opens with context and cites the book mid-sentence.");
  assert.equal(extractMentionExcerpt(raw, new Set(["Other"])), null);
  assert.equal(extractMentionExcerpt("No links here.", new Set(["Book"])), null);
  assert.equal(extractMentionExcerpt(raw, new Set(["Book"]), 20), "A paragraph that op…");
});
