import { MarkdownView, Plugin, type TFile } from "obsidian";
import { MeadowEngine } from "./meadow/engine";
import { BookReaderView, BOOK_READER_VIEW_TYPE } from "./reader/view";
import {
  DEFAULT_SETTINGS,
  WaitforitSettingTab,
  type WaitforitCompanionSettings,
} from "./settings";

export default class WaitforitCompanionPlugin extends Plugin {
  settings: WaitforitCompanionSettings = { ...DEFAULT_SETTINGS };
  private meadow: MeadowEngine | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.addSettingTab(new WaitforitSettingTab(this.app, this));

    this.addCommand({
      id: "toggle-focus-mode",
      name: "Toggle focus mode",
      callback: () => {
        document.body.classList.toggle("wf-focus-mode");
      },
    });

    this.addCommand({
      id: "toggle-meadow-landscape",
      name: "Toggle meadow landscape",
      callback: async () => {
        this.settings.enableMeadow = !this.settings.enableMeadow;
        await this.saveSettings();
        this.syncMeadow();
      },
    });

    this.registerView(BOOK_READER_VIEW_TYPE, (leaf) => new BookReaderView(leaf, this));

    this.addCommand({
      id: "open-book-reader",
      name: "Read current note as a book",
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        const file = view?.file;
        if (!file) return false;
        if (!checking) {
          void this.openBookReader(file);
        }
        return true;
      },
    });

    this.app.workspace.onLayoutReady(() => {
      this.syncMeadow();
    });

    this.registerEvent(
      this.app.workspace.on("css-change", () => {
        this.meadow?.refreshTheme(false);
      })
    );
  }

  onunload(): void {
    this.meadow?.destroy();
    this.meadow = null;
    document.body.classList.remove("wf-focus-mode");
  }

  /** Opens the note in the book reader, taking over the active leaf. */
  async openBookReader(file: TFile): Promise<void> {
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.setViewState({ type: BOOK_READER_VIEW_TYPE, state: { file: file.path } });
  }

  /** Re-applies reader settings to any open book reader panes. */
  syncBookReader(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(BOOK_READER_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof BookReaderView) view.refresh();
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
    const data = (await this.loadData()) as Partial<WaitforitCompanionSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(data ?? {}) };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
