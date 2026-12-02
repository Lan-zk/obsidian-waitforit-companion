import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadModule(relPath) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, relPath)],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("resolveLocale maps Chinese variants to zh and others to en", async () => {
  const { resolveLocale } = await loadModule("src/i18n.ts");
  assert.equal(resolveLocale(["zh"]), "zh");
  assert.equal(resolveLocale(["zh-CN"]), "zh");
  assert.equal(resolveLocale(["zh-Hans"]), "zh");
  assert.equal(resolveLocale(["zh_TW"]), "zh");
  assert.equal(resolveLocale([null, undefined, "", "zh-cn"]), "zh");
  assert.equal(resolveLocale(["en"]), "en");
  assert.equal(resolveLocale(["en-GB"]), "en");
  assert.equal(resolveLocale(["fr"]), "en");
  assert.equal(resolveLocale([null, undefined, ""]), "en");
});

test("detectLocale honors language provider and locale override", async () => {
  const { detectLocale, setLanguageProvider, setLocaleOverride } = await loadModule("src/i18n.ts");
  try {
    setLocaleOverride(null);
    setLanguageProvider(() => "zh-CN");
    assert.equal(detectLocale(), "zh");

    setLanguageProvider(() => "en");
    assert.equal(detectLocale(), "en");

    setLocaleOverride("zh");
    assert.equal(detectLocale(), "zh");
  } finally {
    setLocaleOverride(null);
    setLanguageProvider(null);
  }
});

test("t interpolates parameters cleanly in both English and Simplified Chinese", async () => {
  const { t } = await loadModule("src/i18n.ts");
  assert.equal(t("reader.titlePrefix", { name: "Notes" }, "en"), "Book: Notes");
  assert.equal(t("reader.titlePrefix", { name: "笔记" }, "zh"), "书籍：笔记");
  assert.equal(t("reader.fnAria", { n: 3 }, "en"), "Footnote 3");
  assert.equal(t("reader.fnAria", { n: 3 }, "zh"), "脚注 3");
  assert.notEqual(t("action.readAsBook", undefined, "zh"), t("action.readAsBook", undefined, "en"));
  assert.notEqual(t("settings.bookPageStyle.curl", undefined, "zh"), t("settings.bookPageStyle.curl", undefined, "en"));
  assert.notEqual(t("settings.bookPageStyle.cover", undefined, "zh"), t("settings.bookPageStyle.cover", undefined, "en"));
});
