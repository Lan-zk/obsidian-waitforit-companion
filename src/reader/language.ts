import { matchFenceLine, type FenceState } from "./markdown-utils";

const LATIN_LANGUAGES = {
  en: "the and with from this that are was have of to in",
  fr: "les des une dans avec pour est sont que vous nous aux",
  de: "der die das und den mit ein eine ist sind nicht für",
  es: "los las una del con para por que son este como más",
  pt: "dos das uma com para pelo pela não são mais você",
  it: "gli della delle una con per sono che questo nella nel",
  nl: "het een van met voor zijn niet deze wordt door ook",
} as const;

/** Uses a bounded prose sample so code and link destinations don't decide the language. */
export function detectBookLanguage(chapters: readonly string[]): string {
  let prose = "";
  for (const chapter of chapters) {
    let fence: FenceState | null = null;
    for (const line of chapter.split("\n")) {
      const step = matchFenceLine(line, fence);
      if (step === "close") {
        fence = null;
      } else if (step) {
        fence = step;
      } else if (!fence && !/^\s{4}|^\t/.test(line)) {
        prose += " " + line;
      }
      if (prose.length >= 16000) break;
    }
    if (prose.length >= 16000) break;
  }

  const sample = prose.slice(0, 16000).toLowerCase()
    .replace(/<[^>]*>|https?:\/\/\S+|`+[^`]*`+/g, " ")
    .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_match, _path, alias) => alias ?? " ")
    .replace(/\]\([^\n)]*\)/g, " ");
  const count = (pattern: RegExp) => sample.match(pattern)?.length ?? 0;
  const latin = count(/\p{Script=Latin}/gu);
  const han = count(/\p{Script=Han}/gu);
  const kana = count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const hangul = count(/\p{Script=Hangul}/gu);
  if ((han + kana + hangul) >= Math.max(1, latin / 3)) {
    return hangul > kana && hangul >= han / 2 ? "ko" : kana > 0 ? "ja" : "zh";
  }
  if (count(/\p{Script=Cyrillic}/gu) > latin) {
    return /[іїєґ]/u.test(sample) ? "uk" : "ru";
  }
  if (count(/\p{Script=Greek}/gu) > latin) return "el";
  if (count(/\p{Script=Arabic}/gu) > latin) return "ar";
  if (count(/\p{Script=Hebrew}/gu) > latin) return "he";
  if (latin === 0) return "und";

  const words = sample.match(/\p{Script=Latin}+/gu) ?? [];
  let best = "en";
  let bestScore = 0;
  for (const [lang, markers] of Object.entries(LATIN_LANGUAGES)) {
    const vocabulary = new Set(markers.split(" "));
    const score = words.filter((word) => vocabulary.has(word)).length;
    if (score > bestScore) {
      best = lang;
      bestScore = score;
    }
  }
  return best;
}
