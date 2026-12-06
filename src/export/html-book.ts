import { Component, MarkdownRenderer, Notice, normalizePath, TFile, type App } from "obsidian";
import { detectLocale, t } from "../i18n";
import { extractAnnotationsIndex, type AnnotationRecord } from "../reader/annotations";
import { nextAvailableCopyPath, normalizeVaultRelPath } from "../reader/digest-core";
import type { BookSource } from "../reader/book-source";

export interface HtmlBookChapter {
  id?: string;
  title: string;
  html: string;
}

export interface HtmlDigestItem {
  heading: string;
  quote: string;
  note: string;
  badge: string;
}

const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Pure DOM-to-HTML5 serializer (avoids XMLSerializer and innerHTML/outerHTML). */
export function serializeHtmlNode(node: Node): string {
  if (node.nodeType === 3) {
    return escapeHtml(node.textContent ?? "");
  }
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (tag === "script") return "";

  let attrs = "";
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    attrs += ` ${attr.name}="${escapeHtml(attr.value)}"`;
  }
  if (VOID_ELEMENTS.has(tag)) {
    return `<${tag}${attrs}>`;
  }
  if (tag === "style") {
    return `<style${attrs}>${el.textContent ?? ""}</style>`;
  }
  return `<${tag}${attrs}>${serializeHtmlChildren(el)}</${tag}>`;
}

export function serializeHtmlChildren(root: Node): string {
  let out = "";
  for (let i = 0; i < root.childNodes.length; i++) {
    out += serializeHtmlNode(root.childNodes[i]);
  }
  return out;
}

function localizedBadge(rec: AnnotationRecord): string {
  if (rec.kind === "highlight") {
    const key = `anno.color.${rec.color ?? "plain"}` as const;
    return t(key as Parameters<typeof t>[0]);
  }
  if (rec.kind === "underline") return t("anno.modeUnderline");
  return t("anno.modeNote");
}

/** Turns extracted annotations into printable backlink rows for the appendix. */
export function collectDigestItems(records: readonly AnnotationRecord[], untitled: string): HtmlDigestItem[] {
  return records
    .filter((rec) => rec.quote || rec.noteText?.trim())
    .map((rec) => ({
      heading: rec.heading?.trim() || untitled,
      quote: rec.quote,
      note: rec.noteText?.trim() ?? "",
      badge: localizedBadge(rec),
    }));
}

