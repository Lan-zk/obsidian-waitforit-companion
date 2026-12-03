import { getLanguage, MarkdownView, Platform, Plugin, TFile } from "obsidian";
import { setLanguageProvider, t } from "./i18n";
import { MeadowEngine } from "./meadow/engine";
import type { TextAnchor } from "./reader/anchors";
import { createLpFootnoteExtension } from "./reader/lp-footnotes";
import { MarkdownTocController } from "./reader/markdown-toc";
import { ReadingAnnotationController } from "./reader/reading-annotations";
import { ScrollFadeController } from "./reader/scroll-fade";
import { SidenoteManager } from "./reader/sidenotes";
import { BookReaderView, BOOK_READER_VIEW_TYPE } from "./reader/view";
import {
  DEFAULT_SETTINGS,
  WaitforitSettingTab,
  type WaitforitCompanionSettings,
} from "./settings";
import { applyTypographyToBody, clearTypographyFromBody } from "./typography";

export interface SavedReadingPosition {
  chapterIndex: number;
  ratio: number;
  anchor?: TextAnchor;
  updatedAt: number;
}

const MAX_SAVED_POSITIONS = 200;
const POSITION_SAVE_DEBOUNCE_MS = 1000;

export default class WaitforitCompanionPlugin extends Plugin {
  settings: WaitforitCompanionSettings = { ...DEFAULT_SETTINGS };
  private meadow: MeadowEngine | null = null;
  private sidenotes: SidenoteManager | null = null;
  private scrollFade: ScrollFadeController | null = null;
  private markdownToc: MarkdownTocController | null = null;
  private readingAnnotations: ReadingAnnotationController | null = null;
  private readonly injectedHeaderActions = new WeakMap<MarkdownView, HTMLElement>();
  private readonly injectedAnnotationActions = new WeakMap<MarkdownView, HTMLElement>();
  private readonly actionElements = new Set<HTMLElement>();
  private layoutRate = 0;
  private persistedLayoutRate = 0;
  private readingPositions: Record<string, SavedReadingPosition> = {};
  private positionSaveTimer: number | null = null;

