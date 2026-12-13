import { applySidebarState } from "./reader/immersive";
import { MarkdownView, TFile } from "obsidian";
import { t } from "./i18n";
import { ZenModeController } from "./editor/zen-mode";
import { ReadingAnnotationController } from "./reader/reading-annotations";
import { BookReaderView } from "./reader/view";
import { hasLiveStyleSettings, presetValues } from "./waitforit-presets";
import { BookStore } from "./book-store";

export abstract class WorkspaceChrome extends BookStore {
  abstract openBookReader(file: TFile): Promise<void>;
  abstract syncWritingModes(): void;
  protected readingAnnotations: ReadingAnnotationController | null = null;
  protected zenMode: ZenModeController | null = null;
  protected readonly injectedHeaderActions = new WeakMap<MarkdownView, HTMLElement>();
  protected readonly injectedAnnotationActions = new WeakMap<MarkdownView, HTMLElement>();
  protected readonly injectedTypewriterActions = new WeakMap<MarkdownView, HTMLElement>();
  protected readonly actionElements = new Set<HTMLElement>();
  protected focusMode = false;
  protected readonly focusBodies = new WeakSet<HTMLElement>();
  protected sidebarLayoutReady = false;
  protected focusChromeShown = false;
  syncMarkdownHeaderActions(): void {
    for (const btn of Array.from(this.actionElements)) {
      if (!btn.isConnected) {
        this.actionElements.delete(btn);
      }
    }

    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView) || !view.file) {
        continue;
      }

      let bookBtn = this.injectedHeaderActions.get(view);
      if (!bookBtn || !bookBtn.isConnected) {
        bookBtn = view.addAction("book-open-text", t("action.readAsBook"), () => {
          if (view.file) {
            void this.openBookReader(view.file);
          }
        });
        bookBtn.classList.add("wf-open-book-action");
        this.injectedHeaderActions.set(view, bookBtn);
        this.actionElements.add(bookBtn);
      }

      let annBtn = this.injectedAnnotationActions.get(view);
      if (!annBtn || !annBtn.isConnected) {
        annBtn = view.addAction("highlighter", t("action.annotationToolbar"), () => {
          this.readingAnnotations?.toggleToolbarForView(view);
        });
        annBtn.classList.add("wf-annotation-action");
        this.injectedAnnotationActions.set(view, annBtn);
        this.actionElements.add(annBtn);
      }

      let twBtn = this.injectedTypewriterActions.get(view);
      if (!twBtn || !twBtn.isConnected) {
        twBtn = view.addAction("keyboard", t("action.toggleTypewriter"), () => {
          const doc = view.containerEl.ownerDocument;
          if (this.zenMode?.toggleSessionTypewriter(doc)) {
            return;
          }
          this.settings.typewriterMode = !this.settings.typewriterMode;
          void this.saveSettings().then(() => {
            this.syncWritingModes();
          });
        });
        twBtn.classList.add("wf-typewriter-action");
        this.injectedTypewriterActions.set(view, twBtn);
        this.actionElements.add(twBtn);
      }

      const actionsContainer = bookBtn.parentElement;
      if (actionsContainer) {
        if (actionsContainer.firstElementChild !== bookBtn) {
          actionsContainer.prepend(bookBtn);
        }
        if (bookBtn.nextElementSibling !== twBtn) {
          bookBtn.after(twBtn);
        }
        if (twBtn.nextElementSibling !== annBtn) {
          twBtn.after(annBtn);
        }
      }

      const showAnn = this.settings.enableReadingAnnotations && view.getMode() === "preview";
      annBtn.hidden = !showAnn;
      const activeAnn = showAnn && (this.readingAnnotations?.isToolbarActive(view) ?? false);
      annBtn.classList.toggle("is-active", activeAnn);
      annBtn.setAttribute("aria-pressed", activeAnn ? "true" : "false");

      const activeTw = this.zenMode?.getSessionForDoc(view.containerEl.ownerDocument)?.sessionTypewriter ??
        this.settings.typewriterMode;
      twBtn.classList.toggle("is-active", activeTw);
      twBtn.setAttribute("aria-pressed", activeTw ? "true" : "false");
      this.zenMode?.syncHeaderActions(view);
    }
  }

  protected forEachWorkspaceBody(fn: (body: HTMLElement) => void): void {
    const seen = new Set<HTMLElement>();
    if (document.body) {
      seen.add(document.body);
      fn(document.body);
    }
    this.app.workspace.iterateAllLeaves((leaf) => {
      const body = leaf.view.containerEl.ownerDocument.body;
      if (body && !seen.has(body)) {
        seen.add(body);
        fn(body);
      }
    });
  }

  isFocusMode(): boolean {
    return this.focusMode;
  }

  setFocusMode(active: boolean): void {
    this.focusMode = active;
    this.focusChromeShown = false;
    this.syncReaderSidebars();
    this.forEachWorkspaceBody((body) => this.syncFocusBody(body));
  }

  toggleFocusChrome(): void {
    this.focusChromeShown = !this.focusChromeShown;
    this.forEachWorkspaceBody((body) => this.syncFocusBody(body));
  }

  syncFocusBody(body: HTMLElement): void {
    const preset = this.settings.waitforitPreset;
    const fallbackFocus = preset && !hasLiveStyleSettings(this.app) && presetValues(preset)["wf-focus-mode"];
    if (this.focusMode || fallbackFocus) {
      if (!body.classList.contains("wf-focus-mode")) {
        body.classList.add("wf-focus-mode");
        this.focusBodies.add(body);
      }
    } else if (this.focusBodies.delete(body)) {
      body.classList.remove("wf-focus-mode");
    }
    body.classList.toggle("wf-focus-chrome-shown", this.focusMode && this.focusChromeShown);
  }

  syncReaderSidebars(): void {
    if (!this.sidebarLayoutReady) {
      return;
    }
    if (this.zenMode?.isActiveInDoc(document)) {
      return;
    }
    const shouldCollapse = this.focusMode || (this.settings.autoCollapseSidebarsInReader &&
      this.app.workspace.getActiveViewOfType(BookReaderView) !== null);
    if (!shouldCollapse) {
      this.restoreReaderSidebars();
      return;
    }
    if (this.sidebarPrev) {
      return;
    }

    const { leftSplit, rightSplit } = this.app.workspace;
    const snapshot = { left: leftSplit.collapsed, right: rightSplit.collapsed };
    this.sidebarPrev = snapshot;
    // Write the recovery snapshot before changing Obsidian's workspace state.
    void this.saveSettings().then(() => {
      if (this.sidebarLayoutReady && this.sidebarPrev === snapshot) {
        applySidebarState(leftSplit, rightSplit, { left: true, right: true });
      }
    }).catch(() => {
      if (this.sidebarPrev === snapshot) {
        this.sidebarPrev = undefined;
      }
    });
  }

  protected restoreReaderSidebars(): void {
    const previous = this.sidebarPrev;
    if (!previous) {
      return;
    }
    const { leftSplit, rightSplit } = this.app.workspace;
    this.sidebarPrev = undefined;
    applySidebarState(leftSplit, rightSplit, previous);
    this.schedulePersistedSave(true);
  }

}
