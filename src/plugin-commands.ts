import { backupPluginData, migrateNotePolicyData } from "./reader/policy-migration";
import type { ZenModeController } from "./editor/zen-mode";
import type { ReadingAnnotationController } from "./reader/reading-annotations";
import type { MarginaliaReference } from "./editor/marginalia-reference";
import type { MarkdownTocController } from "./reader/markdown-toc";
import type { TFile } from "obsidian";
import type { EditorView } from "@codemirror/view";
import { MarkdownView, Notice, Platform } from "obsidian";
import { t } from "./i18n";
import { insertMarginCalloutInEditor, promptAndInsertSidenote } from "./editor/marginalia-authoring";
import { BookReaderView } from "./reader/view";
import { findExcerptHeading } from "./reader/digest-core";
import { exportAnnotationsDigest, saveSelectionAsExcerpt } from "./reader/digest-export";
import type WaitforitCompanionPlugin from "./main";

export function registerSettingsCommands(plugin: WaitforitCompanionPlugin) {
  plugin.addCommand({
    id: "migrate-note-write-policy",
    name: t("cmd.migratePolicy"),
    callback: async () => {
      try {
        const dir = plugin.manifest.dir;
        if (!dir) { throw new Error("Missing plugin directory"); }
        const adapter = plugin.app.vault.adapter;
        await backupPluginData(adapter, dir, await adapter.read(dir + "/data.json"), Date.now());
        const n = await migrateNotePolicyData(plugin, plugin.app.vault.getMarkdownFiles());
        new Notice(t("anno.migrated", { n }));
      } catch (error) {
        new Notice(String(error));
      }
    },
  });
  plugin.addCommand({
    id: "toggle-link-marginalia",
    name: t("cmd.toggleLinkMarginalia"),
    callback: async () => {
      const enabled = !(plugin.settings.enableBacklinkMarginalia && plugin.settings.enableOutlinkPreviewMarginalia);
      plugin.settings.enableBacklinkMarginalia = enabled;
      plugin.settings.enableOutlinkPreviewMarginalia = enabled;
      await plugin.saveSettings();
      plugin.syncNoteFeatures();
      new Notice(t(enabled ? "linkMarginalia.on" : "linkMarginalia.off"));
    },
  });
  plugin.addCommand({
    id: "export-combined-publish-css",
    name: t("cmd.exportPublishCss"),
    callback: () => void plugin.exportPublishCss(),
  });

  plugin.addCommand({
    id: "toggle-focus-mode",
    name: t("cmd.toggleFocus"),
    callback: () => plugin.setFocusMode(!plugin.isFocusMode()),
  });

  plugin.addCommand({
    id: "toggle-meadow-landscape",
    name: t("cmd.toggleMeadow"),
    callback: async () => {
      plugin.settings.enableMeadow = !plugin.settings.enableMeadow;
      await plugin.saveSettings();
      plugin.syncMeadow();
    },
  });

  plugin.addCommand({
    id: "toggle-scroll-fade",
    name: t("cmd.toggleScrollFade"),
    callback: async () => {
      plugin.settings.enableScrollFade = !plugin.settings.enableScrollFade;
      await plugin.saveSettings();
      plugin.syncScrollFade();
    },
  });

  plugin.addCommand({
    id: "toggle-automatic-sidenotes",
    name: t("cmd.toggleSidenotes"),
    callback: async () => {
      plugin.settings.enableSidenotes = !plugin.settings.enableSidenotes;
      await plugin.saveSettings();
      plugin.syncSidenotes();
      plugin.syncLpFootnotes();
    },
  });
}

interface ReaderCommandHost {
  readonly zenMode: ZenModeController | null;
  readonly readingAnnotations: ReadingAnnotationController | null;
  readonly marginaliaReference: MarginaliaReference | null;
  readonly markdownToc: MarkdownTocController | null;
  exportHtmlForFile(file: TFile): Promise<void>;
}

