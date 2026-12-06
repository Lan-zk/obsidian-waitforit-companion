import type { App, EventRef, TAbstractFile, TFile, TFolder } from "obsidian";
import {
  buildSplitResult,
  extractFrontmatter,
  hasMatchingLeadingH1,
  splitChapters,
  type ChapterSplit,
  type ChapterTargets,
  type TocEntry,
} from "./chapters";
import { prepareFootnotes, type PreparedFootnotes } from "./footnotes";
import { matchFenceLine, normalizeLineEndings, type FenceState } from "./markdown-utils";

/**
 * Abstract readable book source: decouples BookReaderView from a single Markdown TFile
 * so Phase B VirtualBookSource (folder / MOC multi-file books) plugs in seamlessly.
 */
export interface BookSource {
  readonly id: string;
  readonly title: string;
  readonly primaryFile: TFile | null;
  load(targets: ChapterTargets): Promise<ChapterSplit>;
  getSplit(): ChapterSplit | null;
  getChapters(): readonly string[];
  readMarkdown(chapterIdx: number): string;
  resolveFile(chapterIdx: number): TFile | null;
  getSourcePath(chapterIdx: number): string;
  getFootnotes(chapterIdx: number): PreparedFootnotes | null;
  getBodyLineOffset(chapterIdx: number): number;
  getBodyLines(chapterIdx: number): readonly string[];
  shouldShowInlineTitle(chapterIdx: number): boolean;
  getChapterTitle(chapterIdx: number): string;
  /** All notes backing this book, in reading order. */
  getFiles(): readonly TFile[];
  matchesFile(file: TAbstractFile): boolean;
  /** True when `file` is the note or folder that defines the book itself. */
  isRootFile(file: TAbstractFile): boolean;
  onModify(cb: (file: TFile) => void): () => void;
}

/** Single-note implementation backing the standard BookReaderView. */
export class SingleFileBookSource implements BookSource {
  private split: ChapterSplit | null = null;
  private footnotes: PreparedFootnotes | null = null;
  private bodyLineOffset = 0;
  private bodyLines: string[] = [];

  constructor(
    private readonly app: App,
    private readonly file: TFile
  ) {}

  get id(): string {
    return `file:${this.file.path}`;
  }

  get title(): string {
    return this.file.basename;
  }

  get primaryFile(): TFile {
    return this.file;
  }

  async load(targets: ChapterTargets): Promise<ChapterSplit> {
    const raw = await this.app.vault.cachedRead(this.file);
    const { body, lineOffset } = extractFrontmatter(raw);
    this.bodyLineOffset = lineOffset;
    this.bodyLines = body.split("\n");
    this.footnotes = prepareFootnotes(body);
    this.split = splitChapters(this.footnotes.body, targets);
    return this.split;
  }

  getSplit(): ChapterSplit | null {
    return this.split;
  }

  getChapters(): readonly string[] {
    return this.split?.chapters ?? [];
  }

  readMarkdown(chapterIdx: number): string {
    return this.split?.chapters[chapterIdx] ?? "";
  }

  resolveFile(_chapterIdx: number): TFile {
    return this.file;
  }

  getSourcePath(_chapterIdx: number): string {
    return this.file.path;
  }

  getFootnotes(_chapterIdx: number): PreparedFootnotes | null {
    return this.footnotes;
  }

  getBodyLineOffset(_chapterIdx: number): number {
    return this.bodyLineOffset;
  }

  getBodyLines(_chapterIdx: number): readonly string[] {
    return this.bodyLines;
  }

  shouldShowInlineTitle(chapterIdx: number): boolean {
    if (chapterIdx !== 0) return false;
    const md = this.readMarkdown(chapterIdx);
    return !hasMatchingLeadingH1(md, this.file.basename);
  }

  getChapterTitle(_chapterIdx: number): string {
    return this.file.basename;
  }

