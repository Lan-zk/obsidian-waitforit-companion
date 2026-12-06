/**
 * Pure helpers & DOM renderer for surfacing end-of-book "linked mentions":
 * which note mentions a book, and the prose around its first `[[wikilink]]`.
 */
import { TFile, type App } from "obsidian";
import { t } from "../i18n";
import type { BookSource } from "./book-source";
import { extractFrontmatter } from "./chapters";
import { matchFenceLine, type FenceState } from "./markdown-utils";

const LINK_RE = /(?<!!)\[\[([^\]]+)\]\]/g;

/** Extracts the link targets of inline `[[wikilinks]]` on one line, aliases/anchors dropped. */
export function lineLinkTargets(line: string): string[] {
  const out: string[] = [];
  LINK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LINK_RE.exec(line)) !== null) {
    const target = m[1].split("|")[0].split("#")[0].trim();
    if (target) out.push(target);
  }
  return out;
}

function normalizeTargetKey(target: string): string {
  const base = target.split("/").pop() ?? target;
  return base.replace(/\.md$/i, "").trim().toLowerCase();
}

function stripInlineMarkup(text: string): string {
  return text
    .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) =>
      alias ?? target.split("#").pop() ?? target
    )
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[*_~`=]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stripLineLeading(line: string): string {
  return line.replace(/^ {0,3}(?:#{1,6}\s+|>\s*|[-+*]\s+|\d{1,9}[.)]\s+)/g, "");
}

/**
 * Returns the first prose paragraph that links to any of `targets` (note basenames),
 * skipping fenced code, and truncated to `maxLen` characters. Null when unmentioned.
 */
export function extractMentionExcerpt(
  raw: string,
  targets: ReadonlySet<string>,
  maxLen = 180
): string | null {
  const normalizedTargets = new Set<string>();
  for (const item of targets) {
    const key = normalizeTargetKey(item);
    if (key) normalizedTargets.add(key);
  }
  if (normalizedTargets.size === 0) return null;

  const { body } = extractFrontmatter(raw);
  const lines = body.split("\n");
  const fenced: boolean[] = [];
  let fence: FenceState | null = null;
  for (const line of lines) {
    const step = matchFenceLine(line, fence);
    if (step === "close") {
      fence = null;
      fenced.push(true);
      continue;
    }
    if (step) fence = step;
    fenced.push(Boolean(fence));
  }

  let hit = -1;
  for (let i = 0; i < lines.length; i++) {
    if (fenced[i]) continue;
    if (lineLinkTargets(lines[i]).some((target) => normalizedTargets.has(normalizeTargetKey(target)))) {
      hit = i;
      break;
    }
  }
  if (hit < 0) return null;

  let start = hit;
  while (start > 0 && lines[start - 1].trim() !== "" && !fenced[start - 1] && !/^ {0,3}#{1,6}\s/.test(lines[start - 1])) {
    start--;
  }
  let end = hit;
  while (end + 1 < lines.length && lines[end + 1].trim() !== "" && !fenced[end + 1] && !/^ {0,3}#{1,6}\s/.test(lines[end + 1])) {
    end++;
  }

  const text = stripInlineMarkup(lines.slice(start, end + 1).map(stripLineLeading).join(" "));
  if (!text) return null;
  return text.length > maxLen ? `${text.slice(0, maxLen - 1).trimEnd()}…` : text;
}

/** Renders hairline backlink cards under the colophon; bails cleanly if `isStale()` turns true. */
export async function renderLinkedMentionsSection(params: {
  app: App;
  contentEl: HTMLElement;
  source: BookSource;
  isStale: () => boolean;
  onOpenMention: (file: TFile) => void;
}): Promise<void> {
  const { app, contentEl, source, isStale, onOpenMention } = params;
  const files = source.getFiles();
  if (files.length === 0) return;

  const targetPaths = new Set(files.map((file) => file.path));
  const targetBasenames = new Set(files.map((file) => file.basename));
  const rootPath = source.primaryFile?.path ?? null;
  if (source.primaryFile) {
    targetPaths.add(source.primaryFile.path);
    targetBasenames.add(source.primaryFile.basename);
  }
  const resolved = app.metadataCache.resolvedLinks;

  const candidates: TFile[] = [];
  for (const [sourcePath, links] of Object.entries(resolved)) {
    if (sourcePath === rootPath || targetPaths.has(sourcePath)) continue;
    if (!Object.keys(links).some((dest) => targetPaths.has(dest))) continue;
    const file = app.vault.getAbstractFileByPath(sourcePath);
    if (file instanceof TFile && file.extension === "md") candidates.push(file);
  }
  if (candidates.length === 0) return;

  candidates.sort((a, b) => a.path.localeCompare(b.path));
  const mentions: Array<{ file: TFile; excerpt: string }> = [];
  for (const file of candidates.slice(0, 12)) {
    const raw = await app.vault.cachedRead(file);
    if (isStale()) return;
    const excerpt = extractMentionExcerpt(raw, targetBasenames) ?? t("reader.mentionsNoExcerpt");
    mentions.push({ file, excerpt });
  }
  if (isStale()) return;

  const box = contentEl.createDiv({ cls: "wf-reader-mentions" });
  box.createDiv({ cls: "wf-reader-mentions-title", text: t("reader.linkedMentions") });
  for (const mention of mentions) {
    const card = box.createEl("button", {
      cls: "wf-reader-mention-card",
      attr: { type: "button" },
    });
    card.createDiv({ cls: "wf-reader-mention-title", text: mention.file.basename });
    card.createDiv({ cls: "wf-reader-mention-excerpt", text: mention.excerpt });
    card.addEventListener("click", (evt) => {
      evt.stopPropagation();
      onOpenMention(mention.file);
    });
  }
}
