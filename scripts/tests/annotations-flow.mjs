import assert from "node:assert/strict";

/** Sidenote toggles, search highlight ranges, scroll fade, and LP margin projection. */
export async function runAnnotationsFlowSuite(page) {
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
}

