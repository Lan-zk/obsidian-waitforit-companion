import { t } from "../i18n";

const DEFAULT_READING_CPM = 1200;

export function sanitizeReadingCpm(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.round(Math.max(200, Math.min(12000, value)));
}

export function updateReadingCpm(previous: number | undefined, chars: number, ms: number): number | undefined {
  const sample = chars * 60000 / ms;
  if (ms < 1200 || ms > 300000 || chars < 200 || chars > 20000 ||
      !Number.isFinite(sample) || sample < 200 || sample > 12000) {
    return previous;
  }
  return Math.round(previous === undefined ? sample : previous * 0.8 + sample * 0.2);
}

export function remainingReadingLabel(
  totalChars: number | undefined, progress: number, cpm: number | undefined
): string | null {
  if (!totalChars) {
    return null;
  }
  const minutes = totalChars * (1 - Math.max(0, Math.min(1, progress))) / (cpm ?? DEFAULT_READING_CPM);
  if (minutes <= 0) return null;
  if (minutes < 1) return t("reader.remainingUnderMinute");
  if (minutes >= 90) return t("reader.remainingHours", { h: Math.round(minutes / 60) });
  return t("reader.remainingMinutes", { n: Math.round(minutes) });
}