  getFiles(): readonly TFile[] {
    return [this.file];
  }

  matchesFile(file: TAbstractFile): boolean {
    return file === this.file || file.path === this.file.path;
  }

  isRootFile(file: TAbstractFile): boolean {
    return this.matchesFile(file);
  }

  onModify(cb: (file: TFile) => void): () => void {
    const ref: EventRef = this.app.vault.on("modify", (abstractFile) => {
      if (this.matchesFile(abstractFile)) {
        cb(this.file);
      }
    });
    return () => {
      this.app.vault.offref(ref);
    };
  }
}

export type VirtualBookKind = "moc" | "folder";

/**
 * Extracts ordered internal wikilinks from a MOC note body: aliases and heading
 * anchors are dropped, embeds and fenced code are ignored, duplicates collapse.
 */
export function parseMocChapterLinks(raw: string): string[] {
  const { body } = extractFrontmatter(raw);
  const links: string[] = [];
  const seen = new Set<string>();
  let fence: FenceState | null = null;

  for (const line of normalizeLineEndings(body).split("\n")) {
    const step = matchFenceLine(line, fence);
    if (step === "close") {
      fence = null;
      continue;
    }
    if (step) {
      fence = step;
      continue;
    }
    if (fence) continue;

    const re = /(?<!!)\[\[([^\]]+)\]\]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const target = m[1].split("|")[0].split("#")[0].trim();
      if (!target || seen.has(target)) continue;
      seen.add(target);
      links.push(target);
    }
  }
  return links;
}

/** Orders folder notes by `order` frontmatter first, then natural path order. */
export function sortFolderChapters<T extends { path: string }>(
  files: readonly T[],
  orderOf: (file: T) => number | null
): T[] {
  return [...files].sort((a, b) => {
    const oa = orderOf(a);
    const ob = orderOf(b);
    if (oa !== null && ob !== null && oa !== ob) return oa - ob;
    if (oa !== null && ob === null) return -1;
    if (oa === null && ob !== null) return 1;
    return a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: "base" });
  });
}

interface VirtualFileMeta {
  footnotes: PreparedFootnotes;
  bodyLineOffset: number;
  bodyLines: string[];
}

/**
 * Multi-note book: a MOC index note (ordered wikilinks) or a folder of notes read
 * as one continuous book. Each note is split independently so chapters, footnotes,
 * body lines, and annotation writes stay mapped to their own source file.
 */
export class VirtualBookSource implements BookSource {
  private split: ChapterSplit | null = null;
  private files: TFile[] = [];
  private chapterFile: number[] = [];
  private meta: VirtualFileMeta[] = [];

  constructor(
    private readonly app: App,
    private readonly kind: VirtualBookKind,
    private readonly root: TFile | TFolder
  ) {}

  get id(): string {
    return `${this.kind}:${this.root.path}`;
  }

  get title(): string {
    return "children" in this.root ? this.root.name : this.root.basename;
  }

  get primaryFile(): TFile | null {
    return "children" in this.root ? null : this.root;
  }

  /** Re-resolves the chapter notes from the MOC links or folder children. */
  async resolveFiles(): Promise<TFile[]> {
    if ("children" in this.root) {
      const notes = this.root.children.filter(
        (child): child is TFile => "extension" in child && child.extension === "md"
      );
      return sortFolderChapters(notes, (file) => {
        const order = this.app.metadataCache.getFileCache(file)?.frontmatter?.order;
        if (typeof order === "number" && Number.isFinite(order)) return order;
        if (typeof order === "string" && order.trim() !== "") {
          const parsed = Number(order);
          if (Number.isFinite(parsed)) return parsed;
        }
        return null;
      });
    }

    const raw = await this.app.vault.cachedRead(this.root);
    const files: TFile[] = [];
    const seen = new Set<string>();
    for (const link of parseMocChapterLinks(raw)) {
      const dest = this.app.metadataCache.getFirstLinkpathDest(link, this.root.path);
      if (!dest || dest.extension !== "md" || dest.path === this.root.path || seen.has(dest.path)) continue;
      seen.add(dest.path);
      files.push(dest);
    }
    return files;
  }

