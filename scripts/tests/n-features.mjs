import assert from "node:assert/strict";
import path from "node:path";
import esbuild from "esbuild";
import { HARNESS_URL, ROOT } from "./shared.mjs";

export async function runNoteFeaturesSuite(openPage) {
  const bundle = await esbuild.build({
    stdin: { contents: 'export * from "./src/reader/link-marginalia"; export * from "./src/reader/annotation-store"; export { ReaderAppearancePopover } from "./src/reader/overlays";', resolveDir: ROOT }, bundle: true, write: false,
    globalName: "NoteFeatures", format: "iife",
    alias: { obsidian: path.join(ROOT, "scripts/tests/standalone-host.mjs") },
  });
  for (const width of [1440, 390]) {
    const page = await openPage(HARNESS_URL, { width, height: 800, deviceScaleFactor: 1 });
    try {
      await page.evaluate(bundle.outputFiles[0].text);
      const result = await page.evaluate(async () => {
        document.body.replaceChildren();
        window.createDiv = opts => document.body.createDiv(opts);
        const leaf = document.body.createDiv({ cls: "workspace-leaf-content", attr: { "data-type": "markdown" } });
        const host = leaf.createDiv({ cls: "view-content" }).createDiv({ cls: "markdown-preview-view" });
        const citation = host.createSpan({ cls: "wf-ai-citation-ref", text: "[1]" });
        const file = { path: "A.md" };
        const target = { basename: "B", extension: "md" };
        const controller = new window.NoteFeatures.LinkMarginaliaController({
          settings: { enableOutlinkPreviewMarginalia: true },
          app: { metadataCache: { getFirstLinkpathDest: () => target },
            vault: { cachedRead: note => note === file ? "[[B]]" : "First sentence. Second sentence." } },
        });
        await controller.render({ file }, host, file);
        const panel = host.querySelector(".wf-link-marginalia");
        const details = panel.querySelector("details");
        const collapsed = !details.open;
        details.querySelector("summary").click();
        return [getComputedStyle(panel).position, panel.getBoundingClientRect().left > host.clientWidth / 2,
          collapsed, details.open, details.querySelector("p").textContent, citation.isConnected];
      });
      const interaction = await page.evaluate(async () => {
        const root = document.body.createDiv();
        root.createEl("p", { text: "One two" });
        const store = window.NoteFeatures.annotationStore("readonly", "A.md", {}, {}, async () => {});
        await store.update(() => ["highlight", "note"].map((kind, i) => ({
          id: kind, kind, anchor: { v: 1, quote: i ? "two" : "One", hint: 0, prefix: "" },
          filePath: "A.md", createdAt: 1, updatedAt: 1,
        })));
        const clicked = [];
        window.NoteFeatures.renderDetachedAnnotations(root, await store.list(), record => clicked.push(record.id));
        root.querySelector('.wf-detached-mark[data-kind="highlight"]').click();
        root.querySelector(".wf-detached-note").click();
        return clicked;
      });
      assert.deepEqual(interaction, ["highlight", "note"]);
      assert.deepEqual(result, [width > 1000 ? "absolute" : "static", width > 1000, width < 1000, width < 1000, "First sentence.", true]);

      if (width > 1000) {
        const { injectBundles } = await import("./shared.mjs");
        await injectBundles(page);
        const drift = await page.evaluate(() => {
          const vp = document.body.createDiv({ cls: "wf-reader-viewport" });
          vp.setCssProps({ position: "relative", width: "1200px", height: "700px", "--wf-stage-width": "860px" });
          const state = { bookFontScale: 1.0, bookLineHeight: 1.72, bookMarginScale: 1.0, bookJustify: false, bookFootnoteMode: "popover", bookPageMode: "auto", bookPageStyle: "curl", bookAnimate: true, latinFontPreset: "default", latinFontCustom: "", cjkFontPreset: "default", cjkFontCustom: "", marginaliaFontPreset: "default", marginaliaFontCustom: "" };
          const pop = new window.NoteFeatures.ReaderAppearancePopover(vp, () => state, (k, v) => {
            state[k] = v;
            if (k === "bookFontScale") {
              vp.setCssProps({ "--wf-stage-width": `${Math.round(860 * Math.min(1.25, v * 0.95))}px` });
            }
          });
          pop.open();
          const dialog = vp.querySelector(".wf-reader-aa-pop");
          const buttons = dialog.querySelectorAll("button.wf-reader-aa-opt");
          const decBtn = buttons[0];
          const incBtn = buttons[1];
          const basePopLeft = dialog.getBoundingClientRect().left;
          const baseIncLeft = incBtn.getBoundingClientRect().left;
          let maxDelta = 0;
          for (let i = 0; i < 4; i++) {
            incBtn.click();
            maxDelta = Math.max(maxDelta, Math.abs(dialog.getBoundingClientRect().left - basePopLeft), Math.abs(incBtn.getBoundingClientRect().left - baseIncLeft));
          }
          for (let i = 0; i < 4; i++) {
            decBtn.click();
            maxDelta = Math.max(maxDelta, Math.abs(dialog.getBoundingClientRect().left - basePopLeft), Math.abs(incBtn.getBoundingClientRect().left - baseIncLeft));
          }
          pop.close(false);
          vp.remove();
          return maxDelta;
        });
        assert.ok(drift <= 0.5, `Aa popover drifted ${drift}px on scale clicks`);
      }
    } finally {
      await page.close();
    }
  }
}
