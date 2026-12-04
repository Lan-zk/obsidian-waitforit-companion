import { Component, MarkdownRenderer, Notice, normalizePath, TFile, type App } from "obsidian";
import { t } from "../i18n";
import { extractAnnotationsIndex, type AnnotationRecord } from "../reader/annotations";
import { nextAvailableCopyPath } from "../reader/digest-core";
import type { BookSource } from "../reader/book-source";

export interface HtmlBookChapter {
  title: string;
  html: string;
}

export interface HtmlDigestItem {
  heading: string;
  quote: string;
  note: string;
  badge: string;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Turns extracted annotations into printable backlink rows for the appendix. */
export function collectDigestItems(records: readonly AnnotationRecord[], untitled: string): HtmlDigestItem[] {
  return records
    .filter((rec) => rec.quote || rec.noteText?.trim())
    .map((rec) => ({
      heading: rec.heading?.trim() || untitled,
      quote: rec.quote,
      note: rec.noteText?.trim() ?? "",
      badge: rec.kind === "highlight" ? rec.color ?? "plain" : rec.kind,
    }));
}

const EDITORIAL_CSS = `
:root { --paper: #faf9f6; --ink: #1f1e1b; --muted: #6f6a61; --hairline: #d9d4ca; --accent: #8a3b2e; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 17px/1.75 Georgia, "Songti SC", "Noto Serif CJK SC", serif; }
main { max-width: 41rem; margin: 0 auto; padding: 4rem 1.25rem 6rem; }
h1, h2, h3 { font-weight: 600; line-height: 1.3; margin: 2.4em 0 0.8em; }
h1 { font-size: 2rem; margin-top: 0; }
h2 { font-size: 1.35rem; border-bottom: 1px solid var(--hairline); padding-bottom: 0.25em; }
.chapter { border-top: 1px solid var(--hairline); margin-top: 3rem; padding-top: 2rem; }
.chapter:first-of-type { border-top: 0; margin-top: 0; padding-top: 0; }
blockquote { margin: 1.4em 0; padding-left: 1em; border-left: 2px solid var(--hairline); color: var(--muted); }
blockquote[data-callout="margin"] { width: 13rem; margin: 0.4em 0 1em 1.5em; float: right; font-size: 0.8rem; line-height: 1.5; padding: 0; border: 0; }
mark { background: color-mix(in srgb, var(--accent) 14%, transparent); color: inherit; padding: 0 0.1em; }
table { width: 100%; border-collapse: collapse; margin: 1.5em 0; font-variant-numeric: tabular-nums; }
thead { border-top: 2px solid var(--ink); border-bottom: 1px solid var(--ink); }
tbody tr:last-child { border-bottom: 2px solid var(--ink); }
th, td { padding: 0.35em 0.5em; text-align: left; }
.colophon { margin-top: 4rem; padding-top: 1.2rem; border-top: 1px solid var(--hairline); color: var(--muted); font-size: 0.82rem; text-align: center; }
.digest { margin-top: 4rem; border-top: 2px solid var(--ink); padding-top: 1.5rem; }
.digest-item { margin: 0 0 1.2rem; }
.digest-item .badge { font-family: ui-monospace, monospace; font-size: 0.68rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.08em; }
.digest-item .note { font-size: 0.88rem; color: var(--muted); margin-top: 0.3rem; }
@media print {
  body { background: #fff; font-size: 10.5pt; }
  main { max-width: none; padding: 0; }
  .chapter { break-before: page; border-top: 0; margin-top: 0; padding-top: 0; }
  .chapter:first-of-type { break-before: auto; }
  blockquote[data-callout="margin"] { break-inside: avoid; }
  a { color: inherit; text-decoration: none; }
}
`;

/** Assembles a standalone, offline-readable HTML book page with inline editorial CSS. */
export function assembleHtmlBook(params: {
  title: string;
  chapters: readonly HtmlBookChapter[];
  digest?: readonly HtmlDigestItem[];
  digestTitle?: string;
}): string {
  const title = escapeHtml(params.title);
  const chapters = params.chapters
    .map((chapter) => {
      const heading = chapter.title ? `<h2>${escapeHtml(chapter.title)}</h2>\n` : "";
      return `<section class="chapter">\n${heading}${chapter.html}\n</section>`;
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
<html lang="zh">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>${EDITORIAL_CSS}</style>
</head>
<body>
<main>
<h1>${title}</h1>
${chapters}
${digest}
<div class="colophon">❧ Waitforit · ${title}</div>
</main>
</body>
</html>
`;
}

async function renderToHtml(app: App, markdown: string, sourcePath: string): Promise<string> {
  const el = document.body.createDiv({ cls: "wf-html-export-offscreen" });
  const component = new Component();
  try {
    await MarkdownRenderer.render(app, markdown, el, sourcePath, component);
    return new XMLSerializer().serializeToString(el);
  } finally {
    component.unload();
    el.remove();
  }
}

async function writeBookFile(app: App, title: string, html: string, folder: string): Promise<TFile | null> {
  const cleanFolder = normalizePath(folder.trim() || "");
  const stem = `${title.replace(/[\\/:*?"<>|#^[\]]+/g, " ").replace(/\s+/g, " ").trim() || "Untitled"} - Book.html`;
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
  const split = source.getSplit();
  if (!split || split.chapters.length === 0) return null;

  const chapterTitles = new Map<number, string>();
  for (const entry of split.toc) {
    if (!chapterTitles.has(entry.chapter)) chapterTitles.set(entry.chapter, entry.text);
  }

  const chapters: HtmlBookChapter[] = [];
  for (let index = 0; index < split.chapters.length; index++) {
    const title = split.chapters.length > 1 ? chapterTitles.get(index) ?? source.getChapterTitle(index) : "";
    chapters.push({
      title,
      html: await renderToHtml(app, source.readMarkdown(index), source.getSourcePath(index)),
    });
  }

  const records = (
    await Promise.all(
      source.getFiles().map(async (file) =>
        extractAnnotationsIndex(await app.vault.cachedRead(file), { filePath: file.path })
      )
    )
  ).flat();

  return writeBookFile(
    app,
    source.title,
    assembleHtmlBook({
      title: source.title,
      chapters,
      digest: records.length > 0 ? collectDigestItems(records, t("reader.tocUntitled")) : undefined,
      digestTitle: t("export.digestHeading"),
    }),
    folder
  );
}
