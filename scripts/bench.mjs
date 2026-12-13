import vm from "node:vm";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { withChrome } from "./lib/chrome-cdp.mjs";
import { bundles, HARNESS_URL } from "./tests/shared.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Chinese corpus with headings and emphasis marks; `chars` counts body characters. */
function makeChineseBook(chars, headingEvery = 4000) {
  const sentence = "静心读书如临纸墨之间，字里行间自有山河与清风。";
  const parts = [];
  let written = 0;
  let section = 0;
  while (written < chars) {
    if (written % headingEvery < sentence.length) parts.push(`\n## 第 ${++section} 节\n`);
    const line = `第${written}段：` + sentence.repeat(4) + ` ==🟡重点摘句${section}==[^r-${section}]`;
    parts.push(line, "");
    written += line.length;
  }
  parts.push(`\n[^r-1]: 批注一\n[^r-2]: 批注二\n`);
  return parts.join("\n");
}

async function loadPureModule(entry) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, entry)],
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
              export class TFile {}
              export class TFolder {}
              export function normalizePath(p) { return p.replace(/\\\\/g, "/").replace(/\\/+/g, "/").replace(/^\\/+|\\/+$/g, ""); }
            `,
            loader: "js",
          }));
        },
      },
    ],
  });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text, "utf8").toString("base64")}`);
}

