import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadFootnotesModule() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "reader", "footnotes.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("extractFootnoteKey strips Obsidian prefixes and random hex hashes", async () => {
  const { extractFootnoteKey, extractRenderHash } = await loadFootnotesModule();
  assert.equal(extractFootnoteKey("#fn-1-6f3a8c9b0d12e4a7"), "1");
  assert.equal(extractFootnoteKey("fnref-my-note-6f3a8c9b0d12e4a7"), "my-note");
  assert.equal(extractFootnoteKey("fn-alpha"), "alpha");
  assert.equal(extractFootnoteKey(""), null);
  assert.equal(extractRenderHash("#fn-1-232e787be383e997"), "232e787be383e997");
  assert.equal(extractRenderHash("fnref-2-232E787BE383E997"), "232e787be383e997");
  assert.equal(extractRenderHash("note-abcdef12"), null);
});

test("parseFootnoteMeta and resolveFootnoteFromMeta resolve named and ordinal refs", async () => {
  const { parseFootnoteMeta, resolveFootnoteFromMeta } = await loadFootnotesModule();
  const body = [
    "First point[^alpha] and code `[^beta]`.",
    "",
    "Second point[^beta].",
    "",
    "[^alpha]: Alpha note body.",
    "[^beta]: Beta note body.",
  ].join("\n");

  const meta = parseFootnoteMeta(body);
  assert.deepEqual(meta.labels, ["alpha", "beta"]);
  assert.equal(meta.order.get("alpha"), 1);
  assert.equal(meta.order.get("beta"), 2);

  const direct = resolveFootnoteFromMeta(
    { rawId: "fnref-alpha-abcdef12", href: "#fn-alpha-abcdef12", ordinalText: "1" },
    meta
  );
  assert.deepEqual(direct, { key: "alpha", markdown: "Alpha note body.", ordinal: 1 });

  const byOrd = resolveFootnoteFromMeta(
    { rawId: "fnref-2-abcdef12", href: "#fn-2-abcdef12", ordinalText: "2" },
    meta
  );
  assert.deepEqual(byOrd, { key: "beta", markdown: "Beta note body.", ordinal: 2 });
});

test("resolveFootnoteFromMeta prioritizes data-footref over ordinal fn-1 href collisions", async () => {
  const { parseFootnoteMeta, resolveFootnoteFromMeta } = await loadFootnotesModule();
  const body = [
    "Opening sentence[^r-1] before existing note.",
    "",
    "Later paragraph[^1].",
    "",
    "[^1]: Original numeric footnote.",
    "[^r-1]: Added reading annotation.",
  ].join("\n");

  const meta = parseFootnoteMeta(body);
  const resolved = resolveFootnoteFromMeta(
    {
      rawId: "fnref-1-ace50e525e2c9197",
      href: "#fn-1-ace50e525e2c9197",
      footref: "r-1",
      ordinalText: "1",
    },
    meta
  );
  assert.deepEqual(resolved, { key: "r-1", markdown: "Added reading annotation.", ordinal: 1 });
});
