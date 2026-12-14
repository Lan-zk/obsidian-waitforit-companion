import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync, crc32 } from "node:zlib";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { withChrome } from "../scripts/lib/chrome-cdp.mjs";

async function bundle(source, format = "esm") {
  const result = await build({
    stdin: { contents: source, resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
    bundle: true, write: false, format, globalName: "importer", target: "es2022",
  });
  return result.outputFiles[0].text;
}

const entry = `
  export { ZipReader } from "./src/import/zip-reader.ts";
  export { convertText, decodeText, InvalidTextEncodingError } from "./src/import/text.ts";
  export { cleanBookTitle, ensureFolder, findExistingImportedBook, uniqueBookPaths, uniquePath } from "./src/import/paths.ts";
  export { promotePlainTextFootnotes } from "./src/import/markdown.ts";
  export { importIntoVault } from "./src/import/vault-import.ts";
  export { parseFootnoteMeta } from "./src/reader/footnotes.ts";
`;

function archive(entries, comment = "") {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, raw, method = 0] of entries) {
    const filename = Buffer.from(name);
    const bytes = Buffer.from(raw);
    const packed = method === 8 ? deflateRawSync(bytes) : bytes;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(filename.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(20, 4);
    header.copy(directory, 6, 4, 30);
    directory.writeUInt32LE(offset, 42);
    local.push(header, filename, packed);
    central.push(directory, filename);
    offset += header.length + filename.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.reduce((sum, bytes) => sum + bytes.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(Buffer.byteLength(comment), 20);
  return Buffer.concat([...local, ...central, end, Buffer.from(comment)]);
}

const source = await bundle(entry);
const api = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));

test("ZIP reads stored and raw deflate entries, ZIP comments, and exact paths", async () => {
  const archiveBytes = archive([
    ["stored", "plain"],
    ["Folder/压缩", "compressed content".repeat(400), 8],
  ], "archive comment");
  const reader = new api.ZipReader(Uint8Array.from(archiveBytes).buffer);
  assert.equal(Buffer.from(await reader.read("stored")).toString(), "plain");
  assert.equal(Buffer.from(await reader.read("Folder/压缩")).toString(), "compressed content".repeat(400));
  assert.equal(await reader.read("folder/压缩"), undefined);
  assert.throws(() => new api.ZipReader(new ArrayBuffer(10)), /Invalid/);
  assert.throws(() => new api.ZipReader(Uint8Array.from(archive([["a", "x"], ["a", "y"]])).buffer), /duplicate/);
  const unsupported = new api.ZipReader(Uint8Array.from(archive([["a", "x", 99]])).buffer);
  await assert.rejects(unsupported.read("a"), /compression/);
  const badSize = archive([["a", "xxxxxxxx", 8]]);
  const directory = badSize.readUInt32LE(badSize.length - 6);
  badSize.writeUInt32LE(1, directory + 24);
  await assert.rejects(new api.ZipReader(Uint8Array.from(badSize).buffer).read("a"), /size/);
});

test("TXT detects BOMs, common legacy encodings, and normalizes chapter and paragraph spacing", () => {
  const examples = [
    [Buffer.from("第一章"), "第一章"],
    [Buffer.from([0xef, 0xbb, 0xbf, 65]), "A"],
    [Buffer.from([0xff, 0xfe, 65, 0]), "A"],
    [Buffer.from([0xfe, 0xff, 0, 65]), "A"],
    [Buffer.from("Chapter 1", "utf16le"), "Chapter 1"],
    [Buffer.from("b5dad2bbd5c2a1a3", "hex"), "第一章。"],
    [Buffer.from("cfe0f0e0e3f0e0f42e", "hex"), "Параграф."],
    [Buffer.from("436166e9", "hex"), "Café"],
  ];
  for (const [bytes, expected] of examples) {
    assert.equal(api.decodeText(bytes), expected);
  }
  const book = api.convertText(Buffer.from("第十二回 归来\r\nOne line\r\ncontinued\r\n\r\n  New paragraph\r\nChapter IV\r\nEnd."), "Novel");
  assert.deepEqual(book.blocks, ["## 第十二回 归来", "One line continued", "New paragraph", "## Chapter IV", "End."]);
  assert.throws(() => api.convertText(Buffer.from(" \n "), "Empty"), /Empty/);
  const longLine = "A full paragraph on one line. ".repeat(4).trim();
  assert.deepEqual(api.convertText(Buffer.from(longLine + "\n" + longLine), "Novel").blocks, [longLine, longLine]);
});

