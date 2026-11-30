import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEST_VAULT_PLUGIN_DIR = path.resolve(
  ROOT,
  "..",
  "obsidian-waitforit-theme",
  "test-vault",
  ".obsidian",
  "plugins",
  "waitforit-companion"
);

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
  await ctx.watch();
  syncToTestVault();
} else {
  await ctx.rebuild();
  await ctx.dispose();
  syncToTestVault();
  const sizeKb = (fs.statSync(path.join(ROOT, "main.js")).size / 1024).toFixed(2);
  console.log(`[build] main.js (${sizeKb} KB) built and synced`);
}
