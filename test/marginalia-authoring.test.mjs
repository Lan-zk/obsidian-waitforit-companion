import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EditorState } from "@codemirror/state";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadAuthoringModule() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "editor", "marginalia-authoring.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
    external: ["@codemirror/view"],
    plugins: [
      {
        name: "obsidian-stub",
        setup(build) {
          build.onResolve({ filter: /^obsidian$/ }, () => ({
            path: "obsidian",
            namespace: "obsidian-stub",
          }));
          build.onLoad({ filter: /.*/, namespace: "obsidian-stub" }, () => ({
            contents: `export class Modal {}`,
            loader: "js",
          }));
        },
      },
    ],
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("planInsertSidenoteTransaction picks non-colliding label and applies cleanly in one CM6 transaction", async () => {
  const { planInsertSidenoteTransaction } = await loadAuthoringModule();
  const initialDoc = [
    "Paragraph one[^1] leads to target prose.",
    "",
    "[^1]: Existing first sidenote",
  ].join("\n");

  const cursor = initialDoc.indexOf("target prose") + "target prose".length;
  const plan = planInsertSidenoteTransaction(initialDoc, cursor, "Author marginalia\nsecond line");
  assert.ok(plan);
  assert.equal(plan.label, "2");

  const state = EditorState.create({ doc: initialDoc });
  const tr = state.update({
    changes: plan.changes,
    selection: { anchor: plan.nextCursorPos },
  });
  const updated = tr.state.doc.toString();
  assert.equal(
    updated,
    [
      "Paragraph one[^1] leads to target prose[^2].",
      "",
      "[^1]: Existing first sidenote",
      "[^2]: Author marginalia",
      "    second line",
    ].join("\n")
  );
  assert.equal(tr.state.sliceDoc(plan.nextCursorPos - 4, plan.nextCursorPos), "[^2]");
});

test("planUpdateFootnoteDefinitionTransaction updates existing [^r-N] or [^N] cleanly", async () => {
  const { planUpdateFootnoteDefinitionTransaction } = await loadAuthoringModule();
  const doc = [
    "Annotated ==phrase==[^r-1].",
    "",
    "[^r-1]: Original margin thought",
    "[^2]: Second note",
  ].join("\n");

  const edit = planUpdateFootnoteDefinitionTransaction(doc, "r-1", "Refined margin thought");
  assert.ok(edit);
  const state = EditorState.create({ doc });
  const next = state.update({ changes: edit }).state.doc.toString();
  assert.equal(
    next,
    [
      "Annotated ==phrase==[^r-1].",
      "",
      "[^r-1]: Refined margin thought",
      "[^2]: Second note",
    ].join("\n")
  );
});

test("planInsertMarginCalloutTransaction wraps selection into unboxed [!margin] template", async () => {
  const { planInsertMarginCalloutTransaction } = await loadAuthoringModule();
  const doc = "Before paragraph.\n\nDraft thought here.\n\nAfter paragraph.";
  const from = doc.indexOf("Draft thought here.");
  const to = from + "Draft thought here.".length;
  const plan = planInsertMarginCalloutTransaction(doc, from, to, "Fallback");
  const state = EditorState.create({ doc });
  const next = state.update({
    changes: plan.change,
    selection: { anchor: plan.anchor, head: plan.head },
  }).state.doc.toString();

  assert.equal(
    next,
    "Before paragraph.\n\n> [!margin]\n> Draft thought here.\n\nAfter paragraph."
  );
});
