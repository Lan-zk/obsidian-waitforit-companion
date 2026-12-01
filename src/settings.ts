import { PluginSettingTab, type App, type SettingDefinitionItem } from "obsidian";
import type WaitforitCompanionPlugin from "./main";

export interface WaitforitCompanionSettings {
  enableMeadow: boolean;
  fpsCap: 24 | 12;
  grassDensity: number;
  windStrength: number;
  enableSidenotes: boolean;
  hideBottomFootnotesWhenFloated: boolean;
  bookPageMode: "auto" | "single" | "double";
  bookFontScale: number;
  bookAnimate: boolean;
}

export const DEFAULT_SETTINGS: WaitforitCompanionSettings = {
  enableMeadow: true,
  fpsCap: 24,
  grassDensity: 1.35,
  windStrength: 1.0,
  enableSidenotes: true,
  hideBottomFootnotesWhenFloated: true,
  bookPageMode: "auto",
  bookFontScale: 1.0,
  bookAnimate: true,
};

export class WaitforitSettingTab extends PluginSettingTab {
  plugin: WaitforitCompanionPlugin;

  constructor(app: App, plugin: WaitforitCompanionPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        name: "Enable meadow landscape",
        desc: "Render the living WebGL2 grass and stream landscape beneath the paper veil.",
        control: { type: "toggle", key: "enableMeadow" },
      },
      {
        name: "Frame rate cap",
        desc: "Logical animation frame rate limit. Automatically pauses when hidden or under reduced motion.",
        control: {
          type: "dropdown",
          key: "fpsCap",
          options: {
            "24": "24 fps (cinematic default)",
            "12": "12 fps (battery saver)",
          },
        },
      },
      {
        type: "group",
        heading: "Meadow atmosphere",
        items: [
          {
            name: "Grass density",
            desc: "Relative blade density across the foreground and stream banks.",
            control: { type: "slider", key: "grassDensity", min: 0.6, max: 2.0, step: 0.05 },
          },
          {
            name: "Wind strength",
            desc: "Gentle breeze amplitude shared between grass blades and creek ripples.",
            control: { type: "slider", key: "windStrength", min: 0.2, max: 1.8, step: 0.1 },
          },
        ],
      },
      {
        type: "group",
        heading: "Book reading",
        items: [
          {
            name: "Page mode",
            desc: "Auto shows a two-page spread on wide desktop panes and a single page elsewhere.",
            control: {
              type: "dropdown",
              key: "bookPageMode",
              options: {
                auto: "Auto",
                single: "Always one page",
                double: "Always two pages",
              },
            },
          },
          {
            name: "Font scale",
            desc: "Text size multiplier inside the book reader only.",
            control: { type: "slider", key: "bookFontScale", min: 0.7, max: 1.6, step: 0.05 },
          },
          {
            name: "Page-turn animation",
            desc: "Animate page turns. Ignored under reduced motion.",
            control: { type: "toggle", key: "bookAnimate" },
          },
        ],
      },
    ];
  }

  getControlValue(key: string): unknown {
    const value = super.getControlValue(key);
    return key === "fpsCap" || key === "bookPageMode" ? String(value) : value;
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    await super.setControlValue(key, key === "fpsCap" ? Number(value) : value);
    this.plugin.syncMeadow(key === "grassDensity" || key === "windStrength");
    if (key.startsWith("book")) this.plugin.syncBookReader();
  }
}