export function registerReaderCommands(plugin: WaitforitCompanionPlugin, host: ReaderCommandHost) {
  plugin.addCommand({
    id: "open-current-canvas-as-book",
    name: t("action.readCanvas"),
    checkCallback: checking => {
      const file = plugin.app.workspace.getActiveFile();
      if (file?.extension.toLowerCase() !== "canvas") { return false; }
      if (!checking) { void plugin.openBookById(`canvas:${file.path}`); }
      return true;
    },
  });

  plugin.addCommand({
    id: "open-book-reader",
    name: t("cmd.toggleBookReader"),
    checkCallback: (checking: boolean) => {
      const readerView = plugin.app.workspace.getActiveViewOfType(BookReaderView);
      if (readerView) {
        if (!checking) {
          void readerView.leaveReader();
        }
        return true;
      }
      const markdownView = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      const file = markdownView?.file;
      if (!file) {
        return false;
      }
      if (!checking) {
        void plugin.openBookReader(file);
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "toggle-book-reader-toc",
    name: t("cmd.toggleBookToc"),
    checkCallback: (checking: boolean) => {
      if (plugin.settings.tocPosition === "hidden") {
        return false;
      }
      const readerView = plugin.app.workspace.getActiveViewOfType(BookReaderView);
      if (!readerView) {
        return false;
      }
      if (!checking) {
        readerView.toggleToc();
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "search-book-reader",
    name: t("cmd.searchBookReader"),
    checkCallback: (checking: boolean) => {
      const readerView = plugin.app.workspace.getActiveViewOfType(BookReaderView);
      if (!readerView) {
        return false;
      }
      if (!checking) {
        readerView.openSearch();
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "toggle-book-page-mode",
    name: t("cmd.toggleBookPageMode"),
    checkCallback: (checking: boolean) => {
      const readerView = plugin.app.workspace.getActiveViewOfType(BookReaderView);
      if (!readerView) {
        return false;
      }
      if (!checking) {
        readerView.togglePageMode();
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "toggle-markdown-toc",
    name: t("cmd.toggleMarkdownToc"),
    checkCallback: (checking: boolean) => {
      if (plugin.settings.tocPosition === "hidden") {
        return false;
      }
      const markdownView = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (!markdownView?.file) {
        return false;
      }
      if (!checking) {
        host.markdownToc?.toggleActiveCard();
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "toggle-reading-annotation-toolbar",
    name: t("cmd.toggleAnnotationToolbar"),
    checkCallback: (checking: boolean) => {
      if (!plugin.settings.enableReadingAnnotations) {
        return false;
      }
      const readerView = plugin.app.workspace.getActiveViewOfType(BookReaderView);
      if (readerView) {
        if (!checking) {
          readerView.toggleAnnotationToolbar();
        }
        return true;
      }
      const markdownView = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (markdownView?.file && markdownView.getMode() === "preview") {
        if (!checking) {
          host.readingAnnotations?.toggleActiveToolbar();
        }
        return true;
      }
      return false;
    },
  });

  plugin.addCommand({
    id: "toggle-annotations-drawer",
    name: t("cmd.toggleAnnotationsDrawer"),
    checkCallback: (checking: boolean) => {
      if (!plugin.settings.enableReadingAnnotations) {
        return false;
      }
      const readerView = plugin.app.workspace.getActiveViewOfType(BookReaderView);
      if (readerView) {
        if (!checking) {
          readerView.toggleAnnotationDrawer();
        }
        return true;
      }
      const markdownView = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (markdownView?.file && markdownView.getMode() === "preview") {
        if (!checking) {
          host.readingAnnotations?.toggleActiveDrawer();
        }
        return true;
      }
      return false;
    },
  });

  plugin.addCommand({
    id: "export-annotations-digest",
    name: t("cmd.exportDigest"),
    checkCallback: (checking: boolean) => {
      const readerView = plugin.app.workspace.getActiveViewOfType(BookReaderView);
      if (readerView) {
        if (!checking) {
          readerView.exportDigest();
        }
        return true;
      }
      const targetFile = plugin.app.workspace.getActiveViewOfType(MarkdownView)?.file ?? null;
      if (!targetFile) {
        return false;
      }
      if (!checking) {
        void exportAnnotationsDigest(plugin.app, targetFile, plugin.settings.digestFolder);
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "save-selection-excerpt",
    name: t("cmd.saveExcerpt"),
    checkCallback: (checking: boolean) => {
      const readerView = plugin.app.workspace.getActiveViewOfType(BookReaderView);
      const markdownView = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      const file = readerView ? readerView.getActiveFile() : markdownView?.file;
      if (!file || checking) {
        return Boolean(file);
      }

      let excerpt = readerView?.getExcerptSelection() ?? null;
      if (!readerView && markdownView) {
        if (markdownView.getMode() === "source") {
          excerpt = { file, text: markdownView.editor.getSelection().trim(), heading: null };
        } else {
          const root = markdownView.containerEl.querySelector<HTMLElement>(".markdown-preview-view");
          const selection = markdownView.containerEl.win.getSelection();
          const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
          if (root && range && root.contains(range.commonAncestorContainer)) {
            excerpt = { file, text: selection?.toString().trim() ?? "", heading: findExcerptHeading(root, range) };
          }
        }
      }
      if (!excerpt?.text) {
        new Notice(t("anno.excerptEmptyNotice"));
        return true;
      }

      void saveSelectionAsExcerpt(plugin.app, excerpt.file, plugin.settings.digestFolder, excerpt.text, excerpt.heading)
        .catch(() => new Notice(t("anno.excerptSaveFailed")));
      return true;
    },
  });

  plugin.addCommand({
    id: "open-reading-shelf",
    name: t("cmd.openReadingShelf"),
    callback: () => {
      plugin.openReadingShelf();
    },
  });

  plugin.addCommand({
    id: "continue-last-reading",
    name: t("cmd.continueLastReading"),
    callback: () => {
      void plugin.continueLastReading();
    },
  });

  plugin.addCommand({
    id: "toggle-book-bookmark",
    name: t("cmd.toggleBookBookmark"),
    checkCallback: (checking: boolean) => {
      const readerView = plugin.app.workspace.getActiveViewOfType(BookReaderView);
      if (!readerView) {
        return false;
      }
      if (!checking) {
        readerView.toggleBookmark();
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "toggle-typewriter-mode",
    name: t("cmd.toggleTypewriter"),
    callback: async () => {
      const doc = plugin.app.workspace.getActiveViewOfType(MarkdownView)?.containerEl.ownerDocument ?? document;
      if (host.zenMode?.toggleSessionTypewriter(doc)) {
        return;
      }
      plugin.settings.typewriterMode = !plugin.settings.typewriterMode;
      await plugin.saveSettings();
      plugin.syncWritingModes();
    },
  });

  plugin.addCommand({
    id: "toggle-paragraph-focus",
    name: t("cmd.toggleParagraphFocus"),
    callback: async () => {
      const doc = plugin.app.workspace.getActiveViewOfType(MarkdownView)?.containerEl.ownerDocument ?? document;
      if (host.zenMode?.toggleSessionParaFocus(doc)) {
        return;
      }
      plugin.settings.paragraphFocus = !plugin.settings.paragraphFocus;
      await plugin.saveSettings();
      plugin.syncWritingModes();
    },
  });

  plugin.addCommand({
    id: "toggle-zen-mode",
    name: t("cmd.toggleZenMode"),
    checkCallback: (checking: boolean) => {
      if (Platform.isMobile) {
        return false;
      }
      const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (!view) {
        return false;
      }
      if (!checking) {
        host.zenMode?.toggle(view.leaf);
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "enter-zen-with-adjacent",
    name: t("cmd.enterZenWithSplit"),
    checkCallback: (checking: boolean) => {
      if (Platform.isMobile) {
        return false;
      }
      const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (!view) {
        return false;
      }
      const doc = view.containerEl.ownerDocument;
      if (host.zenMode?.isActiveInDoc(doc)) {
        return false;
      }
      if (!checking) {
        host.zenMode?.enterWithAdjacentPicker(view.leaf);
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "zen-split-view",
    name: t("cmd.zenSplitView"),
    checkCallback: (checking: boolean) => {
      if (Platform.isMobile) {
        return false;
      }
      const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (!view) {
        return false;
      }
      const doc = view.containerEl.ownerDocument;
      if (!host.zenMode?.isActiveInDoc(doc) || host.zenMode.getLeafCountInDoc(doc) > 1) {
        return false;
      }
      if (!checking) {
        host.zenMode.openSplitPicker(view.leaf);
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "insert-sidenote-footnote",
    name: t("cmd.insertSidenote"),
    checkCallback: (checking: boolean) => {
      const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (!view || view.getMode() !== "source") {
        return false;
      }
      const cm = (view.editor as unknown as { cm?: EditorView })?.cm;
      if (!cm) {
        return false;
      }
      if (!checking) {
        promptAndInsertSidenote(plugin.app, cm);
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "export-editorial-html-book",
    name: t("cmd.exportHtmlBook"),
    checkCallback: (checking: boolean) => {
      const reader = plugin.app.workspace.getActiveViewOfType(BookReaderView);
      if (reader) {
        if (!checking) {
          void reader.exportEditorialHtml();
        }
        return true;
      }
      const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (!view?.file) {
        return false;
      }
      if (!checking) {
        void host.exportHtmlForFile(view.file);
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "pin-marginalia-reference",
    name: t("cmd.pinMarginaliaReference"),
    checkCallback: (checking: boolean) => {
      const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (!view?.file || view.getMode() !== "source") {
        return false;
      }
      if (!checking) {
        void host.marginaliaReference?.pinFromView(view);
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "insert-margin-callout",
    name: t("cmd.insertMarginCallout"),
    checkCallback: (checking: boolean) => {
      const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      if (!view || view.getMode() !== "source") {
        return false;
      }
      const cm = (view.editor as unknown as { cm?: EditorView })?.cm;
      if (!cm) {
        return false;
      }
      if (!checking) {
        insertMarginCalloutInEditor(cm);
      }
      return true;
    },
  });

  plugin.addCommand({
    id: "open-as-virtual-book",
    name: t("cmd.openAsVirtualBook"),
    checkCallback: (checking: boolean) => {
      const file = plugin.app.workspace.getActiveViewOfType(MarkdownView)?.file;
      if (!file) {
        return false;
      }
      if (!checking) {
        void plugin.openBookById(`moc:${file.path}`);
      }
      return true;
    },
  });
}
