import { detectBookLanguage } from "./language";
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

export interface ChapterSection {
  file: TFile;
  markdown: string;
  sourcePath: string;
  title: string;
  showInlineTitle: boolean;
  footnotes: PreparedFootnotes;
  bodyLineOffset: number;
  bodyLines: readonly string[];
}

/**
 * Abstract readable book source: decouples BookReaderView from a single Markdown TFile
 * so Phase B VirtualBookSource (folder / MOC multi-file books) plugs in seamlessly.
 */
export interface BookSource {
  readonly language: string;
  readonly id: string;
  readonly title: string;
  readonly primaryFile: TFile | null;
  load(targets: ChapterTargets): Promise<ChapterSplit>;
  getSplit(): ChapterSplit | null;
  getChapters(): readonly string[];
  readMarkdown(chapterIdx: number): string;
  getSections(chapterIdx: number): readonly ChapterSection[];
  getSectionByFilePath?(chapterIdx: number, filePath: string): ChapterSection | null;
  findChaptersForFile?(filePath: string): number[];
  resolveFile(chapterIdx: number): TFile | null;
  getSourcePath(chapterIdx: number): string;
  getFootnotes(chapterIdx: number, sectionIndex?: number): PreparedFootnotes | null;
  getBodyLineOffset(chapterIdx: number): number;
  getBodyLines(chapterIdx: number, filePath?: string): readonly string[];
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
  language = "und";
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
    this.language = detectBookLanguage(this.split.chapters);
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

  getSections(chapterIdx: number): readonly ChapterSection[] {
    const md = this.readMarkdown(chapterIdx);
    if (!md && !this.split?.chapters[chapterIdx]) return [];
    const footnotes = this.footnotes ?? prepareFootnotes("");
    return [
      {
        file: this.file,
        markdown: md,
        sourcePath: this.file.path,
        title: this.file.basename,
        showInlineTitle: this.shouldShowInlineTitle(chapterIdx),
        footnotes,
        bodyLineOffset: this.bodyLineOffset,
        bodyLines: this.bodyLines,
      },
    ];
  }

  resolveFile(_chapterIdx: number): TFile {
    return this.file;
  }

  getSourcePath(_chapterIdx: number): string {
    return this.file.path;
  }

  getFootnotes(_chapterIdx: number, _sectionIndex?: number): PreparedFootnotes | null {
    return this.footnotes;
  }

  getBodyLineOffset(_chapterIdx: number): number {
    return this.bodyLineOffset;
  }