test("vault paths preserve actual folder casing and reserve a note/asset pair across Unicode equivalents", async () => {
  const slots = [
    { path: "Library", folder: true },
    { path: "Library/Café.MD", folder: false },
    { path: "Library/CAFÉ (2).ASSETS", folder: true },
    { path: "Library/blocked", folder: false },
  ];
  const list = async (folder) => slots.filter(({ path }) => path.split("/").slice(0, -1).join("/") === folder);
  const create = async (path) => slots.push({ path, folder: true });
  assert.equal(await api.ensureFolder("library/New", list, create), "Library/New");
  await assert.rejects(api.ensureFolder("library/BLOCKED", list, create), /occupies/);
  await assert.rejects(api.ensureFolder("Library/../Elsewhere", list, create), /Invalid/);
  assert.deepEqual(await api.uniquePath("Library", "Cafe\u0301", list), {
    note: "Library/Café (3).md", assets: "Library/Café (3).assets",
  });
  assert.equal((await api.uniquePath("", "CON", list)).note, "_CON.md");
  assert.equal((await api.uniquePath("", "../bad:* ", list)).note, "-bad--.md");
  assert.equal(api.cleanBookTitle("小说面面观 (z-library.sk, 1lib)"), "小说面面观");

  const folderSlots = [{ path: "Books", folder: true }];
  const listFolders = async (folder) => folderSlots.filter(({ path }) => path.split("/").slice(0, -1).join("/") === folder);
  const createFolder = async (path) => { folderSlots.push({ path, folder: true }); };
  const bookFolderPaths = await api.uniqueBookPaths("Books", "Novel", "Ada", "book-folder", listFolders, createFolder);
  assert.equal(bookFolderPaths.note, "Books/Novel/Novel.md");
  assert.equal(bookFolderPaths.assets, "Books/Novel/assets");
  const authorFolderPaths = await api.uniqueBookPaths("Books", "Novel", "Ada", "author-folder", listFolders, createFolder);
  assert.equal(authorFolderPaths.note, "Books/Ada/Novel/Novel.md");
  assert.equal(authorFolderPaths.assets, "Books/Ada/Novel/assets");
});

test("promotePlainTextFootnotes converts per-chapter numbered notes into unique [^N] footnotes", () => {
  const input = [
    "## 第一章",
    "正文提到夏尔·莫龙 \\[1\\] 与另一处 \\[2\\]。",
    "---",
    "\\[1\\] 莫龙（Charles Mauron），法国批评家。",
    "\\[2\\] 第二条注释。  \n补充说明。",
    "## 第二章",
    "第二章再次从编号 \\[1\\] 开始。",
    "---",
    "\\[1\\] 第二章第一条注释。",
  ];
  const out = api.promotePlainTextFootnotes(input, 1);
  const joined = out.join("\n\n");
  assert.match(joined, /正文提到夏尔·莫龙\[\^1\]与另一处\[\^2\]。/);
  assert.match(joined, /第二章再次从编号\[\^3\]开始。/);
  assert.match(joined, /\[\^1\]: 莫龙（Charles Mauron），法国批评家。/);
  assert.match(joined, /\[\^2\]: 第二条注释。  \n    补充说明。/);
  assert.match(joined, /\[\^3\]: 第二章第一条注释。/);
  assert.doesNotMatch(joined, /\n---\n/);
});

