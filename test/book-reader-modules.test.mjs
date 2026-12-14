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
              export const TFile = globalThis.WaitforitTestFile ?? class {};
              export const MarkdownRenderer = { render: async () => {} };
              export const Platform = { isDesktop: true, isMobile: false };
              export class Scope {
                bindings = new Map();
                register(mods, key, run) { this.bindings.set([...mods, key].join("+"), run); }
              }
              export class Modal {}
              export function normalizePath(path) { return path; }
              export const Keymap = { isModEvent: () => false };
              export function getLinkpath(s) { return s.split("#")[0]; }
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

test("reading pace uses bounded character samples and a cross-book EMA", async () => {
  const { updateReadingCpm, remainingReadingLabel } = await loadTsWithObsidianStub("src/reader/reading-pace.ts");
  assert.equal(updateReadingCpm(undefined, 400, 24000), 1000);
  assert.equal(updateReadingCpm(1000, 600, 20000), 1160);
  for (const [chars, ms] of [[400, 1199], [1000, 300001], [199, 15000], [20001, 250000],
    [300, 1200], [200, 100000], [NaN, 20000]]) {
    assert.equal(updateReadingCpm(1000, chars, ms), 1000);
  }
  assert.equal(remainingReadingLabel(undefined, 0, 1000), null);
  assert.equal(remainingReadingLabel(12000, 0, undefined), "≈ 10 min left");
  assert.equal(remainingReadingLabel(12000, 1, 1000), null);
  assert.equal(remainingReadingLabel(12000, 0, 1000), "≈ 12 min left");
});

test("normal and virtual books display saved pace on page one, and only forward turns sample", async (context) => {
  const { ReaderNavigation } = await loadTsWithObsidianStub("src/reader/navigation.ts");
  let book = "file:Book.md";
  let page = 0;
  let chapter = 0;
  let now = 0;
  const originalNow = Date.now;
  Date.now = () => now;
  context.after(() => { Date.now = originalNow; });
  const samples = [];
  const nav = new ReaderNavigation({
    app: { workspace: { requestSaveLayout() {} } },
    plugin: {
      settings: { showRemainingReadingTime: true },
      getReadingCpm: () => 1000,
      noteReadingSpeed: (...args) => samples.push(args),
      saveReadingPosition() {},
    },
    getSource: () => ({ id: book }),
    getSplit: () => ({ totalChars: 12000, chars: [6000, 6000], charsBefore: [0, 6000], chapters: ["A", "B"] }),
    getChapterIndex: () => chapter,
    getPage: () => page,
    setPage: (value) => { page = value; },
    getTotalPages: () => 6,
    getPageStride: () => 0,
    isMeasured: () => true,
    dismissTurnPopovers() {}, applyTransform() {}, updateStatus() {}, schedulePrefetch() {},
    renderChapter: async (value) => { chapter = value; page = 0; },
  });
  assert.equal(nav.getRemainingLabel(), "≈ 12 min left");
  book = "folder:Books";
  assert.equal(nav.getRemainingLabel(), "≈ 12 min left");
  nav.startReadingPage();
  now += 60000;
  await nav.goNext();
  assert.deepEqual(samples, [[1000, 60000]]);
  now += 60000;
  await nav.goPrevious();
  now += 60000;
  nav.goTo(1); // An adjacent TOC/search jump is still a jump.
  now += 60000;
  nav.goTo(5, false, false, true); // Even gestures cannot sample multi-page jumps.
  assert.equal(samples.length, 1);
  now += 60000;
  await nav.goNext();
  assert.deepEqual(samples[1], [1000, 60000]);
  assert.equal(nav.getRemainingLabel(), "≈ 6 min left");
});

