/**
 * Pure helpers for surfacing end-of-book "linked mentions": which note mentions a
 * book, and the prose around its first `[[wikilink]]` for a hairline card.
 */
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

function linkBasename(target: string): string {
  return target.split("/").pop() ?? target;
}

function stripInlineMarkup(text: string): string {
  return text
    .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) =>
      alias ?? target.split("#").pop() ?? target
    )
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[*_~`=]/g, "")
    .replace(/^ {0,3}(?:#{1,6}\s+|>\s*|[-+*]\s+|\d{1,9}[.)]\s+)/g, "")
    .replace(/\s+/g, " ")
    .trim();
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
    if (lineLinkTargets(lines[i]).some((target) => targets.has(linkBasename(target)))) {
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
  while (end + 1 < lines.length && lines[end + 1].trim() !== "" && !fenced[end + 1]) {
    end++;
  }

  const text = stripInlineMarkup(lines.slice(start, end + 1).join(" "));
  if (!text) return null;
  return text.length > maxLen ? `${text.slice(0, maxLen - 1).trimEnd()}…` : text;
}
