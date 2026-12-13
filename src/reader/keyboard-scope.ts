import { Scope } from "obsidian";
import type { AnnotationSession } from "./reading-annotations";
import type { BookTocRail, FootnotePopover, SearchOverlay } from "./overlays";

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest("input, textarea, select, [contenteditable='true']"));
}

export interface ScopeHost {
  getTocRail(): BookTocRail | null;
  getAnnotationSession(): AnnotationSession | null;
  getSearchOverlay(): SearchOverlay | null;
  getFootnotePopover(): FootnotePopover | null;
  getAppearancePopover?(): { isOpen(): boolean; close(refocus?: boolean): boolean } | null;
  getLightbox?(): { isOpen(): boolean; close(restoreFocus?: boolean): boolean } | null;
  goToBookEdge(edge: "start" | "end"): Promise<void>;
  adjustFontScale(delta: number): void;
  toggleBookmark(): void;
  openSearch(): void;
  goNext(instant?: boolean): Promise<boolean>;
  goPrevious(instant?: boolean): Promise<boolean>;
  stepChapter(direction: -1 | 1): Promise<boolean>;
  goHistoryBack(): Promise<void>;
  goHistoryForward(): Promise<void>;
  toggleToc(): void;
  escapeReader(): void;
}

/** Builds the Obsidian key-binding Scope for BookReaderView. */
export function createReaderScope(
  parentScope: Scope,
  getDoc: () => Document,
  host: ScopeHost
): Scope {
  const scope = new Scope(parentScope);
  const bindKey = (
    modifiers: ("Shift" | "Alt" | "Mod")[],
    key: string,
    run: (event: KeyboardEvent) => void,
    allowInEditable = false,
    ignoreButtons = false
  ) => {
    scope.register(modifiers, key, (event: KeyboardEvent) => {
      if (!allowInEditable && isEditableTarget(event.target)) return;
      const lb = host.getLightbox?.();
      if (lb?.isOpen()) {
        if (key === "Escape") {
          event.preventDefault();
          lb.close(true);
        }
        return false;
      }
      if (
        event.target instanceof Element &&
        event.target.closest("[role='slider']")
      ) {
        return;
      }
      if (
        ignoreButtons &&
        event.target instanceof Element &&
        event.target.closest("button, [role='button'], a, .wf-reader-fn")
      ) {
        return;
      }
      const tocRail = host.getTocRail();
      if (tocRail?.isModalOpen() || tocRail?.contains(getDoc().activeElement)) {
        if (tocRail.handleKey(event)) return false;
        if (key === "t") {
          event.preventDefault();
          tocRail.close(true);
          return false;
        }
        return false;
      }
      if (key === "Escape") {
        const lb = host.getLightbox?.();
        if (lb?.isOpen()) {
          event.preventDefault();
          lb.close(true);
          return false;
        }
        const aaPop = host.getAppearancePopover?.();
        if (aaPop?.isOpen()) {
          event.preventDefault();
          aaPop.close(true);
          return false;
        }
        if (host.getAnnotationSession()?.handleEscape()) {
          event.preventDefault();
          return false;
        }
        if (tocRail?.handleKey(event)) return false;
        const searchOverlay = host.getSearchOverlay();
        if (searchOverlay?.isOpen()) {
          event.preventDefault();
          searchOverlay.close(true);
          return false;
        }
        const footnotePopover = host.getFootnotePopover();
        if (footnotePopover?.isOpen()) {
          event.preventDefault();
          footnotePopover.close(true);
          return false;
        }
      }
      event.preventDefault();
      run(event);
      return false;
    });
  };

  bindKey(["Mod"], "f", () => host.openSearch(), true);

  bindKey([], "ArrowRight", (evt) => void host.goNext(evt.repeat));
  bindKey([], "PageDown", (evt) => void host.goNext(evt.repeat));
  bindKey([], " ", (evt) => void host.goNext(evt.repeat), false, true);
  bindKey([], "d", (evt) => void host.goNext(evt.repeat));

  bindKey([], "ArrowLeft", (evt) => void host.goPrevious(evt.repeat));
  bindKey([], "PageUp", (evt) => void host.goPrevious(evt.repeat));
  bindKey(["Shift"], " ", (evt) => void host.goPrevious(evt.repeat), false, true);
  bindKey([], "a", (evt) => void host.goPrevious(evt.repeat));

  bindKey([], "Backspace", () => void host.goHistoryBack());
  bindKey(["Mod"], "=", () => host.adjustFontScale(0.05));
  bindKey(["Mod"], "-", () => host.adjustFontScale(-0.05));
  bindKey(["Mod"], "b", (evt) => {
    if (!evt.repeat) {
      host.toggleBookmark();
    }
  });

  bindKey(["Alt"], "ArrowLeft", () => void host.goHistoryBack());
  bindKey(["Alt"], "ArrowRight", () => void host.goHistoryForward());
  bindKey(["Shift"], "ArrowRight", () => void host.stepChapter(1));
  bindKey(["Shift"], "ArrowLeft", () => void host.stepChapter(-1));

  for (const overlayKey of ["ArrowUp", "ArrowDown", "Enter"] as const) {
    scope.register([], overlayKey, (event: KeyboardEvent) => {
      if (host.getTocRail()?.handleKey(event)) {
        return false;
      }
      return;
    });
  }

  bindKey([], "t", () => host.toggleToc());
  bindKey([], "Home", (evt) => {
    if (!evt.repeat) {
      void host.goToBookEdge("start");
    }
  });
  bindKey([], "End", (evt) => {
    if (!evt.repeat) {
      void host.goToBookEdge("end");
    }
  });
  bindKey([], "Escape", (event) => {
    if (!event.repeat) { host.escapeReader(); }
  }, true);

  return scope;
}