  getBodyLines(_chapterIdx: number, _filePath?: string): readonly string[] {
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
  language = "und";
  private split: ChapterSplit | null = null;
  private files: TFile[] = [];
  private chapterFile: number[] = [];
  private chapterSections: ChapterSection[][] = [];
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
    const chapterSections: ChapterSection[][] = [];
    const files: TFile[] = [];
    const meta: VirtualFileMeta[] = [];

    let pendingSections: ChapterSection[] = [];
    let pendingFileIndices: number[] = [];
    let pendingChars = 0;
    let pendingHeadings = 0;

    const flushPending = () => {
      if (pendingSections.length === 0) return;
      chapters.push(pendingSections.map((s) => s.markdown).join("\n\n"));
      chapterFile.push(pendingFileIndices[0]);
      chapterSections.push(pendingSections);
      pendingSections = [];
      pendingFileIndices = [];
      pendingChars = 0;
      pendingHeadings = 0;
    };

    for (const file of await this.resolveFiles()) {
      const { body, lineOffset } = extractFrontmatter(await this.app.vault.cachedRead(file));
      if (body.trim() === "") continue;
      const footnotes = prepareFootnotes(body);
      const bodyLines = body.split("\n");
      const split = splitChapters(footnotes.body, targets);
      const fileIdx = files.length;
      files.push(file);
      meta.push({ footnotes, bodyLineOffset: lineOffset, bodyLines });

      if (split.chapters.length === 1) {
        const md = split.chapters[0];
        if (pendingSections.length > 0 && pendingChars + md.length > targets.pack) {
          flushPending();
        }
        const chapterIdx = chapters.length;
        const showInlineTitle = !hasMatchingLeadingH1(md, file.basename);
        pendingSections.push({
          file,
          markdown: md,
          sourcePath: file.path,
          title: file.basename,
          showInlineTitle,
          footnotes,
          bodyLineOffset: lineOffset,
          bodyLines,
        });
        pendingFileIndices.push(fileIdx);

        for (const entry of split.toc) {
          toc.push({
            ...entry,
            chapter: chapterIdx,
            headingInChapter: entry.headingInChapter + pendingHeadings,
            headingInSection: entry.headingInChapter,
            filePath: file.path,
          });
        }
        if (split.toc.length === 0) {
          toc.push({
            text: file.basename,
            level: 1,
            chapter: chapterIdx,
            headingInChapter: -1,
            headingInSection: -1,
            line: 0,
            filePath: file.path,
          });
        }
        pendingChars += md.length;
        pendingHeadings += split.toc.length;
      } else {
        flushPending();
        const chapterBase = chapters.length;
        split.chapters.forEach((chunk, cIdx) => {
          chapters.push(chunk);
          chapterFile.push(fileIdx);
          chapterSections.push([
            {
              file,
              markdown: chunk,
              sourcePath: file.path,
              title: file.basename,
              showInlineTitle: cIdx === 0 && !hasMatchingLeadingH1(chunk, file.basename),
              footnotes,
              bodyLineOffset: lineOffset,
              bodyLines,
            },
          ]);
        });
        for (const entry of split.toc) {
          toc.push({
            ...entry,
            chapter: entry.chapter + chapterBase,
            headingInSection: entry.headingInChapter,
            filePath: file.path,
          });
        }
        if (split.toc.length === 0) {
          toc.push({
            text: file.basename,
            level: 1,
            chapter: chapterBase,
            headingInChapter: -1,
            headingInSection: -1,
            line: 0,
            filePath: file.path,
          });
        }
      }
    }
    flushPending();

    this.files = files;
    this.chapterFile = chapterFile;
    this.chapterSections = chapterSections;
    this.meta = meta;
    this.split = buildSplitResult(chapters, toc);
    this.language = detectBookLanguage(this.split.chapters);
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

  getSections(chapterIdx: number): readonly ChapterSection[] {
    return this.chapterSections[chapterIdx] ?? [];
  }

  getSectionByFilePath(chapterIdx: number, filePath: string): ChapterSection | null {
    return this.getSections(chapterIdx).find((s) => s.sourcePath === filePath) ?? null;
  }

  findChaptersForFile(filePath: string): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.chapterSections.length; i++) {
      if (this.chapterSections[i].some((s) => s.sourcePath === filePath)) out.push(i);
    }
    return out;
  }

  private fileIndex(chapterIdx: number): number {
    return this.chapterFile[chapterIdx] ?? 0;
  }

  resolveFile(chapterIdx: number): TFile | null {
    return this.chapterSections[chapterIdx]?.[0]?.file ?? this.files[this.fileIndex(chapterIdx)] ?? null;
  }

  getSourcePath(chapterIdx: number): string {
    return this.resolveFile(chapterIdx)?.path ?? this.root.path;
  }

  getFootnotes(chapterIdx: number, sectionIndex = 0): PreparedFootnotes | null {
    return (
      this.chapterSections[chapterIdx]?.[sectionIndex]?.footnotes ??
      this.meta[this.fileIndex(chapterIdx)]?.footnotes ??
      null
    );
  }

  getBodyLineOffset(chapterIdx: number): number {
    return (
      this.chapterSections[chapterIdx]?.[0]?.bodyLineOffset ??
      this.meta[this.fileIndex(chapterIdx)]?.bodyLineOffset ??
      0
    );
  }

  getBodyLines(chapterIdx: number, filePath?: string): readonly string[] {
    if (filePath) {
      const sec = this.getSectionByFilePath(chapterIdx, filePath);
      if (sec) return sec.bodyLines;
    }
    return (
      this.chapterSections[chapterIdx]?.[0]?.bodyLines ??
      this.meta[this.fileIndex(chapterIdx)]?.bodyLines ??
      []
    );
  }

  shouldShowInlineTitle(chapterIdx: number): boolean {
    const sec = this.chapterSections[chapterIdx]?.[0];
    if (sec) return sec.showInlineTitle;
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
