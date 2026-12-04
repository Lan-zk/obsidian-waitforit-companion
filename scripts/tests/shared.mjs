import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const HARNESS_URL = pathToFileURL(path.join(ROOT, "test", "harness-meadow.html")).href;
export const OUT_DIR = path.join(ROOT, "test", "output");
export const bundles = {
  meadow: path.join(ROOT, "dist", "meadow-standalone.js"),
  anchors: path.join(ROOT, "dist", "anchors-standalone.js"),
  search: path.join(ROOT, "dist", "search-standalone.js"),
  pageTurn: path.join(ROOT, "dist", "page-turn-standalone.js"),
};

const STANDALONES = [
  ["src/meadow/engine.ts", "WaitforitMeadow", bundles.meadow],
  ["src/reader/anchors.ts", "WaitforitAnchors", bundles.anchors],
  ["src/reader/search.ts", "WaitforitSearch", bundles.search],
  ["src/reader/page-turn.ts", "WaitforitPageTurn", bundles.pageTurn],
];

/** Injects reader bundles (anchors, search, page-turn) into a harness page. */
export async function injectBundles(page) {
  const codes = [bundles.anchors, bundles.search, bundles.pageTurn].map((file) =>
    fs.readFileSync(file, "utf8")
  );
  await page.evaluate((sources) => {
    for (const code of sources) {
      const scriptEl = document.createElement("script");
      scriptEl.textContent = code;
      document.head.appendChild(scriptEl);
    }
  }, codes);
}

/** Builds the browser-facing IIFE bundles consumed by the Chromium suites. */
export async function buildBundles() {
  fs.mkdirSync(path.dirname(bundles.meadow), { recursive: true });
  for (const [entry, globalName, outfile] of STANDALONES) {
    await esbuild.build({
      entryPoints: [path.join(ROOT, entry)],
      bundle: true,
      format: "iife",
      globalName,
      target: "es2022",
      outfile,
    });
  }
}
