import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import * as sass from "sass";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCSS_ENTRY = path.join(ROOT, "src", "styles", "main.scss");
const CSS_OUT = path.join(ROOT, "styles.css");
const TEST_VAULT_PLUGIN_DIR = path.resolve(
  ROOT,
  "..",
  "obsidian-waitforit-theme",
  "test-vault",
  ".obsidian",
  "plugins",
  "waitforit-companion"
);

function compileStyles() {
  if (!fs.existsSync(SCSS_ENTRY)) {
    return;
  }
  const dist = path.join(ROOT, "dist");
  fs.mkdirSync(dist, { recursive: true });
  for (const [style, output] of [["expanded", path.join(dist, "styles.expanded.css")], ["compressed", CSS_OUT]]) {
    const { css } = sass.compile(SCSS_ENTRY, { style });
    fs.writeFileSync(output, css.endsWith("\n") ? css : css + "\n");
  }
}

function syncToTestVault() {
  const testVaultRoot = path.resolve(ROOT, "..", "obsidian-waitforit-theme", "test-vault");
  if (!fs.existsSync(testVaultRoot)) return;
  fs.mkdirSync(TEST_VAULT_PLUGIN_DIR, { recursive: true });
  for (const name of ["main.js", "manifest.json", "styles.css"]) {
    const src = path.join(ROOT, name);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(TEST_VAULT_PLUGIN_DIR, name));
    }
  }
}

const watch = process.argv.includes("--watch");

const ctx = await esbuild.context({
  entryPoints: [path.join(ROOT, "src", "main.ts")],
  bundle: true,
  minify: !watch,
  external: [
    "obsidian",
    "electron",
    "@codemirror/autocomplete",
    "@codemirror/collab",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/common",
    "@lezer/highlight",
    "@lezer/lr",
  ],
  format: "cjs",
  target: "es2022",
  logLevel: "info",
  sourcemap: false,
  treeShaking: true,
  outfile: path.join(ROOT, "main.js"),
});

if (watch) {
  compileStyles();
  await ctx.watch();
  syncToTestVault();
  const stylesDir = path.join(ROOT, "src", "styles");
  if (fs.existsSync(stylesDir)) {
    let styleTimer = null;
    fs.watch(stylesDir, { recursive: true }, () => {
      if (styleTimer) clearTimeout(styleTimer);
      styleTimer = setTimeout(() => {
        compileStyles();
        syncToTestVault();
      }, 60);
    });
  }
} else {
  compileStyles();
  await ctx.rebuild();
  await ctx.dispose();
  syncToTestVault();
  const sizeKb = (fs.statSync(path.join(ROOT, "main.js")).size / 1024).toFixed(2);
  const cssKb = (fs.statSync(CSS_OUT).size / 1024).toFixed(2);
  console.log(`[build] main.js (${sizeKb} KB), styles.css (${cssKb} KB) built and synced`);
}
