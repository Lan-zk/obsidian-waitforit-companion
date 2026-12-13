import type { NoteWritePolicy } from "./storage";
import { PluginSettingTab, type App, type SettingDefinitionItem } from "obsidian";
import { WAITFORIT_PRESETS, isWaitforitPreset, type WaitforitPreset } from "./waitforit-presets";
import { t } from "./i18n";
import type WaitforitCompanionPlugin from "./main";
import type { ImportOrganization } from "./import/paths";
import type { HighlightColor } from "./reader/annotations";
import {
  CJK_MARGINALIA_PRESET_KEYS,
  CJK_PROSE_PRESET_KEYS,
  LATIN_PRESET_KEYS,
  checkLocalFontAvailable,
  type CjkMarginaliaFontPreset,
  type CjkProseFontPreset,
  type LatinFontPreset,
} from "./typography";

export type TocPosition = "left" | "right" | "hidden";
export type ShelfViewMode = "hybrid" | "front" | "spine";
export type ShelfMaterial = "hinoki" | "walnut" | "paper";

export interface WaitforitCompanionSettings {
  waitforitPreset: WaitforitPreset | "";
  autoCollapsePropertiesInReadingView: boolean;
  enableMeadow: boolean;
  fpsCap: 24 | 12;
  grassDensity: number;
  windStrength: number;
  enableScrollFade: boolean;
  enableAiCitations: boolean;
  enableBacklinkMarginalia: boolean;
  enableOutlinkPreviewMarginalia: boolean;
  enableNoteResume: boolean;
  enableSidenotes: boolean;
  hideBottomFootnotesWhenFloated: boolean;
  latinFontPreset: LatinFontPreset;
  latinFontCustom: string;
  cjkFontPreset: CjkProseFontPreset;
  cjkFontCustom: string;
  marginaliaFontPreset: CjkMarginaliaFontPreset;
  marginaliaFontCustom: string;
  bookPageMode: "auto" | "single" | "double";
  bookFontScale: number;
  bookLineHeight: number;
  bookMarginScale: number;
  bookJustify: boolean;
  bookFootnoteMode: "popover" | "inline" | "hidden";
  autoCollapseSidebarsInReader: boolean;
  bookAnimate: boolean;
  bookPageStyle: "curl" | "cover";
  readingFolder: string;
  importFolder: string;
  importOrganization: ImportOrganization;
  shelfViewMode: ShelfViewMode;
  shelfMaterial: ShelfMaterial;
  showRemainingReadingTime: boolean;
  tocPosition: TocPosition;
  enableReadingAnnotations: boolean;
  annotationToolbarExpanded: boolean;
  annotationBrushColor: HighlightColor;
  annotationAlsoHighlight: boolean;
  noteWritePolicy: NoteWritePolicy;
  syncFrontmatterStatus: boolean;
  digestFolder: string;
  typewriterMode: boolean;
  paragraphFocus: boolean;
}

export const DEFAULT_SETTINGS: WaitforitCompanionSettings = {
  waitforitPreset: "",
  autoCollapsePropertiesInReadingView: false,
  enableMeadow: true,
  fpsCap: 24,
  grassDensity: 1.35,
  windStrength: 1.0,
  enableScrollFade: true,
  enableAiCitations: true,
  enableBacklinkMarginalia: false,
  enableOutlinkPreviewMarginalia: false,
  enableNoteResume: true,
  enableSidenotes: true,
  hideBottomFootnotesWhenFloated: true,
  latinFontPreset: "default",
  latinFontCustom: "",
  cjkFontPreset: "default",
  cjkFontCustom: "",
  marginaliaFontPreset: "default",
  marginaliaFontCustom: "",
  bookPageMode: "auto",
  bookLineHeight: 1.72,
  bookMarginScale: 1,
  bookJustify: false,
  bookFootnoteMode: "popover",
  autoCollapseSidebarsInReader: false,
  bookFontScale: 1.0,
  bookAnimate: true,
  bookPageStyle: "curl",
  readingFolder: "",
  importFolder: "Books",
  importOrganization: "book-folder",
  shelfViewMode: "hybrid",
  shelfMaterial: "hinoki",
  showRemainingReadingTime: true,
  tocPosition: "left",
  enableReadingAnnotations: true,
  annotationToolbarExpanded: false,
  annotationBrushColor: "yellow",
  annotationAlsoHighlight: false,
  noteWritePolicy: "readonly",
  syncFrontmatterStatus: false,
  digestFolder: "Reading Notes",
  typewriterMode: false,
  paragraphFocus: false,
};

