// Keep the source boundary so preview sections containing definitions stay untouched.
export function parseReferenceBlock(markdown: string) {
  const refs = new Map<string, string>();
  let start = Infinity;
  let headed = false;
  let key = "";
  let fence = "";
  for (const [index, line] of markdown.split(/\r?\n/).entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (line.trim().startsWith(fence) && /^(`+|~+)$/.test(line.trim())) { fence = ""; }
      continue;
    }
    if (!marker && /^ {0,3}(?:#{1,6}\s+)?(?:references|sources|参考资料|参考文献)[:：]?\s*$/i.test(line)) {
      refs.clear();
      start = index;
      headed = true;
      key = "";
      continue;
    }
    const entry = /^ {0,3}\[(\d+)\](?::\s*|\s+)(\S.*)/.exec(line)
      ?? (headed ? /^ {0,3}(\d+)\.\s+(\S.*)/.exec(line) : null);
    if (entry) {
      start = Math.min(index, start);
      key = entry[1];
      refs.set(key, entry[2].trim());
    } else if (!line.trim()) {
      key = "";
    } else if (key && !marker && !/^\s*#/.test(line) && (headed || /^\s/.test(line))) {
      refs.set(key, refs.get(key) + " " + line.trim());
    } else {
      refs.clear();
      start = Infinity;
      headed = false;
      key = "";
      fence = marker ?? "";
    }
  }
  return { refs, start };
}

export function extractReferenceMap(markdown: string): Map<string, string> {
  return parseReferenceBlock(markdown).refs;
}

export function findInlineCitationMatches(text: string, refs: ReadonlyMap<string, string>) {
  const result: { start: number; end: number; keys: string[] }[] = [];
  for (const match of text.matchAll(/(?:\[\d+(?:\s*,\s*\d+)*\])+/g)) {
    const start = match.index!;
    const end = start + match[0].length;
    if (/[!\\\[\]]/.test(text.charAt(start - 1)) || /^[([\]]/.test(text.slice(end))) { continue; }
    const keys = match[0].match(/\d+/g)!;
    if (keys.every(key => refs.has(key))) { result.push({ start, end, keys }); }
  }
  return result;
}
