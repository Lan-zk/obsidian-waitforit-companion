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

test("parseCustomFontStack safely quotes multi-word local fonts and keeps generics unquoted", async () => {
  const { parseCustomFontStack } = await loadModule("src/typography.ts");
  const parsed = parseCustomFontStack('  "Hoefler Text", Charter, serif  ');
  assert.equal(parsed.primaryName, "Hoefler Text");
  assert.equal(parsed.stack, '"Hoefler Text", Charter, serif');

  const sanitized = parseCustomFontStack("Charter; \n {color:red}");
  assert.equal(sanitized.stack.includes(";"), false);
  assert.equal(sanitized.stack.includes("{"), false);

  const cjk = parseCustomFontStack("方正书宋, 思源宋体 CN, sans-serif");
  assert.equal(cjk.primaryName, "方正书宋");
  assert.equal(cjk.stack, '"方正书宋", "思源宋体 CN", sans-serif');
});

test("buildTypographyOverrides leaves theme defaults intact when presets are default", async () => {
  const { buildTypographyOverrides } = await loadModule("src/typography.ts");
  const res = buildTypographyOverrides({
    latinFontPreset: "default",
    latinFontCustom: "",
    cjkFontPreset: "default",
    cjkFontCustom: "",
    marginaliaFontPreset: "default",
    marginaliaFontCustom: "",
  });
  assert.equal(res.hasProseOverride, false);
  assert.equal(res.cssProps["--wf-font-latin-prose"], "");
  assert.equal(res.cssProps["--wf-font-cjk-prose"], "");
  assert.equal(res.cssProps["--wf-font-prose"], "");
});

test("Latin and CJK font presets override independently without clobbering each other", async () => {
  const { buildTypographyOverrides } = await loadModule("src/typography.ts");
  const latinOnly = buildTypographyOverrides({
    latinFontPreset: "baskerville",
    latinFontCustom: "",
    cjkFontPreset: "default",
    cjkFontCustom: "",
    marginaliaFontPreset: "default",
    marginaliaFontCustom: "",
  });
  assert.equal(latinOnly.hasProseOverride, true);
  assert.equal(latinOnly.cssProps["--wf-font-latin-prose"], 'Baskerville, "Libre Baskerville"');
  assert.equal(latinOnly.cssProps["--wf-font-cjk-prose"], "");
  assert.equal(latinOnly.cssProps["--wf-font-prose"], "");

  const bothAndFollow = buildTypographyOverrides({
    latinFontPreset: "custom",
    latinFontCustom: "Charter, Georgia",
    cjkFontPreset: "wenkai",
    cjkFontCustom: "",
    marginaliaFontPreset: "follow-prose",
    marginaliaFontCustom: "",
  });
  assert.equal(bothAndFollow.cssProps["--wf-font-latin-prose"], "Charter, Georgia");
  assert.ok(bothAndFollow.cssProps["--wf-font-cjk-prose"].includes("LXGW WenKai"));
  assert.equal(
    bothAndFollow.cssProps["--wf-font-cjk-marginalia"],
    bothAndFollow.cssProps["--wf-font-cjk-prose"]
  );
  assert.ok(bothAndFollow.cssProps["--wf-font-prose"].includes("var(--wf-font-latin-prose)"));
  assert.ok(bothAndFollow.cssProps["--wf-font-marginalia"].includes("var(--wf-font-cjk-marginalia)"));
});
