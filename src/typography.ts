/**
 * Independent bilingual typography presets and local-font stack resolver.
 * Decouples Latin and CJK font slots across Markdown notes and BookReaderView.
 */
import type { MessageKey } from "./i18n";

export type LatinFontPreset =
  | "default"
  | "et-book"
  | "palatino"
  | "georgia"
  | "baskerville"
  | "garamond"
  | "sans"
  | "custom";

export type CjkProseFontPreset =
  | "default"
  | "jinshu-song"
  | "noto-serif"
  | "songti"
  | "wenkai"
  | "fangsong"
  | "sans"
  | "custom";

export type CjkMarginaliaFontPreset =
  | "default"
  | "follow-prose"
  | "wenkai"
  | "fangsong"
  | "songti"
  | "custom";

export interface TypographySettingsSlice {
  latinFontPreset: LatinFontPreset;
  latinFontCustom: string;
  cjkFontPreset: CjkProseFontPreset;
  cjkFontCustom: string;
  marginaliaFontPreset: CjkMarginaliaFontPreset;
  marginaliaFontCustom: string;
}

export const LATIN_PRESET_STACKS: Record<Exclude<LatinFontPreset, "default" | "custom">, string> = {
  "et-book": '"ET Book", Georgia',
  palatino: 'Palatino, "Palatino Linotype", "Iowan Old Style", "Book Antiqua"',
  georgia: "Georgia",
  baskerville: 'Baskerville, "Libre Baskerville"',
  garamond: '"EB Garamond", Garamond',
  sans: '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui',
};

export const CJK_PROSE_PRESET_STACKS: Record<
  Exclude<CjkProseFontPreset, "default" | "custom">,
  string
> = {
  "jinshu-song": '"Chill Jinshu Song", "Noto Serif SC", "Songti SC", "STSong", "SimSun"',
  "noto-serif": '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun"',
  songti: '"Songti SC", "STSong", "SimSun"',
  wenkai: '"LXGW WenKai Screen", "LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi"',
  fangsong: '"STFangsong", "FangSong"',
  sans: '"Sarasa UI SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Noto Sans CJK SC"',
};

export const CJK_MARGINALIA_PRESET_STACKS: Record<
  Exclude<CjkMarginaliaFontPreset, "default" | "follow-prose" | "custom">,
  string
> = {
  wenkai: '"LXGW WenKai Screen", "LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi"',
  fangsong: '"STFangsong", "FangSong"',
  songti: '"Songti SC", "Noto Serif SC", "STSong", "SimSun"',
};

export const LATIN_PRESET_KEYS: Array<{ value: LatinFontPreset; labelKey: MessageKey }> = [
  { value: "default", labelKey: "font.latin.default" },
  { value: "et-book", labelKey: "font.latin.etBook" },
  { value: "palatino", labelKey: "font.latin.palatino" },
  { value: "georgia", labelKey: "font.latin.georgia" },
  { value: "baskerville", labelKey: "font.latin.baskerville" },
  { value: "garamond", labelKey: "font.latin.garamond" },
  { value: "sans", labelKey: "font.latin.sans" },
  { value: "custom", labelKey: "font.custom" },
];

export const CJK_PROSE_PRESET_KEYS: Array<{ value: CjkProseFontPreset; labelKey: MessageKey }> = [
  { value: "default", labelKey: "font.cjk.default" },
  { value: "jinshu-song", labelKey: "font.cjk.jinshuSong" },
  { value: "noto-serif", labelKey: "font.cjk.notoSerif" },
  { value: "songti", labelKey: "font.cjk.songti" },
  { value: "wenkai", labelKey: "font.cjk.wenkai" },
  { value: "fangsong", labelKey: "font.cjk.fangsong" },
  { value: "sans", labelKey: "font.cjk.sans" },
  { value: "custom", labelKey: "font.custom" },
];

export const CJK_MARGINALIA_PRESET_KEYS: Array<{
  value: CjkMarginaliaFontPreset;
  labelKey: MessageKey;
}> = [
  { value: "default", labelKey: "font.marg.default" },
  { value: "follow-prose", labelKey: "font.marg.followProse" },
  { value: "wenkai", labelKey: "font.marg.wenkai" },
  { value: "fangsong", labelKey: "font.marg.fangsong" },
  { value: "songti", labelKey: "font.marg.songti" },
  { value: "custom", labelKey: "font.custom" },
];

const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "math",
]);

