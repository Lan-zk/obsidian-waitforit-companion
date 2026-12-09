import { escapeText, promotePlainTextFootnotes, type ConvertedBook } from "./markdown";

export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes);
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes);
  }

  const sample = bytes.subarray(0, 512);
  // In BOM-less ASCII-heavy UTF-16, zeroes cluster on one byte parity.
  const zeros = [0, 0];
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) {
      zeros[i % 2]++;
    }
  }
  if (zeros[0] > sample.length / 4 && zeros[1] === 0) {
    return new TextDecoder("utf-16be").decode(bytes);
  }
  if (zeros[1] > sample.length / 4 && zeros[0] === 0) {
    return new TextDecoder("utf-16le").decode(bytes);
  }

  const declaration = new TextDecoder("windows-1252").decode(sample)
    .match(/^\s*<\?xml[^?]*\bencoding\s*=\s*["']([^"']+)["']/i);
  if (declaration) {
    try {
      return new TextDecoder(declaration[1], { fatal: true }).decode(bytes);
    } catch {
      // Recover when a legacy file carries an incorrect XML declaration.
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Legacy encodings overlap. Prefer recognizable script runs over isolated letters.
  }

  const cyrillic = new TextDecoder("windows-1251").decode(bytes);
  const cyrillicRuns = cyrillic.match(/[А-Яа-яЁё]{3,}/g) ?? [];
  const russian = cyrillicRuns.some((word) => /[АЕИОУЫЭЮЯЁ]/i.test(word) && !/[а-яё][А-ЯЁ]/.test(word));
  try {
    const chinese = new TextDecoder("gb18030", { fatal: true }).decode(bytes);
    if (/\p{Script=Han}{2,}/u.test(chinese) && (!russian || /[第章回节卷，。！？、]/u.test(chinese))) {
      return chinese;
    }
    if (!russian && /\p{Script=Han}/u.test(chinese) && bytes.some((byte) => byte >= 0x81 && byte <= 0x9f)) {
      return chinese;
    }
  } catch {
    // This byte sequence is not valid GB18030.
  }
  return russian ? cyrillic : new TextDecoder("windows-1252").decode(bytes);
}

export function convertText(bytes: Uint8Array, title: string): ConvertedBook {
  const chapter = /^(?:第\s*[〇零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾\d０-９]+\s*[章回节節卷]|chapter\s+(?:\d+|[ivxlcdm]+)\b)/i;
  const blocks: string[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) {
      blocks.push(escapeText(paragraph.join(" ")));
      paragraph = [];
    }
  };
  const lines = decodeText(bytes).replace(/\r\n?/g, "\n").split("\n");
  const nonEmpty = lines.filter((line) => line.trim());
  // Long lines with few blank separators usually represent one paragraph each.
  const paragraphPerLine = lines.length - nonEmpty.length < nonEmpty.length * 0.1 &&
    nonEmpty.reduce((sum, line) => sum + line.trim().length, 0) > nonEmpty.length * 60;
  for (const line of lines) {
    const content = line.trim();
    if (!content || chapter.test(content) || /^[\t\u3000]|^ {2}/.test(line)) {
      flush();
    }
    if (chapter.test(content)) {
      blocks.push("## " + escapeText(content));
    } else if (content) {
      paragraph.push(content);
      if (paragraphPerLine) {
        flush();
      }
    }
  }
  flush();
  if (!blocks.length) {
    throw new Error("Empty text book");
  }
  return { title, blocks: promotePlainTextFootnotes(blocks, 1), assets: new Map() };
}
