import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadZenCoreModule() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "editor", "zen-core.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("shouldTriggerTypewriter only fires on real user input when not composing, selecting, or searching", async () => {
  const { shouldTriggerTypewriter } = await loadZenCoreModule();

  assert.equal(
    shouldTriggerTypewriter({
      docChanged: true,
      isUserInput: true,
      composing: false,
      pointerSelect: false,
      multiParagraphSelection: false,
      findOpen: false,
    }),
    true
  );

  assert.equal(
    shouldTriggerTypewriter({
      docChanged: true,
      isUserInput: true,
      composing: true,
      pointerSelect: false,
      multiParagraphSelection: false,
      findOpen: false,
    }),
    false
  );

  assert.equal(
    shouldTriggerTypewriter({
      docChanged: true,
      isUserInput: true,
      composing: false,
      pointerSelect: false,
      multiParagraphSelection: true,
      findOpen: false,
    }),
    false
  );

  assert.equal(
    shouldTriggerTypewriter({
      docChanged: true,
      isUserInput: true,
      composing: false,
      pointerSelect: false,
      multiParagraphSelection: false,
      findOpen: true,
    }),
    false
  );

  assert.equal(
    shouldTriggerTypewriter({
      docChanged: false,
      isUserInput: false,
      composing: false,
      pointerSelect: true,
      multiParagraphSelection: false,
      findOpen: false,
    }),
    false
  );
});

test("shouldPauseParagraphFocus pauses on multi-paragraph selection or Find open", async () => {
  const { shouldPauseParagraphFocus } = await loadZenCoreModule();

  assert.equal(shouldPauseParagraphFocus({ fromParaStart: 4, toParaStart: 4, findOpen: false }), false);
  assert.equal(shouldPauseParagraphFocus({ fromParaStart: 4, toParaStart: 8, findOpen: false }), true);
  assert.equal(shouldPauseParagraphFocus({ fromParaStart: 4, toParaStart: 4, findOpen: true }), true);
});

test("findSelectedTextEndPosition maps Chinese selection to sentence end and picks nearest repeated match", async () => {
  const { findSelectedTextEndPosition } = await loadZenCoreModule();
  const docText = [
    "# 标题",
    "第一段里有重复的句子。",
    "",
    "第二段写了一些其他内容。",
    "第三段里也有重复的句子，需要在这里改写。",
  ].join("\n");

  const nearThird = findSelectedTextEndPosition(docText, "重复的句子", 4);
  assert.deepEqual(nearThird, { line: 4, ch: 11 });

  const nearFirst = findSelectedTextEndPosition(docText, "重复的句子", 1);
  assert.deepEqual(nearFirst, { line: 1, ch: 10 });

  assert.equal(findSelectedTextEndPosition(docText, "   \n  "), null);
});

test("isEscBlockedByUi yields Esc to IME, modals, menus, Find, popovers, and open TOC card", async () => {
  const { isEscBlockedByUi } = await loadZenCoreModule();

  assert.equal(
    isEscBlockedByUi({
      isComposing: false,
      hasModal: false,
      hasMenu: false,
      hasSearch: false,
      hasPopover: false,
      hasTocCard: false,
    }),
    false
  );

  assert.equal(
    isEscBlockedByUi({
      isComposing: true,
      hasModal: false,
      hasMenu: false,
      hasSearch: false,
      hasPopover: false,
      hasTocCard: false,
    }),
    true
  );

  assert.equal(
    isEscBlockedByUi({
      isComposing: false,
      hasModal: false,
      hasMenu: false,
      hasSearch: true,
      hasPopover: false,
      hasTocCard: false,
    }),
    true
  );
});

test("planZenExit detaches only untouched Zen-created leaves and preserves modified or new notes", async () => {
  const { planZenExit } = await loadZenCoreModule();

  const plan = planZenExit({
    wasFocusMode: true,
    leaves: [
      { id: "0", createdByZen: false, path: "a.md", modifiedInZen: false, createdInZen: false },
      { id: "1", createdByZen: true, path: "ref.md", modifiedInZen: false, createdInZen: false },
      { id: "2", createdByZen: true, path: "draft.md", modifiedInZen: true, createdInZen: false },
      { id: "3", createdByZen: true, path: "new.md", modifiedInZen: false, createdInZen: true },
    ],
  });

  assert.deepEqual(plan.detachIds, ["1"]);
  assert.equal(plan.restoreFocusMode, true);
});