/** Parses and quotes comma-separated local font names safely for CSS `font-family`. */
export function parseCustomFontStack(raw: string): { stack: string; primaryName: string } {
  const tokens = raw
    .split(",")
    .map((part) => part.replace(/[\r\n;{}]/g, "").trim().replace(/^['"]+|['"]+$/g, ""))
    .filter(Boolean);

  if (tokens.length === 0) return { stack: "", primaryName: "" };

  const formatted = tokens.map((name) => {
    const lower = name.toLowerCase();
    if (GENERIC_FAMILIES.has(lower)) return lower;
    const escaped = name.replace(/["\\]/g, "");
    return /[^A-Za-z0-9-]/.test(escaped) ? `"${escaped}"` : escaped;
  });

  return {
    stack: formatted.join(", "),
    primaryName: tokens[0],
  };
}

export function resolveFontSlot(
  preset: string,
  customRaw: string,
  presets: Record<string, string>
): string {
  if (preset === "default") return "";
  if (preset === "custom") return parseCustomFontStack(customRaw).stack;
  return presets[preset] ?? "";
}

export interface ComputedTypographyOverrides {
  cssProps: Record<string, string>;
  hasProseOverride: boolean;
}

/** Builds CSS custom property overrides for `document.body.setCssProps`. */
export function buildTypographyOverrides(
  settings: TypographySettingsSlice
): ComputedTypographyOverrides {
  const latinProse = resolveFontSlot(
    settings.latinFontPreset,
    settings.latinFontCustom,
    LATIN_PRESET_STACKS
  );
  const cjkProse = resolveFontSlot(
    settings.cjkFontPreset,
    settings.cjkFontCustom,
    CJK_PROSE_PRESET_STACKS
  );

  let cjkMarginalia = "";
  if (settings.marginaliaFontPreset === "follow-prose") {
    cjkMarginalia = cjkProse || "var(--wf-font-prose-cjk)";
  } else if (settings.marginaliaFontPreset !== "default") {
    cjkMarginalia = resolveFontSlot(
      settings.marginaliaFontPreset,
      settings.marginaliaFontCustom,
      CJK_MARGINALIA_PRESET_STACKS
    );
  }

  const cjkOverrideActive = Boolean(cjkProse);
  const marginaliaOverrideActive = Boolean(cjkMarginalia);
  const hasProseOverride = Boolean(latinProse || cjkProse);

  const cssProps: Record<string, string> = {
    "--wf-font-latin-prose": latinProse,
    "--wf-font-cjk-prose": cjkProse,
    "--wf-font-cjk-marginalia": cjkMarginalia,
    // Override `--wf-font-prose` only when CJK prose is explicitly chosen so Waitforit's
    // `wf-prose-kaiti` hook continues to apply when CJK prose stays at "default".
    "--wf-font-prose": cjkOverrideActive
      ? "var(--wf-font-latin-prose), var(--wf-font-cjk-prose), Georgia, serif"
      : "",
    "--wf-font-italic": marginaliaOverrideActive
      ? "var(--wf-font-latin-marginalia), var(--wf-font-cjk-marginalia), Georgia, serif"
      : "",
    "--wf-font-marginalia": marginaliaOverrideActive
      ? "var(--wf-font-latin-marginalia), var(--wf-font-cjk-marginalia), Georgia, serif"
      : "",
  };

  return { cssProps, hasProseOverride };
}

/** Applies typography overrides to `document.body` cleanly via Obsidian's `setCssProps`. */
export function applyTypographyToBody(
  body: HTMLElement,
  settings: TypographySettingsSlice
): void {
  const { cssProps, hasProseOverride } = buildTypographyOverrides(settings);
  body.setCssProps(cssProps);
  body.classList.toggle("wf-custom-prose-font", hasProseOverride);
}

/** Clears all Companion-managed typography overrides from `document.body`. */
export function clearTypographyFromBody(body: HTMLElement): void {
  body.setCssProps({
    "--wf-font-latin-prose": "",
    "--wf-font-cjk-prose": "",
    "--wf-font-cjk-marginalia": "",
    "--wf-font-prose": "",
    "--wf-font-italic": "",
    "--wf-font-marginalia": "",
  });
  body.classList.remove("wf-custom-prose-font");
}

/** Checks whether the first custom font family appears available to the browser font engine. */
export function checkLocalFontAvailable(raw: string): { primaryName: string; available: boolean } | null {
  const { primaryName } = parseCustomFontStack(raw);
  if (!primaryName) return null;
  const fonts = typeof document !== "undefined" ? document.fonts : null;
  if (!fonts || typeof fonts.check !== "function") return null;
  try {
    const safeName = primaryName.replace(/["\\]/g, "");
    const available = fonts.check(`16px "${safeName}"`);
    return { primaryName, available };
  } catch {
    return null;
  }
}
