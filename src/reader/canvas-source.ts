import type { App, TAbstractFile, TFile } from "obsidian";
import type { BookSource, ChapterSection } from "./book-source";
import { buildSplitResult, extractFrontmatter, splitChapters, hasMatchingLeadingH1, type ChapterTargets, type ChapterSplit, type TocEntry } from "./chapters";
import { prepareFootnotes } from "./footnotes";
import { detectBookLanguage } from "./language";

interface CanvasNode {
  id: string;
  type: string;
  x?: number;
  y?: number;
  label?: string;
  text?: string;
  url?: string;
  file?: string;
}
interface Edge { fromNode: string; toNode: string }

export function parseCanvasDocument(raw: string): { nodes: CanvasNode[]; edges: Edge[] } {
  try {
    const doc = JSON.parse(raw);
    return {
      nodes: Array.isArray(doc?.nodes) ? doc.nodes.filter((n: CanvasNode) => typeof n?.id === "string" &&
        [n.label, n.text, n.url, n.file].every(v => v === undefined || typeof v === "string")) : [],
      edges: Array.isArray(doc?.edges) ? doc.edges.filter((e: Edge) =>
        typeof e?.fromNode === "string" && typeof e.toNode === "string") : [],
    };
  } catch {
    return { nodes: [], edges: [] };
  }
}

export function orderCanvasNodes(nodes: readonly CanvasNode[], edges: readonly Edge[]): CanvasNode[] {
  const sorted = nodes.filter(n => ["text", "file", "link", "group"].includes(n.type))
    .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0) ||
      (a.id < b.id ? -1 : Number(a.id > b.id)));
  const remaining = new Map(sorted.map(n => [n.id, n]));
  const degree = new Map(sorted.map(n => [n.id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const { fromNode, toNode } of edges) {
    if (!remaining.has(fromNode) || !remaining.has(toNode)) { continue; }
    const next = outgoing.get(fromNode) ?? [];
    next.push(toNode);
    outgoing.set(fromNode, next);
    degree.set(toNode, degree.get(toNode)! + 1);
  }
  const result: CanvasNode[] = [];
  while (remaining.size) {
    // Break a cycle at the earliest remaining board position.
    const candidates = remaining.values();
    const first = candidates.next().value!;
    let node = first;
    if (degree.get(first.id)) {
      for (const candidate of candidates) {
        if (!degree.get(candidate.id)) { node = candidate; break; }
      }
    }
    result.push(node);
    remaining.delete(node.id);
    for (const id of outgoing.get(node.id) ?? []) { degree.set(id, degree.get(id)! - 1); }
  }
  return result;
}

export class CanvasBookSource implements BookSource {
  language = "und";
  private sections: ChapterSection[] = [];
  private split: ChapterSplit | null = null;
  constructor(private readonly app: App, readonly primaryFile: TFile) {}
  get id() { return `canvas:${this.primaryFile.path}`; }
  get title() { return this.primaryFile.basename; }

  async load(targets: ChapterTargets) {
    const doc = parseCanvasDocument(await this.app.vault.cachedRead(this.primaryFile));
    const sections: ChapterSection[] = [];
    const toc: TocEntry[] = [];
    for (const node of orderCanvasNodes(doc.nodes, doc.edges)) {
      let file = this.primaryFile;
      let title = node.label || this.title;
      let body = node.text ?? "";
      let lineOffset = 0;
      if (node.type === "file" && node.file) {
        const target = this.app.vault.getFileByPath(node.file);
        if (target?.extension.toLowerCase() === "md") {
          file = target;
          title = target.basename;
          ({ body, lineOffset } = extractFrontmatter(await this.app.vault.cachedRead(target)));
        } else {
          body = `[[${node.file}]]`;
        }
      } else if (node.type === "group") {
        body = node.label ? `# ${node.label}` : "";
      } else if (node.type === "link" && node.url) {
        body = `[${node.label || node.url}](${node.url})`;
      }
      if (!body.trim()) { continue; }
      const footnotes = prepareFootnotes(body);
      const split = splitChapters(footnotes.body, targets);
      const base = sections.length;
      const bodyLines = body.split("\n");
      for (const markdown of split.chapters) {
        sections.push({ file, title, markdown, sourcePath: file.path, footnotes, bodyLines,
          bodyLineOffset: lineOffset, showInlineTitle: file !== this.primaryFile && sections.length === base && !hasMatchingLeadingH1(markdown, title) });
      }
      for (const entry of split.toc) {
        toc.push({ ...entry, chapter: base + entry.chapter, headingInSection: entry.headingInChapter, filePath: file.path });
      }
      if (!split.toc.length && file !== this.primaryFile) {
        toc.push({ text: title, level: 1, chapter: base, headingInChapter: -1, headingInSection: -1, line: 0, filePath: file.path });
      }
    }
    this.sections = sections;
    this.split = buildSplitResult(sections.map(s => s.markdown), toc);
    this.language = detectBookLanguage(this.split.chapters);
    return this.split;
  }
  getSplit() { return this.split; }
  getChapters() { return this.split?.chapters ?? []; }
  readMarkdown(i: number) { return this.sections[i]?.markdown ?? ""; }
  getSections(i: number) { return this.sections.slice(i, i + 1); }
  getSectionByFilePath(i: number, path: string) { return this.sections[i]?.sourcePath === path ? this.sections[i] : null; }
  findChaptersForFile(path: string) { return this.sections.flatMap((s, i) => s.sourcePath === path ? [i] : []); }
  resolveFile(i: number) { return this.sections[i]?.file ?? null; }
  getSourcePath(i: number) { return this.sections[i]?.sourcePath ?? this.primaryFile.path; }
  getFootnotes(i: number) { return this.sections[i]?.footnotes ?? null; }
  getBodyLineOffset(i: number) { return this.sections[i]?.bodyLineOffset ?? 0; }
  getBodyLines(i: number) { return this.sections[i]?.bodyLines ?? []; }
  shouldShowInlineTitle(i: number) { return this.sections[i]?.showInlineTitle ?? false; }
  getChapterTitle(i: number) { return this.sections[i]?.title ?? this.title; }
  getFiles() { return [...new Set([this.primaryFile, ...this.sections.map(s => s.file)])]; }
  matchesFile(file: TAbstractFile) { return this.getFiles().some(f => f.path === file.path); }
  isRootFile(file: TAbstractFile) { return this.primaryFile.path === file.path; }
  onModify(cb: (file: TFile) => void) {
    const ref = this.app.vault.on("modify", file => {
      const match = this.getFiles().find(f => f.path === file.path);
      if (match) { cb(match); }
    });
    return () => this.app.vault.offref(ref);
  }
}
