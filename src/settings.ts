import { App, PluginSettingTab, Setting } from "obsidian";
import type WaitforitCompanionPlugin from "./main";

export interface WaitforitCompanionSettings {
  enableMeadow: boolean;
  fpsCap: 24 | 12;
  grassDensity: number;
  windStrength: number;
  enableSidenotes: boolean;
  hideBottomFootnotesWhenFloated: boolean;
}

export const DEFAULT_SETTINGS: WaitforitCompanionSettings = {
  enableMeadow: true,
  fpsCap: 24,
  grassDensity: 1.35,
  windStrength: 1.0,
  enableSidenotes: true,
  hideBottomFootnotesWhenFloated: true,
};

export class WaitforitSettingTab extends PluginSettingTab {
  plugin: WaitforitCompanionPlugin;

  constructor(app: App, plugin: WaitforitCompanionPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Enable meadow landscape")
      .setDesc("Render the living WebGL2 grass and stream landscape beneath the paper veil.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableMeadow).onChange(async (value) => {
          this.plugin.settings.enableMeadow = value;
          await this.plugin.saveSettings();
          this.plugin.syncMeadow();
        })
      );

    new Setting(containerEl)
      .setName("Frame rate cap")
      .setDesc("Logical animation frame rate limit. Automatically pauses when hidden or under reduced motion.")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("24", "24 fps (cinematic default)")
          .addOption("12", "12 fps (battery saver)")
          .setValue(String(this.plugin.settings.fpsCap))
          .onChange(async (value) => {
            this.plugin.settings.fpsCap = value === "12" ? 12 : 24;
            await this.plugin.saveSettings();
            this.plugin.syncMeadow();
          })
      );

    new Setting(containerEl)
      .setName("Meadow atmosphere")
      .setHeading();

    new Setting(containerEl)
      .setName("Grass density")
      .setDesc("Relative blade density across the foreground and stream banks.")
      .addSlider((slider) =>
        slider
          .setLimits(0.6, 2.0, 0.05)
          .setValue(this.plugin.settings.grassDensity)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.grassDensity = value;
            await this.plugin.saveSettings();
            this.plugin.syncMeadow(true);
          })
      );

    new Setting(containerEl)
      .setName("Wind strength")
      .setDesc("Gentle breeze amplitude shared between grass blades and creek ripples.")
      .addSlider((slider) =>
        slider
          .setLimits(0.2, 1.8, 0.1)
          .setValue(this.plugin.settings.windStrength)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.windStrength = value;
            await this.plugin.saveSettings();
            this.plugin.syncMeadow(true);
          })
      );
  }
}
