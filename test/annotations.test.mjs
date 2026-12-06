import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadAnnotationsModule() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "reader", "annotations.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("matchSelectionInSource maps formatted Markdown & CRLF to exact offsets", async () => {
  const { matchSelectionInSource, applyHighlight } = await loadAnnotationsModule();
  const raw = [
    "---",
    "title: Specimen",
    "---",
    "",
    "# Chapter One",
    "",
    "Here is *italic* and **bold** and [[Page|custom alias]] in prose.",
    "",
    "Repeated line here.",
    "Other context.",
    "Repeated line here.",
  ].join("\r\n");

  const match = matchSelectionInSource(raw, {
    selected: "italic and bold and custom alias",
    prefix: "Here is ",
    suffix: " in prose.",
    hint: 0.2,
  });
  assert.equal(match.ok, true);
  const out = applyHighlight(raw, match, "yellow");
  assert.ok(out.includes("Here is ==🟡*italic* and **bold** and [[Page|custom alias]]== in prose."));
  assert.ok(out.includes("\r\n"), "CRLF line endings must be preserved");

  const second = matchSelectionInSource(raw, {
    selected: "Repeated line here.",
    prefix: "Other context. ",
    suffix: "",
    hint: 0.9,
  });
  assert.equal(second.ok, true);
  assert.equal(second.rawStart, raw.lastIndexOf("Repeated line here."));
});

test("matchSelectionInSource handles CJK soft line-break differences and rejects cross-block", async () => {
  const { matchSelectionInSource } = await loadAnnotationsModule();
  const raw = "第一句在这里\n第二句接着来。\n\n下一段的内容。";

  const softWrap = matchSelectionInSource(raw, {
    selected: "在这里第二句",
    prefix: "第一句",
    suffix: "接着来。",
    hint: 0.2,
  });
  assert.equal(softWrap.ok, true);
  assert.equal(raw.slice(softWrap.rawStart, softWrap.rawEnd), "在这里\n第二句");

  const crossBlock = matchSelectionInSource(raw, {
    selected: "第二句接着来。 下一段的内容。",
    prefix: "",
    suffix: "",
    hint: 0.5,
  });
  assert.equal(crossBlock.ok, false);
  assert.equal(crossBlock.reason, "cross-block");
});

test("applyHighlight and removeHighlight recolor, split, and unwrap cleanly", async () => {
  const { matchSelectionInSource, applyHighlight, removeHighlight, inspectAnnotationState, buildMarkdownSourceMap } =
    await loadAnnotationsModule();

  const raw = "Before ==🟡ABCD== after.";
  const whole = matchSelectionInSource(raw, {
    selected: "ABCD",
    prefix: "Before ",
    suffix: " after.",
    hint: 0.5,
  });
  assert.equal(whole.ok, true);
  const info = inspectAnnotationState(buildMarkdownSourceMap(raw), whole);
  assert.equal(info.hasHighlight, true);
  assert.deepEqual(info.highlightColors, ["yellow"]);

  assert.equal(applyHighlight(raw, whole, "red"), "Before ==🔴ABCD== after.");
  assert.equal(applyHighlight(raw, whole, "plain"), "Before ==ABCD== after.");
  assert.equal(removeHighlight(raw, whole), "Before ABCD after.");

  const middle = matchSelectionInSource(raw, {
    selected: "BC",
    prefix: "Before A",
    suffix: "D after.",
    hint: 0.5,
  });
  assert.equal(middle.ok, true);
  assert.equal(applyHighlight(raw, middle, "blue"), "Before ==🟡A====🔵BC====🟡D== after.");
  assert.equal(removeHighlight(raw, middle), "Before ==🟡A==BC==🟡D== after.");
});

