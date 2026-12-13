import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { HARNESS_URL, ROOT } from "./shared.mjs";

const VIEWPORTS = [
  [1440, 900, "desktop"],
  [820, 1080, "tablet"],
  [390, 844, "phone"],
];

const THEME_CSS_PATH = path.resolve(ROOT, "..", "obsidian-waitforit-theme", "theme.css");

function parseCssAlpha(bg) {
  const rgba = bg.match(/rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*(?:,\s*([\d.]+)\s*)?\)/i);
  if (rgba) return rgba[1] === undefined ? 1 : Number(rgba[1]);
  const slash = bg.match(/\/\s*([\d.]+)\s*\)$/);
  if (slash) return Number(slash[1]);
  return 1;
}

/** Bookshelf CSS & responsive layout suite (standalone styles.css, plus combined Waitforit theme.css when present). */
export async function runBookshelfSuite(openPage) {
  const themeCss = fs.existsSync(THEME_CSS_PATH) ? fs.readFileSync(THEME_CSS_PATH, "utf8") : null;
  const modes = themeCss ? ["standalone", "theme+companion"] : ["standalone"];

  for (const mode of modes) {
    for (const [width, height, label] of VIEWPORTS) {
      const page = await openPage(HARNESS_URL, { width, height, deviceScaleFactor: 1 });
      const metrics = await page.evaluate(
        ({ injectedThemeCss, viewportLabel }) => {
          document.body.innerHTML = "";
          document.body.className = "theme-light";
          if (viewportLabel === "phone") document.body.classList.add("is-mobile", "is-phone");
          else if (viewportLabel === "tablet") document.body.classList.add("is-mobile", "is-tablet");

          // Hostile Obsidian app.css button baseline (058a6d7 / 0.4.0 real-device specificity guard)
          const appBaseline = document.createElement("style");
          appBaseline.textContent = `
            button:not(.clickable-icon) {
              height: 32px;
              padding: 4px 12px;
              background-color: #ffffff;
              box-shadow: 0 1px 1px rgba(0, 0, 0, 0.1);
              white-space: nowrap;
            }
          `;
          document.head.appendChild(appBaseline);

          if (injectedThemeCss) {
            const themeStyle = document.createElement("style");
            themeStyle.textContent = injectedThemeCss;
            document.head.appendChild(themeStyle);
          }

          const leafContent = document.createElement("div");
          leafContent.className = "workspace-leaf-content";
          leafContent.setAttribute("data-type", "waitforit-bookshelf");
          leafContent.style.cssText = "position:fixed;inset:0;width:100%;height:100%;overflow:hidden;";

          const viewContent = document.createElement("div");
          viewContent.className = "view-content wf-bookshelf-view";
          viewContent.style.cssText = "width:100%;height:100%;overflow:auto;";

          const root = document.createElement("div");
          root.className = "wf-bs-root";
          if (viewportLabel === "tablet") root.classList.add("is-tablet");
          if (viewportLabel === "phone") root.classList.add("is-phone");

          const header = document.createElement("div");
          header.className = "wf-bs-header";
          const titleBlock = document.createElement("div");
          titleBlock.className = "wf-bs-title-block";
          const h1 = document.createElement("h1");
          h1.className = "wf-bs-title";
          h1.textContent = "书架";
          titleBlock.appendChild(h1);

          const controls = document.createElement("div");
          controls.className = "wf-bs-controls";
          const searchWrap = document.createElement("div");
          searchWrap.className = "wf-bs-search-wrap";
          const searchInput = document.createElement("input");
          searchInput.className = "wf-bs-search-input";
          searchInput.type = "search";
          searchInput.placeholder = "搜索书名…";
          searchWrap.appendChild(searchInput);
          controls.appendChild(searchWrap);
          header.appendChild(titleBlock);
          header.appendChild(controls);

          const body = document.createElement("div");
          body.className = "wf-bs-body";
          const main = document.createElement("div");
          main.className = "wf-bs-main";

          const desk = document.createElement("div");
          desk.className = "wf-bs-desk";
          const deskGrid = document.createElement("div");
          deskGrid.className = "wf-bs-desk-grid";
          const deskHero = document.createElement("div");
          deskHero.className = "wf-bs-desk-hero";

          const heroCover = document.createElement("button");
          heroCover.className = "wf-bs-hero-cover";
          heroCover.type = "button";
          const typo = document.createElement("div");
          typo.className = "wf-bs-typo-cover";
          const typoTitle = document.createElement("div");
          typoTitle.className = "wf-bs-typo-title";
          typoTitle.textContent = "Waitforit Specimen Book";
          typo.appendChild(typoTitle);
          const seal = typoTitle.cloneNode(false);
          seal.className = "wf-bs-typo-seal";
          seal.textContent = "Canvas";
          typo.appendChild(seal);
          heroCover.appendChild(typo);

          const heroInfo = document.createElement("div");
          heroInfo.className = "wf-bs-hero-info";
          const primaryBtn = document.createElement("button");
          primaryBtn.className = "wf-bs-btn-primary";
          primaryBtn.type = "button";
          primaryBtn.textContent = "继续阅读";
          heroInfo.appendChild(primaryBtn);

          deskHero.appendChild(heroCover);
          deskHero.appendChild(heroInfo);
          deskGrid.appendChild(deskHero);
          desk.appendChild(deskGrid);
          main.appendChild(desk);

          const tier = document.createElement("div");
          tier.className = "wf-bs-tier";
          const items = document.createElement("div");
          items.className = "wf-bs-tier-items is-front-mode";
          const frontBtn = document.createElement("button");
          frontBtn.className = "wf-bs-front-btn";
          frontBtn.type = "button";
          const frontCover = document.createElement("div");
          frontCover.className = "wf-bs-front-cover";
          frontBtn.appendChild(frontCover);
          items.appendChild(frontBtn);
          const ledge = document.createElement("div");
          ledge.className = "wf-bs-ledge";
          tier.appendChild(items);
          tier.appendChild(ledge);
          main.appendChild(tier);

          const scrim = document.createElement("div");
          scrim.className = "wf-bs-scrim";
          const inspector = document.createElement("aside");
          inspector.className = "wf-bs-inspector";
          const editField = document.createElement("div");
          editField.className = "wf-bs-edit-field";
          const editInput = document.createElement("input");
          editInput.type = "text";
          editInput.value = "Book";
          editField.appendChild(editInput);
          const swatchBtn = document.createElement("button");
          swatchBtn.className = "wf-bs-swatch is-active";
          swatchBtn.type = "button";
          swatchBtn.style.setProperty("--wf-bs-swatch", "#546358");
          editField.appendChild(swatchBtn);
          inspector.appendChild(editField);

          body.appendChild(main);
          body.appendChild(scrim);
          body.appendChild(inspector);
          root.appendChild(header);
          root.appendChild(body);
          viewContent.appendChild(root);
          leafContent.appendChild(viewContent);
          document.body.appendChild(leafContent);

          const coverRect = heroCover.getBoundingClientRect();
          const typoRect = typo.getBoundingClientRect();
          const searchRect = searchInput.getBoundingClientRect();
          const searchHit = document.elementFromPoint(
            searchRect.left + searchRect.width / 2,
            searchRect.top + searchRect.height / 2
          );

          const closedVis = getComputedStyle(inspector).visibility;
          inspector.style.transition = "none";
          inspector.classList.add("is-open");
          const openVis = getComputedStyle(inspector).visibility;
          const openBg = getComputedStyle(inspector).backgroundColor;
          const openRect = inspector.getBoundingClientRect();

          return {
            innerWidth,
            scrollWidth: root.scrollWidth,
            clientWidth: root.clientWidth,
            canvasBadgeVisible: seal.innerText === "Canvas" && seal.getBoundingClientRect().width > 0,
            coverHeight: coverRect.height,
            typoContained: typoRect.right <= coverRect.right + 1 && typoRect.bottom <= coverRect.bottom + 1,
            searchClickable: Boolean(searchHit && (searchHit === searchInput || searchInput.contains(searchHit))),
            closedVis,
            openVis,
            openBg,
            openLeft: openRect.left,
            openRight: openRect.right,
            searchFontSize: parseFloat(getComputedStyle(searchInput).fontSize),
            editInputFontSize: parseFloat(getComputedStyle(editInput).fontSize),
            swatchBg: getComputedStyle(swatchBtn).backgroundColor,
            swatchWidth: swatchBtn.getBoundingClientRect().width,
            swatchHeight: swatchBtn.getBoundingClientRect().height,
          };
        },
        { injectedThemeCss: mode === "theme+companion" ? themeCss : null, viewportLabel: label }
      );

      const tag = `${mode} ${label} ${width}×${height}`;
      assert.ok(
        metrics.scrollWidth <= metrics.clientWidth + 1,
        `${tag}: horizontal overflow detected (${metrics.scrollWidth} > ${metrics.clientWidth})`
      );
      assert.ok(metrics.canvasBadgeVisible, `${tag}: Canvas cover badge must render`);
      const minCoverH = label === "phone" ? 95 : 120;
      assert.ok(
        metrics.coverHeight >= minCoverH,
        `${tag}: .wf-bs-hero-cover height squished (${metrics.coverHeight}px < ${minCoverH}px)`
      );
      assert.equal(metrics.typoContained, true, `${tag}: .wf-bs-typo-cover must stay within hero cover bounds`);
      assert.equal(metrics.searchClickable, true, `${tag}: search input must be hit-testable`);
      assert.equal(metrics.swatchBg, "rgb(84, 99, 88)", `${tag}: .wf-bs-swatch must not be clobbered to #ffffff by app.css`);
      assert.ok(metrics.swatchWidth <= 30 && metrics.swatchHeight <= 30, `${tag}: .wf-bs-swatch must stay compact square`);

      if (label === "tablet" || label === "phone") {
        assert.equal(metrics.closedVis, "hidden", `${tag}: closed drawer/sheet must stay hidden`);
        assert.equal(metrics.openVis, "visible", `${tag}: open drawer/sheet must become visible`);
        assert.ok(
          parseCssAlpha(metrics.openBg) >= 0.95,
          `${tag}: open drawer/sheet background must stay opaque (got ${metrics.openBg})`
        );
        assert.ok(
          metrics.openLeft >= -1 && metrics.openRight <= metrics.innerWidth + 1,
          `${tag}: open drawer/sheet must fit within viewport (${metrics.openLeft}..${metrics.openRight})`
        );
        assert.ok(
          metrics.searchFontSize >= 16 && metrics.editInputFontSize >= 16,
          `${tag}: mobile inputs must be >= 16px to prevent iOS WKWebView auto-zoom (search=${metrics.searchFontSize}, edit=${metrics.editInputFontSize})`
        );
      }

      await page.close();
    }
  }
}