test("mention passages follow resolved metadata and keep the citing line and Markdown", async () => {
  const { extractMentionPassages, balanceMentionColumns, withoutEmbeds } =
    await loadTsWithObsidianStub("src/reader/backlinks.ts");
  const lines = ["---", "book: '[[Book]]'", "---", "", "**Context**",
    "with [[Books/Book#Start|the book]] and [[Books/Book]].", "", "- Parent", "  - ![[Books/Book]]"];
  const raw = lines.join("\r\n");
  const offset = (line) => lines.slice(0, line).join("\r\n").length + (line ? 2 : 0);
  const location = (line, col) => ({ line, col, offset: offset(line) + col });
  const span = (from, to = from, col = 0, end = lines[to].length) => ({
    start: location(from, col), end: location(to, end),
  });
  const meta = {
    links: [
      { link: "Book", position: span(1, 1, 7) },
      { link: "Books/Book#Start", position: span(5, 5, 5, 32) },
      { link: "Books/Book", position: span(5, 5, 37, 50) },
    ],
    embeds: [{ link: "Books/Book", position: span(8, 8, 4) }],
    sections: [{ type: "paragraph", position: span(4, 5) }, { type: "list", position: span(7, 8) }],
    listItems: [{ position: span(7, 8) }, { position: span(8) }],
    frontmatterLinks: [{ link: "Books/Book" }],
  };
  const matches = (link) => link.startsWith("Books/Book");
  assert.deepEqual(extractMentionPassages(raw, meta, matches), {
    passages: [
      { line: 5, markdown: lines.slice(4, 6).join("\r\n") },
      { line: 8, markdown: "  - [[Books/Book]]" },
    ],
    propertyOnly: false,
  });
  assert.deepEqual(extractMentionPassages(raw, { frontmatterLinks: meta.frontmatterLinks }, matches),
    { passages: [], propertyOnly: true });
  assert.equal(withoutEmbeds("![[Note]] ![image](pic.md) ![ref][id]"), "[[Note]] [image](pic.md) [ref][id]");
  assert.deepEqual(balanceMentionColumns([500, 100, 100, 550, 20].map((n) => [{ markdown: "x".repeat(n) }])),
    [0, 1, 1, 1, 0]);
});

test("sidebar restoration reopens only the sidebar that was open before focus", async () => {
  const { applySidebarState } = await loadTsWithObsidianStub("src/reader/immersive.ts");
  const dock = (collapsed) => ({
    collapsed, calls: [],
    expand() { this.collapsed = false; this.calls.push("expand"); },
    collapse() { this.collapsed = true; this.calls.push("collapse"); },
  });
  const left = dock(false);
  const right = dock(true);
  const prior = { left: left.collapsed, right: right.collapsed };
  applySidebarState(left, right, { left: true, right: true });
  assert.equal(left.collapsed && right.collapsed, true);
  applySidebarState(left, right, prior);
  assert.deepEqual([left.collapsed, right.collapsed], [false, true]);
  assert.deepEqual(left.calls, ["collapse", "expand"]);
  assert.deepEqual(right.calls, []);
});

test("Escape closes an overlay, then reveals chrome, then leaves, ignoring key repeat", async (context) => {
  const { createReaderScope } = await loadTsWithObsidianStub("src/reader/gestures.ts");
  const { readerEscapeAction } = await loadTsWithObsidianStub("src/reader/immersive.ts");
  globalThis.Element = class {};
  context.after(() => { delete globalThis.Element; });
  let hidden = true;
  let focused = true;
  let popover = true;
  const actions = [];
  const scope = createReaderScope({}, () => ({}), {
    getTocRail: () => null, getAnnotationSession: () => null,
    getSearchOverlay: () => null, getAppearancePopover: () => null,
    getFootnotePopover: () => ({ isOpen: () => popover, close: () => { popover = false; } }),
    escapeReader() {
      const action = readerEscapeAction(focused, hidden);
      actions.push(action);
      focused = hidden = false;
    },
  });
  const press = (repeat = false) => scope.bindings.get("Escape")({ repeat, preventDefault() {} });
  press();
  assert.equal(popover, false);
  assert.deepEqual(actions, []);
  press();
  press(true);
  press();
  assert.deepEqual(actions, ["reveal", "leave"]);
  assert.equal(readerEscapeAction(false, true), "reveal");
});