function buildPresetOptions(
  entries: ReadonlyArray<{ value: string; labelKey: Parameters<typeof t>[0] }>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of entries) {
    out[item.value] = t(item.labelKey);
  }
  return out;
}

function formatCustomFontDesc(
  baseKey: Parameters<typeof t>[0],
  customRaw: string
): string {
  const base = t(baseKey);
  const check = checkLocalFontAvailable(customRaw);
  if (!check) return base;
  const status = check.available
    ? t("font.status.detected", { name: check.primaryName })
    : t("font.status.notDetected", { name: check.primaryName });
  return `${base} — ${status}`;
}

export class WaitforitSettingTab extends PluginSettingTab {
  plugin: WaitforitCompanionPlugin;

  constructor(app: App, plugin: WaitforitCompanionPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  isWaitforitThemeActive(): boolean {
    return this.plugin.getActiveTheme().toLowerCase() === "waitforit";
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        type: "group",
        heading: t("settings.groupWaitforit"),
        items: [
          {
            name: t("settings.preset.name"),
            render: (setting) => {
              setting.addDropdown((dropdown) => {
                dropdown.addOption("", t("settings.preset.choose"));
                for (const preset of WAITFORIT_PRESETS) {
                  dropdown.addOption(preset, t(`settings.preset.${preset}`));
                }
                dropdown.setValue(this.plugin.settings.waitforitPreset).onChange(async (value) => {
                  if (isWaitforitPreset(value)) {
                    dropdown.setDisabled(true);
                    try {
                      await this.plugin.applyWaitforitPreset(value);
                    } finally {
                      dropdown.setValue(this.plugin.settings.waitforitPreset).setDisabled(false);
                      this.refreshDomState();
                    }
                  } else {
                    dropdown.setValue(this.plugin.settings.waitforitPreset);
                  }
                });
              });
            },
          },
          {
            name: t("cmd.exportPublishCss"),
            desc: t("settings.exportPublishCss.desc"),
            render: (setting) => {
              setting.addButton((button) => {
                button
                  .setButtonText(t("settings.exportPublishCss.button"))
                  .onClick(() => void this.plugin.exportPublishCss());
              });
            },
          },
          {
            name: t("settings.autoCollapseProperties.name"),
            desc: t("settings.autoCollapseProperties.desc"),
            control: { type: "toggle", key: "autoCollapsePropertiesInReadingView" },
          },
        ],
      },
      {
        type: "group",
        cls: "wf-theme-notice-group",
        visible: () => !this.isWaitforitThemeActive(),
        items: [
          {
            name: t("settings.themeNotice.name"),
            desc: t("settings.themeNotice.desc"),
            searchable: false,
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.groupAtmosphere"),
        items: [
          {
            name: t("settings.enableMeadow.name"),
            desc: t("settings.enableMeadow.desc"),
            control: { type: "toggle", key: "enableMeadow" },
          },
          {
            name: t("settings.fpsCap.name"),
            desc: t("settings.fpsCap.desc"),
            visible: () => this.plugin.settings.enableMeadow,
            control: {
              type: "dropdown",
              key: "fpsCap",
              options: {
                "24": t("settings.fpsCap.24"),
                "12": t("settings.fpsCap.12"),
              },
            },
          },
          {
            name: t("settings.grassDensity.name"),
            desc: t("settings.grassDensity.desc"),
            visible: () => this.plugin.settings.enableMeadow,
            control: { type: "slider", key: "grassDensity", min: 0.6, max: 2.0, step: 0.05 },
          },
          {
            name: t("settings.windStrength.name"),
            desc: t("settings.windStrength.desc"),
            visible: () => this.plugin.settings.enableMeadow,
            control: { type: "slider", key: "windStrength", min: 0.2, max: 1.8, step: 0.1 },
          },
          {
            name: t("settings.enableScrollFade.name"),
            desc: t("settings.enableScrollFade.desc"),
            control: { type: "toggle", key: "enableScrollFade" },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.groupTypography"),
        items: [
          {
            name: t("settings.latinFontPreset.name"),
            desc: t("settings.latinFontPreset.desc"),
            control: {
              type: "dropdown",
              key: "latinFontPreset",
              options: buildPresetOptions(LATIN_PRESET_KEYS),
            },
          },
          {
            name: t("settings.latinFontCustom.name"),
            desc: formatCustomFontDesc(
              "settings.latinFontCustom.desc",
              this.plugin.settings.latinFontCustom
            ),
            visible: () => this.plugin.settings.latinFontPreset === "custom",
            control: {
              type: "text",
              key: "latinFontCustom",
              placeholder: t("settings.latinFontCustom.placeholder"),
            },
          },
          {
            name: t("settings.cjkFontPreset.name"),
            desc: t("settings.cjkFontPreset.desc"),
            control: {
              type: "dropdown",
              key: "cjkFontPreset",
              options: buildPresetOptions(CJK_PROSE_PRESET_KEYS),
            },
          },
          {
            name: t("settings.cjkFontCustom.name"),
            desc: formatCustomFontDesc(
              "settings.cjkFontCustom.desc",
              this.plugin.settings.cjkFontCustom
            ),
            visible: () => this.plugin.settings.cjkFontPreset === "custom",
            control: {
              type: "text",
              key: "cjkFontCustom",
              placeholder: t("settings.cjkFontCustom.placeholder"),
            },
          },
          {
            name: t("settings.marginaliaFontPreset.name"),
            desc: t("settings.marginaliaFontPreset.desc"),
            control: {
              type: "dropdown",
              key: "marginaliaFontPreset",
              options: buildPresetOptions(CJK_MARGINALIA_PRESET_KEYS),
            },
          },
          {
            name: t("settings.marginaliaFontCustom.name"),
            desc: formatCustomFontDesc(
              "settings.marginaliaFontCustom.desc",
              this.plugin.settings.marginaliaFontCustom
            ),
            visible: () => this.plugin.settings.marginaliaFontPreset === "custom",
            control: {
              type: "text",
              key: "marginaliaFontCustom",
              placeholder: t("settings.marginaliaFontCustom.placeholder"),
            },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.groupBook"),
        items: [
          {
            name: t("settings.bookPageMode.name"),
            desc: t("settings.bookPageMode.desc"),
            control: {
              type: "dropdown",
              key: "bookPageMode",
              options: {
                auto: t("settings.bookPageMode.auto"),
                single: t("settings.bookPageMode.single"),
                double: t("settings.bookPageMode.double"),
              },
            },
          },
          {
            name: t("settings.bookFontScale.name"),
            desc: t("settings.bookFontScale.desc"),
            control: { type: "slider", key: "bookFontScale", min: 0.7, max: 1.6, step: 0.05 },
          },
          {
            name: t("settings.autoCollapseSidebarsInReader.name"),
            control: { type: "toggle", key: "autoCollapseSidebarsInReader" },
          },
          {
            name: t("settings.bookAnimate.name"),
            desc: t("settings.bookAnimate.desc"),
            control: { type: "toggle", key: "bookAnimate" },
          },
          {
            name: t("settings.bookPageStyle.name"),
            desc: t("settings.bookPageStyle.desc"),
            visible: () => this.plugin.settings.bookAnimate,
            control: {
              type: "dropdown",
              key: "bookPageStyle",
              options: {
                curl: t("settings.bookPageStyle.curl"),
                cover: t("settings.bookPageStyle.cover"),
              },
            },
          },
          {
            name: t("settings.readingFolder.name"),
            desc: t("settings.readingFolder.desc"),
            control: {
              type: "text",
              key: "readingFolder",
              placeholder: t("settings.readingFolder.placeholder"),
            },
          },
          {
            name: t("settings.importFolder.name"),
            desc: t("settings.importFolder.desc"),
            control: {
              type: "text",
              key: "importFolder",
              placeholder: t("settings.importFolder.placeholder"),
            },
          },
          {
            name: t("settings.importOrg.name"),
            desc: t("settings.importOrg.desc"),
            control: {
              type: "dropdown",
              key: "importOrganization",
              options: {
                "book-folder": t("settings.importOrg.bookFolder"),
                "author-folder": t("settings.importOrg.authorFolder"),
                flat: t("settings.importOrg.flat"),
              },
            },
          },
          {
            name: t("settings.shelfViewMode.name"),
            desc: t("settings.shelfViewMode.desc"),
            control: {
              type: "dropdown",
              key: "shelfViewMode",
              options: {
                hybrid: t("shelf.viewDefault"),
                front: t("shelf.viewCover"),
                spine: t("shelf.viewSpine"),
              },
            },
          },
          {
            name: t("settings.shelfMaterial.name"),
            desc: t("settings.shelfMaterial.desc"),
            control: {
              type: "dropdown",
              key: "shelfMaterial",
              options: {
                hinoki: t("shelf.matLightWood"),
                walnut: t("shelf.matDarkWood"),
                paper: t("shelf.matPaper"),
              },
            },
          },
          {
            name: t("settings.showRemainingReadingTime.name"),
            desc: t("settings.showRemainingReadingTime.desc"),
            control: { type: "toggle", key: "showRemainingReadingTime" },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.groupOutlineWriting"),
        items: [
          {
            name: t("settings.tocPosition.name"),
            desc: t("settings.tocPosition.desc"),
            control: {
              type: "dropdown",
              key: "tocPosition",
              options: {
                left: t("settings.tocPosition.left"),
                right: t("settings.tocPosition.right"),
                hidden: t("settings.tocPosition.hidden"),
              },
            },
          },
          {
            name: t("settings.enableAiCitations.name"),
            desc: t("settings.enableAiCitations.desc"),
            control: { type: "toggle", key: "enableAiCitations" },
          },
          {
            name: t("settings.enableBacklinkMarginalia"),
            control: { type: "toggle", key: "enableBacklinkMarginalia" },
          },
          {
            name: t("settings.enableOutlinkPreviewMarginalia"),
            control: { type: "toggle", key: "enableOutlinkPreviewMarginalia" },
          },
          {
            name: t("settings.enableNoteResume"),
            control: { type: "toggle", key: "enableNoteResume" },
          },
          {
            name: t("settings.enableSidenotes.name"),
            desc: t("settings.enableSidenotes.desc"),
            control: { type: "toggle", key: "enableSidenotes" },
          },
          {
            name: t("settings.hideBottomFootnotes.name"),
            desc: t("settings.hideBottomFootnotes.desc"),
            visible: () => this.plugin.settings.enableSidenotes,
            control: { type: "toggle", key: "hideBottomFootnotesWhenFloated" },
          },
          {
            name: t("settings.typewriterMode.name"),
            desc: t("settings.typewriterMode.desc"),
            control: { type: "toggle", key: "typewriterMode" },
          },
          {
            name: t("settings.paragraphFocus.name"),
            desc: t("settings.paragraphFocus.desc"),
            control: { type: "toggle", key: "paragraphFocus" },
          },
        ],
      },
      {
        type: "group",
        heading: t("settings.groupAnnotations"),
        items: [
          {
            name: t("settings.enableReadingAnnotations.name"),
            desc: t("settings.enableReadingAnnotations.desc"),
            control: { type: "toggle", key: "enableReadingAnnotations" },
          },
          {
            name: t("settings.policy"),
            desc: t("settings.policyDesc"),
            control: { type: "dropdown", key: "noteWritePolicy", options: {
              readonly: t("settings.readonly"), sidecar: t("settings.sidecar"), inline: t("settings.inline"),
            } },
          },
          {
            name: t("settings.syncStatus"),
            visible: () => this.plugin.settings.noteWritePolicy === "inline",
            control: { type: "toggle", key: "syncFrontmatterStatus" },
          },
          {
            name: t("settings.digestFolder.name"),
            desc: t("settings.digestFolder.desc"),
            control: {
              type: "text",
              key: "digestFolder",
              placeholder: t("settings.digestFolder.placeholder"),
            },
          },
        ],
      },
    ];
  }

  getControlValue(key: string): unknown {
    const record = this.plugin.settings as unknown as Record<string, unknown>;
    const value = record[key];
    return key === "fpsCap" ||
      key === "bookPageMode" ||
      key === "bookPageStyle" ||
      key === "latinFontPreset" ||
      key === "cjkFontPreset" ||
      key === "marginaliaFontPreset" ||
      key === "shelfViewMode" ||
      key === "shelfMaterial"
      ? String(value)
      : value;
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const normalized = key === "fpsCap" ? Number(value) : value;
    (this.plugin.settings as unknown as Record<string, unknown>)[key] = normalized;
    await this.plugin.saveSettings();
    if (key === "enableMeadow" || key === "fpsCap" || key === "grassDensity" || key === "windStrength") {
      this.plugin.syncMeadow(key === "grassDensity" || key === "windStrength");
    }
    if (key === "autoCollapsePropertiesInReadingView") {
      this.plugin.syncReadingProperties();
    }
    if (["enableNoteResume", "enableBacklinkMarginalia", "enableOutlinkPreviewMarginalia"].includes(key)) {
      this.plugin.syncNoteFeatures();
    }
    if (key === "enableScrollFade") this.plugin.syncScrollFade();
    if (key === "enableSidenotes" || key === "hideBottomFootnotesWhenFloated") {
      this.plugin.syncSidenotes();
      this.plugin.syncLpFootnotes();
    }
    if (
      key === "latinFontPreset" ||
      key === "latinFontCustom" ||
      key === "cjkFontPreset" ||
      key === "cjkFontCustom" ||
      key === "marginaliaFontPreset" ||
      key === "marginaliaFontCustom"
    ) {
      this.plugin.syncTypography();
      this.plugin.syncBookReader();
      if (key.endsWith("FontCustom")) {
        this.refreshDomState();
      }
    }
    if (key === "typewriterMode" || key === "paragraphFocus") this.plugin.syncWritingModes();
    if (key === "tocPosition") {
      this.plugin.syncMarkdownToc();
    }
    if (key === "enableReadingAnnotations") {
      this.plugin.syncReadingAnnotations();
    }
    if (key === "autoCollapseSidebarsInReader") this.plugin.syncReaderSidebars();
    if (key.startsWith("book") || key === "showRemainingReadingTime") this.plugin.syncBookReader();
    if (key === "shelfViewMode" || key === "shelfMaterial" || key === "readingFolder") {
      this.plugin.refreshBookshelfViews();
    }
    if (
      key === "enableMeadow" ||
      key === "enableSidenotes" ||
      key === "bookAnimate" ||
      key === "latinFontPreset" ||
      key === "cjkFontPreset" ||
      key === "marginaliaFontPreset"
    ) {
      this.refreshDomState();
    }
  }
}
