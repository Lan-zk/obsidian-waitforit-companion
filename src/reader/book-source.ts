import type { App, EventRef, TAbstractFile, TFile } from "obsidian";
import {
  extractFrontmatter,
  hasMatchingLeadingH1,
  splitChapters,
  type ChapterSplit,
  type ChapterTargets,
} from "./chapters";
import { prepareFootnotes, type PreparedFootnotes } from "./footnotes";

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
  matchesFile(file: TAbstractFile): boolean;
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

  matchesFile(file: TAbstractFile): boolean {
    return file === this.file || file.path === this.file.path;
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
