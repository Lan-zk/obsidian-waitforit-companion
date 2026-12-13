/**
 * Pure, DOM-free decision helpers for Waitforit Zen Mode, Typewriter scrolling,
 * Paragraph Focus, Reading->Editing selection anchoring, and safe Zen exit.
 */

export interface TypewriterTriggerInput {
  docChanged: boolean;
  isUserInput: boolean;
  composing: boolean;
  pointerSelect: boolean;
  multiParagraphSelection: boolean;
  findOpen: boolean;
}

/**
 * Typewriter centering only runs on real user text input/deletion, never on
 * composition, pointer drag selection, multi-paragraph selection, or active Find.
 */
export function shouldTriggerTypewriter(opts: TypewriterTriggerInput): boolean {
  return (
    opts.docChanged &&
    opts.isUserInput &&
    !opts.composing &&
    !opts.pointerSelect &&
    !opts.multiParagraphSelection &&
    !opts.findOpen
  );
}

export interface ParagraphFocusPauseInput {
  fromParaStart: number;
  toParaStart: number;
  findOpen: boolean;
}

/**
 * Paragraph focus pauses (restoring full contrast) during multi-paragraph
 * selection or when the in-document Find bar is open.
 */
export function shouldPauseParagraphFocus(opts: ParagraphFocusPauseInput): boolean {
  return opts.fromParaStart !== opts.toParaStart || opts.findOpen;
}

function indexToLineCh(docText: string, index: number): { line: number; ch: number } {
  const clamped = Math.max(0, Math.min(index, docText.length));
  const prefix = docText.slice(0, clamped);
  const lastNl = prefix.lastIndexOf("\n");
  if (lastNl === -1) return { line: 0, ch: clamped };
  let line = 0;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix.charCodeAt(i) === 10) line++;
  }
  return { line, ch: clamped - lastNl - 1 };
}

/**
 * Maps text selected in Reading View to the end `{ line, ch }` in the source
 * document so switching to Editing places a collapsed caret at the sentence end
 * without overwriting the selection.
 */
export function findSelectedTextEndPosition(
  docText: string,
  selectedText: string,
  hintLine?: number
): { line: number; ch: number } | null {
  const trimmed = selectedText.replace(/^[\r\n]+|[\r\n]+$/g, "");
  if (!trimmed) return null;

  const lines = docText.split("\n");
  const normalizedHint =
    typeof hintLine === "number" && Number.isFinite(hintLine)
      ? Math.max(0, Math.min(Math.round(hintLine), Math.max(0, lines.length - 1)))
      : undefined;

  const matches: Array<{ startLine: number; endIndex: number }> = [];
  let searchFrom = 0;
  while (searchFrom <= docText.length) {
    const idx = docText.indexOf(trimmed, searchFrom);
    if (idx === -1) break;
    const startPos = indexToLineCh(docText, idx);
    matches.push({ startLine: startPos.line, endIndex: idx + trimmed.length });
    searchFrom = idx + Math.max(1, trimmed.length);
  }

  if (matches.length > 0) {
    let best = matches[0];
    if (normalizedHint !== undefined) {
      let bestDist = Math.abs(best.startLine - normalizedHint);
      for (let i = 1; i < matches.length; i++) {
        const d = Math.abs(matches[i].startLine - normalizedHint);
        if (d < bestDist) {
          best = matches[i];
          bestDist = d;
        }
      }
    }
    return indexToLineCh(docText, best.endIndex);
  }

  // Fallback: whitespace-collapsed line matching (handles Markdown inline syntax gaps)
  const compactNeedle = trimmed.replace(/\s+/g, " ").trim();
  if (compactNeedle) {
    const lineMatches: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      const compactLine = lines[i].replace(/\s+/g, " ");
      if (compactLine.includes(compactNeedle)) {
        lineMatches.push(i);
      }
    }
    if (lineMatches.length > 0) {
      let chosenLine = lineMatches[0];
      if (normalizedHint !== undefined) {
        let bestDist = Math.abs(chosenLine - normalizedHint);
        for (let i = 1; i < lineMatches.length; i++) {
          const d = Math.abs(lineMatches[i] - normalizedHint);
          if (d < bestDist) {
            chosenLine = lineMatches[i];
            bestDist = d;
          }
        }
      }
      return { line: chosenLine, ch: lines[chosenLine].length };
    }
  }

  if (normalizedHint !== undefined && lines.length > 0) {
    return { line: normalizedHint, ch: lines[normalizedHint].length };
  }

  return null;
}

export interface EscBlockFlags {
  isComposing: boolean;
  hasModal: boolean;
  hasMenu: boolean;
  hasSearch: boolean;
  hasPopover: boolean;
  hasTocCard: boolean;
}

/**
 * Esc exits Zen only when no higher-priority interactive surface (IME, modal,
 * menu, Find bar, popover, or expanded TOC card) is active.
 */
export function isEscBlockedByUi(flags: EscBlockFlags): boolean {
  return (
    flags.isComposing ||
    flags.hasModal ||
    flags.hasMenu ||
    flags.hasSearch ||
    flags.hasPopover ||
    flags.hasTocCard
  );
}

export interface ZenExitLeafInfo {
  id: string;
  createdByZen: boolean;
  path: string | null;
  modifiedInZen: boolean;
  createdInZen: boolean;
}

export interface ZenExitPlanInput {
  leaves: ZenExitLeafInfo[];
  wasFocusMode: boolean;
}

/**
 * Plans safe Zen teardown: never closes pre-existing leaves and never closes
 * leaves whose note was created or modified during the Zen session.
 */
export function planZenExit(opts: ZenExitPlanInput): {
  detachIds: string[];
  restoreFocusMode: boolean;
} {
  const detachIds: string[] = [];
  for (const leaf of opts.leaves) {
    if (!leaf.createdByZen) continue;
    if (leaf.createdInZen || leaf.modifiedInZen) continue;
    detachIds.push(leaf.id);
  }
  return {
    detachIds,
    restoreFocusMode: opts.wasFocusMode,
  };
}