  async load(targets: ChapterTargets): Promise<ChapterSplit> {
    const chapters: string[] = [];
    const toc: TocEntry[] = [];
    const chapterFile: number[] = [];
    const files: TFile[] = [];
    const meta: VirtualFileMeta[] = [];

    for (const file of await this.resolveFiles()) {
      const { body, lineOffset } = extractFrontmatter(await this.app.vault.cachedRead(file));
      if (body.trim() === "") continue;
      const footnotes = prepareFootnotes(body);
      const split = splitChapters(footnotes.body, targets);
      const fileIdx = files.length;
      const chapterBase = chapters.length;
      for (const chapter of split.chapters) {
        chapters.push(chapter);
        chapterFile.push(fileIdx);
      }
      for (const entry of split.toc) {
        toc.push({ ...entry, chapter: entry.chapter + chapterBase });
      }
      if (split.toc.length === 0) {
        toc.push({
          text: file.basename,
          level: 1,
          chapter: chapterBase,
          headingInChapter: -1,
          line: 0,
        });
      }
      files.push(file);
      meta.push({ footnotes, bodyLineOffset: lineOffset, bodyLines: body.split("\n") });
    }

    this.files = files;
    this.chapterFile = chapterFile;
    this.meta = meta;
    this.split = buildSplitResult(chapters, toc);
    return this.split;
  }

  getSplit(): ChapterSplit | null {
    return this.split;
  }

  getChapters(): readonly string[] {
    return this.split?.chapters ?? [];
  }

  readMarkdown(chapterIdx: number): string {
    return this.split?.chapters[chapterIdx] ?? "";
  }

  private fileIndex(chapterIdx: number): number {
    return this.chapterFile[chapterIdx] ?? 0;
  }

  resolveFile(chapterIdx: number): TFile | null {
    return this.files[this.fileIndex(chapterIdx)] ?? null;
  }

  getSourcePath(chapterIdx: number): string {
    return this.resolveFile(chapterIdx)?.path ?? this.root.path;
  }

  getFootnotes(chapterIdx: number): PreparedFootnotes | null {
    return this.meta[this.fileIndex(chapterIdx)]?.footnotes ?? null;
  }

  getBodyLineOffset(chapterIdx: number): number {
    return this.meta[this.fileIndex(chapterIdx)]?.bodyLineOffset ?? 0;
  }

  getBodyLines(chapterIdx: number): readonly string[] {
    return this.meta[this.fileIndex(chapterIdx)]?.bodyLines ?? [];
  }

  shouldShowInlineTitle(chapterIdx: number): boolean {
    const fileIdx = this.fileIndex(chapterIdx);
    const file = this.files[fileIdx];
    if (!file || this.chapterFile.indexOf(fileIdx) !== chapterIdx) return false;
    return !hasMatchingLeadingH1(this.readMarkdown(chapterIdx), file.basename);
  }

  getChapterTitle(chapterIdx: number): string {
    return this.resolveFile(chapterIdx)?.basename ?? this.title;
  }

  getFiles(): readonly TFile[] {
    return this.files;
  }

  matchesFile(file: TAbstractFile): boolean {
    return file.path === this.root.path || this.files.some((f) => f.path === file.path);
  }

  isRootFile(file: TAbstractFile): boolean {
    return file.path === this.root.path;
  }

  onModify(cb: (file: TFile) => void): () => void {
    const ref: EventRef = this.app.vault.on("modify", (abstractFile) => {
      if (this.matchesFile(abstractFile)) {
        cb(abstractFile as TFile);
      }
    });
    return () => {
      this.app.vault.offref(ref);
    };
  }
}