const xhtml = (body) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>${body}</body></html>`;
const raster = [137, 80, 78, 71, 13, 10, 26, 10];
const epubEntries = [
  ["META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'],
  ["OPS/Text/second.xhtml", xhtml("<h1>Second</h1><p>After.</p>")],
  ["OPS/Text/first.xhtml", xhtml('<p>A <em>quiet</em> start<a epub:type="noteref" href="notes.xhtml#n">9</a> and again<a href="notes.xhtml#n">9</a>.</p><blockquote><p>Quote &amp; prose.</p></blockquote><p><img src="../img/plate%201.png" alt="Plate"/><img src="https://example.invalid/remote.png"/></p>'), 8],
  ["OPS/Text/notes.xhtml", xhtml('<aside id="n" epub:type="endnote"><p>First note.</p><p>More <strong>detail</strong>.<a role="doc-backlink" href="first.xhtml">return</a></p></aside>')],
  ["OPS/img/cover.png", raster],
  ["OPS/img/plate 1.png", [42, 43]],
];

function epub(mode) {
  const manifest = `
    <item id="one" href="Text/first.xhtml" media-type="application/xhtml+xml"/>
    <item id="two" href="Text/second.xhtml" media-type="application/xhtml+xml"/>
    <item id="notes" href="Text/notes.xhtml" media-type="application/xhtml+xml"/>
    <item id="cover" href="img/cover.png" media-type="image/png" ${mode === "nav" ? 'properties="cover-image"' : ""}/>
    ${mode === "nav" ? '<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>' : ""}
    ${mode === "ncx" ? '<item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>' : ""}
  `;
  const opf = `<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Quiet book</dc:title><dc:creator>Ada Author</dc:creator>${mode === "ncx" ? '<meta name="cover" content="cover"/>' : ""}</metadata><manifest>${manifest}</manifest><spine toc="toc"><itemref idref="one"/><itemref idref="two"/></spine></package>`;
  return archive([
    ...epubEntries, ["OPS/book.opf", opf],
    ["OPS/nav.xhtml", xhtml('<nav epub:type="toc"><ol><li><a href="Text/first.xhtml#start">First from NAV</a></li></ol></nav>')],
    ["OPS/toc.ncx", '<ncx><navMap><navPoint><navLabel><text>First from NCX</text></navLabel><content src="Text/first.xhtml#start"/></navPoint></navMap></ncx>'],
  ]);
}

const fb2 = `<?xml version="1.0" encoding="windows-1251"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
  <description><title-info><book-title>Verse</book-title><author><first-name>Ada</first-name><last-name>Author</last-name></author><coverpage><image l:href="#cover"/></coverpage></title-info></description>
  <body><section><title><p>Chapter one</p></title><epigraph><p>Preface</p><text-author>Author</text-author></epigraph>
  <p>A <emphasis>line</emphasis><a type="note" l:href="#n">9</a> and another<a type="note" l:href="#n2">10</a>.</p>
  <poem><stanza><v>First line</v><v>Second line</v></stanza><stanza><v>Third line</v></stanza></poem>
  <table><tr><th>Item</th><th>Qty</th></tr><tr><td>Pen</td><td>2</td></tr></table><image l:href="#plate"/>
  <note id="n2"><p>Inline note.</p></note></section></body>
  <body name="notes"><section id="n"><title><p>1</p></title><p>Legacy: LEGACY.</p><p>More text.</p></section></body>
  <binary id="cover" content-type="image/png">${Buffer.from(raster).toString("base64")}</binary>
  <binary id="plate" content-type="image/jpeg">Kis=</binary>
