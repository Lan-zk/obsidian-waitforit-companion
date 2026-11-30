import { Plugin } from "obsidian";
import { MeadowEngine } from "./meadow/engine";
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
