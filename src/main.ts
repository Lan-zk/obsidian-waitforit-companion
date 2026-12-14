import { LinkMarginaliaController } from "./reader/link-marginalia";
import { NoteResumeController } from "./reader/note-resume";
import { applySidebarState } from "./reader/immersive";
import { MENTION_HOVER_SOURCE } from "./reader/backlinks";
import { CanvasBookSource } from "./reader/canvas-source";
import { getLanguage, MarkdownView, Modal, Notice, Platform, TFile, TFolder } from "obsidian";
import { importIntoVault, isBookExtension, type DuplicateImportChoice } from "./import/vault-import";
import { InvalidTextEncodingError } from "./import/text";
import { setLanguageProvider, t } from "./i18n";
import { MeadowEngine } from "./meadow/engine";
import { createLpFootnoteExtension } from "./editor/lp-footnotes";
import { createTypewriterFocusExtension, wfRefreshEditorDecorations } from "./editor/typewriter-focus";
import { ZenModeController } from "./editor/zen-mode";
import { MarginaliaReference } from "./editor/marginalia-reference";
import { closeInlineFootnoteQuickEdit } from "./editor/marginalia-authoring";
import { MarkdownTocController } from "./reader/markdown-toc";
import { ReadingAnnotationController } from "./reader/reading-annotations";
import { ScrollFadeController } from "./reader/scroll-fade";
import { SidenoteManager } from "./reader/sidenotes";
import { BookReaderView, BOOK_READER_VIEW_TYPE } from "./reader/view";
import { adaptiveChapterTargets } from "./reader/chapters";
import { SingleFileBookSource, VirtualBookSource, type BookSource } from "./reader/book-source";
import { findLightboxTarget, PaperLightbox } from "./reader/lightbox";
import { BookshelfView, BOOKSHELF_VIEW_TYPE } from "./reader/bookshelf-view";
import { exportEditorialHtmlBook } from "./export/html-book";
import { WaitforitSettingTab } from "./settings";
import { parseBookId, type BookId, type BookIdKind, type BookmarkEntry, type BookRecord, type BookStats, type SavedReadingPosition } from "./storage";
import { PropertiesCollapser } from "./reader/properties-collapser";
import { companionPresetSettings, hasLiveStyleSettings, PresetFallback, writeStyleSettingsPreset, type WaitforitPreset } from "./waitforit-presets";
import { PUBLISH_CSS_PATH, readCombinedPublishCss, writeCombinedPublishCss } from "./export/publish-css";
import { applyTypographyToBody, clearTypographyFromBody } from "./typography";
import { WorkspaceChrome } from "./workspace-chrome";
import { registerSettingsCommands, registerReaderCommands } from "./plugin-commands";

export type { BookmarkEntry, BookId, BookIdKind, BookRecord, BookStats, SavedReadingPosition };

export default class WaitforitCompanionPlugin extends WorkspaceChrome {
  private readonly propertiesCollapser = new PropertiesCollapser();
  private readonly presetFallback = new PresetFallback();
  private presetQueue: Promise<void> = Promise.resolve();
  private meadow: MeadowEngine | null = null;
  private sidenotes: SidenoteManager | null = null;
  private scrollFade: ScrollFadeController | null = null;
  private markdownToc: MarkdownTocController | null = null;
  private readingLightbox: PaperLightbox | null = null;
  private marginaliaReference: MarginaliaReference | null = null;
  private bookImportQueue: Promise<void> = Promise.resolve();

  private linkMarginalia = new LinkMarginaliaController(this);
  private noteResume = new NoteResumeController();

  syncNoteFeatures() {
    this.linkMarginalia.clear();
    const views = this.app.workspace.getLeavesOfType("markdown").map(leaf => leaf.view)
      .filter((view): view is MarkdownView => view instanceof MarkdownView && view.getMode() === "preview");
    this.noteResume.sync(this.settings.enableNoteResume ? views : []);
    for (const view of views) {
      const host = view.contentEl.querySelector<HTMLElement>(".markdown-preview-view");
      if (host && view.file) { void this.linkMarginalia.render(view, host, view.file); }
    }
  }

