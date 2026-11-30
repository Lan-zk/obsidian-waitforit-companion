import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { withChrome } from "./lib/chrome-cdp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STANDALONE_OUT = path.join(ROOT, "dist", "meadow-standalone.js");
const HARNESS_HTML = path.join(ROOT, "test", "harness-meadow.html");
const OUT_DIR = path.join(ROOT, "test", "output");

fs.mkdirSync(path.dirname(STANDALONE_OUT), { recursive: true });
await esbuild.build({
  entryPoints: [path.join(ROOT, "src", "meadow", "engine.ts")],
  bundle: true,
  format: "iife",
  globalName: "WaitforitMeadow",
  target: "es2022",
  outfile: STANDALONE_OUT,
});

await withChrome(async ({ openPage }) => {
  const page = await openPage(pathToFileURL(HARNESS_HTML).href, {
    width: 1440,
    height: 900,
    deviceScaleFactor: 2,
  });

  const mountResult = await page.evaluate(() => {
    const workspace = document.querySelector(".workspace");
    const engine = new window.WaitforitMeadow.MeadowEngine(workspace, {
      fpsCap: 24,
      grassDensity: 1.35,
      windStrength: 1.0,
    });
    const mounted = engine.mount();
    window.__wfEngine = engine;
    const diag = engine.getDiagnostics();

    function sampleRegionStats(kind) {
      const pixels = engine.readStaticPixels(kind);
      if (!pixels) return null;
      const w = diag.width;
      const h = diag.height;
      // Note: WebGL readPixels row 0 is bottom of image (foreground meadow!), row h-1 is top sky
      let skyDiff = 0;
      let meadowDiff = 0;
      const baseR = pixels[(h - 10) * w * 4];
      const baseG = pixels[(h - 10) * w * 4 + 1];
      const baseB = pixels[(h - 10) * w * 4 + 2];

      for (let x = 100; x < w - 100; x += 8) {
        // Sky row near top (y_gl = h - 40)
        const skyIdx = ((h - 40) * w + x) * 4;
        skyDiff +=
          Math.abs(pixels[skyIdx] - baseR) +
          Math.abs(pixels[skyIdx + 1] - baseG) +
          Math.abs(pixels[skyIdx + 2] - baseB);

        // Foreground meadow row near bottom (y_gl = Math.floor(h * 0.18))
        const fgIdx = (Math.floor(h * 0.18) * w + x) * 4;
        meadowDiff +=
          Math.abs(pixels[fgIdx] - baseR) +
          Math.abs(pixels[fgIdx + 1] - baseG) +
          Math.abs(pixels[fgIdx + 2] - baseB);
      }
      return { base: [baseR, baseG, baseB], skyDiff, meadowDiff };
    }

    return {
      mounted,
      diag,
      hasBodyClass: document.body.classList.contains("wf-companion-meadow"),
      canvasCount: document.querySelectorAll(".wf-companion-canvas").length,
      dayStats: sampleRegionStats("day"),
      nightStats: sampleRegionStats("night"),
    };
  });

  assert.equal(mountResult.mounted, true, "MeadowEngine should mount with WebGL2");
  assert.equal(mountResult.diag.ready, true, "Both day and night WebGL2 targets should be ready");
  assert.deepEqual(mountResult.diag.glErrors, [0, 0], "Zero WebGL2 errors after shader link & render");
  assert.equal(mountResult.diag.staticBuilds, 2, "Day and night static FBOs should both bake once");
  assert.equal(mountResult.diag.width, 1080);
  assert.equal(mountResult.diag.height, 675);
  assert.equal(mountResult.hasBodyClass, true);
  assert.equal(mountResult.canvasCount, 2);
  assert.ok(mountResult.dayStats.meadowDiff > 600, `Expected visible day terrain/grass contrast, got ${mountResult.dayStats.meadowDiff}`);
  assert.ok(mountResult.nightStats.meadowDiff > 400, `Expected visible night terrain/grass contrast, got ${mountResult.nightStats.meadowDiff}`);

  // Let a couple of 24fps ticks advance phase in light mode, then capture screenshot
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        setTimeout(() => requestAnimationFrame(() => resolve(window.__wfEngine.getDiagnostics())), 120);
      })
  );
  await page.screenshot(path.join(OUT_DIR, "meadow-day.png"));

  // Switch to dark mode, refresh theme, and capture night screenshot
  await page.evaluate(() => {
    document.body.classList.remove("theme-light");
    document.body.classList.add("theme-dark");
    document.querySelectorAll(".wf-companion-canvas").forEach((el) => {
      el.style.transition = "none";
    });
    window.__wfEngine.refreshTheme(false);
    return new Promise((resolve) => requestAnimationFrame(() => resolve(true)));
  });
  await page.screenshot(path.join(OUT_DIR, "meadow-night.png"));

  // Emulate prefers-reduced-motion: reduce and verify engine pauses and freezes phase === 0
  await page.setEmulatedMedia({
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  const reducedDiag = await page.evaluate(() => {
    window.__wfEngine.refreshTheme(false);
    return window.__wfEngine.getDiagnostics();
  });
  assert.equal(reducedDiag.paused, true, "Engine should pause under prefers-reduced-motion: reduce");
  assert.equal(reducedDiag.phase, 0, "Engine should freeze phase at 0 under reduced motion");

  // Verify clean destroy() teardown
  const afterDestroy = await page.evaluate(() => {
    window.__wfEngine.destroy();
    return {
      sceneCount: document.querySelectorAll(".wf-companion-scene").length,
      hasBodyClass: document.body.classList.contains("wf-companion-meadow"),
    };
  });
  assert.equal(afterDestroy.sceneCount, 0, "destroy() must remove .wf-companion-scene");
  assert.equal(afterDestroy.hasBodyClass, false, "destroy() must remove body.wf-companion-meadow");

  await page.close();
});

console.log("[test:webgl] WebGL2 Meadow day/night shaders, reduced-motion pause, and teardown verified");
