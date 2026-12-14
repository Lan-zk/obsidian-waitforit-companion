import { escapeText, promotePlainTextFootnotes, type ConvertedBook } from "./markdown";

export class InvalidTextEncodingError extends Error {
  constructor(message = "Unreadable binary or unsupported text encoding") {
    super(message);
    this.name = "InvalidTextEncodingError";
  }
}

const BINARY_PREFIXES: readonly number[][] = [
  [0x89, 0x50, 0x4e, 0x47], // PNG
  [0xff, 0xd8, 0xff], // JPEG
  [0x47, 0x49, 0x46, 0x38], // GIF8
  [0x25, 0x50, 0x44, 0x46, 0x2d], // %PDF-
  [0x50, 0x4b, 0x03, 0x04], // ZIP / EPUB
  [0x1f, 0x8b], // GZIP
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0xfe, 0xed, 0xfa, 0xce], // Mach-O
  [0xfe, 0xed, 0xfa, 0xcf],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], // 7z
  [0x52, 0x61, 0x72, 0x21], // Rar!
  [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65], // SQLite
  [0x52, 0x49, 0x46, 0x46], // RIFF
];

function hasBinarySignature(bytes: Uint8Array): boolean {
  return BINARY_PREFIXES.some((sig) => bytes.length >= sig.length && sig.every((b, idx) => bytes[idx] === b));
}

function assertReadableDecodedText(text: string, bytes: Uint8Array, isFallback1252 = false): string {
  if (!text) throw new InvalidTextEncodingError("Empty text book");
  if (text.includes("\u0000")) {
    throw new InvalidTextEncodingError();
  }
  const sample = text.slice(0, 8192);
  let ctrlCount = 0;
  let replCount = 0;
  let readableCount = 0;
  let alnumCount = 0;
  let nonWsCount = 0;

  for (const ch of sample) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code <= 0x08 || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f) || code === 0x7f ||
      (code >= 0x80 && code <= 0x9f))
    ) {
      ctrlCount++;
      continue;
    }
    if (code === 0xfffd) {
      replCount++;
      continue;
    }
    if (/\s/u.test(ch)) {
      readableCount++;
      continue;
    }
    nonWsCount++;
    if (/[\p{L}\p{N}\p{P}\p{S}]/u.test(ch)) {
      readableCount++;
    }
    if (/[\p{L}\p{N}]/u.test(ch)) {
      alnumCount++;
    }
  }

  const len = Math.max(1, sample.length);
  if (ctrlCount >= 3 || ctrlCount / len > 0.005) {
    throw new InvalidTextEncodingError();
  }
  if (replCount >= 2 || replCount / len > 0.005) {
    throw new InvalidTextEncodingError();
  }
  if (readableCount / len < 0.9 || (nonWsCount >= 16 && alnumCount / nonWsCount < 0.3)) {
    throw new InvalidTextEncodingError();
  }
  if (isFallback1252) {
    // Reject undefined CP1252 bytes and dense high-byte sequences (likely unsupported multibyte/binary).
    let highBytes = 0;
    const inspectLen = Math.min(bytes.length, 4096);
    for (let i = 0; i < inspectLen; i++) {
      const b = bytes[i];
      if (b === 0x81 || b === 0x8d || b === 0x8f || b === 0x90 || b === 0x9d) {
        throw new InvalidTextEncodingError();
      }
      if (b >= 0x80) highBytes++;
    }
    if (inspectLen >= 32 && highBytes / inspectLen > 0.2) {
      throw new InvalidTextEncodingError();
    }
  }
  return text;
}

export function decodeText(bytes: Uint8Array): string {
  if (bytes.length === 0 || hasBinarySignature(bytes)) {
    throw new InvalidTextEncodingError();
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return assertReadableDecodedText(new TextDecoder("utf-16le").decode(bytes), bytes);
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return assertReadableDecodedText(new TextDecoder("utf-16be").decode(bytes), bytes);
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
    return assertReadableDecodedText(new TextDecoder("utf-16be").decode(bytes), bytes);
  }
  if (zeros[1] > sample.length / 4 && zeros[0] === 0) {
    return assertReadableDecodedText(new TextDecoder("utf-16le").decode(bytes), bytes);
  }
  if (bytes.subarray(0, 4096).includes(0)) {
    throw new InvalidTextEncodingError();
  }

  const declaration = new TextDecoder("windows-1252").decode(sample)
    .match(/^\s*<\?xml[^?]*\bencoding\s*=\s*["']([^"']+)["']/i);
  if (declaration) {
    try {
      return assertReadableDecodedText(new TextDecoder(declaration[1], { fatal: true }).decode(bytes), bytes);
    } catch {
      // Recover when a legacy file carries an incorrect XML declaration.
    }
  }
  try {
    return assertReadableDecodedText(new TextDecoder("utf-8", { fatal: true }).decode(bytes), bytes);
  } catch (err) {
    if (err instanceof InvalidTextEncodingError) throw err;
    // Legacy encodings overlap. Prefer recognizable script runs over isolated letters.
  }

  const cyrillic = new TextDecoder("windows-1251").decode(bytes);
  const cyrillicRuns = cyrillic.match(/[А-Яа-яЁё]{3,}/g) ?? [];
  const russian = cyrillicRuns.some((word) => /[АЕИОУЫЭЮЯЁ]/i.test(word) && !/[а-яё][А-ЯЁ]/.test(word));
  try {
    const chinese = new TextDecoder("gb18030", { fatal: true }).decode(bytes);
    if (/\p{Script=Han}{2,}/u.test(chinese) && (!russian || /[第章回节卷，。！？、]/u.test(chinese))) {
      return assertReadableDecodedText(chinese, bytes);
    }
    if (!russian && /\p{Script=Han}/u.test(chinese) && bytes.some((byte) => byte >= 0x81 && byte <= 0x9f)) {
      return assertReadableDecodedText(chinese, bytes);
    }
  } catch (err) {
    if (err instanceof InvalidTextEncodingError) throw err;
    // This byte sequence is not valid GB18030.
  }
  return assertReadableDecodedText(
    russian ? cyrillic : new TextDecoder("windows-1252").decode(bytes),
    bytes,
    !russian
  );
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
