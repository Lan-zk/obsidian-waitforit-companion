import {
  cleanBlocks, elementText, elements, Footnotes, href, imageExtension, imageLink,
  MarkdownRenderer, parseXml, type ConvertedBook,
} from "./markdown";
import { decodeText } from "./text";

export function convertFb2(
  bytes: Uint8Array,
  fallbackTitle: string,
  assetFolder: string,
  noteFolder = ""
): ConvertedBook {
  const doc = parseXml(decodeText(bytes));
  const root = doc.documentElement;
  if (root.localName !== "FictionBook") {
    throw new Error("Invalid FictionBook document");
  }
  const titleInfo = elements(root, "title-info")[0];
  const title = (titleInfo && elementText(elements(titleInfo, "book-title")[0])) || fallbackTitle;
  const author = titleInfo && elements(titleInfo, "author").map((el) =>
    ["first-name", "middle-name", "last-name"].map((name) => elementText(elements(el, name)[0]))
      .filter(Boolean).join(" ") || elementText(elements(el, "nickname")[0])).filter(Boolean).join(", ");
  const rawDesc = titleInfo ? elementText(elements(titleInfo, "annotation")[0]).replace(/\s+/g, " ").trim() : "";
  const description = rawDesc ? (rawDesc.length > 300 ? `${rawDesc.slice(0, 300).trimEnd()}…` : rawDesc) : undefined;
  const assets: ConvertedBook["assets"] = new Map();
  const binaries = new Map(elements(root, "binary").map((el) => [el.getAttribute("id"), el]));
  const images = new Map<string, string>();
  const imageName = (el: Element) => {
    const ref = href(el);
    if (!ref.startsWith("#")) {
      return undefined;
    }
    const id = ref.slice(1);
    const existing = images.get(id);
    if (existing) {
      return existing;
    }
    const binary = binaries.get(id);
    const extension = imageExtension(binary?.getAttribute("content-type") ?? "", id);
    if (!binary || !extension) {
      return undefined;
    }
    const data = (binary.textContent ?? "").replace(/\s+/g, "");
    if (!data) {
      return undefined;
    }
    const decoded = atob(data);
    const name = `image-${assets.size + 1}.${extension}`;
    images.set(id, name);
    assets.set(name, Uint8Array.from(decoded, (char) => char.charCodeAt(0)));
    return name;
  };
  const coverImage = titleInfo && elements(titleInfo, "coverpage")[0];
  const coverEl = coverImage && elements(coverImage, "image")[0];
  const cover = coverEl ? imageName(coverEl) : undefined;

  const bodies = Array.from(root.children).filter((el) => el.localName === "body");
  const noteBodies = new Set(bodies.filter((el) => /^(notes?|comments?|endnotes?)$/i.test(el.getAttribute("name") ?? "")));
  const targets = new Map<string, Element>();
  const notes = new Set<Element>();
  for (const body of bodies) {
    for (const el of [...elements(body, "section"), ...elements(body, "note")]) {
      const id = el.getAttribute("id");
      if (id) {
        targets.set(id, el);
      }
      if (noteBodies.has(body) || el.localName === "note") {
        notes.add(el);
      }
    }
  }
  const targetFor = (link: Element) => {
    const reference = href(link);
    return reference.startsWith("#") ? targets.get(reference.slice(1)) : undefined;
  };
  for (const link of elements(root, "a")) {
    const target = targetFor(link);
    if (target && link.getAttribute("type") === "note") {
      notes.add(target);
    }
  }
  const footnotes = new Footnotes();
  const options = {
    image: (el: Element) => {
      const name = imageName(el);
      return name ? imageLink(name, assetFolder, el.getAttribute("alt") ?? "", noteFolder) : "";
    },
    note: (el: Element) => {
      const target = targetFor(el);
      return target && notes.has(target) ? footnotes.ref(target) : "";
    },
  };
  const renderer = new MarkdownRenderer({ ...options, omit: (el) => notes.has(el) });
  const blocks = bodies.filter((body) => !noteBodies.has(body))
    .map((body) => cleanBlocks(renderer.render(body))).filter(Boolean);
  if (!blocks.length) {
    throw new Error("FictionBook has no readable chapters");
  }
  const noteRenderer = new MarkdownRenderer({ ...options, omit: (el) => el.localName === "title" });
  blocks.push(...footnotes.definitions((note) => noteRenderer.render(note)));
  return { title, author, description, cover, blocks, assets };
}