test("prose language detects CJK, Cyrillic and Latin languages while ignoring fenced code", async () => {
  const { detectBookLanguage } = await loadTsWithObsidianStub("src/reader/language.ts");
  assert.equal(detectBookLanguage(["\`\`\`js\n" + "the and with ".repeat(2000) + "\n\`\`\`", "中文读者可以边读边记录想法。"]), "zh");
  assert.equal(detectBookLanguage(["これは読書についての文章です。"]), "ja");
  assert.equal(detectBookLanguage(["독자는 책을 읽고 자신의 생각을 정리할 수 있습니다."]), "ko");
  assert.equal(detectBookLanguage(["Читатель открывает книгу и начинает читать."]), "ru");
  assert.equal(detectBookLanguage(["Les lecteurs sont dans une bibliothèque avec des livres."]), "fr");
  assert.equal(detectBookLanguage(["The reader can open a book and read the text."]), "en");
  assert.equal(detectBookLanguage(["123456"]), "und");
});

test("Home and End jump across render blocks and preserve the origin for Backspace", async (context) => {
  const { ReaderNavigation } = await loadTsWithObsidianStub("src/reader/navigation.ts");
  const { createReaderScope } = await loadTsWithObsidianStub("src/reader/gestures.ts");
  globalThis.HTMLElement = class {};
  globalThis.Element = class {};
  context.after(() => {
    delete globalThis.HTMLElement;
    delete globalThis.Element;
  });

  const pages = [4, 7, 12];
  const split = { chapters: ["First", "Middle", "Last"], totalChars: 15 };
  const source = { id: "file:Book.md", resolveFile: () => ({ path: "Book.md" }) };
  let chapter = 1;
  let page = 3;
  const nav = new ReaderNavigation({
    app: { workspace: { requestSaveLayout() {} } },
    getSource: () => source,
    getSplit: () => split,
    getChapterIndex: () => chapter,
    getPage: () => page,
    setPage: (value) => { page = value; },
    getTotalPages: () => pages[chapter],
    isMeasured: () => true,
    getPageStride: () => 0,
    getContentEl: () => null,
    renderChapter: async (index, { landAtEnd } = {}) => {
      chapter = index;
      nav.resetChapterState(landAtEnd);
      page = nav.resolvePendingPage(0, pages[chapter], false);
    },
    updateStatus() {},
  });
  const scope = createReaderScope(null, () => ({}), {
    getTocRail: () => null,
    goToBookEdge: (edge) => nav.goToBookEdge(edge),
    goHistoryBack: () => nav.goHistoryBack(),
  });
  const press = (key) => scope.bindings.get(key)({ target: null, preventDefault() {} });

  press("End");
  assert.deepEqual([chapter, page], [2, 11]);
  assert.deepEqual(nav.historyBack.map((entry) => [entry.chapterIndex, entry.pageRatio]), [[1, 0.5]]);
  press("End");
  assert.equal(nav.historyBack.length, 1);
  press("Home");
  assert.deepEqual([chapter, page], [0, 0]);
  press("Backspace");
  assert.deepEqual([chapter, page], [2, 11]);
  press("Backspace");
  assert.deepEqual([chapter, page], [1, 3]);
});

