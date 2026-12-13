import { Platform, TFile } from "obsidian";
import { setLocaleOverride } from "../../src/i18n.ts";
import { DEFAULT_SETTINGS } from "../../src/settings.ts";
import { BookshelfView } from "../../src/reader/bookshelf-view.ts";
import { BookReaderView } from "../../src/reader/view.ts";

export async function mount({ phone, dark, minimal }) {
  setLocaleOverride(phone ? "zh" : "en");
  document.body.replaceChildren();
  window.addEventListener("unhandledrejection", (event) => { window.fixtureError = event.reason?.stack ?? String(event.reason); });
  document.body.className = dark ? "theme-dark" : "theme-light";
  document.body.classList.toggle("is-mobile", phone);
  document.body.classList.toggle("is-phone", phone);
  Platform.isPhone = Platform.isMobile = phone;
  const hostCss = document.head.createEl("style");
  hostCss.textContent = `
    body {
      --background-primary: ${dark ? "#202124" : "#fff"};
      --background-secondary: ${dark ? "#26272b" : "#f6f6f6"};
      --background-modifier-border: ${dark ? "#505155" : "#ccc"};
      --text-normal: ${dark ? "#e0e0e0" : "#282828"};
      --text-muted: ${dark ? "#b2b2b2" : "#595959"};
      --text-faint: ${dark ? "#a5a5a5" : "#646464"};
      --font-interface: system-ui;
      --font-monospace: monospace;
      --interactive-accent: ${minimal ? "#458078" : "#7453b7"};
      background-color: var(--background-primary);
      color: var(--text-normal);
    }
    button:not(.clickable-icon) {
      background: var(--background-secondary);
      color: var(--text-normal);
      min-height: 28px;
    }
    .workspace-leaf-content > .view-content { min-height: 0; padding: 0; }
    .workspace-leaf-content > .view-header { display: flex; flex: none; justify-content: end; }
  `;

  const file = new TFile("Field notes");
  const other = new TFile("Second volume");
  other.extension = "canvas";
  other.path = "Books/Second volume.canvas";
  const files = [file, other];
  const text = ["Opening", "Fieldwork", "Afterword"].map((title) =>
    `# ${title}\n\n${Array.from({ length: 18 }, () =>
      "A slow walk through the woods reveals small details. The path follows a river and passes several stands of birch trees."
    ).join("\n\n")}`
  ).join("\n\n");
  const findFile = (path) => files.find((entry) => entry.path === path) ?? null;
  const app = {
    vault: {
      on() {},
      getFiles: () => files,
      getMarkdownFiles: () => [file],
      getAbstractFileByPath: findFile,
      getFileByPath: findFile,
      cachedRead: async () => text,
    },
    metadataCache: { getFileCache: () => null, resolvedLinks: {} },
    workspace: { on() {}, requestSaveLayout() {} },
  };

  const plugin = {
    app,
    settings: {
      ...DEFAULT_SETTINGS,
      readingFolder: "Books",
      bookAnimate: false,
      bookPageMode: "single",
      shelfMaterial: "paper",
      shelfViewMode: "front",
      annotationToolbarExpanded: true,
    },
    getRecentBooks: () => files.map(({ basename, path, extension }) => ({
      bookId: `${extension === "canvas" ? "canvas" : "file"}:${path}`, title: basename, lastReadAt: 100, bookmarks: [], shelf: { addedAt: 100 },
    })),
    getShelves: () => [],
    detachedStore: () => ({ list: async () => [] }),
    getBookRecord: () => null,
    getReadingPosition: () => null,
    getBookBookmarks: () => [],
    getReadingCpm: () => 300,
    getLayoutRate: () => 0,
    noteLayoutRate() {},
    noteReadingSpeed() {},
    saveReadingPosition() {},
    syncFocusBody() {},
    syncAnnotationToolbars() {},
    saveSettings: async () => {},
  };

  function leaf(type) {
    const containerEl = document.body.createDiv({ cls: "workspace-leaf-content", attr: { "data-type": type } });
    return { app, containerEl };
  }

  const shelf = new BookshelfView(leaf("waitforit-bookshelf"), plugin);
  await shelf.onOpen();
  const reader = new BookReaderView(leaf("waitforit-book-reader"), plugin);
  reader.containerEl.remove();
  plugin.openBookById = async (id) => {
    await shelf.onClose();
    shelf.containerEl.replaceWith(reader.containerEl);
    await reader.onOpen();
    await reader.openFile(findFile(id.slice("file:".length)));
    return true;
  };
}
