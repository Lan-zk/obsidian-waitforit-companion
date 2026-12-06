import assert from "node:assert/strict";

/** Book reader pagination, text anchors, page-turn engines, and left-edge TOC rails. */
export async function runReaderPaginationSuite(page) {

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
    tocCard.style.transition = "none";
    tocHost.appendChild(tocCard);
    mdContent.appendChild(tocHost);
    mdLeaf.appendChild(mdContent);
    document.body.appendChild(mdLeaf);

    const wideDisplay = getComputedStyle(tocHost).display;
    tocHost.classList.add("is-right");
    const rightAnchorStyle = getComputedStyle(tocHost);
    const rightEdgePos = rightAnchorStyle.right;
    const rightLeftAuto = rightAnchorStyle.left;
    const rightCardRight = getComputedStyle(tocCard).right;
    tocHost.classList.remove("is-right");
    tocHost.hidden = true;
    const mdHiddenDisplay = getComputedStyle(tocHost).display;
    tocHost.hidden = false;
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
      rightEdgePos,
      rightLeftAuto,
      rightCardRight,
      mdHiddenDisplay,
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
  assert.equal(featureCheck.rightEdgePos, "16px", "Markdown right-edge TOC host must anchor to right: 16px");
  assert.notEqual(featureCheck.rightLeftAuto, "10px", "Right-edge TOC host must release left: 10px");
  assert.notEqual(featureCheck.rightCardRight, "auto", "Right-edge TOC card must expand leftward from the rail");
  assert.equal(featureCheck.mdHiddenDisplay, "none", "Markdown TOC host with [hidden] must stay hidden");
  assert.equal(featureCheck.closedOpacity, "0", "Markdown TOC card must stay invisible until hovered or pinned");
  assert.equal(featureCheck.openOpacity, "1", "Markdown TOC card must reveal when .is-open is active");
  assert.equal(featureCheck.narrowDisplay, "none", "Markdown TOC rail must auto-hide on narrow panes (< 50rem)");
  assert.notEqual(featureCheck.narrowModalDisplay, "none", "Command-triggered TOC modal must still show on narrow panes");

  // Regression probe: packed multi-section virtual book chapters populate both columns cleanly
  const packedProbe = await page.evaluate(() => {
    const pageWidth = 420;
    const gap = 48;
    const stageWidth = pageWidth * 2 + gap;
    const stage = document.createElement("div");
    stage.className = "wf-reader-stage wf-two";
    stage.style.cssText = `position:fixed;left:40px;top:40px;width:${stageWidth}px;height:600px;background:#faf9f6;overflow:hidden;z-index:9999;`;

    const content = document.createElement("div");
    content.className = "wf-reader-content markdown-rendered";
    content.style.cssText = `width:${stageWidth}px;height:100%;column-width:${pageWidth}px;column-gap:${gap}px;column-fill:auto;`;

    const makeSection = (titleText) => {
      const sec = document.createElement("section");
      sec.className = "wf-book-section";
      const h1 = document.createElement("h1");
      h1.className = "wf-reader-doc-title inline-title";
      h1.textContent = titleText;
      const p = document.createElement("p");
      p.textContent = "Short note content that fits easily on a single page.";
      sec.appendChild(h1);
      sec.appendChild(p);
      return { sec, h1 };
    };

    const s0 = makeSection("01-paper");
    const s1 = makeSection("02-typography");
    content.appendChild(s0.sec);
    content.appendChild(s1.sec);
    stage.appendChild(content);
    document.body.appendChild(stage);

    const stageRect = stage.getBoundingClientRect();
    const r0 = s0.sec.getBoundingClientRect();
    const r1 = s1.sec.getBoundingClientRect();
    const t0 = s0.h1.getBoundingClientRect();
    const t1 = s1.h1.getBoundingClientRect();
    stage.remove();

    return {
      stageLeft: stageRect.left,
      stageWidth: stageRect.width,
      r0Left: r0.left,
      r0Right: r0.right,
      r1Left: r1.left,
      topDelta: Math.abs(t0.top - t1.top),
    };
  });
  assert.ok(packedProbe.r1Left > packedProbe.r0Right, "Second short section must flow into the right column");
  assert.ok(
    packedProbe.r1Left >= packedProbe.stageLeft + packedProbe.stageWidth / 2 - 2,
    `Second section must start in the right page half (got left=${packedProbe.r1Left})`
  );
  assert.ok(packedProbe.topDelta <= 2, `Paired section headings must align at the top (delta=${packedProbe.topDelta}px)`);
}

