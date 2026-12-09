import { extractAnnotationsIndex, renderAnnotationsDigest } from "./annotations/index";
import type { AnnotationDigestMeta } from "./annotations/types";

export type DigestConflictMode = "create" | "waitforit-existing" | "foreign-conflict";

export function sanitizeDigestFileStem(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|#^\[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .trim();
  return cleaned || "Untitled";
}

export function normalizeVaultRelPath(p: string): string {
  return p
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

export function resolveDigestTargetPath(digestFolder: string, sourceTitle: string): string {
  const folder = normalizeVaultRelPath(digestFolder.trim());
  const stem = `${sanitizeDigestFileStem(sourceTitle)} - Digest`;
  return folder ? `${folder}/${stem}.md` : `${stem}.md`;
}

export function nextAvailableCopyPath(basePath: string, exists: (candidate: string) => boolean): string {
  if (!exists(basePath)) return basePath;
  const dotIdx = basePath.lastIndexOf(".");
  const stem = dotIdx >= 0 ? basePath.slice(0, dotIdx) : basePath;
  const ext = dotIdx >= 0 ? basePath.slice(dotIdx) : "";
  let n = 2;
  while (exists(`${stem} (${n})${ext}`)) {
    n++;
  }
  return `${stem} (${n})${ext}`;
}

export function isWaitforitDigestNote(raw: string): boolean {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return false;
  return /^waitforit_digest\s*:\s*true\b/m.test(match[1]);
}

export function classifyDigestConflict(existingRaw: string | null): DigestConflictMode {
  if (existingRaw === null) return "create";
  return isWaitforitDigestNote(existingRaw) ? "waitforit-existing" : "foreign-conflict";
}

export function buildAnnotationsDigestDocument(
  rawSource: string,
  meta: AnnotationDigestMeta & { filePath?: string }
): { markdown: string; count: number } {
  const records = extractAnnotationsIndex(rawSource, { filePath: meta.filePath });
  const markdown = renderAnnotationsDigest(records, { ...meta, multiFile: false });
  return { markdown, count: records.length };
}

/** Builds one digest note covering every note of a virtual book, in reading order. */
export function buildBookDigestDocument(
  sources: ReadonlyArray<{ path: string; raw: string }>,
  meta: AnnotationDigestMeta
): { markdown: string; count: number } {
  const records = sources.flatMap((source) =>
    extractAnnotationsIndex(source.raw, { filePath: source.path })
  );
  const markdown = renderAnnotationsDigest(records, { ...meta, multiFile: sources.length > 1 });
  return { markdown, count: records.length };
}

export function stripLeadingDigestHeader(digestMarkdown: string): string {
  return digestMarkdown
    .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n)+/, "")
    .replace(/^#\s+[^\r\n]*(?:\r?\n)+/, "")
    .trim();
}

export function appendDigestDocument(
  existingRaw: string,
  newDigestMarkdown: string,
  appendSubheading: string
): string {
  const body = stripLeadingDigestHeader(newDigestMarkdown);
  const base = existingRaw.trimEnd();
  if (!body) return `${base}\n`;
  const demoted = body.replace(/^## /gm, "### ");
  return `${base}\n\n---\n\n## ${appendSubheading}\n\n${demoted}\n`;
}

/** Gets the closest heading at or before the selection start in this rendered note. */
export function findExcerptHeading(root: HTMLElement, range: Range): string | null {
  let heading: string | null = null;
  for (const el of root.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")) {
    if (el.closest(".wf-reader-doc-title, .markdown-embed, blockquote, .callout")) {
      continue;
    }
    // A heading inside the selection can begin at its start, or later in the passage.
    if (range.comparePoint(el, 0) === -1 || el.contains(range.startContainer)) {
      heading = el.textContent?.trim() || heading;
    }
  }
  return heading;
}

export function appendSelectionExcerptDocument(
  existingRaw: string | null,
  params: {
    excerpt: string;
    title: string;
    sourcePath: string;
    heading?: string | null;
    exportedAt?: string;
    excerptSectionLabel?: string;
  }
): string {
  const cleanExcerpt = params.excerpt.trim();
  const baseTarget = params.sourcePath.replace(/\.md$/i, "");
  const linkTarget = params.heading?.trim()
    ? `[[${baseTarget}#${params.heading.trim()}]]`
    : `[[${baseTarget}]]`;
  const block = [
    ...cleanExcerpt.split(/\r?\n/).map((line) => `> ${line}`),
    `> — ${linkTarget}`,
    "",
  ].join("\n");

  const sectionLabel = params.excerptSectionLabel ?? "Excerpts";
  if (!existingRaw) {
    const exportedAt = params.exportedAt ?? new Date().toISOString();
    const escapedSource = params.sourcePath
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\r?\n/g, " ");
    const header = [
      "---",
      `source: "${escapedSource}"`,
      `exported_at: "${exportedAt}"`,
      "waitforit_digest: true",
      "---",
      "",
      `# ${params.title}`,
      "",
      `## ${sectionLabel}`,
      "",
    ].join("\n");
    return `${header}${block}`;
  }

  const hasExcerptHeading = new RegExp(`^##\\s+${sectionLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m").test(
    existingRaw
  );
  if (hasExcerptHeading) {
    return `${existingRaw.trimEnd()}\n\n${block}`;
  }
  return `${existingRaw.trimEnd()}\n\n## ${sectionLabel}\n\n${block}`;
}
