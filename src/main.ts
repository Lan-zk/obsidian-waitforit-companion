import type { EditorView } from "@codemirror/view";
import { getLanguage, MarkdownView, Notice, Platform, Plugin, TFile, TFolder } from "obsidian";
import { setLanguageProvider, t } from "./i18n";
import { MeadowEngine } from "./meadow/engine";
import { createLpFootnoteExtension } from "./editor/lp-footnotes";
import { createTypewriterFocusExtension, wfRefreshEditorDecorations } from "./editor/typewriter-focus";
import { MarginaliaReference } from "./editor/marginalia-reference";
import {
  closeInlineFootnoteQuickEdit,
  insertMarginCalloutInEditor,
  promptAndInsertSidenote,
} from "./editor/marginalia-authoring";
import { MarkdownTocController } from "./reader/markdown-toc";
import { ReadingAnnotationController } from "./reader/reading-annotations";
import { ScrollFadeController } from "./reader/scroll-fade";
import { SidenoteManager } from "./reader/sidenotes";
import { BookReaderView, BOOK_READER_VIEW_TYPE } from "./reader/view";
import { adaptiveChapterTargets } from "./reader/chapters";
import { SingleFileBookSource, VirtualBookSource, type BookSource } from "./reader/book-source";
import { exportAnnotationsDigest, saveSelectionAsExcerpt } from "./reader/digest-export";
import { findLightboxTarget, PaperLightbox } from "./reader/lightbox";
import { BookshelfView, BOOKSHELF_VIEW_TYPE } from "./reader/bookshelf-view";
import { exportEditorialHtmlBook } from "./export/html-book";
import {
  DEFAULT_SETTINGS,
  WaitforitSettingTab,
  type WaitforitCompanionSettings,
} from "./settings";
import {
  addBookBookmarkEntry,
  deleteBookPaths,
  garbageCollectBooks,
  listRecentBookRecords,
  MAX_BOOK_RECORDS,
  migrateStorageData,
  normalizeSettings,
  parseBookId,
  removeBookBookmarkEntry,
  removeBookRecord,
  renameBookPaths,
  toBookId,
  upsertBookRecordPosition,
  upsertBookShelfMeta,
  type BookId,
  type BookIdKind,
  type BookmarkEntry,
  type BookRecord,
  type BookShelfMeta,
  type BookStats,
  type PersistedPluginDataV2,
  type SavedReadingPosition,
  type ShelfCategory,
} from "./storage";
import { applyTypographyToBody, clearTypographyFromBody } from "./typography";

export type { BookmarkEntry, BookId, BookIdKind, BookRecord, BookStats, SavedReadingPosition };

const POSITION_SAVE_DEBOUNCE_MS = 1000;