test("TOC and search jumps record the page being left and discard forward history", async () => {
  const { ReaderNavigation } = await loadTsWithObsidianStub("src/reader/navigation.ts");
  const source = { id: "file:Book.md", resolveFile: () => ({ path: "Book.md" }) };
  let chapter = 0;
  let page = 2;
  const nav = new ReaderNavigation({
    app: { workspace: { requestSaveLayout() {} } },
    getSplit: () => ({ chapters: ["First", "Second", "Third"] }),
    getSource: () => source,
    getChapterIndex: () => chapter,
    getPage: () => page,
    getTotalPages: () => 5,
    getContentEl: () => ({}),
    isMeasured: () => false,
    renderChapter: async (index) => {
      chapter = index;
      page = 0;
    },
  });
  nav.historyForward.push({ chapterIndex: 2 });
  nav.goToTocEntry({ chapter: 1, headingInChapter: 0, text: "Second" });
  nav.goToSearchHit({ chapter: 2, query: "word", ordinal: 0, fraction: 0.5 });
  assert.deepEqual(nav.historyBack.map((entry) => [entry.chapterIndex, entry.pageRatio]), [[0, 0.5], [1, 0]]);
  assert.deepEqual(nav.historyForward, []);
});

test("excerpt saves serialize creation and atomic appends, including after a failed write", async (context) => {
  class TestFile {
    constructor(path, body = "") {
      this.path = path;
      this.basename = path.replace(/\.md$/, "");
      this.body = body;
    }
  }
  globalThis.WaitforitTestFile = TestFile;
  context.after(() => { delete globalThis.WaitforitTestFile; });
  const { saveSelectionAsExcerpt } = await loadTsWithObsidianStub("src/reader/digest-export.ts");
  const foreign = new TestFile("Book - Digest.md", "Foreign note");
  const files = new Map([[foreign.path, foreign]]);
  const source = new TestFile("Book.md");
  const writes = [];
  const app = { vault: {
    getAbstractFileByPath: (path) => files.get(path) ?? null,
    read: async (file) => file.body,
    create: async (path, body) => {
      await Promise.resolve();
      assert.equal(files.has(path), false);
      const file = new TestFile(path, body);
      files.set(path, file);
      writes.push("create");
      return file;
    },
    process: async (file, update) => {
      writes.push("process");
      if (writes.length === 2) {
        throw new Error("simulated failure");
      }
      file.body += "\nExternal edit\n";
      file.body = update(file.body);
    },
  } };

  const results = await Promise.allSettled([
    saveSelectionAsExcerpt(app, source, "", "First", "Introduction"),
    saveSelectionAsExcerpt(app, source, "", "Failed", "Introduction"),
    saveSelectionAsExcerpt(app, source, "", "Third", "Conclusion"),
  ]);
  assert.deepEqual(results.map(({ status }) => status), ["fulfilled", "rejected", "fulfilled"]);
  assert.deepEqual(writes, ["create", "process", "process"]);
  assert.equal(foreign.body, "Foreign note");
  const digest = files.get("Book - Digest (2).md");
  assert.equal(results[0].value, digest);
  assert.equal(results[2].value, digest);
  assert.match(digest.body, /> First\n> — \[\[Book#Introduction\]\]/);
  assert.match(digest.body, /> Third\n> — \[\[Book#Conclusion\]\]/);
  assert.match(digest.body, /External edit/);
  assert.doesNotMatch(digest.body, /Failed/);
});

test("formatReaderCounter keeps consistent whole-book page counts across single-chunk and multi-chunk layouts", async () => {
  const { formatReaderCounter } = await loadTsWithObsidianStub("src/reader/status-bar.ts");
  // Same 30,000-char book (1000 chars/spread -> 30 spreads, 60 pages in 2P):
  const singleChunkMid = formatReaderCounter({
    page: 14,
    totalPages: 30,
    chapterIndex: 0,
    chapterCount: 1,
    isSpread: true,
    globalProgress: 14 / 29,
  });
  const multiChunkMid = formatReaderCounter({
    page: 4,
    totalPages: 10,
    chapterIndex: 1,
    chapterCount: 3,
    isSpread: true,
    globalProgress: 14 / 29,
    charsBefore: 10_000,
    chapterChars: 10_000,
    totalChars: 30_000,
  });
  assert.equal(singleChunkMid, "29–30 / 60 · 48%");
  assert.equal(multiChunkMid, singleChunkMid);
});
