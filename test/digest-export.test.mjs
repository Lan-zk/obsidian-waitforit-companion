import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadDigestCore() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "reader", "digest-core.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("buildBookDigestDocument groups multi-note annotations per source file with per-file backlinks", async () => {
  const { buildBookDigestDocument } = await loadDigestCore();
  const sources = [
    {
      path: "Book/01 Intro.md",
      raw: "# Intro\n\n==🟡Same heading quote== one.\n",
    },
    {
      path: "Book/02 Body.md",
      raw: "# Intro\n\n==🟢Same heading quote== two.\n",
    },
  ];
  const res = buildBookDigestDocument(sources, {
    title: "Book — Digest",
    sourceLink: "Book",
    exportedAt: "2026-12-04T00:00:00Z",
    colorNames: { plain: "Plain", red: "Red", orange: "Orange", yellow: "Yellow", green: "Green", blue: "Blue", purple: "Purple" },
    untitledSection: "Overview",
  });
  assert.equal(res.count, 2);
  assert.ok(res.markdown.includes("## 01 Intro · Intro"));
  assert.ok(res.markdown.includes("## 02 Body · Intro"));
  assert.ok(res.markdown.includes("[[Book/01 Intro#Intro]]"));
  assert.ok(res.markdown.includes("[[Book/02 Body#Intro]]"));
});

test("buildAnnotationsDigestDocument handles empty annotations cleanly", async () => {
  const { buildAnnotationsDigestDocument, isWaitforitDigestNote } = await loadDigestCore();
  const res = buildAnnotationsDigestDocument("# Title\n\nPlain prose without marks.\n", {
    title: "Title — Reading digest",
    sourceLink: "Library/Title",
    exportedAt: "2026-12-04T00:00:00Z",
    filePath: "Library/Title.md",
  });
  assert.equal(res.count, 0);
  assert.ok(isWaitforitDigestNote(res.markdown));
  assert.ok(res.markdown.includes("annotation_count: 0"));
});

test("buildAnnotationsDigestDocument exports multi-section highlights and notes with backlinks", async () => {
  const { buildAnnotationsDigestDocument, appendDigestDocument } = await loadDigestCore();
  const src = [
    "# Intro",
    "",
    "Key ==🟡sentence one==[^r-1].",
    "",
    "## Deep Dive",
    "",
    "Look at <u>underlined concept</u> here.",
    "",
    "[^r-1]: Margin reflection",
  ].join("\n");

  const res = buildAnnotationsDigestDocument(src, {
    title: "Note — Digest",
    sourceLink: "Notes/Sample",
    exportedAt: "2026-12-04T00:00:00Z",
    filePath: "Notes/Sample.md",
  });
  assert.equal(res.count, 2);
  assert.ok(res.markdown.includes("## Intro"));
  assert.ok(res.markdown.includes("[[Notes/Sample#Intro]]"));
  assert.ok(res.markdown.includes("## Deep Dive"));
  assert.ok(res.markdown.includes("[[Notes/Sample#Deep Dive]]"));
  assert.ok(res.markdown.includes("Margin reflection"));

  const appended = appendDigestDocument(res.markdown, res.markdown, "2026-12-04 12:00");
  assert.ok(appended.includes("## 2026-12-04 12:00"));
  assert.ok(appended.includes("### Intro"));
  assert.ok(appended.indexOf("waitforit_digest: true") === appended.lastIndexOf("waitforit_digest: true"));
});

test("classifyDigestConflict and nextAvailableCopyPath protect non-Waitforit notes from overwrite", async () => {
  const {
    classifyDigestConflict,
    nextAvailableCopyPath,
    resolveDigestTargetPath,
    appendSelectionExcerptDocument,
  } = await loadDigestCore();

  assert.equal(resolveDigestTargetPath("Reading Notes/", "Essay: 1/2"), "Reading Notes/Essay 1 2 - Digest.md");
  assert.equal(classifyDigestConflict(null), "create");
  assert.equal(
    classifyDigestConflict("---\nwaitforit_digest: true\n---\n\n# A"),
    "waitforit-existing"
  );
  assert.equal(
    classifyDigestConflict("---\ntitle: User Own Note\n---\n\nDo not clobber"),
    "foreign-conflict"
  );

  const taken = new Set(["Reading Notes/A - Digest.md", "Reading Notes/A - Digest (2).md"]);
  assert.equal(
    nextAvailableCopyPath("Reading Notes/A - Digest.md", (p) => taken.has(p)),
    "Reading Notes/A - Digest (3).md"
  );

  const created = appendSelectionExcerptDocument(null, {
    excerpt: "Quoted passage",
    title: "A — Digest",
    sourcePath: "Notes/A.md",
    heading: "Sec 1",
    exportedAt: "2026-12-04T00:00:00Z",
  });
  assert.ok(created.includes("waitforit_digest: true"));
  assert.ok(created.includes("> Quoted passage"));
  assert.ok(created.includes("[[Notes/A#Sec 1]]"));
});

test("excerpt citations use the heading at the selection start, even across a later heading", async () => {
  const { findExcerptHeading } = await loadDigestCore();
  const firstText = {};
  const secondText = {};
  const first = { textContent: " First ", contains: (node) => node === firstText, closest: () => null };
  const second = { textContent: "Second", contains: (node) => node === secondText, closest: () => null };
  const third = { textContent: "Third", contains: () => false, closest: () => null };
  const root = { querySelectorAll: () => [first, second, third] };
  const within = (startContainer, comparisons) => ({
    startContainer,
    comparePoint: (heading, offset) => {
      assert.equal(offset, 0);
      return comparisons.get(heading);
    },
  });

  assert.equal(findExcerptHeading(root, within({}, new Map([[first, -1], [second, 0], [third, 1]]))), "First");
  assert.equal(findExcerptHeading(root, within(secondText, new Map([[first, -1], [second, -1], [third, 0]]))), "Second");
  assert.equal(findExcerptHeading(root, within({}, new Map([[first, 1], [second, 1], [third, 1]]))), null);
});
