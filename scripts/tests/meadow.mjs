import assert from "node:assert/strict";
import path from "node:path";
import { OUT_DIR } from "./shared.mjs";

/** Meadow WebGL2: mount, day/night palette, reduced motion, and teardown. */
export async function runMeadowSuite(page) {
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

  // Regression probe: macOS frameless left ribbon ::before drag strip must not overlap first ribbon button
  const ribbonProbe = await page.evaluate(() => {
    const workspace = document.querySelector(".workspace");
    if (!workspace) return null;
    const style = document.createElement("style");
    style.textContent = `
      .workspace { display: flex; flex-direction: row; }
      .workspace-ribbon.mod-left { width: 44px; margin-top: 40px; flex: none; }
      .workspace-ribbon.mod-left::before {
        content: ""; position: absolute; top: 0; left: 0; width: 44px; height: 40px; pointer-events: auto;
      }
      .side-dock-ribbon-action { width: 28px; height: 28px; margin: 12px auto 0; }
    `;
    const ribbon = document.createElement("div");
    ribbon.className = "workspace-ribbon side-dock-ribbon mod-left";
    const actions = document.createElement("div");
    actions.className = "side-dock-actions";
    const btn = document.createElement("div");
    btn.className = "clickable-icon side-dock-ribbon-action";
    actions.appendChild(btn);
    ribbon.appendChild(actions);
    document.head.appendChild(style);
    workspace.insertBefore(ribbon, workspace.firstChild);

    const rect = btn.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const cs = getComputedStyle(ribbon);
    const result = {
      position: cs.position,
      zIndex: Number(cs.zIndex),
      hitMatchesBtn: hit === btn || btn.contains(hit),
    };
    ribbon.remove();
    style.remove();
    return result;
  });
  assert.ok(ribbonProbe, "Ribbon probe should run inside .workspace");
  assert.equal(ribbonProbe.position, "static", "Left ribbon must stay position: static so ::before anchors to titlebar");
  assert.ok(ribbonProbe.zIndex >= 1, `Left ribbon must layer above Meadow canvas (got zIndex=${ribbonProbe.zIndex})`);
  assert.equal(ribbonProbe.hitMatchesBtn, true, "First left-ribbon button must be hit-testable (not covered by ::before)");

  // Verify clean destroy() teardown
  const afterDestroy = await page.evaluate(() => {
    window.__wfEngine.destroy();
    return {
      sceneCount: document.querySelectorAll(".wf-companion-scene").length,
      hasBodyClass: document.body.classList.contains("wf-companion-meadow"),
    };
  });
  assert.equal(afterDestroy.sceneCount, 0, "destroy() must remove .wf-companion-scene");
  assert.equal(afterDestroy.hasBodyClass, false, "destroy() must remove body.wf-companion-meadow");}