const EDITORIAL_CSS = `
:root { --paper: #faf9f6; --ink: #1f1e1b; --muted: #6f6a61; --hairline: #d9d4ca; --accent: #8a3b2e; --code-bg: #f1efe9; }
@media (prefers-color-scheme: dark) {
  :root { --paper: #1e1d1a; --ink: #e4e1d8; --muted: #a19b90; --hairline: #3a3731; --accent: #d47c6a; --code-bg: #272521; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 17px/1.75 "ET Book", Georgia, "Songti SC", "Noto Serif CJK SC", serif; }
main { max-width: 42rem; margin: 0 auto; padding: 4rem 1.25rem 6rem; position: relative; }
h1, h2, h3 { font-weight: 600; line-height: 1.3; margin: 2.2em 0 0.75em; }
h1 { font-size: 2rem; margin-top: 0; }
h2 { font-size: 1.35rem; border-bottom: 1px solid var(--hairline); padding-bottom: 0.25em; }
a { color: var(--accent); text-underline-offset: 0.18em; }
nav.toc { margin: 1.8rem 0 2.5rem; padding: 1rem 1.2rem; border-top: 1px solid var(--hairline); border-bottom: 1px solid var(--hairline); }
nav.toc ol { margin: 0; padding-left: 1.2rem; }
nav.toc li { margin: 0.25rem 0; }
.chapter { border-top: 1px solid var(--hairline); margin-top: 3rem; padding-top: 2rem; }
.chapter:first-of-type { border-top: 0; margin-top: 0; padding-top: 0; }
blockquote { margin: 1.4em 0; padding-left: 1em; border-left: 2px solid var(--hairline); color: var(--muted); }
.callout { margin: 1.4em 0; padding: 0.85em 1.1em; border-left: 2px solid var(--hairline); background: color-mix(in srgb, var(--ink) 3%, transparent); }
.callout[data-callout="margin"] { width: 13rem; margin: 0.4em 0 1em 1.5em; float: right; font-size: 0.82rem; line-height: 1.5; padding: 0; border: 0; background: transparent; color: var(--muted); }
.callout[data-callout="epigraph"] { border: 0; background: transparent; text-align: right; font-style: italic; color: var(--muted); margin: 1.5em 0 2em; }
.callout:is([data-callout="math"], [data-callout="theorem"], [data-callout="lemma"], [data-callout="proof"]) { background: transparent; border-left: 2px solid var(--muted); }
.callout[data-callout="theorem"] .callout-content, .callout[data-callout="lemma"] .callout-content { font-style: italic; }
.callout[data-callout="proof"] .callout-content::after { content: " ∎"; float: right; font-style: normal; }
mark { background: color-mix(in srgb, var(--accent) 16%, transparent); color: inherit; padding: 0 0.1em; border-radius: 2px; }
mark[data-highlight="red"] { background: rgb(196 73 61 / 0.22); }
mark[data-highlight="orange"] { background: rgb(212 124 44 / 0.22); }
mark[data-highlight="yellow"] { background: rgb(224 180 56 / 0.26); }
mark[data-highlight="green"] { background: rgb(74 148 104 / 0.22); }
mark[data-highlight="blue"] { background: rgb(62 118 176 / 0.22); }
mark[data-highlight="purple"] { background: rgb(134 88 164 / 0.22); }
u { text-decoration-color: var(--accent); text-underline-offset: 0.2em; }
pre, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.88em; background: var(--code-bg); }
pre { padding: 0.85rem 1rem; overflow-x: auto; border-radius: 4px; }
img { max-width: 100%; height: auto; display: block; margin: 1.4rem auto; }
table { width: 100%; border-collapse: collapse; margin: 1.5em 0; font-variant-numeric: tabular-nums; }
thead { border-top: 2px solid var(--ink); border-bottom: 1px solid var(--ink); }
tbody tr:last-child { border-bottom: 2px solid var(--ink); }
th, td { padding: 0.35em 0.5em; text-align: left; }
.margin-toggle { display: none; }
label.sidenote-number { display: inline; cursor: pointer; counter-increment: sidenote-counter; }
label.sidenote-number::after { content: counter(sidenote-counter); font-size: 0.72em; vertical-align: super; color: var(--accent); margin-left: 0.1em; }
.sidenote { float: right; clear: right; margin-right: -16rem; width: 14rem; margin-top: 0.2rem; font-size: 0.8rem; line-height: 1.5; color: var(--muted); }
.sidenote::before { content: counter(sidenote-counter) ". "; font-weight: 600; color: var(--accent); }
body { counter-reset: sidenote-counter; }
@media (max-width: 66rem) {
  .sidenote { display: none; float: none; margin: 0.6rem 0; width: auto; padding-left: 0.85rem; border-left: 2px solid var(--hairline); }
  .margin-toggle:checked + .sidenote { display: block; }
}
.colophon { margin-top: 4rem; padding-top: 1.2rem; border-top: 1px solid var(--hairline); color: var(--muted); font-size: 0.82rem; text-align: center; }
.digest { margin-top: 4rem; border-top: 2px solid var(--ink); padding-top: 1.5rem; }
.digest-item { margin: 0 0 1.2rem; }
.digest-item .badge { font-family: ui-monospace, monospace; font-size: 0.68rem; color: var(--muted); letter-spacing: 0.06em; }
.digest-item .note { font-size: 0.88rem; color: var(--muted); margin-top: 0.3rem; }
@media print {
  body { background: #fff; color: #1f1e1b; font-size: 10.5pt; }
  main { max-width: none; padding: 0; }
  nav.toc { break-after: page; }
  .chapter { break-before: page; border-top: 0; margin-top: 0; padding-top: 0; }
  .chapter:first-of-type { break-before: auto; }
  .callout[data-callout="margin"], .sidenote { break-inside: avoid; }
  a { color: inherit; text-decoration: none; }
}
`;

