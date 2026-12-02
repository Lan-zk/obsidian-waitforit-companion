import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { withChrome } from "./lib/chrome-cdp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STANDALONE_OUT = path.join(ROOT, "dist", "meadow-standalone.js");
const ANCHORS_OUT = path.join(ROOT, "dist", "anchors-standalone.js");
const SEARCH_OUT = path.join(ROOT, "dist", "search-standalone.js");
const PAGETURN_OUT = path.join(ROOT, "dist", "page-turn-standalone.js");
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
await esbuild.build({
  entryPoints: [path.join(ROOT, "src", "reader", "anchors.ts")],
  bundle: true,
  format: "iife",
  globalName: "WaitforitAnchors",
  target: "es2022",
  outfile: ANCHORS_OUT,
});
await esbuild.build({
  entryPoints: [path.join(ROOT, "src", "reader", "search.ts")],
  bundle: true,
  format: "iife",
  globalName: "WaitforitSearch",
  target: "es2022",
  outfile: SEARCH_OUT,
});
await esbuild.build({
  entryPoints: [path.join(ROOT, "src", "reader", "page-turn.ts")],
  bundle: true,
  format: "iife",
  globalName: "WaitforitPageTurn",
  target: "es2022",
  outfile: PAGETURN_OUT,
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

  // Verify Book Reader CSS multicolumn pagination, stage clipping, font-scale isolation, and DOM text-anchor restore in real Chromium
  const anchorsCode = fs.readFileSync(ANCHORS_OUT, "utf8");
  const searchCode = fs.readFileSync(SEARCH_OUT, "utf8");
  const pageTurnCode = fs.readFileSync(PAGETURN_OUT, "utf8");
  await page.evaluate(
    ([aCode, sCode, pCode]) => {
      for (const code of [aCode, sCode, pCode]) {
        const s = document.createElement("script");
        s.textContent = code;
        document.head.appendChild(s);
      }
    },
    [anchorsCode, searchCode, pageTurnCode]
  );

  const readerCheck = await page.evaluate(() => {
    const host = document.createElement("div");
    host.className = "wf-book-reader-pane";
    host.style.cssText = "position:fixed;inset:0;z-index:999;width:1100px;height:640px;background:#faf9f6;";
    const viewContent = document.createElement("div");
    viewContent.className = "view-content";
    viewContent.style.cssText = "width:100%;height:100%;";
    host.appendChild(viewContent);

    const viewport = document.createElement("div");
    viewport.className = "wf-reader-viewport wf-no-anim";
    const stage = document.createElement("div");
    stage.className = "wf-reader-stage wf-two";
    const content = document.createElement("div");
    content.className = "wf-reader-content markdown-rendered";
    const status = document.createElement("div");
    status.className = "wf-reader-status";
    status.textContent = "1 / 2";

    for (let i = 0; i < 32; i++) {
      const p = document.createElement("p");
      p.id = `reader-p-${i}`;
      p.textContent = `Paragraph ${i}: ` + `Marker-${i} quiet paper and mineral ink across columns. `.repeat(6);
      content.appendChild(p);
    }

    stage.appendChild(content);
    viewport.appendChild(stage);
    viewport.appendChild(status);
    viewContent.appendChild(viewport);
    document.body.appendChild(host);

    const gap = parseFloat(getComputedStyle(content).columnGap) || 48;
    const pageW = 440;
    const stageW = pageW * 2 + gap;
    const stride = stageW + gap;
    viewport.style.setProperty("--wf-stage-width", `${stageW}px`);
    content.style.setProperty("--wf-page-width", `${pageW}px`);

    const totalPages = Math.round((content.scrollWidth + gap) / stride);
    const stageOverflow = getComputedStyle(stage).overflow;
    const contentOverflow = getComputedStyle(content).overflow;

    // Flip to page 2 (index 1) and verify paragraphs on spread 2 are visible inside stage bounds
    content.style.setProperty("--wf-page-offset", `${-stride}px`);
    const stageRect = stage.getBoundingClientRect();
    const hitEl = document.elementFromPoint(stageRect.left + 80, stageRect.top + 80);
    const hitInsideSpread2 = Boolean(
      hitEl && content.contains(hitEl) && hitEl.id && hitEl.id !== "reader-p-0"
    );

    // Verify DOM text index binary-search captures exact spread-2 anchor (even mid-paragraph) and restores >= 1 after 1.25x scale
    const indexBefore = window.WaitforitAnchors.buildDomTextIndex(content);
    const contentLeftBefore = content.getBoundingClientRect().left;
    const pageOfRange = (rng) => {
      const rect = rng.getClientRects()[0] || rng.getBoundingClientRect();
      return Math.floor((rect.left - contentLeftBefore) / stride + 0.001);
    };
    let lo = 0;
    let hi = indexBefore.text.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const rng = indexBefore.rangeAt(mid) || indexBefore.rangeAt(mid + 1);
      const p = rng ? pageOfRange(rng) : 1;
      if (p < 1) lo = mid + 1;
      else hi = mid;
    }
    while (lo < indexBefore.text.length && (!indexBefore.rangeAt(lo) || indexBefore.text[lo] === " ")) lo++;

    const anchor = {
      v: 1,
      quote: indexBefore.text.slice(lo, lo + 96),
      prefix: indexBefore.text.slice(Math.max(0, lo - 48), lo),
      hint: lo / Math.max(1, indexBefore.text.length),
    };

    const baseContentFs = parseFloat(getComputedStyle(content).fontSize);
    const baseStatusFs = parseFloat(getComputedStyle(status).fontSize);
    viewport.style.setProperty("--wf-book-font-scale", "1.25");
    const scaledContentFs = parseFloat(getComputedStyle(content).fontSize);
    const scaledStatusFs = parseFloat(getComputedStyle(status).fontSize);

    // Re-resolve anchor after reflow at 1.25x font scale
    const indexAfter = window.WaitforitAnchors.buildDomTextIndex(content);
    const matchAfter = window.WaitforitAnchors.anchorMatch(indexAfter.text, anchor, anchor.hint);
    const restoredRange = matchAfter ? indexAfter.rangeAt(matchAfter.start) : null;
    const restoredRect = restoredRange ? restoredRange.getClientRects()[0] : null;
    const contentLeftAfter = content.getBoundingClientRect().left;
    const restoredPage = restoredRect ? Math.floor((restoredRect.left - contentLeftAfter) / stride + 0.001) : -1;

    host.remove();
    return {
      totalPages,
      stageOverflow,
      contentOverflow,
      hitInsideSpread2,
      hasIndexText: Boolean(anchor.quote.length >= 24),
      restoredPage,
      ratio: scaledContentFs / baseContentFs,
      statusDelta: Math.abs(scaledStatusFs - baseStatusFs),
    };
  });

  assert.ok(readerCheck.totalPages >= 2, `Expected multi-spread layout, got ${readerCheck.totalPages}`);
  assert.equal(readerCheck.stageOverflow, "hidden", ".wf-reader-stage must own overflow:hidden");
  assert.equal(readerCheck.contentOverflow, "visible", ".wf-reader-content must not self-clip overflowing columns");
  assert.equal(readerCheck.hitInsideSpread2, true, "Spread 2 prose must remain hit-testable and visible after translateX");
  assert.equal(readerCheck.hasIndexText, true, "DOM text index must map spread 2 paragraph text");
  assert.ok(readerCheck.restoredPage >= 1, `Text anchor must restore to spread >= 1 after 1.25x scale, got ${readerCheck.restoredPage}`);
  assert.ok(Math.abs(readerCheck.ratio - 1.25) < 0.02, `Expected 1.25x content font scale, got ${readerCheck.ratio}`);
  assert.equal(readerCheck.statusDelta, 0, "Status bar font-size must stay steady when bookFontScale changes");

  // Verify MAR-01 sidenote toggle classes and bottom-footnote suppression CSS contract
  const sidenoteCheck = await page.evaluate(() => {
    const wrap = document.createElement("div");
    wrap.innerHTML = `
      <p>Prose<sup class="footnote-ref wf-fn-replaced"><a href="#fn-1">1</a></sup><label class="wf-margin-toggle sidenote-number wf-auto-sidenote-toggle">⊕</label><input type="checkbox" class="wf-margin-check wf-auto-sidenote-check" /><span class="sidenote wf-auto-sidenote"><span class="wf-sidenote-line">Line 1</span><span class="wf-sidenote-line">Line 2</span></span></p>
      <section class="footnotes wf-footnotes-all-floated"><ol><li class="wf-footnote-floated">Foot</li></ol></section>
    `;
    document.body.appendChild(wrap);
    document.body.classList.add("wf-sidenotes-active", "wf-sidenotes-hide-floated");

    const ref = wrap.querySelector(".wf-fn-replaced");
    const toggle = wrap.querySelector(".wf-auto-sidenote-toggle");
    const bottomSection = wrap.querySelector("section.footnotes");
    const line1 = wrap.querySelector(".wf-sidenote-line");

    const activeState = {
      refDisplay: getComputedStyle(ref).display,
      toggleDisplay: getComputedStyle(toggle).display,
      bottomDisplay: getComputedStyle(bottomSection).display,
      lineDisplay: getComputedStyle(line1).display,
    };

    document.body.classList.remove("wf-sidenotes-active", "wf-sidenotes-hide-floated");
    const inactiveState = {
      refDisplay: getComputedStyle(ref).display,
      toggleDisplay: getComputedStyle(toggle).display,
      bottomDisplay: getComputedStyle(bottomSection).display,
    };

    wrap.remove();
    return { activeState, inactiveState };
  });

  assert.equal(sidenoteCheck.activeState.refDisplay, "none", "MAR-01 active must hide replaced native footnote-ref");
  assert.notEqual(sidenoteCheck.activeState.toggleDisplay, "none", "MAR-01 active must reveal sidenote toggle");
  assert.equal(sidenoteCheck.activeState.bottomDisplay, "none", "MAR-01 hide-floated must hide bottom footnotes section");
  assert.equal(sidenoteCheck.activeState.lineDisplay, "block", "MAR-01 multi-paragraph line span must display block");
  assert.notEqual(sidenoteCheck.inactiveState.refDisplay, "none", "MAR-01 disabled must restore native footnote-ref");
  assert.equal(sidenoteCheck.inactiveState.toggleDisplay, "none", "MAR-01 disabled must hide auto sidenote toggle");
  assert.notEqual(sidenoteCheck.inactiveState.bottomDisplay, "none", "MAR-01 disabled must restore bottom footnotes section");

  // Verify BKR-05 DOM search highlight + ATM-01 Scroll Edge Fade + MAR-03 LP margin projection
  const m3Check = await page.evaluate(() => {
    // 1. BKR-05 DOM search range + highlight
    const searchRoot = document.createElement("div");
    searchRoot.className = "wf-reader-content markdown-rendered";
    const p = document.createElement("p");
    p.textContent = "Warm paper holds quiet mineral ink.";
    searchRoot.appendChild(p);
    document.body.appendChild(searchRoot);
    const rng = window.WaitforitSearch.findRangeInContent(searchRoot, "mineral", 0);
    if (rng) window.WaitforitSearch.highlightSearchRange(searchRoot, rng);
    const hitCount = searchRoot.querySelectorAll("mark.wf-reader-hit").length;
    window.WaitforitSearch.clearSearchHighlights(searchRoot);
    const clearedCount = searchRoot.querySelectorAll("mark.wf-reader-hit").length;
    searchRoot.remove();

    // 2. ATM-01 Scroll Edge Fade
    const leaf = document.querySelector('.workspace-leaf-content[data-type="markdown"]');
    const vc = leaf.querySelector(".view-content");
    document.body.classList.add("wf-scroll-fade");
    leaf.classList.add("wf-fade-top", "wf-fade-bottom");
    const fadeTopOpacity = parseFloat(getComputedStyle(vc, "::before").opacity);
    const fadeBottomOpacity = parseFloat(getComputedStyle(vc, "::after").opacity);
    const fadePointer = getComputedStyle(vc, "::before").pointerEvents;
    document.body.classList.add("e-ink");
    const einkFadeOpacity = parseFloat(getComputedStyle(vc, "::before").opacity);
    document.body.classList.remove("e-ink", "wf-scroll-fade");
    leaf.classList.remove("wf-fade-top", "wf-fade-bottom");

    // 3. MAR-03 LP widget layout check (visible only when wf-sidenotes-active)
    const lpWrap = document.createElement("div");
    lpWrap.className = "markdown-source-view mod-cm6 is-live-preview is-readable-line-width";
    lpWrap.innerHTML = '<div class="cm-line">Line text<span class="wf-lp-fn-aside"><span class="wf-lp-fn-num">1. </span><span class="wf-lp-fn-text">Note hint</span></span></div>';
    document.body.appendChild(lpWrap);
    const asideDisabledDisplay = getComputedStyle(lpWrap.querySelector(".wf-lp-fn-aside")).display;
    document.body.classList.add("wf-sidenotes-active");
    const asideRect = lpWrap.querySelector(".wf-lp-fn-aside").getBoundingClientRect();
    document.body.classList.remove("wf-sidenotes-active");
    lpWrap.remove();

    return {
      hitCount,
      clearedCount,
      fadeTopOpacity,
      fadeBottomOpacity,
      fadePointer,
      einkFadeOpacity,
      asideDisabledDisplay,
      asideHasWidth: asideRect.width > 10,
    };
  });

  assert.equal(m3Check.hitCount, 1, "BKR-05 highlightSearchRange must wrap matched text");
  assert.equal(m3Check.clearedCount, 0, "BKR-05 clearSearchHighlights must unwrap marks cleanly");
  assert.equal(m3Check.fadeTopOpacity, 1, "ATM-01 .wf-fade-top must reveal top gradient");
  assert.equal(m3Check.fadeBottomOpacity, 1, "ATM-01 .wf-fade-bottom must reveal bottom gradient");
  assert.equal(m3Check.fadePointer, "none", "ATM-01 scroll fades must not intercept pointer events");
  assert.equal(m3Check.einkFadeOpacity, 0, "ATM-01 scroll fades must disable under E-Ink");
  assert.equal(m3Check.asideDisabledDisplay, "none", "MAR-03 LP footnote aside must hide when sidenotes are off");
  assert.equal(m3Check.asideHasWidth, true, "MAR-03 LP footnote aside must render visibly when sidenotes are active");

  // 4. Batch 2+3 Chromium checks: split-tag search highlights, hidden title exclusion, explicit sidenote num & LP stacking
  const advancedCheck = await page.evaluate(() => {
    const splitRoot = document.createElement("div");
    splitRoot.className = "wf-reader-content markdown-rendered";
    splitRoot.innerHTML =
      '<div class="callout-title" style="display:none">mineral secret</div>' +
      '<p>Warm <strong>mineral</strong> <em>ink</em> wash <button>Copy</button></p>' +
      "<pre><button class=\"copy-code-button\">mineral</button><code>let x = 1;</code></pre>" +
      '<p>Later <mark>🔴 mineral glow</mark> here.</p>';
    document.body.appendChild(splitRoot);

    const splitRng = window.WaitforitSearch.findRangeInContent(splitRoot, "mineral ink", 0);
    if (splitRng) window.WaitforitSearch.highlightSearchRange(splitRoot, splitRng);
    const splitMarkCount = splitRoot.querySelectorAll("mark.wf-reader-hit").length;
    const splitMatchedText = Array.from(splitRoot.querySelectorAll("mark.wf-reader-hit"))
      .map((m) => m.textContent)
      .join("");

    const dotHit = window.WaitforitSearch.findRangeInContent(splitRoot, "mineral glow", 0);
    const nonHiddenMatchCount = [0, 1, 2].filter(
      (ord) => window.WaitforitSearch.findRangeInContent(splitRoot, "mineral", ord) !== null
    ).length;

    window.WaitforitSearch.clearSearchHighlights(splitRoot);
    const postClearCount = splitRoot.querySelectorAll("mark.wf-reader-hit").length;
    splitRoot.remove();

    const snHost = document.createElement("div");
    snHost.innerHTML =
      '<p>Text<label class="wf-margin-toggle sidenote-number wf-auto-sidenote-toggle" data-sidenote-num="7">⊕</label>' +
      '<span class="sidenote wf-auto-sidenote" data-sidenote-num="7">Seventh note</span></p>';
    document.body.appendChild(snHost);
    document.body.classList.add("wf-sidenotes-active");
    const snToggleNum = getComputedStyle(snHost.querySelector(".wf-auto-sidenote-toggle"), "::after").content;
    const snBodyNum = getComputedStyle(snHost.querySelector(".wf-auto-sidenote"), "::before").content;
    document.body.classList.remove("wf-sidenotes-active");
    snHost.remove();

    return {
      splitMarkCount,
      splitMatchedText,
      hasDotHit: Boolean(dotHit),
      nonHiddenMatchCount,
      postClearCount,
      snToggleNum,
      snBodyNum,
    };
  });

  assert.ok(advancedCheck.splitMarkCount >= 2, `Split-tag range must highlight both <strong> and <em> slices (got ${advancedCheck.splitMarkCount})`);
  assert.equal(advancedCheck.splitMatchedText, "mineral ink", "Split-tag highlight must preserve exact matched text");
  assert.equal(advancedCheck.hasDotHit, true, "Highlight dot sentinel inside <mark> must normalize transparently during DOM search");
  assert.equal(advancedCheck.nonHiddenMatchCount, 2, "Hidden titles and copy buttons must never count as search matches");
  assert.equal(advancedCheck.postClearCount, 0, "clearSearchHighlights must unwrap split highlights cleanly");
  assert.ok(advancedCheck.snToggleNum.includes("7"), "Explicit data-sidenote-num must render on toggle");
  assert.ok(advancedCheck.snBodyNum.includes("7"), "Explicit data-sidenote-num must render on sidenote body");

  // 5. Batch 4 Chromium checks: Page-turn curl & cover engines, single-page sheet margin, top-right search bar, and BookReader + Markdown left-edge TOC rail
  const featureCheck = await page.evaluate(() => {
    if (!HTMLElement.prototype.createDiv) {
      HTMLElement.prototype.createDiv = function (info = {}) {
        const el = this.ownerDocument.createElement("div");
        if (info.cls) el.className = info.cls;
        if (info.attr) {
          for (const [k, v] of Object.entries(info.attr)) el.setAttribute(k, v);
        }
        this.appendChild(el);
        return el;
      };
    }
    if (!HTMLElement.prototype.setCssProps) {
      HTMLElement.prototype.setCssProps = function (props) {
        for (const [k, v] of Object.entries(props)) this.style.setProperty(k, v);
      };
    }

    const host = document.createElement("div");
    host.className = "wf-book-reader-pane";
    host.style.cssText = "position:fixed;inset:0;z-index:999;width:1100px;height:640px;background:#faf9f6;";
    const vc = document.createElement("div");
    vc.className = "view-content";
    vc.style.cssText = "width:100%;height:100%;";
    const vp = document.createElement("div");
    vp.className = "wf-reader-viewport";
    const stage = document.createElement("div");
    stage.className = "wf-reader-stage wf-two";
    const content = document.createElement("div");
    content.className = "wf-reader-content markdown-rendered";
    const p = document.createElement("p");
    p.id = "dup-id-test";
    p.textContent = "Word ".repeat(120);
    content.appendChild(p);
    stage.appendChild(content);
    vp.appendChild(stage);

    const searchBar = document.createElement("div");
    searchBar.className = "wf-reader-search is-open";
    vp.appendChild(searchBar);

    const readerTocHost = document.createElement("div");
    readerTocHost.className = "wf-md-toc-host wf-reader-toc-host";
    const readerTocCard = document.createElement("div");
    readerTocCard.className = "wf-md-toc-card wf-reader-toc";
    readerTocHost.appendChild(readerTocCard);
    vp.appendChild(readerTocHost);

    vc.appendChild(vp);
    host.appendChild(vc);
    document.body.appendChild(host);

    vp.setCssProps({ "--wf-stage-width": "928px", "--wf-content-width": "928px", "--wf-single-pad": "0px" });
    content.setCssProps({ "--wf-page-width": "440px", "--wf-page-height": "520px" });

    const turnCtrl = new window.WaitforitPageTurn.PageTurnController();
    const curlPlayed = turnCtrl.play({
      turnStyle: "curl",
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
    const hasCurlLayer = Boolean(stage.querySelector(".wf-curl-layer"));
    const hasCurlFront = Boolean(stage.querySelector(".wf-curl-front"));
    const hasCurlBack = Boolean(stage.querySelector(".wf-curl-back"));
    const curlClonesWithDupId = stage.querySelectorAll(".wf-turn-clone#dup-id-test").length;
    const curlBackOffset = stage.querySelector(".wf-curl-back .wf-turn-clone")?.style.getPropertyValue("--wf-page-offset");
    turnCtrl.cancel();
    const curlCleanedUp = stage.querySelector(".wf-curl-layer") === null;

    const coverPlayed = turnCtrl.play({
      turnStyle: "cover",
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
    const hasCoverLayer = Boolean(stage.querySelector(".wf-cover-layer"));
    const hasCoverSheet = Boolean(stage.querySelector(".wf-cover-sheet"));
    turnCtrl.cancel();
    const coverCleanedUp = stage.querySelector(".wf-cover-layer") === null;

    const searchTop = getComputedStyle(searchBar).top;
    const readerWideDisplay = getComputedStyle(readerTocHost).display;
    readerTocHost.hidden = true;
    const readerHiddenDisplay = getComputedStyle(readerTocHost).display;
    readerTocHost.hidden = false;
    host.style.width = "600px";
    const readerNarrowDisplay = getComputedStyle(readerTocHost).display;
    readerTocHost.classList.add("is-modal-open");
    const readerNarrowModalDisplay = getComputedStyle(readerTocHost).display;
    host.style.width = "1100px";
    readerTocHost.classList.remove("is-modal-open");

    // Check single-page sheet layout
    stage.classList.remove("wf-two");
    stage.classList.add("wf-single");
    vp.setCssProps({ "--wf-stage-width": "696px", "--wf-content-width": "640px", "--wf-single-pad": "28px" });
    const singleContentRect = content.getBoundingClientRect();
    const singleStageRect = stage.getBoundingClientRect();
    const singleLeftMargin = Math.round(singleContentRect.left - singleStageRect.left);
    host.remove();

    // Check Markdown TOC rail responsive container behavior
    const mdLeaf = document.createElement("div");
    mdLeaf.className = "workspace-leaf-content";
    mdLeaf.setAttribute("data-type", "markdown");
    mdLeaf.style.cssText = "position:fixed;left:0;top:0;width:1100px;height:600px;";
    const mdContent = document.createElement("div");
    mdContent.className = "view-content";
    mdContent.style.cssText = "width:100%;height:100%;";
    const tocHost = document.createElement("div");
    tocHost.className = "wf-md-toc-host";
    const tocCard = document.createElement("div");
    tocCard.className = "wf-md-toc-card wf-toc-card";
    tocHost.appendChild(tocCard);
    mdContent.appendChild(tocHost);
    mdLeaf.appendChild(mdContent);
    document.body.appendChild(mdLeaf);

    const wideDisplay = getComputedStyle(tocHost).display;
    const closedOpacity = getComputedStyle(tocCard).opacity;
    tocHost.classList.add("is-open");
    const openOpacity = getComputedStyle(tocCard).opacity;
    tocHost.classList.remove("is-open");

    mdLeaf.style.width = "600px";
    const narrowDisplay = getComputedStyle(tocHost).display;
    tocHost.classList.add("is-modal-open");
    const narrowModalDisplay = getComputedStyle(tocHost).display;
    mdLeaf.remove();

    return {
      curlPlayed,
      hasCurlLayer,
      hasCurlFront,
      hasCurlBack,
      curlClonesWithDupId,
      curlBackOffset,
      curlCleanedUp,
      coverPlayed,
      hasCoverLayer,
      hasCoverSheet,
      coverCleanedUp,
      searchTop,
      readerWideDisplay,
      readerHiddenDisplay,
      readerNarrowDisplay,
      readerNarrowModalDisplay,
      singleLeftMargin,
      wideDisplay,
      closedOpacity,
      openOpacity,
      narrowDisplay,
      narrowModalDisplay,
    };
  });

  assert.equal(featureCheck.curlPlayed, true, "PageTurnController must start curl page turn in Chromium");
  assert.equal(featureCheck.hasCurlLayer, true, "PageTurnController curl must mount .wf-curl-layer");
  assert.equal(featureCheck.hasCurlFront, true, "Curl page turn must render .wf-curl-front");
  assert.equal(featureCheck.hasCurlBack, true, "Spread curl page turn must render .wf-curl-back");
  assert.equal(featureCheck.curlClonesWithDupId, 0, "Page turn clones must strip element IDs");
  assert.equal(featureCheck.curlBackOffset, "-976px", "Back face clone must align to new spread pixel offset");
  assert.equal(featureCheck.curlCleanedUp, true, "PageTurnController.cancel() must unmount .wf-curl-layer cleanly");
  assert.equal(featureCheck.coverPlayed, true, "PageTurnController must start cover slide in Chromium");
  assert.equal(featureCheck.hasCoverLayer, true, "Cover slide must mount .wf-cover-layer");
  assert.equal(featureCheck.hasCoverSheet, true, "Cover slide must mount .wf-cover-sheet");
  assert.equal(featureCheck.coverCleanedUp, true, "PageTurnController.cancel() must unmount .wf-cover-layer cleanly");
  assert.equal(featureCheck.searchTop, "10px", "BookReader search bar must dock at top-right");
  assert.notEqual(featureCheck.readerWideDisplay, "none", "BookReader left-edge TOC rail must display on wide panes");
  assert.equal(featureCheck.readerHiddenDisplay, "none", "BookReader TOC host with [hidden] must stay hidden");
  assert.equal(featureCheck.readerNarrowDisplay, "none", "BookReader TOC rail must auto-hide on narrow panes");
  assert.notEqual(featureCheck.readerNarrowModalDisplay, "none", "BookReader TOC modal must show on narrow panes");
  assert.equal(featureCheck.singleLeftMargin, 28, "Single-page mode must enforce 28px centered sheet pad");
  assert.notEqual(featureCheck.wideDisplay, "none", "Markdown left-edge TOC rail must display on wide panes (>= 50rem)");
  assert.equal(featureCheck.closedOpacity, "0", "Markdown TOC card must stay invisible until hovered or pinned");
  assert.equal(featureCheck.openOpacity, "1", "Markdown TOC card must reveal when .is-open is active");
  assert.equal(featureCheck.narrowDisplay, "none", "Markdown TOC rail must auto-hide on narrow panes (< 50rem)");
  assert.notEqual(featureCheck.narrowModalDisplay, "none", "Command-triggered TOC modal must still show on narrow panes");

  await page.close();
});

console.log("[test:webgl] WebGL2 Meadow + Book Reader + Tufte Sidenotes + Milestone 3 verified");
