import {
  cleanBlocks, elementText, elements, escapeText, Footnotes, href, imageExtension,
  imageLink, MarkdownRenderer, parseXml, promotePlainTextFootnotes, type ConvertedBook,
} from "./markdown";
import { decodeText } from "./text";
import { ZipReader } from "./zip-reader";

interface Item {
  id: string;
  path: string;
  type: string;
  properties: string[];
}

function decodePart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function resolve(from: string, reference: string): string {
  const path = decodePart(reference.split(/[?#]/, 1)[0]);
  if (!path) {
    return from;
  }
  if (/^(?:[a-z][\w+.-]*:|\/\/)|[\\\u0000]/i.test(path)) {
    return "";
  }
  const parts = path.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const segment of path.split("/")) {
    if (segment === "..") {
      if (!parts.length) {
        return "";
      }
      parts.pop();
    } else if (segment && segment !== ".") {
      parts.push(segment);
    }
  }
  return parts.join("/");
}

function epubTypes(el: Element): string[] {
  return (el.getAttributeNS("http://www.idpf.org/2007/ops", "type") ?? "").split(/\s+/);
}

function isNote(el: Element): boolean {
  return epubTypes(el).some((type) => /^(footnote|endnote|rearnote)$/.test(type)) ||
    /^(doc-footnote|doc-endnote)$/.test(el.getAttribute("role") ?? "") ||
    /(?:^|\s)(?:footnote|endnote)(?:\s|$)/i.test(el.getAttribute("class") ?? "");
}

async function readXml(zip: ZipReader, path: string): Promise<Document> {
  const bytes = await zip.read(path);
  if (!bytes) {
    throw new Error("Missing EPUB document: " + path);
  }
  return parseXml(decodeText(bytes));
}

async function readToc(zip: ZipReader, items: Item[], ncxId: string | null): Promise<Map<string, string>> {
  const toc = new Map<string, string>();
  const add = (file: string, reference: string, label: string) => {
    const path = resolve(file, reference);
    if (path && label && !toc.has(path)) {
      toc.set(path, label);
    }
  };
  const nav = items.find((item) => item.properties.includes("nav"));
  const ncx = items.find((item) => item.id === ncxId) ??
    items.find((item) => item.type === "application/x-dtbncx+xml");
  if (nav) {
    try {
      const doc = await readXml(zip, nav.path);
      const node = elements(doc, "nav").find((el) => epubTypes(el).includes("toc")) ?? elements(doc, "nav")[0];
      if (node) {
        for (const link of elements(node, "a")) {
          add(nav.path, href(link), elementText(link));
        }
      }
    } catch {
      // Optional navigation documents can be broken even when the spine is readable.
    }
  }
  if (!toc.size && ncx) {
    try {
      const doc = await readXml(zip, ncx.path);
      for (const point of elements(doc, "navPoint")) {
        const target = elements(point, "content")[0]?.getAttribute("src") ?? "";
        add(ncx.path, target, elementText(elements(point, "navLabel")[0]));
      }
    } catch {
      // Fall back to headings in the spine documents.
    }
  }
  return toc;
}

export async function convertEpub(
  buffer: ArrayBuffer,
  fallbackTitle: string,
  assetFolder: string,
  noteFolder = ""
): Promise<ConvertedBook> {
  const zip = new ZipReader(buffer);
  const container = await readXml(zip, "META-INF/container.xml");
  const opfPath = resolve("", elements(container, "rootfile")[0]?.getAttribute("full-path") ?? "");
  const opf = await readXml(zip, opfPath);
  const metadata = elements(opf, "metadata")[0] ?? opf;
  const title = elementText(elements(metadata, "title")[0]) || fallbackTitle;
  const author = elements(metadata, "creator").map(elementText).filter(Boolean).join(", ");
  const rawDesc = elementText(elements(metadata, "description")[0])
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const description = rawDesc ? (rawDesc.length > 300 ? `${rawDesc.slice(0, 300).trimEnd()}…` : rawDesc) : undefined;
  const assets: ConvertedBook["assets"] = new Map();
  const blocks: string[] = [];
  const items = elements(opf, "item").map((el): Item => ({
    id: el.getAttribute("id") ?? "",
    path: resolve(opfPath, href(el)),
    type: el.getAttribute("media-type") ?? "",
    properties: (el.getAttribute("properties") ?? "").split(/\s+/),
  })).filter((item) => item.path);
  const byId = new Map(items.map((item) => [item.id, item]));
  const byPath = new Map(items.map((item) => [item.path, item]));
  const spine = elements(opf, "spine")[0];
  const toc = await readToc(zip, items, spine?.getAttribute("toc") ?? null);
  const chapters = spine ? elements(spine, "itemref")
    .map((item) => byId.get(item.getAttribute("idref") ?? "")?.path ?? "").filter(Boolean) : [];
  const order = chapters.length ? chapters : [...toc.keys()].filter((path) => byPath.has(path));
  if (!order.length) {
    throw new Error("EPUB has no readable spine or table of contents");
  }

  const docs = new Map<string, Element>();
  const referenceTargets = new Map<string, Element>();
  const declaredNotes = new Set<Element>();
  const imageSources = new Map<string, string>();
  const include = new Set(order);
  const references = new Map<Element, Element>();
  const key = (file: string, id: string) => file + "\0" + id;
  const targetFor = (file: string, link: Element) => {
    const reference = href(link);
    const hash = reference.indexOf("#");
    if (hash < 0) {
      return undefined;
    }
    return referenceTargets.get(key(resolve(file, reference), decodePart(reference.slice(hash + 1))));
  };
  const loadImage = async (path: string) => {
    if (!path || imageSources.has(path)) {
      return;
    }
    const extension = imageExtension(byPath.get(path)?.type ?? "", path);
    const bytes = extension ? await zip.read(path) : undefined;
    if (bytes?.length) {
      const name = `image-${assets.size + 1}.${extension}`;
      imageSources.set(path, name);
      assets.set(name, bytes);
    }
  };
  const coverId = elements(metadata, "meta").find((meta) => meta.getAttribute("name") === "cover")?.getAttribute("content");
  const coverItem = items.find((item) => item.properties.includes("cover-image")) ?? (coverId ? byId.get(coverId) : undefined);
  const coverPath = coverItem?.path ?? "";
  await loadImage(coverPath);

  // Index IDs before rendering so references can point forward or outside the spine.
  const docPaths = new Set([...order, ...items.filter((item) =>
    item.type === "application/xhtml+xml" && !item.properties.includes("nav")).map((item) => item.path)]);
  for (const path of docPaths) {
    let doc: Document;
    try {
      doc = await readXml(zip, path);
    } catch (error) {
      if (include.has(path)) {
        throw error;
      }
      continue;
    }
    const body = elements(doc, "body")[0];
    if (!body) {
      continue;
    }
    docs.set(path, body);
    for (const el of elements(body, "*")) {
      const id = el.getAttribute("id") ?? el.getAttributeNS("http://www.w3.org/XML/1998/namespace", "id");
      if (id) {
        referenceTargets.set(key(path, id), el);
      }
      if (isNote(el)) {
        declaredNotes.add(el);
      }
      if (el.localName === "img" || el.localName === "image") {
        await loadImage(resolve(path, el.getAttribute("src") ?? href(el)));
      }
    }
  }

  for (const [path, body] of docs) {
    for (const link of elements(body, "a")) {
      const target = targetFor(path, link);
      if (!target) {
        continue;
      }
      const linkClass = link.getAttribute("class") ?? "";
      const explicit =
        epubTypes(link).includes("noteref") ||
        link.getAttribute("role") === "doc-noteref" ||
        /(?:^|\s)(?:duokan-footnote|footnote|endnote|noteref|note-ref|zy|zs)(?:\s|$)/i.test(linkClass);
      const parents = [...ancestors(target)];
      let host = parents.find((el) => declaredNotes.has(el));
      const inSup = link.parentElement?.localName === "sup" || Boolean(link.querySelector("sup"));
      const linkText = elementText(link);
      const hasNoteMarker =
        /^[\[〔（(【]?\s*(?:注\s*)?[0-9①-⑳*†‡§]+\s*[\]〕）)】]?$/.test(linkText) ||
        Boolean(link.querySelector("img") && /footnote|note|zy|zs/i.test(linkClass + " " + href(link)));
      // EPUB 2 / Chinese EPUBs often use a superscript or icon link to an anchor inside the note's paragraph.
      if (!host && (explicit || (inSup && hasNoteMarker))) {
        const block = parents.find((el) => /^(p|aside|div|li|section)$/.test(el.localName));
        if (explicit || (block && !block.contains(link) &&
            !block.querySelector("h1,h2,h3,h4,h5,h6") && elementText(block).length <= 1500)) {
          host = block ?? target;
        }
      }
      if (host) {
        references.set(link, host);
        declaredNotes.add(host);
      }
    }
  }
  const noteNumbers = new Footnotes();
  const documentPaths = new Map([...docs].map(([path, body]) => [body.ownerDocument, path]));
  const renderer = (path: string, inNote = false) => new MarkdownRenderer({
    image: (el) => {
      const name = imageSources.get(resolve(path, el.getAttribute("src") ?? href(el)));
      return name ? imageLink(name, assetFolder, el.getAttribute("alt") ?? "", noteFolder) : "";
    },
    note: (el) => noteNumbers.ref(references.get(el)),
    omit: (el) => inNote ? /^h[1-6]$/.test(el.localName) : declaredNotes.has(el),
  });
  for (const path of new Set(order)) {
    const body = docs.get(path);
    if (!body) {
      continue;
    }
    const markdown = cleanBlocks(renderer(path).render(body));
    if (!markdown) {
      continue;
    }
    const label = toc.get(path);
    if (label && !/^#{2,6}\s/m.test(markdown)) {
      blocks.push("## " + escapeText(label));
    }
    blocks.push(markdown);
  }
  if (!blocks.length) {
    throw new Error("EPUB has no readable chapters");
  }
  blocks.push(...noteNumbers.definitions((note) => renderer(documentPaths.get(note.ownerDocument) ?? "", true).render(note)));
  const finalBlocks = promotePlainTextFootnotes(blocks, noteNumbers.count + 1);
  const cover = imageSources.get(coverPath);
  return { title, author, description, cover, blocks: finalBlocks, assets };
}

function* ancestors(el: Element): Generator<Element> {
  for (let node: Element | null = el; node; node = node.parentElement) {
    yield node;
  }
}