/** Assembles a standalone, offline-readable HTML book page with inline editorial CSS. */
export function assembleHtmlBook(params: {
  title: string;
  chapters: readonly HtmlBookChapter[];
  digest?: readonly HtmlDigestItem[];
  digestTitle?: string;
  lang?: string;
}): string {
  const title = escapeHtml(params.title);
  const lang = escapeHtml(params.lang ?? (detectLocale() === "zh" ? "zh-Hans" : "en"));
  const tocItems = params.chapters
    .map((ch, idx) => ({ id: ch.id ?? `ch-${idx}`, title: ch.title }))
    .filter((ch) => Boolean(ch.title));
  const toc =
    tocItems.length > 1
      ? `<nav class="toc"><ol>\n${tocItems
          .map((item) => `<li><a href="#${escapeHtml(item.id)}">${escapeHtml(item.title)}</a></li>`)
          .join("\n")}\n</ol></nav>\n`
      : "";

  const chapters = params.chapters
    .map((chapter, idx) => {
      const chId = escapeHtml(chapter.id ?? `ch-${idx}`);
      const heading = chapter.title ? `<h2>${escapeHtml(chapter.title)}</h2>\n` : "";
      return `<section class="chapter" id="${chId}">\n${heading}${chapter.html}\n</section>`;
    })
    .join("\n");

  const digest = params.digest?.length
    ? `<section class="digest">\n<h2>${escapeHtml(params.digestTitle ?? "Annotations")}</h2>\n${params.digest
        .map(
          (item) =>
            `<div class="digest-item"><div class="badge">${escapeHtml(item.badge)} · ${escapeHtml(item.heading)}</div>` +
            (item.quote ? `<blockquote>${escapeHtml(item.quote)}</blockquote>` : "") +
            (item.note ? `<div class="note">${escapeHtml(item.note)}</div>` : "") +
            `</div>`
        )
        .join("\n")}\n</section>`
    : "";

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>${EDITORIAL_CSS}</style>
</head>
<body>
<main>
<h1>${title}</h1>
${toc}${chapters}
${digest}
<div class="colophon">❧ Waitforit · ${title}</div>
</main>
</body>
</html>
`;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function inlineLocalImages(app: App, root: HTMLElement, sourcePath: string): Promise<void> {
  const imgs = Array.from(root.querySelectorAll<HTMLImageElement>("img"));
  for (const img of imgs) {
    const src = img.getAttribute("src") ?? "";
    const dataSrc = img.getAttribute("data-src") ?? img.closest("[src]")?.getAttribute("src") ?? "";
    let file: TFile | null = null;
    if (dataSrc) {
      const dest = app.metadataCache.getFirstLinkpathDest(dataSrc, sourcePath);
      if (dest instanceof TFile) file = dest;
    }
    if (!file && src.startsWith("app://")) {
      const clean = decodeURIComponent(src.replace(/^app:\/\/[^/]+\//, "").split("?")[0]);
      const match = app.vault.getFiles().find((f) => clean.endsWith(f.path));
      if (match) file = match;
    }
    if (!file) continue;
    const mime = IMAGE_MIME[file.extension.toLowerCase()];
    if (!mime || file.stat.size > MAX_INLINE_IMAGE_BYTES) continue;
    try {
      const data = await app.vault.readBinary(file);
      img.setAttribute("src", `data:${mime};base64,${arrayBufferToBase64(data)}`);
    } catch {
      // Keep original src if binary read fails
    }
  }
}

function rewriteInternalLinks(
  app: App,
  root: HTMLElement,
  sourcePath: string,
  chapterByPath: ReadonlyMap<string, number>
): void {
  const links = Array.from(root.querySelectorAll<HTMLAnchorElement>("a.internal-link"));
  for (const link of links) {
    const rawTarget = link.getAttribute("data-href") ?? link.getAttribute("href") ?? "";
    const cleanTarget = rawTarget.split("#")[0];
    const dest = cleanTarget ? app.metadataCache.getFirstLinkpathDest(cleanTarget, sourcePath) : null;
    const chIdx = dest ? chapterByPath.get(dest.path) : undefined;
    if (typeof chIdx === "number") {
      link.setAttribute("href", `#ch-${chIdx}`);
      link.removeAttribute("target");
    } else if ((link.getAttribute("href") ?? "").startsWith("app://") || !link.getAttribute("href")?.startsWith("http")) {
      link.removeAttribute("href");
    }
  }
}

