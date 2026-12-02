/**
 * Shared pure Markdown scanning helpers (line-ending normalization, fenced code
 * block tracking, and YAML frontmatter extraction with preserved line offsets).
 */

export interface FenceState {
  char: string;
  length: number;
}

export interface StrippedFrontmatter {
  body: string;
  /** Number of 0-based lines removed by frontmatter so body lines map back to source lines. */
  lineOffset: number;
}

/** Normalizes CRLF / lone CR to LF so line and paragraph scanners stay exact. */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** Tracks CommonMark code fence opening/closing across lines. */
export function matchFenceLine(rawLine: string, current: FenceState | null): FenceState | "close" | null {
  const line = rawLine.replace(/\r$/, "");
  if (!current) {
    const open = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!open) return null;
    const marker = open[1];
    const info = open[2];
    if (marker[0] === "`" && info.includes("`")) return null;
    return { char: marker[0], length: marker.length };
  }
  const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
  if (close && close[1][0] === current.char && close[1].length >= current.length) {
    return "close";
  }
  return null;
}

function looksLikeYamlFrontmatter(interior: string): boolean {
  if (interior.trim() === "") return true;
  let sawKey = false;
  for (const line of interior.split("\n")) {
    if (/^\s*$/.test(line) || /^\s*#/.test(line)) continue;
    if (/^[ \t]+/.test(line) || /^[ \t]*[-?\[{]/.test(line)) continue;
    if (/^[^:\s][^:\n]*:(?:[ \t]|$)/.test(line)) {
      sawKey = true;
      continue;
    }
    return false;
  }
  return sawKey;
}

/** Strips a leading YAML frontmatter block and reports how many lines were removed. */
export function extractFrontmatter(raw: string): StrippedFrontmatter {
  const normalized = normalizeLineEndings(raw);
  const match = normalized.match(/^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/);
  if (!match || !looksLikeYamlFrontmatter(match[1])) {
    return { body: normalized, lineOffset: 0 };
  }
  const removed = match[0];
  const newlines = (removed.match(/\n/g) ?? []).length;
  return {
    body: normalized.slice(removed.length),
    lineOffset: newlines,
  };
}

/** Convenience wrapper returning only the note body without frontmatter. */
export function stripFrontmatter(raw: string): string {
  return extractFrontmatter(raw).body;
}
