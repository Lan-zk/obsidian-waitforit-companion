import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadTs(relPath) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, relPath)],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}


const { orderCanvasNodes, parseCanvasDocument, CanvasBookSource } = await loadTs("src/reader/canvas-source.ts");
const storage = await loadTs("src/storage.ts");

test("canvas uses edge order, then y/x/id for ties and cycles", () => {
  const nodes = ["d", "c", "b", "a"].map(id => ({ id, type: "text", y: Number(id === "b"), x: Number(id === "c") }));
  const ids = edges => orderCanvasNodes(nodes, edges).map(n => n.id);
  assert.deepEqual(ids([]), ["a", "d", "c", "b"]);
  const edge = { fromNode: "b", toNode: "a" };
  assert.deepEqual(ids([edge]), ["d", "c", "b", "a"]);
  assert.deepEqual(ids([edge, { fromNode: "a", toNode: "b" }]), ["d", "c", "a", "b"]);
  assert.deepEqual(parseCanvasDocument("{"), { nodes: [], edges: [] });
});

test("canvas assembles mixed nodes and maps note sections to their original lines", async () => {
  const root = { path: "Board.canvas", basename: "Board" };
  const note = { path: "Note.md", basename: "Note", extension: "md" };
  const nodes = [
    { type: "group", label: "Start" }, { type: "text", text: "Intro" },
    { type: "file", file: note.path }, { type: "link", url: "https://example.org", label: "Docs" },
    { type: "file", file: "Image.png" },
  ].map((node, i) => ({ ...node, id: String(i), y: i }));
  const vault = { cachedRead: file => file === root ? JSON.stringify({ nodes }) : "---\ntitle: Note\n---\nBody[^1]\n\n[^1]: Footnote",
    getFileByPath: path => path === note.path ? note : null };
  const source = new CanvasBookSource({ vault }, root);
  await source.load({ split: 120000, pack: 60000, chunk: 45000 });
  assert.deepEqual(source.findChaptersForFile(note.path), [2]);
  assert.equal(source.getBodyLineOffset(2), 3);
  assert.equal(source.getSectionByFilePath(2, note.path).file, note);
  assert.match(source.readMarkdown(2), /^Body/);
  assert.deepEqual([0, 1, 3, 4].map(i => source.readMarkdown(i)), ["# Start", "Intro", "[Docs](https://example.org)", "[[Image.png]]"]);
});

test("canvas identity survives renames and is removed on deletion", () => {
  const id = storage.toBookId("A.canvas", "canvas");
  assert.deepEqual(storage.parseBookId(id), { kind: "canvas", path: "A.canvas" });
  const renamed = storage.renameBookPaths({ [id]: { bookId: id, title: "A" } }, "A.canvas", "B.canvas").books;
  assert.deepEqual(renamed["canvas:B.canvas"], { bookId: "canvas:B.canvas", title: "B" });
  assert.deepEqual(storage.deleteBookPaths(renamed, "B.canvas").books, {});
});