function ms(fn) {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

async function benchNode() {
  const bundle = path.join(ROOT, "main.js");
  if (fs.existsSync(bundle)) {
    const code = fs.readFileSync(bundle, "utf8");
    const elapsed = ms(() => new vm.Script(code));
    console.log(`[bench] main.js parse: ${elapsed.toFixed(2)} ms (${(Buffer.byteLength(code) / 1024).toFixed(2)} KB)`);
    assert.ok(elapsed <= 50, "main.js parse exceeded 50 ms");
  }

  const chapters = await loadPureModule("src/reader/chapters.ts");
  const search = await loadPureModule("src/reader/search.ts");
  const annotations = await loadPureModule("src/reader/annotations/index.ts");
  const bookSource = await loadPureModule("src/reader/book-source.ts");
  const targets = { split: 120000, pack: 60000, chunk: 45000 };

  const corpora = new Map([
    [100_000, makeChineseBook(100_000)],
    [500_000, makeChineseBook(500_000)],
  ]);

  const report = [];
  for (const [size, raw] of corpora) {
    let split;
    const splitMs = ms(() => {
      split = chapters.splitChapters(chapters.stripFrontmatter(raw), targets);
    });
    assert.ok(split.chapters.length >= (size > 120_000 ? 2 : 1), `${size}: long text must split into render blocks`);

    const hits = [];
    const searchMs = ms(() => {
      hits.push(...search.searchChapters(split.chapters, split.charsBefore, split.chars, split.totalChars, "纸墨"));
    });
    assert.ok(hits.length > 0, `${size}: search must find CJK query`);

    let records;
    const annoMs = ms(() => {
      records = annotations.extractAnnotationsIndex(raw, { filePath: "bench.md" });
    });
    assert.ok(records.length > 0, `${size}: annotations must parse`);

    const limit = size === 100_000 ? [1500, 1500, 2000] : [9000, 6000, 9000];
    assert.ok(splitMs < limit[0], `${size}: splitChapters ${splitMs.toFixed(0)}ms exceeds ${limit[0]}ms`);
    assert.ok(searchMs < limit[1], `${size}: searchChapters ${searchMs.toFixed(0)}ms exceeds ${limit[1]}ms`);
    assert.ok(annoMs < limit[2], `${size}: extractAnnotationsIndex ${annoMs.toFixed(0)}ms exceeds ${limit[2]}ms`);
    report.push({ size, splitMs, searchMs, annoMs });
  }

  // Multi-file virtual book: re-resolving and merging 8×60k notes must stay linear.
  const notes = Array.from({ length: 8 }, (_, i) => ({
    path: `Book/${String(i + 1).padStart(2, "0")} Chapter.md`,
    basename: `Chapter ${i + 1}`,
    extension: "md",
    raw: makeChineseBook(60_000),
  }));
  const byPath = new Map(notes.map((note) => [note.path, note.raw]));
  const folder = { path: "Book", name: "Book", children: notes.map((note) => ({ ...note })) };
  const app = {
    vault: { cachedRead: async (file) => byPath.get(file.path) },
    metadataCache: { getFileCache: () => null },
  };
  const virtual = new bookSource.VirtualBookSource(app, "folder", folder);
  const start = performance.now();
  const virtualSplit = await virtual.load(targets);
  const virtualLoadMs = performance.now() - start;
  assert.ok(virtualSplit.chapters.length >= 8, "virtual book must produce chapters across all notes");
  assert.equal(virtual.getFiles().length, 8);
  assert.ok(virtualLoadMs < 12000, `VirtualBookSource.load ${virtualLoadMs.toFixed(0)}ms exceeds 12000ms`);

  console.log(
    `[bench] node: ` +
      report
        .map(
          (r) =>
            `${r.size / 1000}k split=${r.splitMs.toFixed(0)}ms search=${r.searchMs.toFixed(0)}ms anno=${r.annoMs.toFixed(0)}ms`
        )
        .join(" | ") +
      ` | virtual(8×60k)=${virtualLoadMs.toFixed(0)}ms`
  );
}

async function benchBrowser() {
  const pageTurnCode = fs.readFileSync(bundles.pageTurn, "utf8");
  await withChrome(async ({ openPage }) => {
    const page = await openPage(HARNESS_URL, { width: 1100, height: 640, deviceScaleFactor: 1 });
    const result = await page.evaluate((code) => {
      const scriptEl = document.createElement("script");
      scriptEl.textContent = code;
      document.head.appendChild(scriptEl);

      let liveObservers = 0;
      const NativeResizeObserver = window.ResizeObserver;
      window.ResizeObserver = class extends NativeResizeObserver {
        constructor(cb) {
          super(cb);
          liveObservers++;
        }
        disconnect() {
          liveObservers = Math.max(0, liveObservers - 1);
          super.disconnect();
        }
      };

      const host = document.createElement("div");
      host.className = "wf-book-reader-pane";
      host.style.cssText = "position:fixed;inset:0;width:1000px;height:560px;background:#faf9f6;";
      const vc = document.createElement("div");
      vc.className = "view-content";
      const vp = document.createElement("div");
      vp.className = "wf-reader-viewport";
      const stage = document.createElement("div");
      stage.className = "wf-reader-stage wf-two";
      const content = document.createElement("div");
      content.className = "wf-reader-content markdown-rendered";
      const p = document.createElement("p");
      p.textContent = "Word ".repeat(200);
      content.appendChild(p);
      stage.appendChild(content);
      vp.appendChild(stage);
      vc.appendChild(vp);
      host.appendChild(vc);
      document.body.appendChild(host);
      vp.style.setProperty("--wf-stage-width", "928px");
      content.style.setProperty("--wf-page-width", "440px");
      content.style.setProperty("--wf-page-height", "520px");

      const nodesBefore = document.querySelectorAll("*").length;
      const controller = new window.WaitforitPageTurn.PageTurnController();
      for (let i = 0; i < 30; i++) {
        for (const turnStyle of ["curl", "cover"]) {
          controller.play({
            turnStyle,
            stage,
            sourceContent: content,
            oldPage: 0,
            newPage: 1,
            direction: 1,
            isSpread: true,
            stageWidth: 928,
            pageWidth: 440,
            pageHeight: 520,
            pageStride: 976,
            singlePad: 0,
          });
          controller.cancel();
        }
      }
      const leftovers = stage.querySelectorAll(".wf-curl-layer, .wf-cover-layer, .wf-turn-clone").length;
      host.remove();
      return {
        leftovers,
        liveObservers,
        nodeDelta: document.querySelectorAll("*").length - nodesBefore,
      };
    }, pageTurnCode);

    assert.equal(result.leftovers, 0, "page-turn layers/clones must not leak after repeated play/cancel");
    assert.equal(result.liveObservers, 0, "no ResizeObserver may stay connected after teardown");
    assert.ok(result.nodeDelta <= 1, `DOM node count must return to baseline (delta ${result.nodeDelta})`);
    console.log(
      `[bench] browser: 60 page turns → leftovers=${result.leftovers} observers=${result.liveObservers} nodeDelta=${result.nodeDelta}`
    );
    await page.close();
  });
}

await benchNode();
await benchBrowser();
console.log("[bench] long-text performance and teardown baseline verified");