  async onload(): Promise<void> {
    setLanguageProvider(() => (typeof getLanguage === "function" ? getLanguage() : null));
    await this.loadSettings();
    this.syncTypography();

    this.addSettingTab(new WaitforitSettingTab(this.app, this));
    registerSettingsCommands(this);

    this.sidenotes = new SidenoteManager(this.app);
    this.zenMode = new ZenModeController(this);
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
    this.registerMarkdownPostProcessor((el) => {
      const preview = el.closest(".markdown-reading-view");
      if (preview?.getClientRects().length && this.settings.autoCollapsePropertiesInReadingView) {
        this.propertiesCollapser.collapse(preview);
      }
    });
    this.registerMarkdownPostProcessor((el, ctx) => {
      if (!this.sidenotes) return;
      return this.sidenotes.process(el, ctx, this.settings.enableAiCitations);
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
    this.registerEvent(this.app.workspace.on("window-open", (_workspaceWindow, win) => {
      this.syncFocusBody(win.document.body);
      this.syncPresetFallback(win.document.body);
    }));
    this.app.workspace.onLayoutReady(() => {
      this.restoreReaderSidebars();
      this.runBookRecordsGc();
      this.syncReadingProperties();
      this.forEachWorkspaceBody((body) => this.syncPresetFallback(body));
    });
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file instanceof TFile) {
          this.sidenotes?.invalidateFile(file.path);
        }
      })
    );

    this.marginaliaReference = new MarginaliaReference(this.app);
    this.registerHoverLinkSource(MENTION_HOVER_SOURCE, {
      display: t("reader.linkedMentions"),
      defaultMod: true,
    });
    this.registerView(BOOK_READER_VIEW_TYPE, (leaf) => new BookReaderView(leaf, this));
    this.registerView(BOOKSHELF_VIEW_TYPE, (leaf) => new BookshelfView(leaf, this));

    this.addRibbonIcon("library", t("cmd.openReadingShelf"), () => {
      void this.openReadingShelf();
    });

    const plugin = this;
    registerReaderCommands(this, {
      get zenMode() { return plugin.zenMode; },
      get readingAnnotations() { return plugin.readingAnnotations; },
      get marginaliaReference() { return plugin.marginaliaReference; },
      get markdownToc() { return plugin.markdownToc; },
      exportHtmlForFile: (file) => this.exportHtmlForFile(file),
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
        if (ext === "canvas") {
          menu.addItem(item => item.setTitle(t("action.readCanvas")).setIcon("book-open")
            .onClick(() => { void this.openBookById(`canvas:${abstractFile.path}`); }));
        }
        if (isBookExtension(ext)) {
          menu.addItem((item) => {
            item
              .setTitle(t("import.convert"))
              .setIcon("file-input")
              .onClick(() => {
                void this.importBook(abstractFile.name, () => this.app.vault.readBinary(abstractFile));
              });
          });
        }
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
          if (!Platform.isMobile) {
            const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
            const activeDoc = activeView?.containerEl.ownerDocument ?? document;
            if (this.zenMode?.isActiveInDoc(activeDoc)) {
              menu.addItem((item) => {
                item
                  .setTitle(t("zen.openInOtherPane"))
                  .setIcon("columns-2")
                  .onClick(() => {
                    void this.zenMode?.openFileInOtherPane(abstractFile, activeView?.leaf);
                  });
              });
            } else if (activeView) {
              menu.addItem((item) => {
                item
                  .setTitle(t("action.enterZen"))
                  .setIcon("maximize-2")
                  .onClick(() => {
                    this.zenMode?.enter(activeView.leaf);
                  });
              });
            }
          }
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

    this.registerEvent(this.app.metadataCache.on("resolved", () => this.syncNoteFeatures()));
    this.registerEvent(this.app.workspace.on("file-open", () => this.syncNoteFeatures()));
    this.app.workspace.onLayoutReady(() => {
      this.syncNoteFeatures();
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
        this.syncNoteFeatures();
        this.syncReadingProperties();
        this.scrollFade?.scheduleRefreshAll();
        this.zenMode?.handleLayoutChange();
        this.syncMarkdownHeaderActions();
        this.syncActiveReaderBodyClass();
      })
    );
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        this.zenMode?.handleActiveLeafChange(leaf);
        this.scrollFade?.scheduleRefreshAll();
        this.syncMarkdownHeaderActions();
        this.syncActiveReaderBodyClass();
        this.marginaliaReference?.clear();
        closeInlineFootnoteQuickEdit();
      })
    );
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file instanceof TFile) this.zenMode?.handleVaultModify(file);
      })
    );
    this.registerEvent(
      this.app.vault.on("create", (file) => {
        if (file instanceof TFile) this.zenMode?.handleVaultCreate(file);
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
        this.forEachWorkspaceBody((body) => {
          this.syncPresetFallback(body);
          this.syncFocusBody(body);
        });
      })
    );
  }

  onunload(): void {
    this.linkMarginalia.clear();
    this.noteResume.sync([]);
    if (this.positionSaveTimer !== null) {
      window.clearTimeout(this.positionSaveTimer);
      this.positionSaveTimer = null;
      void this.saveSettings();
    }
    this.meadow?.destroy();
    this.meadow = null;
    this.zenMode?.destroy();
    this.zenMode = null;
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
    this.propertiesCollapser.restore(this.markdownViewRoots());
    this.forEachWorkspaceBody((body) => {
      this.presetFallback.apply(body, "");
      if (this.focusBodies.has(body)) {
        body.classList.remove("wf-focus-mode");
      }
      body.classList.remove("wf-focus-chrome-shown");
    });
    this.focusMode = false;
    this.sidebarLayoutReady = false;
    if (this.sidebarPrev) {
      const { leftSplit, rightSplit } = this.app.workspace;
      applySidebarState(leftSplit, rightSplit, this.sidebarPrev);
    }
    clearTypographyFromBody(document.body);
    setLanguageProvider(null);
    document.body.classList.remove(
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
    this.syncReaderSidebars();
    this.forEachWorkspaceBody((body) => {
      body.classList.toggle("wf-reader-active", isReader);
      this.syncFocusBody(body);
    });
  }

  private markdownViewRoots(readingOnly = false): HTMLElement[] {
    return this.app.workspace.getLeavesOfType("markdown").flatMap(({ view }) =>
      view instanceof MarkdownView && (!readingOnly || view.getMode() === "preview")
        ? [view.containerEl] : []
    );
  }

  syncReadingProperties(): void {
    if (this.settings.autoCollapsePropertiesInReadingView) {
      for (const root of this.markdownViewRoots(true)) {
        this.propertiesCollapser.collapse(root);
      }
    } else {
      this.propertiesCollapser.restore(this.markdownViewRoots());
    }
  }

  getActiveTheme(): string {
    return (this.app as { customCss?: { theme?: string } }).customCss?.theme?.trim() ?? "";
  }

  applyWaitforitPreset(preset: WaitforitPreset): Promise<void> {
    this.presetQueue = this.presetQueue.then(async () => {
      try {
        // Release fallback classes before the live manager takes ownership of its classes.
        if (hasLiveStyleSettings(this.app)) {
          this.forEachWorkspaceBody((body) => {
            this.presetFallback.apply(body, "");
            if (this.focusBodies.delete(body)) {
              body.classList.remove("wf-focus-mode");
            }
          });
        }
        await writeStyleSettingsPreset(this.app, preset);
        Object.assign(this.settings, companionPresetSettings(preset), { waitforitPreset: preset });
        await this.saveSettings();
        this.forEachWorkspaceBody((body) => {
          this.syncPresetFallback(body);
          this.syncFocusBody(body);
        });
        this.syncTypography();
        this.syncBookReader();
        new Notice(t("settings.presetApplied"));
      } catch {
        new Notice(t("settings.presetFailed"));
      }
    });
    return this.presetQueue;
  }

  private syncPresetFallback(body: HTMLElement): void {
    this.presetFallback.apply(body, hasLiveStyleSettings(this.app) ? "" : this.settings.waitforitPreset);
  }

  async exportPublishCss(): Promise<void> {
    const { vault } = this.app;
    try {
      const css = await readCombinedPublishCss(vault, this.getActiveTheme());
      const save = async () => {
        await writeCombinedPublishCss(vault, css);
        new Notice(t("settings.publishExported"));
      };
      if (await vault.adapter.exists(PUBLISH_CSS_PATH)) {
        if (await vault.adapter.read(PUBLISH_CSS_PATH) === css) {
          new Notice(t("settings.publishExported"));
          return;
        }
        const modal = new Modal(this.app);
        modal.setTitle(t("settings.publishReplace"));
        modal.contentEl.createEl("p", { text: t("settings.publishReplace.desc") });
        const buttons = modal.contentEl.createDiv({ cls: "modal-button-container" });
        buttons.createEl("button", { text: t("common.cancel"), attr: { type: "button" } })
          .addEventListener("click", () => modal.close());
        buttons.createEl("button", { cls: "mod-warning", text: t("settings.publishReplaceButton"), attr: { type: "button" } })
          .addEventListener("click", () => {
            modal.close();
            void save().catch(() => new Notice(t("settings.publishFailed")));
          });
        modal.open();
      } else {
        await save();
      }
    } catch {
      new Notice(t("settings.publishFailed"));
    }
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

  syncScrollFade(): void {
    this.scrollFade?.syncEnabled();
  }

  /** Syncs automatic sidenotes and bottom-footnote visibility classes on `body`. */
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
      const doc = body.ownerDocument;
      if (this.zenMode?.isActiveInDoc(doc)) {
        this.zenMode.syncBodyClassesForDoc(doc);
        return;
      }
      body.classList.toggle("wf-typewriter-mode", this.settings.typewriterMode);
      body.classList.toggle("wf-para-focus", this.settings.paragraphFocus);
    });
    this.syncMarkdownHeaderActions();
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

  private promptDuplicateImport(existingPath: string, title: string): Promise<DuplicateImportChoice> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (choice: DuplicateImportChoice) => {
        if (settled) return;
        settled = true;
        resolve(choice);
      };
      const modal = new Modal(this.app);
      modal.setTitle(t("import.duplicateTitle"));
      modal.contentEl.createEl("p", { text: t("import.duplicateDesc", { title, path: existingPath }) });
      const buttons = modal.contentEl.createDiv({ cls: "modal-button-container" });
      const openBtn = buttons.createEl("button", { cls: "mod-cta", text: t("import.openExisting"), attr: { type: "button" } });
      const copyBtn = buttons.createEl("button", { text: t("import.importCopy"), attr: { type: "button" } });
      const cancelBtn = buttons.createEl("button", { text: t("common.cancel"), attr: { type: "button" } });
      openBtn.addEventListener("click", () => (done("open"), modal.close()));
      copyBtn.addEventListener("click", () => (done("copy"), modal.close()));
      cancelBtn.addEventListener("click", () => (done("cancel"), modal.close()));
      modal.onClose = () => done("cancel");
      modal.open();
    });
  }

  importBook(name: string, read: () => Promise<ArrayBuffer>): Promise<void> {
    // Serialize imports so both entry points reserve and write paths in the same order.
    const job = this.bookImportQueue.then(async () => {
      let imported: Awaited<ReturnType<typeof importIntoVault>>;
      try {
        imported = await importIntoVault(
          this.app.vault,
          this.settings.importFolder,
          name,
          await read(),
          {
            organization: this.settings.importOrganization,
            onDuplicate: (existingPath, title) => this.promptDuplicateImport(existingPath, title),
          }
        );
      } catch (err) {
        new Notice(err instanceof InvalidTextEncodingError ? t("import.invalidEncoding", { name }) : t("import.failed", { name }));
        return;
      }

      if (imported.status === "cancelled") return;
      const { file, title } = imported;
      if (imported.status === "existing") {
        void this.openBookReader(file).catch(() => new Notice(t("import.openFailed")));
        return;
      }
      try {
        await this.addBookToShelf(`file:${file.path}`, title);
      } catch {
        new Notice(t("import.shelfFailed"));
        this.refreshBookshelfViews();
      }
      const modal = new Modal(this.app);
      modal.setTitle(t("import.done"));
      modal.contentEl.createEl("p", { text: file.path });
      const buttons = modal.contentEl.createDiv({ cls: "modal-button-container" });
      const open = buttons.createEl("button", { cls: "mod-cta", text: t("shelf.openInReader"), attr: { type: "button" } });
      open.addEventListener("click", () => {
        modal.close();
        void this.openBookReader(file).catch(() => new Notice(t("import.openFailed")));
      });
      modal.open();
    });
    this.bookImportQueue = job.catch(() => {
      new Notice(t("import.openFailed"));
    });
    return this.bookImportQueue;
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
    if (parsed.kind === "canvas") {
      return target instanceof TFile && target.extension.toLowerCase() === "canvas" ? new CanvasBookSource(this.app, target) : null;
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
      this.recordNativeBookOpen(bookId);
      const currentLeaf = this.app.workspace.getLeaf(false);
      const leaf = currentLeaf.getViewState().pinned ? this.app.workspace.getLeaf("tab") : currentLeaf;
      await leaf.openFile(target);
      this.refreshBookshelfViews();
      return true;
    }

    const source = this.createBookSource(bookId);
    if (!source) {
      if (!opts?.silent) new Notice(t("book.emptyVirtualNotice"));
      return false;
    }
    if (source instanceof VirtualBookSource) {
      const files = await source.resolveFiles();
      let hasContent = false;
      for (const f of files) {
        const raw = await this.app.vault.cachedRead(f);
        if (raw.replace(/^---[\s\S]*?\r?\n---(?:\r?\n|$)/, "").trim()) {
          hasContent = true;
          break;
        }
      }
      if (!hasContent) {
        if (this.getBookRecord(bookId)?.shelf?.onDesk) {
          await this.updateBookShelfMeta(bookId, { onDesk: false });
          this.refreshBookshelfViews();
        }
        if (!opts?.silent) new Notice(t("book.emptyVirtualNotice"));
        return false;
      }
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

}