export default class WaitforitCompanionPlugin extends Plugin {
  settings: WaitforitCompanionSettings = { ...DEFAULT_SETTINGS };
  private meadow: MeadowEngine | null = null;
  private sidenotes: SidenoteManager | null = null;
  private scrollFade: ScrollFadeController | null = null;
  private markdownToc: MarkdownTocController | null = null;
  private readingAnnotations: ReadingAnnotationController | null = null;
  private readingLightbox: PaperLightbox | null = null;
  private marginaliaReference: MarginaliaReference | null = null;
  private readonly injectedHeaderActions = new WeakMap<MarkdownView, HTMLElement>();
  private readonly injectedAnnotationActions = new WeakMap<MarkdownView, HTMLElement>();
  private readonly actionElements = new Set<HTMLElement>();
  private layoutRate = 0;
  private persistedLayoutRate = 0;
  private bookRecords: Record<string, BookRecord> = {};
  private shelves: ShelfCategory[] = [];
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
        this.syncLpFootnotes();
      },
    });

    this.sidenotes = new SidenoteManager(this.app);
    this.readingLightbox = new PaperLightbox();
    const bindLightboxDoc = (doc: Document) => {
      this.registerDomEvent(doc, "click", (evt: MouseEvent) => {
        if (evt.defaultPrevented) return;
        const target = evt.target instanceof Element ? evt.target : null;
        if (!target || !target.closest(".markdown-reading-view")) return;
        const win = doc.defaultView ?? window;
        const sel = win.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
        const media = findLightboxTarget(target);
        if (!media) return;
        evt.stopPropagation();
        this.readingLightbox?.openTarget(media);
      });
    };
    bindLightboxDoc(document);
    this.registerEvent(
      this.app.workspace.on("window-open", (_leafWindow, win) => {
        if (win?.document) bindLightboxDoc(win.document);
      })
    );
    this.registerMarkdownPostProcessor((el, ctx) => {
      if (!this.sidenotes) return;
      void this.sidenotes.process(el, ctx);
    });
    this.registerEditorExtension(createLpFootnoteExtension(this));
    this.registerEditorExtension(createTypewriterFocusExtension());
    this.syncWritingModes();
    this.syncSidenotes();

    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (file instanceof TFile || file instanceof TFolder) {
          this.renameReadingPosition(oldPath, file.path, file instanceof TFolder);
        }
      })
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (file instanceof TFile || file instanceof TFolder) {
          this.deleteReadingPosition(file.path, file instanceof TFolder);
        }
      })
    );
    this.app.workspace.onLayoutReady(() => {
      this.runBookRecordsGc();
    });
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file instanceof TFile) {
          this.sidenotes?.invalidateFile(file.path);
        }
      })
    );

    this.marginaliaReference = new MarginaliaReference(this.app);
    this.registerView(BOOK_READER_VIEW_TYPE, (leaf) => new BookReaderView(leaf, this));
    this.registerView(BOOKSHELF_VIEW_TYPE, (leaf) => new BookshelfView(leaf, this));

    this.addRibbonIcon("library", t("cmd.openReadingShelf"), () => {
      void this.openReadingShelf();
    });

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
        if (this.settings.tocPosition === "hidden") return false;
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
        if (this.settings.tocPosition === "hidden") return false;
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

    this.addCommand({
      id: "toggle-annotations-drawer",
      name: t("cmd.toggleAnnotationsDrawer"),
      checkCallback: (checking: boolean) => {
        if (!this.settings.enableReadingAnnotations) return false;
        const readerView = this.app.workspace.getActiveViewOfType(BookReaderView);
        if (readerView) {
          if (!checking) readerView.toggleAnnotationDrawer();
          return true;
        }
        const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (markdownView?.file && markdownView.getMode() === "preview") {
          if (!checking) this.readingAnnotations?.toggleActiveDrawer();
          return true;
        }
        return false;
      },
    });

    this.addCommand({
      id: "export-annotations-digest",
      name: t("cmd.exportDigest"),
      checkCallback: (checking: boolean) => {
        const readerView = this.app.workspace.getActiveViewOfType(BookReaderView);
        if (readerView) {
          if (!checking) readerView.exportDigest();
          return true;
        }
        const targetFile = this.app.workspace.getActiveViewOfType(MarkdownView)?.file ?? null;
        if (!targetFile) return false;
        if (!checking) {
          void exportAnnotationsDigest(this.app, targetFile, this.settings.digestFolder);
        }
        return true;
      },
    });

    this.addCommand({
      id: "save-selection-excerpt",
      name: t("cmd.saveExcerpt"),
      checkCallback: (checking: boolean) => {
        const readerView = this.app.workspace.getActiveViewOfType(BookReaderView);
        if (readerView) {
          const file = readerView.getActiveFile();
          if (!file) return false;
          if (!checking) {
            const text = readerView.getSelectedText().trim();
            if (!text) {
              new Notice(t("anno.excerptEmptyNotice"));
            } else {
              void saveSelectionAsExcerpt(
                this.app,
                file,
                this.settings.digestFolder,
                text,
                readerView.getCurrentSectionTitle()
              );
            }
          }
          return true;
        }
        const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
        const file = markdownView?.file;
        if (!file) return false;
        if (!checking) {
          const editorSel = markdownView.getMode() === "source" ? markdownView.editor?.getSelection() ?? "" : "";
          const domSel = markdownView.containerEl.win.getSelection()?.toString() ?? "";
          const text = (editorSel || domSel).trim();
          if (!text) {
            new Notice(t("anno.excerptEmptyNotice"));
            return true;
          }
          void saveSelectionAsExcerpt(this.app, file, this.settings.digestFolder, text, null);
        }
        return true;
      },
    });

    this.addCommand({
      id: "open-reading-shelf",
      name: t("cmd.openReadingShelf"),
      callback: () => {
        this.openReadingShelf();
      },
    });

    this.addCommand({
      id: "continue-last-reading",
      name: t("cmd.continueLastReading"),
      callback: () => {
        void this.continueLastReading();
      },
    });

    this.addCommand({
      id: "toggle-book-bookmark",
      name: t("cmd.toggleBookBookmark"),
      checkCallback: (checking: boolean) => {
        const readerView = this.app.workspace.getActiveViewOfType(BookReaderView);
        if (!readerView) return false;
        if (!checking) {
          readerView.toggleBookmark();
        }
        return true;
      },
    });

    this.addCommand({
      id: "toggle-typewriter-mode",
      name: t("cmd.toggleTypewriter"),
      callback: async () => {
        this.settings.typewriterMode = !this.settings.typewriterMode;
        await this.saveSettings();
        this.syncWritingModes();
      },
    });

    this.addCommand({
      id: "toggle-paragraph-focus",
      name: t("cmd.toggleParagraphFocus"),
      callback: async () => {
        this.settings.paragraphFocus = !this.settings.paragraphFocus;
        await this.saveSettings();
        this.syncWritingModes();
      },
    });

    this.addCommand({
      id: "insert-sidenote-footnote",
      name: t("cmd.insertSidenote"),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view || view.getMode() !== "source") return false;
        const cm = (view.editor as unknown as { cm?: EditorView })?.cm;
        if (!cm) return false;
        if (!checking) {
          promptAndInsertSidenote(this.app, cm);
        }
        return true;
      },
    });

    this.addCommand({
      id: "export-editorial-html-book",
      name: t("cmd.exportHtmlBook"),
      checkCallback: (checking: boolean) => {
        const reader = this.app.workspace.getActiveViewOfType(BookReaderView);
        if (reader) {
          if (!checking) void reader.exportEditorialHtml();
          return true;
        }
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view?.file) return false;
        if (!checking) void this.exportHtmlForFile(view.file);
        return true;
      },
    });

    this.addCommand({
      id: "pin-marginalia-reference",
      name: t("cmd.pinMarginaliaReference"),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view?.file || view.getMode() !== "source") return false;
        if (!checking) void this.marginaliaReference?.pinFromView(view);
        return true;
      },
    });

    this.addCommand({
      id: "insert-margin-callout",
      name: t("cmd.insertMarginCallout"),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view || view.getMode() !== "source") return false;
        const cm = (view.editor as unknown as { cm?: EditorView })?.cm;
        if (!cm) return false;
        if (!checking) {
          insertMarginCalloutInEditor(cm);
        }
        return true;
      },
    });

    this.addCommand({
      id: "open-as-virtual-book",
      name: t("cmd.openAsVirtualBook"),
      checkCallback: (checking: boolean) => {
        const file = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
        if (!file) return false;
        if (!checking) {
          void this.openBookById(`moc:${file.path}`);
        }
        return true;
      },
    });

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, abstractFile) => {
        if (abstractFile instanceof TFolder) {
          if (!abstractFile.path) return;
          menu.addItem((item) => {
            item
              .setTitle(t("action.readFolderAsBook"))
              .setIcon("library")
              .onClick(() => {
                void this.openBookById(`folder:${abstractFile.path}`);
              });
          });
          menu.addItem((item) => {
            item
              .setTitle(t("action.addToShelf"))
              .setIcon("book-plus")
              .onClick(() => {
                void this.addBookToShelf(`folder:${abstractFile.path}`, abstractFile.name);
              });
          });
          return;
        }
        if (!(abstractFile instanceof TFile)) return;
        const ext = abstractFile.extension.toLowerCase();
        if (ext === "md") {
          menu.addItem((item) => {
            item
              .setTitle(t("action.readAsBook"))
              .setIcon("book-open")
              .onClick(() => {
                void this.openBookReader(abstractFile);
              });
          });
          menu.addItem((item) => {
            item
              .setTitle(t("action.readAsVirtualBook"))
              .setIcon("book-copy")
              .onClick(() => {
                void this.openBookById(`moc:${abstractFile.path}`);
              });
          });
          menu.addItem((item) => {
            item
              .setTitle(t("action.addToShelf"))
              .setIcon("book-plus")
              .onClick(() => {
                void this.addBookToShelf(`file:${abstractFile.path}`, abstractFile.basename);
              });
          });
          return;
        }
        if (ext === "pdf" || ext === "epub" || ext === "txt") {
          menu.addItem((item) => {
            item
              .setTitle(t("action.addToShelf"))
              .setIcon("book-plus")
              .onClick(() => {
                void this.addBookToShelf(`file:${abstractFile.path}`, abstractFile.basename);
              });
          });
        }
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
      this.syncActiveReaderBodyClass();
    });

    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.scrollFade?.scheduleRefreshAll();
        this.syncMarkdownHeaderActions();
        this.syncActiveReaderBodyClass();
      })
    );
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.scrollFade?.scheduleRefreshAll();
        this.syncMarkdownHeaderActions();
        this.syncActiveReaderBodyClass();
        this.marginaliaReference?.clear();
        closeInlineFootnoteQuickEdit();
      })
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => {
        this.syncMarkdownHeaderActions();
        this.syncActiveReaderBodyClass();
        this.marginaliaReference?.clear();
        closeInlineFootnoteQuickEdit();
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
    this.readingLightbox?.destroy();
    this.readingLightbox = null;
    this.marginaliaReference?.clear();
    this.marginaliaReference = null;
    closeInlineFootnoteQuickEdit();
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
      "wf-sidenotes-hide-floated",
      "wf-typewriter-mode",
      "wf-para-focus",
      "wf-reader-active"
    );
  }

  private syncActiveReaderBodyClass(): void {
    const isReader = this.app.workspace.getActiveViewOfType(BookReaderView) !== null;
    this.forEachWorkspaceBody((body) => {
      body.classList.toggle("wf-reader-active", isReader);
    });
  }

  syncTypography(): void {
    applyTypographyToBody(document.body, this.settings);
  }

  syncMarkdownToc(): void {
    this.markdownToc?.syncEnabled();
    this.syncBookReader();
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
  private forEachWorkspaceBody(fn: (body: HTMLElement) => void): void {
    const seen = new Set<HTMLElement>();
    if (document.body) {
      seen.add(document.body);
      fn(document.body);
    }
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const body = leaf.view.containerEl.ownerDocument.body;
      if (body && !seen.has(body)) {
        seen.add(body);
        fn(body);
      }
    }
  }

  syncSidenotes(): void {
    const active = this.settings.enableSidenotes;
    this.forEachWorkspaceBody((body) => {
      body.classList.toggle("wf-sidenotes-active", active);
      body.classList.toggle(
        "wf-sidenotes-hide-floated",
        active && this.settings.hideBottomFootnotesWhenFloated
      );
    });
  }

  /** Syncs typewriter / paragraph focus body classes and refreshes open editors. */
  syncWritingModes(): void {
    this.forEachWorkspaceBody((body) => {
      body.classList.toggle("wf-typewriter-mode", this.settings.typewriterMode);
      body.classList.toggle("wf-para-focus", this.settings.paragraphFocus);
    });
    this.syncLpFootnotes();
  }

  /** Triggers CM6 view updates across open editors after toggling `enableSidenotes` or writing modes. */
  syncLpFootnotes(): void {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.editor) {
        const cm = (
          view.editor as unknown as { cm?: { dispatch: (tr: { effects: unknown }) => void } }
        ).cm;
        if (cm && typeof cm.dispatch === "function") {
          cm.dispatch({ effects: wfRefreshEditorDecorations.of() });
        }
      }
    }
  }

  private schedulePersistedSave(flushNow = false): void {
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

  getBookRecord(target: string): BookRecord | null {
    return this.bookRecords[toBookId(target)] ?? null;
  }

  getRecentBooks(): BookRecord[] {
    return listRecentBookRecords(this.bookRecords);
  }

  getReadingPosition(target: string): SavedReadingPosition | null {
    return this.getBookRecord(target)?.position ?? null;
  }

  saveReadingPosition(
    target: string,
    pos: SavedReadingPosition,
    flushNow = false,
    meta?: { title?: string; stats?: BookStats; kind?: BookIdKind }
  ): void {
    this.bookRecords = upsertBookRecordPosition(this.bookRecords, target, pos, {
      ...meta,
      maxEntries: MAX_BOOK_RECORDS,
    });
    this.schedulePersistedSave(flushNow);
  }

  saveBookBookmarks(
    target: string,
    bookmark: BookmarkEntry,
    meta?: { title?: string; kind?: BookIdKind },
    flushNow = false
  ): void {
    this.bookRecords = addBookBookmarkEntry(this.bookRecords, target, bookmark, {
      ...meta,
      maxEntries: MAX_BOOK_RECORDS,
    });
    this.schedulePersistedSave(flushNow);
  }

  deleteBookBookmark(target: string, bookmarkId: string, flushNow = false): void {
    const res = removeBookBookmarkEntry(this.bookRecords, target, bookmarkId);
    if (!res.removed) return;
    this.bookRecords = res.books;
    this.schedulePersistedSave(flushNow);
  }

  renameReadingPosition(oldPath: string, newPath: string, isFolder = false): void {
    const res = renameBookPaths(this.bookRecords, oldPath, newPath, isFolder);
    if (!res.changed) return;
    this.bookRecords = res.books;
    this.schedulePersistedSave(false);
    this.refreshBookshelfViews();
  }

  deleteReadingPosition(filePath: string, isFolder = false): void {
    const res = deleteBookPaths(this.bookRecords, filePath, isFolder);
    if (!res.changed) return;
    this.bookRecords = res.books;
    this.schedulePersistedSave(false);
    this.refreshBookshelfViews();
  }

  private runBookRecordsGc(): void {
    if (this.app.vault.getFiles().length === 0) return;
    const res = garbageCollectBooks(this.bookRecords, (targetPath, kind) => {
      const file = this.app.vault.getAbstractFileByPath(targetPath);
      if (kind === "folder") return file instanceof TFolder;
      if (kind === "moc") return file instanceof TFile && file.extension === "md";
      return file instanceof TFile;
    });
    if (res.removed > 0) {
      this.bookRecords = res.books;
      this.schedulePersistedSave(false);
      this.refreshBookshelfViews();
    }
  }

  getShelves(): readonly ShelfCategory[] {
    return this.shelves;
  }

  async addShelfCategory(name: string): Promise<ShelfCategory> {
    const clean = name.trim();
    const cat: ShelfCategory = { id: `shelf-${Date.now()}`, name: clean };
    this.shelves = [...this.shelves, cat];
    await this.saveSettings();
    this.refreshBookshelfViews();
    return cat;
  }

  async renameShelfCategory(id: string, name: string): Promise<boolean> {
    const clean = name.trim();
    if (!clean) return false;
    let changed = false;
    this.shelves = this.shelves.map((cat) => {
      if (cat.id !== id) return cat;
      if (cat.name !== clean) changed = true;
      return { ...cat, name: clean };
    });
    if (!changed) return false;
    await this.saveSettings();
    this.refreshBookshelfViews();
    return true;
  }

  async deleteShelfCategory(id: string): Promise<boolean> {
    const nextShelves = this.shelves.filter((cat) => cat.id !== id);
    if (nextShelves.length === this.shelves.length) return false;
    this.shelves = nextShelves;
    for (const [bookId, rec] of Object.entries(this.bookRecords)) {
      if (rec.shelf?.shelfId === id) {
        const nextShelf = { ...rec.shelf };
        delete nextShelf.shelfId;
        this.bookRecords[bookId] = { ...rec, shelf: nextShelf };
      }
    }
    await this.saveSettings();
    this.refreshBookshelfViews();
    return true;
  }

  async addBookToShelf(bookId: string, title: string, shelfId = ""): Promise<void> {
    this.bookRecords = upsertBookShelfMeta(
      this.bookRecords,
      bookId,
      {
        ...(shelfId ? { shelfId } : {}),
        addedAt: Date.now(),
      },
      { title, maxEntries: MAX_BOOK_RECORDS }
    );
    await this.saveSettings();
    new Notice(t("shelf.addedNotice", { title }));
    this.refreshBookshelfViews();
  }

  async updateBookShelfMeta(bookId: string, patch: Partial<BookShelfMeta>): Promise<void> {
    this.bookRecords = upsertBookShelfMeta(this.bookRecords, bookId, patch, {
      maxEntries: MAX_BOOK_RECORDS,
    });
    await this.saveSettings();
  }

  async removeBookFromShelf(bookId: string): Promise<void> {
    const res = removeBookRecord(this.bookRecords, bookId);
    if (!res.removed) return;
    this.bookRecords = res.books;
    await this.saveSettings();
    this.refreshBookshelfViews();
  }

  refreshBookshelfViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(BOOKSHELF_VIEW_TYPE)) {
      if (leaf.view instanceof BookshelfView) leaf.view.refresh();
    }
  }

  /** Opens or reveals the standalone Bookshelf tab. */
  async openReadingShelf(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(BOOKSHELF_VIEW_TYPE)[0];
    if (existing) {
      this.app.workspace.revealLeaf(existing);
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: BOOKSHELF_VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  /** Re-opens the most recently read existing book from storage. */
  async continueLastReading(): Promise<void> {
    for (const rec of this.getRecentBooks()) {
      if (await this.openBookById(rec.bookId, { silent: true })) return;
    }
    new Notice(t("shelf.noRecentNotice"));
    void this.openReadingShelf();
  }

  /** Resolves a persisted book id (`file:` / `moc:` / `folder:`) into a fresh BookSource. */
  createBookSource(bookId: string): BookSource | null {
    const parsed = parseBookId(bookId);
    if (!parsed) return null;
    const target = this.app.vault.getAbstractFileByPath(parsed.path);
    if (parsed.kind === "folder") {
      return target instanceof TFolder ? new VirtualBookSource(this.app, "folder", target) : null;
    }
    if (!(target instanceof TFile) || target.extension !== "md") return null;
    return parsed.kind === "moc"
      ? new VirtualBookSource(this.app, "moc", target)
      : new SingleFileBookSource(this.app, target);
  }

  /** Opens any persisted book id in the reader or native file viewer; returns false when missing. */
  async openBookById(bookId: string, opts?: { silent?: boolean; chapterIndex?: number }): Promise<boolean> {
    const parsed = parseBookId(bookId);
    if (!parsed) return false;
    const target = this.app.vault.getAbstractFileByPath(parsed.path);
    if (parsed.kind === "file" && target instanceof TFile && target.extension !== "md") {
      this.bookRecords = upsertBookShelfMeta(
        this.bookRecords,
        bookId,
        { addedAt: this.bookRecords[bookId]?.shelf?.addedAt ?? Date.now() },
        { maxEntries: MAX_BOOK_RECORDS }
      );
      if (this.bookRecords[bookId]) {
        this.bookRecords[bookId] = { ...this.bookRecords[bookId], lastReadAt: Date.now() };
      }
      this.schedulePersistedSave(false);
      const currentLeaf = this.app.workspace.getLeaf(false);
      const leaf = currentLeaf.getViewState().pinned ? this.app.workspace.getLeaf("tab") : currentLeaf;
      await leaf.openFile(target);
      this.refreshBookshelfViews();
      return true;
    }

    const source = this.createBookSource(bookId);
    if (!source) return false;
    if (source instanceof VirtualBookSource && (await source.resolveFiles()).length === 0) {
      if (!opts?.silent) new Notice(t("book.emptyVirtualNotice"));
      return false;
    }
    const currentLeaf = this.app.workspace.getLeaf(false);
    const leaf = currentLeaf.getViewState().pinned ? this.app.workspace.getLeaf("tab") : currentLeaf;
    await leaf.setViewState({
      type: BOOK_READER_VIEW_TYPE,
      state: {
        bookId: source.id,
        ...(typeof opts?.chapterIndex === "number" ? { chapterIndex: opts.chapterIndex } : {}),
      },
    });
    return true;
  }

  /** Exports a single Markdown note through the editorial HTML pipeline. */
  private async exportHtmlForFile(file: TFile): Promise<void> {
    const source = new SingleFileBookSource(this.app, file);
    await source.load(adaptiveChapterTargets(this.getLayoutRate(), Platform.isMobile));
    await exportEditorialHtmlBook(this.app, source, this.settings.digestFolder);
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
    const raw = await this.loadData();
    const { data, migrated } = migrateStorageData(raw, DEFAULT_SETTINGS);
    this.settings = normalizeSettings(data.settings as unknown as Record<string, unknown>, DEFAULT_SETTINGS);
    if (typeof data.layoutRate === "number" && data.layoutRate > 0) {
      this.layoutRate = data.layoutRate;
      this.persistedLayoutRate = data.layoutRate;
    }
    this.bookRecords = data.books;
    this.shelves = data.shelves ?? [];
    if (migrated) {
      await this.saveSettings();
    }
  }

  async saveSettings(): Promise<void> {
    const payload: PersistedPluginDataV2 = {
      schemaVersion: 2,
      settings: this.settings,
      ...(this.layoutRate > 0 ? { layoutRate: this.layoutRate } : {}),
      ...(this.shelves.length > 0 ? { shelves: this.shelves } : {}),
      books: this.bookRecords,
    };
    await this.saveData(payload);
  }
}