function convertFootnotesToSidenotes(root: HTMLElement, chapterIndex: number): void {
  const section = root.querySelector<HTMLElement>("section.footnotes");
  if (!section) return;
  const itemsById = new Map<string, HTMLLIElement>();
  for (const li of Array.from(section.querySelectorAll<HTMLLIElement>("li[id]"))) {
    itemsById.set(li.id, li);
  }
  const refs = Array.from(root.querySelectorAll<HTMLElement>("sup.footnote-ref"));
  let counter = 0;
  for (const sup of refs) {
    const anchor = sup.querySelector<HTMLAnchorElement>("a");
    const targetId = (anchor?.getAttribute("href") ?? "").replace(/^#/, "");
    const li = targetId ? itemsById.get(targetId) : undefined;
    if (!li) continue;
    counter++;
    const snId = `sn-c${chapterIndex}-${counter}`;
    const clone = li.cloneNode(true) as HTMLLIElement;
    for (const back of Array.from(clone.querySelectorAll("a.footnote-backref"))) back.remove();
    const label = sup.createEl("label", {
      cls: "margin-toggle sidenote-number",
      attr: { for: snId },
    });
    const input = sup.createEl("input", {
      cls: "margin-toggle",
      attr: { type: "checkbox", id: snId },
    });
    const noteSpan = sup.createSpan({ cls: "sidenote" });
    while (clone.firstChild) noteSpan.appendChild(clone.firstChild);
    const parent = sup.parentNode;
    if (parent) {
      parent.insertBefore(label, sup);
      parent.insertBefore(input, sup);
      parent.insertBefore(noteSpan, sup);
      sup.remove();
    }
    li.remove();
  }
  if (!section.querySelector("li")) section.remove();
}

async function renderToHtml(
  app: App,
  markdown: string,
  sourcePath: string,
  chapterIndex: number,
  chapterByPath: ReadonlyMap<string, number>
): Promise<string> {
  const el = document.body.createDiv({ cls: "wf-html-export-offscreen" });
  const component = new Component();
  component.load();
  try {
    await MarkdownRenderer.render(app, markdown, el, sourcePath, component);
    for (const chrome of Array.from(
      el.querySelectorAll(".copy-code-button, .edit-block-button, .collapse-indicator, .heading-collapse-indicator")
    )) {
      chrome.remove();
    }
    rewriteInternalLinks(app, el, sourcePath, chapterByPath);
    await inlineLocalImages(app, el, sourcePath);
    convertFootnotesToSidenotes(el, chapterIndex);
    return serializeHtmlChildren(el);
  } finally {
    component.unload();
    el.remove();
  }
}

async function writeBookFile(app: App, title: string, html: string, folder: string): Promise<TFile | null> {
  const cleanFolder = normalizeVaultRelPath(folder.trim());
  const stemRaw =
    title
      .replace(/[\\/:*?"<>|#^[\]]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^\.+/, "") || "Untitled";
  const stem = `${stemRaw} - Book.html`;
  const base = cleanFolder ? `${cleanFolder}/${stem}` : stem;
  const target = normalizePath(
    nextAvailableCopyPath(base, (path) => app.vault.getAbstractFileByPath(path) !== null)
  );
  const parts = target.split("/");
  parts.pop();
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    if (!app.vault.getAbstractFileByPath(current)) await app.vault.createFolder(current);
  }
  const created = await app.vault.create(target, html);
  new Notice(t("export.savedNotice", { path: created.path }));
  return created;
}

/** Exports one note or a whole BookSource as a print-ready single HTML file. */
export async function exportEditorialHtmlBook(
  app: App,
  source: BookSource,
  folder: string
): Promise<TFile | null> {
  const files = source.getFiles();
  if (files.length === 0) return null;

  const chapterByPath = new Map<string, number>();
  files.forEach((f, idx) => chapterByPath.set(f.path, idx));

  const chapters: HtmlBookChapter[] = [];
  const allRecords: AnnotationRecord[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const raw = await app.vault.cachedRead(file);
    chapters.push({
      id: `ch-${i}`,
      title: files.length > 1 ? file.basename : "",
      html: await renderToHtml(app, raw, file.path, i, chapterByPath),
    });
    allRecords.push(...extractAnnotationsIndex(raw, { filePath: file.path }));
  }

  return writeBookFile(
    app,
    source.title,
    assembleHtmlBook({
      title: source.title,
      chapters,
      digest: allRecords.length > 0 ? collectDigestItems(allRecords, t("reader.tocUntitled")) : undefined,
      digestTitle: t("export.digestHeading"),
    }),
    folder
  );
}
