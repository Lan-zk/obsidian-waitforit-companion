import type { TFile } from "obsidian";
import type { TextAnchor } from "../anchors";

export type HighlightColor =
  | "plain"
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "blue"
  | "purple";

export const HIGHLIGHT_COLORS: readonly HighlightColor[] = [
  "plain",
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
];

export const HIGHLIGHT_COLOR_EMOJI: Record<Exclude<HighlightColor, "plain">, string> = {
  red: "🔴",
  orange: "🟠",
  yellow: "🟡",
  green: "🟢",
  blue: "🔵",
  purple: "🟣",
};

export const EMOJI_TO_COLOR: Record<string, Exclude<HighlightColor, "plain">> = {
  "🔴": "red",
  "🟠": "orange",
  "🟡": "yellow",
  "🟢": "green",
  "🔵": "blue",
  "🟣": "purple",
};

export interface InlineSpan {
  kind: "highlight" | "underline" | "bold" | "italic" | "strike" | "link" | "code";
  color?: HighlightColor;
  openStart: number;
  openEnd: number;
  closeStart: number;
  closeEnd: number;
  plainStart: number;
  plainEnd: number;
}

export interface MarkdownSourceMap {
  raw: string;
  plain: string;
  sourceStart: number[];
  sourceEnd: number[];
  blockIds: number[];
  compact: string;
  compactToPlain: number[];
  spans: InlineSpan[];
}

export interface SelectionQuery {
  selected: string;
  prefix: string;
  suffix: string;
  hint: number;
}

export interface SourceRangeMatch {
  ok: true;
  rawStart: number;
  rawEnd: number;
  plainStart: number;
  plainEnd: number;
  sameBlock: boolean;
}

export interface SourceMatchFailure {
  ok: false;
  reason: "empty" | "not-found" | "cross-block";
}

export type SourceMatchResult = SourceRangeMatch | SourceMatchFailure;

export interface AnnotationInspection {
  highlightColors: HighlightColor[];
  hasHighlight: boolean;
  hasUnderline: boolean;
  singleHighlight: InlineSpan | null;
  singleUnderline: InlineSpan | null;
}

export type AnnotationKind = "highlight" | "underline" | "note";

export interface AnnotationRecord {
  id: string;
  kind: AnnotationKind;
  color: HighlightColor | null;
  quote: string;
  noteText: string | null;
  footnoteLabel: string | null;
  heading: string | null;
  headingLine: number | null;
  line: number;
  rawStart: number;
  rawEnd: number;
  hint: number;
  anchor: TextAnchor;
  filePath?: string;
}

export interface AnnotationDigestMeta {
  title: string;
  sourceLink: string;
  exportedAt?: string;
  multiFile?: boolean;
  colorNames?: Record<HighlightColor, string>;
  noteLabel?: string;
  underlineLabel?: string;
  untitledSection?: string;
}

/**
 * Shared adapter implemented by BookReaderView and ReadingView controllers so
 * annotation selection, source mutation, refresh, and jump-to-line share one flow.
 */
export interface AnnotationHostAdapter {
  getFile(target?: Node | null): TFile | null;
  getContainerEl(): HTMLElement | null;
  getHint(): number;
  resolveFootnoteLabel(marker: HTMLElement, rawMarkdown: string): string | null;
  beforeMutation?(): void;
  refreshAfterMutation(file: TFile): void | Promise<void>;
  scrollToLine?(line: number, anchor?: TextAnchor | null, filePath?: string | null): void | Promise<void>;
  focus?(): void;
  onToolbarStateChange?(active: boolean, enabled: boolean): void;
}
