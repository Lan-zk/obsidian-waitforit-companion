import { TFile, TFolder, type App } from "obsidian";
import { t } from "../i18n";
import type { BookRecord } from "../storage";
import type { ShelfEntry } from "./shelf-core";

export interface ShelfTocItem {
  label: string;
  sub: string;
  chapterIndex?: number;
  line?: number;
}

export interface ResolvedBookDetails {
  author: string;
  blurb: string;
  coverUrl: string | null;
  sourceNote: string;
  toc: ShelfTocItem[];
  extractedAuthor?: string;
  extractedBlurb?: string;
  extractedMtime?: number;
}

const SIBLING_IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".webp"] as const;

function stripMarkdownProse(raw: string, maxChars = 120): string {
  const withoutFm = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const lines = withoutFm
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#") && !l.startsWith(">") && !l.startsWith("```") && !l.startsWith("---"));
  const joined = lines
    .join(" ")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!joined) return "";
  return joined.length > maxChars ? `${joined.slice(0, maxChars).trimEnd()}…` : joined;
}

function readFrontmatterStr(fm: Record<string, unknown> | undefined, keys: readonly string[]): string {
  if (!fm) return "";
  for (const key of keys) {
    const val = fm[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

function resolveCoverResource(app: App, rawCover: string, sourcePath: string): string | null {
  const trimmed = rawCover.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const wikiMatch = trimmed.match(/^\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/);
  const linkTarget = wikiMatch ? wikiMatch[1].trim() : trimmed;
  const linked = app.metadataCache.getFirstLinkpathDest(linkTarget, sourcePath);
  if (linked instanceof TFile) return app.vault.getResourcePath(linked);
  const direct = app.vault.getAbstractFileByPath(linkTarget);
  if (direct instanceof TFile) return app.vault.getResourcePath(direct);
  return null;
}

function findSiblingCover(app: App, filePath: string): string | null {
  const stem = filePath.replace(/\.[^/.]+$/, "");
  for (const ext of SIBLING_IMAGE_EXTS) {
    const candidate = app.vault.getAbstractFileByPath(`${stem}${ext}`);
    if (candidate instanceof TFile) return app.vault.getResourcePath(candidate);
  }
  return null;
}

function collectFolderMarkdownFiles(folder: TFolder): TFile[] {
  const out: TFile[] = [];
  const walk = (dir: TFolder) => {
    for (const child of dir.children) {
      if (child instanceof TFile && child.extension === "md") out.push(child);
      else if (child instanceof TFolder) walk(child);
    }
  };
  walk(folder);
  return out.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
}

function extractTxtChapters(raw: string): ShelfTocItem[] {
  const out: ShelfTocItem[] = [];
  const re = /^(?:第[零一二三四五六七八九十百千万0-9]+[章回节卷][^\n]{0,40}|Chapter\s+\d+[^\n]{0,40})/gim;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const label = match[0].trim();
    if (!label) continue;
    const pct = raw.length > 0 ? Math.round((match.index / raw.length) * 100) : 0;
    out.push({ label, sub: `${pct}%` });
    if (out.length >= 80) break;
  }
  return out;
}

export async function resolveBookDetails(
  app: App,
  entry: ShelfEntry,
  record: BookRecord | null
): Promise<ResolvedBookDetails> {
  const customAuthor = record?.shelf?.customAuthor?.trim() || "";
  const customBlurb = record?.shelf?.customBlurb?.trim() || "";
  const customCover = record?.shelf?.customCoverPath?.trim() || "";
  let coverUrl = customCover ? resolveCoverResource(app, customCover, entry.path) : null;

  if (entry.format === "folder") {
    const folder = app.vault.getAbstractFileByPath(entry.path);
    if (!(folder instanceof TFolder)) {
      return { author: customAuthor, blurb: customBlurb, coverUrl, sourceNote: "", toc: [] };
    }
    const files = collectFolderMarkdownFiles(folder);
    const indexFile =
      files.find((f) => /^(readme|index|00-index)\.md$/i.test(f.name)) ?? files[0] ?? null;
    const fm = indexFile ? app.metadataCache.getFileCache(indexFile)?.frontmatter : undefined;
    if (!coverUrl && indexFile) {
      const fmCover = readFrontmatterStr(fm, ["cover", "banner"]);
      if (fmCover) coverUrl = resolveCoverResource(app, fmCover, indexFile.path);
    }
    const extractedAuthor = readFrontmatterStr(fm, ["author"]);
    let extractedBlurb = readFrontmatterStr(fm, ["description", "summary", "excerpt"]);
    if (!extractedBlurb && indexFile) {
      const raw = await app.vault.cachedRead(indexFile);
      const excerpt = stripMarkdownProse(raw, 96);
      extractedBlurb = excerpt
        ? `${t("shelf.folderSummaryPrefix", { n: files.length })} · ${excerpt}`
        : t("shelf.folderSummaryPrefix", { n: files.length });
    }
    const toc: ShelfTocItem[] = files.map((f, idx) => ({
      label: f.basename,
      sub: t("shelf.chapterNum", { n: idx + 1 }),
      chapterIndex: idx,
    }));
    return {
      author: customAuthor || extractedAuthor,
      blurb: customBlurb || extractedBlurb || t("shelf.folderSummaryPrefix", { n: files.length }),
      coverUrl,
      sourceNote: customBlurb ? t("shelf.sourceCustom") : t("shelf.sourceFolder"),
      toc,
      extractedAuthor: extractedAuthor || undefined,
      extractedBlurb: extractedBlurb || undefined,
    };
  }

  const file = app.vault.getAbstractFileByPath(entry.path);
  if (!(file instanceof TFile)) {
    return { author: customAuthor, blurb: customBlurb, coverUrl, sourceNote: "", toc: [] };
  }

  if (entry.format === "md" || entry.format === "moc") {
    const cache = app.metadataCache.getFileCache(file);
    const fm = cache?.frontmatter as Record<string, unknown> | undefined;
    if (!coverUrl) {
      const fmCover = readFrontmatterStr(fm, ["cover", "banner"]);
      if (fmCover) coverUrl = resolveCoverResource(app, fmCover, file.path);
    }
    const extractedAuthor = readFrontmatterStr(fm, ["author"]);
    let extractedBlurb =
      record?.shelf?.extractedMtime === file.stat.mtime && record.shelf.extractedBlurb
        ? record.shelf.extractedBlurb
        : readFrontmatterStr(fm, ["description", "summary", "excerpt"]);

    if (!extractedBlurb) {
      const raw = await app.vault.cachedRead(file);
      extractedBlurb = stripMarkdownProse(raw, 120);
    }

    const toc: ShelfTocItem[] = [];
    if (entry.format === "moc") {
      const seen = new Set<string>();
      for (const link of cache?.links ?? []) {
        const dest = app.metadataCache.getFirstLinkpathDest(link.link, file.path);
        if (dest instanceof TFile && dest.extension === "md" && !seen.has(dest.path)) {
          seen.add(dest.path);
          toc.push({
            label: dest.basename,
            sub: t("shelf.chapterNum", { n: toc.length + 1 }),
            chapterIndex: toc.length,
          });
        }
      }
    } else {
      for (const h of cache?.headings ?? []) {
        if (h.level > 3) continue;
        toc.push({
          label: h.heading,
          sub: `H${h.level}`,
          line: h.position.start.line,
        });
      }
    }

    return {
      author: customAuthor || extractedAuthor,
      blurb: customBlurb || extractedBlurb || t("shelf.noBlurb"),
      coverUrl,
      sourceNote: customBlurb
        ? t("shelf.sourceCustom")
        : entry.format === "moc"
          ? t("shelf.sourceMoc")
          : t("shelf.sourceMarkdown"),
      toc,
      extractedAuthor: extractedAuthor || undefined,
      extractedBlurb: extractedBlurb || undefined,
      extractedMtime: file.stat.mtime,
    };
  }

  if (!coverUrl) {
    coverUrl = findSiblingCover(app, file.path);
  }

  if (entry.format === "txt") {
    const raw = await app.vault.cachedRead(file);
    const extractedBlurb =
      record?.shelf?.extractedMtime === file.stat.mtime && record.shelf.extractedBlurb
        ? record.shelf.extractedBlurb
        : stripMarkdownProse(raw.slice(0, 4096), 120);
    const toc = extractTxtChapters(raw);
    return {
      author: customAuthor,
      blurb: customBlurb || extractedBlurb || t("shelf.noBlurb"),
      coverUrl,
      sourceNote: customBlurb ? t("shelf.sourceCustom") : t("shelf.sourceTxt"),
      toc,
      extractedBlurb: extractedBlurb || undefined,
      extractedMtime: file.stat.mtime,
    };
  }

  const fallbackBlurb =
    entry.format === "pdf"
      ? t("shelf.pdfFallbackBlurb")
      : entry.format === "epub"
        ? t("shelf.epubFallbackBlurb")
        : t("shelf.noBlurb");

  return {
    author: customAuthor,
    blurb: customBlurb || fallbackBlurb,
    coverUrl,
    sourceNote: customBlurb
      ? t("shelf.sourceCustom")
      : entry.format === "pdf"
        ? t("shelf.sourcePdf")
        : t("shelf.sourceEpub"),
    toc: [],
  };
}
