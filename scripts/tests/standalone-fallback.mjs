import assert from "node:assert/strict";
import path from "node:path";
import esbuild from "esbuild";
import { HARNESS_URL, ROOT } from "./shared.mjs";

export async function runStandaloneFallbackSuite(openPage) {
  const result = await esbuild.build({
    entryPoints: [path.join(ROOT, "scripts/tests/standalone-fixture.mjs")],
    alias: { obsidian: path.join(ROOT, "scripts/tests/standalone-host.mjs") },
    bundle: true,
    format: "iife",
    globalName: "StandaloneFixture",
    write: false,
  });

  for (const host of [
    { width: 1200, height: 820, phone: false, dark: false, minimal: false },
    { width: 390, height: 824, phone: true, dark: true, minimal: true },
  ]) {
    const page = await openPage(HARNESS_URL, { ...host, deviceScaleFactor: 1 });
    try {
      await page.setEmulatedMedia({ media: "screen" });
      await page.evaluate(result.outputFiles[0].text);
      await page.evaluate((opts) => window.StandaloneFixture.mount(opts), host);
      await page.evaluate(async () => {
        const assert = (condition, message) => { if (!condition) throw new Error(message); };
        const get = (selector) => {
          const element = document.querySelector(selector);
          assert(element, `Missing ${selector}`);
          return element;
        };
        const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const until = async (predicate, label) => {
          for (let i = 0; i < 80; i++) {
            if (window.fixtureError) throw new Error(window.fixtureError);
            if (predicate()) return;
            await pause(25);
          }
          throw new Error(`Timed out waiting for ${label}`);
        };
        const contained = (element) => {
          const rect = element.getBoundingClientRect();
          assert(rect.width > 0 && rect.height > 0 && rect.left >= -1 && rect.right <= innerWidth + 1,
            `Outside viewport: ${element.className} (${rect.left}, ${rect.right})`);
        };
        const clickable = (element) => {
          contained(element);
          const rect = element.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          assert(element.contains(hit), `Obscured control: ${element.className} by ${hit?.className}`);
        };

        const canvasLabel = document.body.classList.contains("is-phone") ? "白板" : "Canvas";
        assert([...document.querySelectorAll(".wf-bs-typo-seal")].some(seal => seal.textContent === canvasLabel),
          "Canvas card should show its localized format badge");

        // Resolve CSS Color 4 values before alpha compositing against the nearest surfaces.
        const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const rgba = (color) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          return Array.from(ctx.getImageData(0, 0, 1, 1).data, (v) => v / 255);
        };
        const composite = (fg, bg) => bg.map((v, i) => i === 3 ? 1 : fg[i] * fg[3] + v * (1 - fg[3]));
        const luminance = (color) => color.slice(0, 3).reduce((sum, v, i) =>
          sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), 0
        );
        const contrast = (el, threshold = 4.5) => {
          const ancestry = [];
          for (let node = el; node; node = node.parentElement) ancestry.unshift(getComputedStyle(node));
          const bg = ancestry.reduce((color, style) => composite(rgba(style.backgroundColor), color), [1, 1, 1, 1]);
          const ink = rgba(getComputedStyle(el).color);
          ink[3] *= ancestry.reduce((opacity, style) => opacity * Number(style.opacity), 1);
          const fg = composite(ink, bg);
          const levels = [luminance(fg), luminance(bg)].sort((a, b) => a - b);
          const ratio = (levels[1] + 0.05) / (levels[0] + 0.05);
          assert(ratio >= threshold, `Low contrast (${ratio.toFixed(2)}): ${el.className} ${el.textContent}`);
        };
        const key = (target, value) => target.dispatchEvent(new KeyboardEvent("keydown", {
          key: value, bubbles: true, cancelable: true,
        }));
        const rove = (toolbar) => {
          const stops = () => [...toolbar.querySelectorAll("button")].filter((btn) => btn.tabIndex === 0);
          assert(stops().length === 1, "Expected exactly one toolbar tab stop");
          stops()[0].focus();
          key(document.activeElement, "End");
          const last = document.activeElement;
          key(last, "ArrowRight");
          assert(document.activeElement !== last && document.activeElement === stops()[0], "Roving focus did not wrap");
          key(document.activeElement, "ArrowLeft");
          assert(document.activeElement === last && stops().length === 1, "Roving focus did not wrap backward");
          key(last, "Home");
          assert(document.activeElement === stops()[0] && document.activeElement !== last, "Home did not move focus");
        };

        assert([...document.styleSheets].every((sheet) => !sheet.href?.endsWith("/theme.css")), "Waitforit theme leaked into the host");
        const shelf = get(".wf-bs-root");
        const input = get(".wf-bs-search-input");
        contrast(get(".wf-bs-title"));
        clickable(input);
        input.value = "Field notes";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await until(() => get(".wf-bs-main").textContent.includes("Field notes")
          && !get(".wf-bs-main").textContent.includes("Second volume"), "bookshelf search");
        assert(shelf.scrollWidth <= shelf.clientWidth + 1, "Bookshelf overflows");
        const open = get(".wf-bs-btn-primary");
        clickable(open);
        open.click();
        await until(() => document.querySelector(".wf-reader-content p") &&
          !get(".wf-reader-content").classList.contains("is-repaginating"), "reader pagination");
        const stage = get(".wf-reader-stage");
        contained(stage);
        contrast(get(".wf-reader-content p"));

        const toolbar = get(".wf-reader-status-controls");
        rove(toolbar);
        const next = get(".wf-reader-status-group button:last-child");
        const counter = get(".wf-reader-counter");
        const before = counter.textContent;
        clickable(next);
        next.click();
        await until(() => counter.textContent !== before, "next page");
        next.blur();
        contrast(counter);

        const brush = get(".wf-anno-topbar");
        await until(() => Number(getComputedStyle(brush).opacity) >= 0.99, "brush fade-in");
        contained(brush);
        rove(brush);
        const highlight = brush.querySelectorAll(".wf-anno-btn")[1];
        clickable(highlight);
        contrast(highlight);
        highlight.click();
        assert(highlight.getAttribute("aria-pressed") === "true", "Highlight mode did not activate");
        const brushButtons = brush.querySelectorAll(".wf-anno-btn");
        const drawerToggle = brushButtons[brushButtons.length - 2];
        clickable(drawerToggle);
        drawerToggle.click();
        const drawer = get(".wf-anno-drawer");
        await until(() => !drawer.hidden && Number(getComputedStyle(drawer).opacity) >= 0.99 && drawer.querySelector(".wf-anno-drawer-empty"), "annotation drawer");
        contained(drawer);
        contrast(get(".wf-anno-drawer-title"));
        const notes = drawer.querySelector('button[data-filter="notes"]');
        clickable(notes);
        notes.click();
        assert(notes.getAttribute("aria-pressed") === "true", "Annotation filtering did not activate");
        drawer.querySelector(".wf-reader-overlay-close").click();
        assert(drawer.hidden, "Annotation drawer did not close");
        brushButtons[brushButtons.length - 1].click();
        assert(brush.hidden, "Brush did not collapse");

        const rail = get(".wf-md-toc-rail");
        assert(rail.querySelectorAll("button").length >= 2, "Expected multiple ink-rail ticks");
        const mobileToggle = get(".wf-reader-toc-btn");
        if (mobileToggle.getClientRects().length) {
          clickable(mobileToggle);
          mobileToggle.click();
        } else {
          const tick = rail.querySelector("button");
          clickable(tick);
          const box = tick.getBoundingClientRect();
          rail.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse", clientY: box.y + box.height / 2 }));
          rail.dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse", clientY: box.y + box.height / 2 }));
          await until(() => Number(getComputedStyle(tick).getPropertyValue("--wf-tick-wave")) > 0, "ink-rail wave");
          await until(() => getComputedStyle(get(".wf-md-toc-preview")).visibility === "visible", "TOC hover preview");
          const expand = get(".wf-md-toc-preview-expand");
          clickable(expand);
          expand.click();
        }
        const card = get(".wf-md-toc-card");
        await until(() => Number(getComputedStyle(card).opacity) >= 0.99, "TOC open");
        contained(card);
        const headings = card.querySelectorAll("button.wf-reader-toc-item");
        assert(headings.length >= 2, "Expected multiple TOC headings");
        contrast(headings[1]);
        clickable(headings[1]);
        headings[1].click();
        await until(() => get(".wf-reader-meta-label").textContent.includes("Fieldwork"), "TOC navigation");
      });
    } catch (error) {
      assert.fail(`${host.minimal ? "Minimal-like dark phone" : "Default-like light desktop"}: ${error.message}`);
    } finally {
      await page.close();
    }
  }
}