  async onload(): Promise<void> {
    setLanguageProvider(() => (typeof getLanguage === "function" ? getLanguage() : null));
    await this.loadSettings();
    this.syncTypography();

    this.addSettingTab(new WaitforitSettingTab(this.app, this));

    this.addCommand({
      id: "toggle-focus-mode",
      name: t("cmd.toggleFocus"),
      callback: () => {
        document.body.classList.toggle("wf-focus-mode");
      },
    });

    this.addCommand({
      id: "toggle-meadow-landscape",
      name: t("cmd.toggleMeadow"),
      callback: async () => {
        this.settings.enableMeadow = !this.settings.enableMeadow;
        await this.saveSettings();
        this.syncMeadow();
      },
    });

    this.addCommand({
      id: "toggle-scroll-fade",
      name: t("cmd.toggleScrollFade"),
      callback: async () => {
        this.settings.enableScrollFade = !this.settings.enableScrollFade;
        await this.saveSettings();
        this.syncScrollFade();
      },
    });

    this.addCommand({
      id: "toggle-automatic-sidenotes",
      name: t("cmd.toggleSidenotes"),
      callback: async () => {
        this.settings.enableSidenotes = !this.settings.enableSidenotes;
        await this.saveSettings();
        this.syncSidenotes();
      },
    });

    this.sidenotes = new SidenoteManager(this.app);
    this.registerMarkdownPostProcessor((el, ctx) => {
      if (!this.sidenotes) return;
      void this.sidenotes.process(el, ctx);
    });
    this.registerEditorExtension(createLpFootnoteExtension(this));
    this.syncSidenotes();

    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (file instanceof TFile) {
          this.renameReadingPosition(oldPath, file.path);
        }
      })
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (file instanceof TFile) {
          this.deleteReadingPosition(file.path);
        }
      })
    );
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file instanceof TFile) {
          this.sidenotes?.invalidateFile(file.path);
        }
      })
    );

    this.registerView(BOOK_READER_VIEW_TYPE, (leaf) => new BookReaderView(leaf, this));

    this.addCommand({
      id: "open-book-reader",
      name: t("cmd.toggleBookReader"),
      checkCallback: (checking: boolean) => {
        const readerView = this.app.workspace.getActiveViewOfType(BookReaderView);
        if (readerView) {
          if (!checking) {
            void readerView.leaveReader();
          }
          return true;
        }
        const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
        const file = markdownView?.file;
        if (!file) return false;
        if (!checking) {
          void this.openBookReader(file);
        }
        return true;
      },
    });

    this.addCommand({
      id: "toggle-book-reader-toc",
      name: t("cmd.toggleBookToc"),
      checkCallback: (checking: boolean) => {
        const readerView = this.app.workspace.getActiveViewOfType(BookReaderView);
        if (!readerView) return false;
        if (!checking) {
          readerView.toggleToc();
        }
        return true;
      },
    });

    this.addCommand({
      id: "search-book-reader",
      name: t("cmd.searchBookReader"),
      checkCallback: (checking: boolean) => {
        const readerView = this.app.workspace.getActiveViewOfType(BookReaderView);
        if (!readerView) return false;
        if (!checking) {
          readerView.openSearch();
        }
        return true;
      },
    });

    this.addCommand({
      id: "toggle-book-page-mode",
      name: t("cmd.toggleBookPageMode"),
      checkCallback: (checking: boolean) => {
        const readerView = this.app.workspace.getActiveViewOfType(BookReaderView);
        if (!readerView) return false;
        if (!checking) {
          readerView.togglePageMode();
        }
        return true;
      },
    });

    this.addCommand({
      id: "toggle-markdown-toc",
      name: t("cmd.toggleMarkdownToc"),
      checkCallback: (checking: boolean) => {
        const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!markdownView?.file) return false;
        if (!checking) {
          this.markdownToc?.toggleActiveCard();
        }
        return true;
      },
    });

    this.addCommand({
      id: "toggle-reading-annotation-toolbar",
      name: t("cmd.toggleAnnotationToolbar"),
      checkCallback: (checking: boolean) => {
        if (!this.settings.enableReadingAnnotations) return false;
        const readerView = this.app.workspace.getActiveViewOfType(BookReaderView);
        if (readerView) {
          if (!checking) readerView.toggleAnnotationToolbar();
          return true;
        }
        const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (markdownView?.file && markdownView.getMode() === "preview") {
          if (!checking) this.readingAnnotations?.toggleActiveToolbar();
          return true;
        }
        return false;
      },
    });

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, abstractFile) => {
        if (!(abstractFile instanceof TFile) || abstractFile.extension !== "md") return;
        menu.addItem((item) => {
          item
            .setTitle(t("action.readAsBook"))
            .setIcon("book-open")
            .onClick(() => {
              void this.openBookReader(abstractFile);
            });
        });
      })
    );

    this.app.workspace.onLayoutReady(() => {
      this.syncMeadow();
      this.scrollFade = new ScrollFadeController(this);
      this.scrollFade.mount();
      this.markdownToc = new MarkdownTocController(this);
      this.markdownToc.mount();
      this.readingAnnotations = new ReadingAnnotationController(this);
      this.readingAnnotations.mount();
      this.syncMarkdownHeaderActions();
    });

    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.scrollFade?.scheduleRefreshAll();
        this.syncMarkdownHeaderActions();
      })
    );
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.scrollFade?.scheduleRefreshAll();
        this.syncMarkdownHeaderActions();
      })
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => {
        this.syncMarkdownHeaderActions();
      })
    );
    this.registerEvent(
      this.app.workspace.on("css-change", () => {
        this.meadow?.refreshTheme(false);
        this.scrollFade?.scheduleRefreshAll();
        this.syncTypography();
      })
    );
  }

  onunload(): void {
    if (this.positionSaveTimer !== null) {
      window.clearTimeout(this.positionSaveTimer);
      this.positionSaveTimer = null;
      void this.saveSettings();
    }
    this.meadow?.destroy();
    this.meadow = null;
    this.scrollFade?.destroy();
    this.scrollFade = null;
    this.markdownToc?.destroy();
    this.markdownToc = null;
    this.readingAnnotations?.destroy();
    this.readingAnnotations = null;
    for (const btn of this.actionElements) {
      btn.remove();
    }
    this.actionElements.clear();
    this.sidenotes?.clear();
    this.sidenotes = null;
    clearTypographyFromBody(document.body);
    setLanguageProvider(null);
    document.body.classList.remove(
      "wf-focus-mode",
      "wf-scroll-fade",
      "wf-sidenotes-active",
      "wf-sidenotes-hide-floated"
    );
  }

  syncTypography(): void {
    applyTypographyToBody(document.body, this.settings);
  }

  syncMarkdownToc(): void {
    this.markdownToc?.syncEnabled();
  }

  syncReadingAnnotations(): void {
    this.readingAnnotations?.syncEnabled();
    this.syncBookReader();
    this.syncMarkdownHeaderActions();
  }

  invalidateSidenotes(filePath: string): void {
    this.sidenotes?.invalidateFile(filePath);
  }

  syncAnnotationToolbars(): void {
    this.readingAnnotations?.syncFromSettings();
    for (const leaf of this.app.workspace.getLeavesOfType(BOOK_READER_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof BookReaderView) view.syncAnnotationSettings();
    }
    this.syncMarkdownHeaderActions();
  }

  syncMarkdownHeaderActions(): void {
    for (const btn of Array.from(this.actionElements)) {
      if (!btn.isConnected) {
        this.actionElements.delete(btn);
      }
    }

    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView) || !view.file) continue;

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

      const actionsContainer = bookBtn.parentElement;
      if (actionsContainer) {
        if (actionsContainer.firstElementChild !== bookBtn) {
          actionsContainer.prepend(bookBtn);
        }
        if (bookBtn.nextElementSibling !== annBtn) {
          bookBtn.after(annBtn);
        }
      }

      const showAnn = this.settings.enableReadingAnnotations && view.getMode() === "preview";
      annBtn.hidden = !showAnn;
      const activeAnn = showAnn && (this.readingAnnotations?.isToolbarActive(view) ?? false);
      annBtn.classList.toggle("is-active", activeAnn);
      annBtn.setAttribute("aria-pressed", activeAnn ? "true" : "false");
    }
  }

  syncScrollFade(): void {
    this.scrollFade?.syncEnabled();
  }

  /** Syncs automatic sidenotes and bottom-footnote visibility classes on `body`. */
  syncSidenotes(): void {
    const active = this.settings.enableSidenotes;
    document.body.classList.toggle("wf-sidenotes-active", active);
    document.body.classList.toggle(
      "wf-sidenotes-hide-floated",
      active && this.settings.hideBottomFootnotesWhenFloated
    );
  }

  /** Triggers CM6 view updates across open editors after toggling `enableSidenotes`. */
  syncLpFootnotes(): void {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.editor) {
        const cm = (view.editor as unknown as { cm?: { dispatch: (tr: Record<string, never>) => void } }).cm;
        if (cm && typeof cm.dispatch === "function") {
          cm.dispatch({});
        }
      }
    }
  }

  getReadingPosition(filePath: string): SavedReadingPosition | null {
    return this.readingPositions[filePath] ?? null;
  }

  saveReadingPosition(filePath: string, pos: SavedReadingPosition, flushNow = false): void {
    this.readingPositions[filePath] = pos;
    const keys = Object.keys(this.readingPositions);
    if (keys.length > MAX_SAVED_POSITIONS) {
      keys
        .sort((a, b) => (this.readingPositions[a]?.updatedAt ?? 0) - (this.readingPositions[b]?.updatedAt ?? 0))
        .slice(0, keys.length - MAX_SAVED_POSITIONS)
        .forEach((stale) => {
          delete this.readingPositions[stale];
        });
    }

    if (flushNow) {
      if (this.positionSaveTimer !== null) {
        window.clearTimeout(this.positionSaveTimer);
        this.positionSaveTimer = null;
      }
      void this.saveSettings();
      return;
    }

    if (this.positionSaveTimer !== null) return;
    this.positionSaveTimer = window.setTimeout(() => {
      this.positionSaveTimer = null;
      void this.saveSettings();
    }, POSITION_SAVE_DEBOUNCE_MS);
  }

  renameReadingPosition(oldPath: string, newPath: string): void {
    const existing = this.readingPositions[oldPath];
    if (!existing) return;
    delete this.readingPositions[oldPath];
    this.readingPositions[newPath] = existing;
    void this.saveSettings();
  }

  deleteReadingPosition(filePath: string): void {
    if (!this.readingPositions[filePath]) return;
    delete this.readingPositions[filePath];
    void this.saveSettings();
  }

  /** Opens the note in the book reader, respecting pinned tabs. */
  async openBookReader(file: TFile): Promise<void> {
    const currentLeaf = this.app.workspace.getLeaf(false);
    const leaf = currentLeaf.getViewState().pinned ? this.app.workspace.getLeaf("tab") : currentLeaf;
    await leaf.setViewState({ type: BOOK_READER_VIEW_TYPE, state: { file: file.path } });
  }

  /** Re-applies reader settings to any open book reader panes. */
  syncBookReader(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(BOOK_READER_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof BookReaderView) view.refresh();
    }
  }

  /** Returns observed column layout throughput (ms per character, 0 if unmeasured). */
  getLayoutRate(): number {
    return this.layoutRate;
  }

  /** Records `scrollWidth` layout throughput to tighten block targets on slower devices. */
  noteLayoutRate(ms: number, chars: number): void {
    if (!(chars > 5000) || !(ms > 0.5)) return;
    const sample = ms / chars;
    const next = this.layoutRate > 0 ? this.layoutRate * 0.7 + sample * 0.3 : sample;
    this.layoutRate = Math.round(next * 1e9) / 1e9;
    if (
      !this.persistedLayoutRate ||
      Math.abs(this.layoutRate - this.persistedLayoutRate) / this.persistedLayoutRate > 0.2
    ) {
      this.persistedLayoutRate = this.layoutRate;
      void this.saveSettings();
    }
  }

  syncMeadow(rebuildGeometry = false): void {
    if (!this.settings.enableMeadow) {
      this.meadow?.destroy();
      this.meadow = null;
      return;
    }

    const opts = {
      fpsCap: this.settings.fpsCap,
      grassDensity: this.settings.grassDensity,
      windStrength: this.settings.windStrength,
      mobile: Platform.isMobile,
    };

    if (this.meadow) {
      this.meadow.updateOptions(opts, rebuildGeometry);
      return;
    }

    const workspaceEl = document.querySelector<HTMLElement>(".workspace");
    if (!workspaceEl) return;

    const engine = new MeadowEngine(workspaceEl, opts);
    if (engine.mount()) {
      this.meadow = engine;
    }
  }

  async loadSettings(): Promise<void> {
    const raw = (await this.loadData()) as
      | (Partial<WaitforitCompanionSettings> & {
          _layoutRate?: number;
          _readingPositions?: Record<string, SavedReadingPosition>;
        })
      | null;
    if (typeof raw?._layoutRate === "number" && Number.isFinite(raw._layoutRate) && raw._layoutRate > 0) {
      this.layoutRate = raw._layoutRate;
      this.persistedLayoutRate = raw._layoutRate;
    }
    if (raw?._readingPositions && typeof raw._readingPositions === "object") {
      this.readingPositions = { ...raw._readingPositions };
    }
    const { _layoutRate: _r, _readingPositions: _p, ...rest } = raw ?? {};
    this.settings = { ...DEFAULT_SETTINGS, ...rest };
    const rawPageStyle = (rest as { bookPageStyle?: string }).bookPageStyle;
    if (rawPageStyle !== "curl" && rawPageStyle !== "cover") {
      this.settings.bookPageStyle =
        rawPageStyle === "slide" || rawPageStyle === "dissolve" ? "cover" : "curl";
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData({
      ...this.settings,
      ...(this.layoutRate > 0 ? { _layoutRate: this.layoutRate } : {}),
      ...(Object.keys(this.readingPositions).length > 0
        ? { _readingPositions: this.readingPositions }
        : {}),
    });
  }
}
