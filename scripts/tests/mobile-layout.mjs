import assert from "node:assert/strict";
import { HARNESS_URL } from "./shared.mjs";

const VIEWPORTS = [
  [1440, 900, "desktop"],
  [720, 800, "tablet"],
  [375, 812, "phone"],
];

/** Fixed multi-viewport checks: status bar reachability, safe-area flush, drawer/lightbox layering, stable page height. */
export async function runMobileLayoutSuite(openPage) {
  for (const [width, height, label] of VIEWPORTS) {
    const page = await openPage(HARNESS_URL, { width, height, deviceScaleFactor: 1 });
    const metrics = await page.evaluate((vpLabel) => {
      document.body.innerHTML = "";
      document.body.className = "theme-light";

      const host = document.createElement("div");
      host.className = "wf-book-reader-pane";
      host.style.cssText = "position:fixed;inset:0;background:#faf9f6;overflow:hidden;";
      const vc = document.createElement("div");
      vc.className = "view-content";
      vc.style.cssText = "width:100%;height:100%;padding:0;";
      const vp = document.createElement("div");
      vp.className = "wf-reader-viewport";
      vp.style.cssText = "width:100%;height:100%;";
      const stage = document.createElement("div");
      stage.className = "wf-reader-stage wf-single";
      const content = document.createElement("div");
      content.className = "wf-reader-content markdown-rendered";
      for (let i = 0; i < 24; i++) {
        const p = document.createElement("p");
        p.textContent = `Paragraph ${i}: ` + "quiet paper mineral ink across columns. ".repeat(6);
        content.appendChild(p);
      }
      stage.appendChild(content);

      const status = document.createElement("div");
      status.className = "wf-reader-status";
      const group = document.createElement("div");
      group.className = "wf-reader-status-group";
      const prev = document.createElement("button");
      prev.className = "wf-reader-nav-btn";
      prev.textContent = "‹";
      group.appendChild(prev);
      const actions = document.createElement("div");
      actions.className = "wf-reader-status-actions";
      const aa = document.createElement("button");
      aa.className = "wf-reader-layout-btn wf-reader-aa-btn";
      aa.textContent = "Aa";
      const toc = document.createElement("button");
      toc.className = "wf-reader-layout-btn wf-reader-toc-btn";
      toc.textContent = "TOC";
      actions.appendChild(aa);
      actions.appendChild(toc);
      const center = document.createElement("div");
      center.className = "wf-reader-status-center";
      center.innerHTML = "<span class='wf-reader-meta-label'>Section</span><span class='wf-reader-remaining'>≈ 4 min left</span>";
      const controls = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
      controls.className = "wf-reader-status-controls";
      controls.append(group, center, actions);
      status.appendChild(controls);

      const drawer = document.createElement("div");
      drawer.className = "wf-anno-drawer";
      drawer.innerHTML = "<div class='wf-anno-drawer-head'>Annotations</div><div class='wf-anno-drawer-list'></div>";

      vp.appendChild(stage);
      vp.appendChild(status);
      vp.appendChild(drawer);
      vc.appendChild(vp);
      host.appendChild(vc);

      const lightbox = document.createElement("div");
      lightbox.className = "wf-lightbox is-open";
      lightbox.innerHTML = "<div class='wf-lightbox-toolbar'></div><div class='wf-lightbox-stage'><div class='wf-lightbox-media'></div></div>";
      const searchBox = document.createElement("div");
      searchBox.className = "wf-reader-search";
      const searchInput = document.createElement("input");
      searchInput.className = "wf-reader-search-input";
      searchBox.appendChild(searchInput);
      const notePop = document.createElement("div");
      notePop.className = "wf-anno-note-pop";
      const noteInput = document.createElement("textarea");
      noteInput.className = "wf-anno-note-input";
      notePop.appendChild(noteInput);
      vp.appendChild(searchBox);
      vp.appendChild(notePop);
      document.body.appendChild(host);

      const statusRect = status.getBoundingClientRect();
      const aaRect = aa.getBoundingClientRect();
      const aaHit = document.elementFromPoint(aaRect.left + aaRect.width / 2, aaRect.top + aaRect.height / 2);

      document.body.appendChild(lightbox);
      const drawerStyle = getComputedStyle(drawer);
      const lightboxStyle = getComputedStyle(lightbox);
      const drawerRect = drawer.getBoundingClientRect();
      const lightboxRect = lightbox.getBoundingClientRect();

      const stageHeight = stage.getBoundingClientRect().height;
      const statusTop = statusRect.top;
      content.style.setProperty("--wf-page-offset", "-100%");
      const stageHeightAfterTurn = stage.getBoundingClientRect().height;
      const statusTopAfterTurn = status.getBoundingClientRect().top;

      if (vpLabel === "phone") document.body.classList.add("is-mobile", "is-phone");
      else if (vpLabel === "tablet") document.body.classList.add("is-mobile", "is-tablet");
      const searchInputFontSize = parseFloat(getComputedStyle(searchInput).fontSize);
      const noteInputFontSize = parseFloat(getComputedStyle(noteInput).fontSize);

      const out = {
        innerWidth,
        innerHeight,
        statusBottomGap: innerHeight - statusRect.bottom,
        statusHeight: statusRect.height,
        aaClickable: Boolean(aaHit && (aaHit === aa || aa.contains(aaHit))),
        aaInsideViewport: aaRect.right <= innerWidth && aaRect.bottom <= innerHeight,
        tocDisplay: getComputedStyle(toc).display,
        drawerZ: Number(drawerStyle.zIndex),
        drawerFits: drawerRect.left >= 0 && drawerRect.right <= innerWidth,
        drawerBelowStatus: drawerRect.bottom <= innerHeight,
        lightboxZ: Number(lightboxStyle.zIndex),
        lightboxCovers: Math.round(lightboxRect.width) === innerWidth && Math.round(lightboxRect.height) === innerHeight,
        lightboxFits: lightboxRect.left === 0 && lightboxRect.top === 0,
        stageStable: Math.abs(stageHeightAfterTurn - stageHeight) < 0.5,
        statusStable: Math.abs(statusTopAfterTurn - statusTop) < 0.5,
        searchInputFontSize,
        noteInputFontSize,
      };

      host.remove();
      lightbox.remove();
      return out;
    }, label);

    const tag = `${label} ${width}×${height}`;
    assert.ok(metrics.statusBottomGap >= -1 && metrics.statusBottomGap <= 1, `${tag}: status bar must sit flush to the viewport bottom (gap ${metrics.statusBottomGap}px)`);
    assert.ok(metrics.statusHeight >= 28 && metrics.statusHeight <= 48, `${tag}: status bar height must stay tappable (got ${metrics.statusHeight}px)`);
    assert.equal(metrics.aaClickable, true, `${tag}: Aa action must be hit-testable through the status bar`);
    assert.equal(metrics.aaInsideViewport, true, `${tag}: Aa action must stay inside the viewport`);
    assert.equal(metrics.tocDisplay !== "none", width < 800, `${tag}: TOC action visibility must follow the narrow-pane container query`);
    assert.ok(metrics.drawerZ >= 29, `${tag}: annotation drawer must layer above reader chrome`);
    assert.equal(metrics.drawerFits, true, `${tag}: annotation drawer must fit the viewport width`);
    assert.equal(metrics.drawerBelowStatus, true, `${tag}: annotation drawer must end above the viewport bottom`);
    assert.ok(metrics.lightboxZ > metrics.drawerZ, `${tag}: lightbox must layer above the annotation drawer`);
    assert.equal(metrics.lightboxCovers, true, `${tag}: lightbox must cover the full viewport`);
    assert.equal(metrics.lightboxFits, true, `${tag}: lightbox must pin to the viewport origin`);
    assert.equal(metrics.stageStable, true, `${tag}: page turns must not change stage height`);
    assert.equal(metrics.statusStable, true, `${tag}: page turns must not shift the status bar`);
    if (label === "phone" || label === "tablet") {
      assert.ok(
        metrics.searchInputFontSize >= 16 && metrics.noteInputFontSize >= 16,
        `${tag}: mobile reader/note inputs must be >= 16px (search=${metrics.searchInputFontSize}, note=${metrics.noteInputFontSize})`
      );
    }

    await page.close();
  }
}
