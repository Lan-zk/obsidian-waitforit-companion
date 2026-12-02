/**
 * Shared Waitforit editorial Table of Contents list builder and normalization helpers.
 * Used by both `BookReaderView`'s `BookTocRail` and Markdown view's left-edge rail (`MarkdownTocController`).
 */
import { t } from "../i18n";

export interface TocDisplayEntry {
  text: string;
  level: number;
}

export interface NormalizedTocRow<T extends TocDisplayEntry> {
  entry: T;
  index: number;
  depth: number;
  label: string;
}

/** Computes normalized relative indentation depths (`0..4`) across a heading list. */
export function normalizeTocRows<T extends TocDisplayEntry>(
  entries: readonly T[],
  untitledLabel = t("reader.tocUntitled")
): NormalizedTocRow<T>[] {
  if (entries.length === 0) return [];
  let minLevel = 6;
  for (const entry of entries) {
    if (entry.level < minLevel) minLevel = entry.level;
  }
  return entries.map((entry, index) => ({
    entry,
    index,
    depth: Math.max(0, Math.min(4, entry.level - minLevel)),
    label: entry.text.trim() || untitledLabel,
  }));
}

export interface RenderTocListOptions {
  selectedIndex?: number;
  emptyText?: string;
}

/**
 * Renders Waitforit editorial TOC rows inside `listEl` and returns the created buttons.
 */
export function renderTocList<T extends TocDisplayEntry>(
  listEl: HTMLElement,
  entries: readonly T[],
  activeIndex: number,
  onSelect: (entry: T, index: number, event: MouseEvent) => void,
  options: RenderTocListOptions = {}
): HTMLButtonElement[] {
  listEl.empty();
  const rows = normalizeTocRows(entries);
  if (rows.length === 0) {
    listEl.createDiv({
      cls: "wf-reader-toc-empty",
      text: options.emptyText ?? t("reader.tocEmpty"),
    });
    return [];
  }

  const hasActive = activeIndex >= 0 && activeIndex < rows.length;
  const selectedIndex =
    typeof options.selectedIndex === "number"
      ? Math.max(0, Math.min(options.selectedIndex, rows.length - 1))
      : hasActive
        ? activeIndex
        : 0;

  const buttons: HTMLButtonElement[] = [];
  for (const row of rows) {
    const item = listEl.createEl("button", {
      cls: "wf-reader-toc-item wf-toc-card-item",
      text: row.label,
      attr: {
        type: "button",
        role: "option",
        "aria-selected": row.index === selectedIndex ? "true" : "false",
      },
    });
    item.setCssProps({ "--wf-toc-depth": String(row.depth) });
    if (hasActive && row.index === activeIndex) item.classList.add("is-active");
    if (row.index === selectedIndex) item.classList.add("is-selected");
    item.addEventListener("click", (evt) => {
      evt.stopPropagation();
      onSelect(row.entry, row.index, evt);
    });
    buttons.push(item);
  }
  return buttons;
}

/** Updates `.is-active` across existing TOC buttons without rebuilding DOM nodes. */
export function updateTocActiveState(
  buttons: readonly HTMLButtonElement[],
  activeIndex: number
): void {
  for (let i = 0; i < buttons.length; i++) {
    buttons[i].classList.toggle("is-active", i === activeIndex);
  }
}

/**
 * Finds the index of the active heading given a 0-based visible top `line`.
 * Returns `-1` when `headings` is empty, or `0` when scrolled above the first heading.
 */
export function findActiveHeadingIndex(
  headings: readonly { line: number }[],
  topLine: number
): number {
  if (headings.length === 0) return -1;
  let active = 0;
  for (let i = 0; i < headings.length; i++) {
    if (headings[i].line <= topLine) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}