</FictionBook>`;
const [fb2Before, fb2After] = fb2.split("LEGACY");
const fb2Bytes = Buffer.concat([Buffer.from(fb2Before), Buffer.from("cfe0f0e0e3f0e0f4", "hex"), Buffer.from(fb2After)]);

test("EPUB and FB2 convert through native XML and write offline Markdown and images", async (t) => {
  const javascript = await bundle(entry, "iife");
  await withChrome(async ({ openPage }) => {
    const page = await openPage("about:blank");
    await page.evaluate(javascript);
    await t.test("native Windows-1252 decoding preserves the euro sign and smart punctuation", async () => {
      const decoded = await page.evaluate(() => importer.decodeText(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0x80, 0x20, 0x93, 0x94])));
      assert.equal(decoded, "Café € “”");
    });
    const convert = (bytes, name, failNoteWrite = false) => page.evaluate(async ({ bytes, name, failNoteWrite }) => {
      const files = new Map();
      const folders = new Set(["Library"]);
      const binary = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)).buffer;
      const children = (paths, dir) => [...paths].filter((path) =>
        path.split("/").slice(0, -1).join("/") === (dir === "/" ? "" : dir));
      const vault = {
        adapter: {
          list: async (dir) => ({ files: children(files.keys(), dir), folders: children(folders, dir) }),
        },
        createFolder: async (path) => { folders.add(path); return { path }; },
        createBinary: async (path, data) => { files.set(path, [...new Uint8Array(data)]); return { path }; },
        create: async (path, markdown) => {
          if (failNoteWrite) {
            throw new Error("Simulated note write failure");
          }
          files.set(path, markdown);
          return { path };
        },
        delete: async ({ path }) => { files.delete(path); folders.delete(path); },
      };
      try {
        const book = await importer.importIntoVault(vault, "library", name, binary);
        return { path: book.file.path, files: Object.fromEntries(files) };
      } catch (error) {
        if (!failNoteWrite) {
          throw error;
        }
        return { error: error.message, files: [...files.keys()], folders: [...folders] };
      }
    }, { bytes: bytes.toString("base64"), name, failNoteWrite });

    for (const mode of ["nav", "ncx", "spine"]) {
      await t.test(`EPUB with ${mode} navigation`, async () => {
        const { path, files } = await convert(epub(mode), "Quiet Book (z-library.sk, 1lib).EPUB");
        const markdown = files[path];
        assert.equal(path, "Library/Quiet book/Quiet book.md");
        assert.match(markdown, /title: "Quiet book"\nauthor: "Ada Author"/);
        assert.match(markdown, /A \*quiet\* start\[\^1\] and again\[\^1\]\./);
        assert.match(markdown, /> Quote & prose\./);
        assert.match(markdown, /!\[Plate\]\(\.\/assets\/image-\d\.png\)/);
        assert.match(markdown, /## Second\n\nAfter\./);
        assert.ok(markdown.indexOf("quiet* start") < markdown.indexOf("## Second"));
        assert.match(markdown, /\[\^1\]: First note\.\n    \n    More \*\*detail\*\*\./);
        assert.doesNotMatch(markdown, /example\.invalid|return/);
        if (mode !== "spine") {
          assert.match(markdown, new RegExp(`## First from ${mode.toUpperCase()}`));
          assert.match(markdown, /cover: "Library\/Quiet book\/assets\/image-1.png"/);
          assert.deepEqual(files["Library/Quiet book/assets/image-1.png"], raster);
        }
        assert.ok(Object.values(files).some((value) => Array.isArray(value) && value.join() === "42,43"));
      });
    }

    await t.test("FB2 metadata, local images, note sections, epigraph, poem and table", async () => {
      const { path, files } = await convert(fb2Bytes, "Verse.FB2");
      const markdown = files[path];
      assert.match(markdown, /title: "Verse"\nauthor: "Ada Author"\ncover: "Library\/Verse\/assets\/image-1.png"/);
      assert.deepEqual(files["Library/Verse/assets/image-1.png"], raster);
      assert.deepEqual(files["Library/Verse/assets/image-2.jpg"], [42, 43]);
      assert.match(markdown, /## Chapter one/);
      assert.match(markdown, /> Preface\n(?:>\n)+> Author/);
      assert.match(markdown, /A \*line\*\[\^1\] and another\[\^2\]\./);
      assert.match(markdown, /First line  \nSecond line\n\nThird line/);
      assert.match(markdown, /\| Item \| Qty \|\n\| --- \| --- \|\n\| Pen \| 2 \|/);
      assert.match(markdown, /\[\^1\]: Legacy: Параграф\.\n    \n    More text\.\n\n\[\^2\]: Inline note\./);
      const footnotes = api.parseFootnoteMeta(markdown);
      assert.deepEqual(footnotes.labels, ["1", "2"]);
      assert.equal(footnotes.notes.get("1"), "Legacy: Параграф.\n\nMore text.");
    });
    await t.test("a failed Markdown write rolls back imported attachments", async () => {
      const result = await convert(fb2Bytes, "Verse.fb2", true);
      assert.deepEqual(result, { error: "Simulated note write failure", files: [], folders: ["Library"] });
    });
    await t.test("invalid XML is rejected before any book or attachment is written", async () => {
      await assert.rejects(convert(Buffer.from("<FictionBook>"), "Bad.fb2"), /Invalid book XML/);
    });
  }, { webgl: false });
});

