import assert from "node:assert/strict";
import path from "node:path";
import esbuild from "esbuild";
import { HARNESS_URL, ROOT } from "./shared.mjs";

export async function runNoteFeaturesSuite(openPage) {
  const bundle = await esbuild.build({
    stdin: { contents: 'export * from "./src/reader/link-marginalia"; export * from "./src/reader/annotation-store";', resolveDir: ROOT }, bundle: true, write: false,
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
    } finally {
      await page.close();
    }
  }
}
