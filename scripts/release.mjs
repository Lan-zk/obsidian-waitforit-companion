import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tagArg = process.argv[2];
if (!tagArg) {
  throw new Error("Usage: node scripts/release.mjs <version>");
}

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
if (manifest.version !== tagArg) {
  throw new Error(`Tag "${tagArg}" does not match manifest.json version "${manifest.version}"`);
}

const outDir = path.join(ROOT, "dist", "release", tagArg);
fs.mkdirSync(outDir, { recursive: true });

const files = ["manifest.json", "main.js", "styles.css"];
const sums = [];
for (const name of files) {
  const src = path.join(ROOT, name);
  const dest = path.join(outDir, name);
  fs.copyFileSync(src, dest);
  const hash = crypto.createHash("sha256").update(fs.readFileSync(dest)).digest("hex");
  sums.push(`${hash}  ${name}`);
}
fs.writeFileSync(path.join(ROOT, "dist", "release", `${tagArg}.SHA256SUMS.txt`), sums.join("\n") + "\n", "utf8");
console.log(`[release] staged ${tagArg} in ${path.relative(ROOT, outDir)}`);