test("decodeText rejects binary files, NUL bytes, and unreadable mojibake bytes", () => {
  const badInputs = [
    Buffer.from([]),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), // PNG
    Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), // ZIP
    Buffer.from("%PDF-1.7\n%binary"), // PDF
    Buffer.from("Hello\u0000World"), // NUL byte
    Buffer.from([0x41, 0x81, 0x20, 0x8d, 0x20, 0x42]), // Undefined CP1252 bytes (invalid GB18030)
    Buffer.from([0x01, 0x02, 0x03, 0x04, 0x41, 0x42, 0x43]), // Control bytes
    Buffer.from(Array.from({ length: 64 }, (_, i) => [0xa3, 0x3b, 0xff, 0x41, 0xfe, 0x20][i % 6])), // High-byte binary noise
  ];
  for (const buf of badInputs) {
    assert.throws(() => api.decodeText(buf), api.InvalidTextEncodingError);
  }
});

test("duplicate import detection avoids silent (2) copies unless copy is chosen", async () => {
  const createMockVault = (initialFiles = [], initialFolders = []) => {
    const files = new Map(initialFiles.map((p) => [p, "existing content"]));
    const folders = new Set(["", ...initialFolders]);
    const list = async (dir) => {
      const prefix = dir ? `${dir}/` : "";
      const out = { files: [], folders: [] };
      for (const f of files.keys()) {
        if (!f.startsWith(prefix)) continue;
        const rest = f.slice(prefix.length);
        if (!rest.includes("/")) out.files.push(f);
      }
      for (const d of folders) {
        if (!d || !d.startsWith(prefix)) continue;
        const rest = d.slice(prefix.length);
        if (rest && !rest.includes("/")) out.folders.push(d);
      }
      return out;
    };
    return {
      files,
      vault: {
        adapter: { list },
        createFolder: async (p) => { folders.add(p); return { path: p }; },
        createBinary: async (p) => { files.set(p, "<bin>"); return { path: p }; },
        create: async (p, content) => { files.set(p, content); return { path: p, extension: "md" }; },
        delete: async () => {},
        getAbstractFileByPath: (p) => (files.has(p) ? { path: p, extension: "md" } : null),
      },
    };
  };

  for (const org of ["book-folder", "flat"]) {
    const existingNote = org === "flat" ? "Books/Novel.md" : "Books/Novel/Novel.md";
    const existingFolders = org === "flat" ? ["Books"] : ["Books", "Books/Novel"];
    const { vault, files } = createMockVault([existingNote], existingFolders);
    const txt = Buffer.from("Chapter 1\n\nFirst paragraph of the novel.");

    const cancelled = await api.importIntoVault(vault, "Books", "Novel.txt", txt.buffer.slice(txt.byteOffset, txt.byteOffset + txt.byteLength), {
      organization: org,
      onDuplicate: async () => "cancel",
    });
    assert.equal(cancelled.status, "cancelled");
    assert.equal(files.size, 1);

    const opened = await api.importIntoVault(vault, "Books", "Novel.txt", txt.buffer.slice(txt.byteOffset, txt.byteOffset + txt.byteLength), {
      organization: org,
      onDuplicate: async () => "open",
    });
    assert.equal(opened.status, "existing");
    assert.equal(opened.file.path, existingNote);
    assert.equal(files.size, 1);

    const copied = await api.importIntoVault(vault, "Books", "Novel.txt", txt.buffer.slice(txt.byteOffset, txt.byteOffset + txt.byteLength), {
      organization: org,
      onDuplicate: async () => "copy",
    });
    assert.equal(copied.status, "imported");
    assert.match(copied.file.path, /\(2\)/);
    assert.equal(files.size, 2);
  }
});