test("applyUnderline and removeUnderline toggle <u> tags safely", async () => {
  const { matchSelectionInSource, applyUnderline, removeUnderline } = await loadAnnotationsModule();
  const raw = "Read **carefully** every single word.";
  const match = matchSelectionInSource(raw, {
    selected: "carefully every",
    prefix: "Read ",
    suffix: " single word.",
    hint: 0.5,
  });
  assert.equal(match.ok, true);
  const underlined = applyUnderline(raw, match);
  assert.equal(underlined, "Read <u>**carefully** every</u> single word.");

  const sub = matchSelectionInSource(underlined, {
    selected: "every",
    prefix: "Read carefully ",
    suffix: " single word.",
    hint: 0.5,
  });
  assert.equal(sub.ok, true);
  assert.equal(removeUnderline(underlined, sub), "Read <u>**carefully** </u>every single word.");
});

test("addFootnoteAnnotation, updateFootnoteAnnotation, and deleteFootnoteAnnotation manage [^r-N] cleanly", async () => {
  const {
    matchSelectionInSource,
    addFootnoteAnnotation,
    updateFootnoteAnnotation,
    deleteFootnoteAnnotation,
  } = await loadAnnotationsModule();

  const raw = "Main thesis here[^1].\n\n[^1]: Existing note.";
  const match = matchSelectionInSource(raw, {
    selected: "Main thesis",
    prefix: "",
    suffix: " here.",
    hint: 0.1,
  });
  assert.equal(match.ok, true);

  const added = addFootnoteAnnotation(raw, match, "My margin thought\nsecond line", {
    alsoHighlight: "green",
  });
  assert.equal(added.label, "r-1");
  assert.equal(
    added.content,
    "==🟢Main thesis==[^r-1] here[^1].\n\n[^1]: Existing note.\n[^r-1]: My margin thought\n    second line"
  );

  const updated = updateFootnoteAnnotation(added.content, "r-1", "Revised thought");
  assert.equal(
    updated,
    "==🟢Main thesis==[^r-1] here[^1].\n\n[^1]: Existing note.\n[^r-1]: Revised thought"
  );

  const deleted = deleteFootnoteAnnotation(updated, "r-1");
  assert.equal(deleted, "==🟢Main thesis== here[^1].\n\n[^1]: Existing note.");
});

test("extractAnnotationsIndex extracts highlights, underlines, attached & standalone [^r-N] notes with headings", async () => {
  const { extractAnnotationsIndex, renderAnnotationsDigest } = await loadAnnotationsModule();
  const raw = [
    "---",
    "title: Specimen",
    "---",
    "",
    "# Chapter One",
    "",
    "Plain ==pencil wash== and ==🔴cinnabar quote==[^r-1] and <u>underlined phrase</u>.",
    "",
    "```md",
    "==ignored inside fence==[^r-99]",
    "```",
    "",
    "## Section Two",
    "",
    "An ordinary author note[^1] and a reader margin note[^r-2].",
    "",
    "[^1]: Author reference",
    "[^r-1]: Attached cinnabar commentary",
    "[^r-2]: Standalone margin thought",
  ].join("\n");

  const records = extractAnnotationsIndex(raw, { filePath: "notes/specimen.md" });
  assert.equal(records.length, 4);

  assert.equal(records[0].kind, "highlight");
  assert.equal(records[0].color, "plain");
  assert.equal(records[0].quote, "pencil wash");
  assert.equal(records[0].heading, "Chapter One");
  assert.equal(records[0].line, 6);

  assert.equal(records[1].kind, "highlight");
  assert.equal(records[1].color, "red");
  assert.equal(records[1].footnoteLabel, "r-1");
  assert.equal(records[1].noteText, "Attached cinnabar commentary");
  assert.equal(records[1].heading, "Chapter One");

  assert.equal(records[2].kind, "underline");
  assert.equal(records[2].color, null);
  assert.equal(records[2].quote, "underlined phrase");

  assert.equal(records[3].kind, "note");
  assert.equal(records[3].footnoteLabel, "r-2");
  assert.equal(records[3].noteText, "Standalone margin thought");
  assert.equal(records[3].heading, "Section Two");
  assert.equal(records[3].line, 14);

  const digest = renderAnnotationsDigest(records, {
    title: "Specimen Digest",
    sourceLink: "notes/specimen.md",
    exportedAt: "2026-12-04T00:00:00Z",
  });
  assert.ok(digest.includes('source: "notes/specimen.md"'));
  assert.ok(digest.includes("annotation_count: 4"));
  assert.ok(digest.includes("## Chapter One"));
  assert.ok(digest.includes("## Section Two"));
  assert.ok(digest.includes("[[notes/specimen.md#Chapter One]]"));
  assert.ok(digest.includes("Attached cinnabar commentary"));
  assert.ok(digest.includes("Standalone margin thought"));
  assert.ok(!digest.includes("Author reference"));

  const emptyDigest = renderAnnotationsDigest([], {
    title: "Empty",
    sourceLink: "notes/empty.md",
    exportedAt: "2026-12-04T00:00:00Z",
  });
  assert.ok(emptyDigest.includes("annotation_count: 0"));
  assert.ok(!emptyDigest.includes("## "));

  const { filterAnnotationRecords, groupAnnotationsByHeading } = await loadAnnotationsModule();
  assert.equal(filterAnnotationRecords(records, "all").length, 4);
  assert.equal(filterAnnotationRecords(records, "notes").length, 2);
  assert.equal(filterAnnotationRecords(records, "plain").length, 1);
  assert.equal(filterAnnotationRecords(records, "red").length, 1);
  assert.equal(filterAnnotationRecords(records, "blue").length, 0);

  const grouped = groupAnnotationsByHeading(records, "Untitled");
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].heading, "Chapter One");
  assert.equal(grouped[0].items.length, 3);
  assert.equal(grouped[1].heading, "Section Two");
  assert.equal(grouped[1].items.length, 1);
});

test("extractAnnotationsIndex and source-map handle UTF-16 astral emojis and multi-line spans without offset drift", async () => {
  const { extractAnnotationsIndex, removeHighlight, removeUnderline, matchSelectionInSource } =
    await loadAnnotationsModule();

  const raw = [
    "# 6-Color Emojis",
    "",
    "==🔴Red one== and ==🟠Orange two== and ==🟡Yellow three== and ==🟢Green four== and ==🔵Blue five== and ==🟣Purple six==.",
    "",
    "Prose with 📚 emoji before ==🟡第一句\n第二句== and <u>multi\nline</u>.",
  ].join("\n");

  const records = extractAnnotationsIndex(raw, { filePath: "emoji.md" });
  assert.equal(records.length, 8);
  assert.deepEqual(
    records.slice(0, 6).map((r) => [r.color, r.quote]),
    [
      ["red", "Red one"],
      ["orange", "Orange two"],
      ["yellow", "Yellow three"],
      ["green", "Green four"],
      ["blue", "Blue five"],
      ["purple", "Purple six"],
    ]
  );
  assert.equal(records[6].kind, "highlight");
  assert.equal(records[6].color, "yellow");
  assert.equal(records[6].quote, "第一句 第二句");
  assert.equal(records[7].kind, "underline");
  assert.equal(records[7].quote, "multi line");

  const hlMatch = matchSelectionInSource(raw, {
    selected: "第一句第二句",
    prefix: "before ",
    suffix: " and",
    hint: 0.8,
  });
  assert.equal(hlMatch.ok, true);
  const removedHl = removeHighlight(raw, {
    ok: true,
    rawStart: records[6].rawStart,
    rawEnd: records[6].rawEnd,
    plainStart: 0,
    plainEnd: 0,
    sameBlock: true,
  });
  assert.ok(removedHl.includes("before 第一句\n第二句 and"));

  const removedUl = removeUnderline(raw, {
    ok: true,
    rawStart: records[7].rawStart,
    rawEnd: records[7].rawEnd,
    plainStart: 0,
    plainEnd: 0,
    sameBlock: true,
  });
  assert.ok(removedUl.includes("and multi\nline."));
});
