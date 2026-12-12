import type { App } from "obsidian";

const SECTION = "waitforit-settings";

// These profiles mirror the theme’s published preset JSON files.
const PROFILES = {
  "01-kaiti-marginalia-default": {
    "wf-focus-mode": false,
    "wf-chrome-solid": false,
    "e-ink": false,
    "wf-no-grain": false,
    "wf-no-veil": false,
    "wf-main-width": 41,
    "wf-margin-width": 12.5,
    "wf-margin-gap": 1.75,
    "wf-fullwidth-max": 68,
    "wf-voice-prose": "wf-prose-default",
    "wf-voice-marginalia": "wf-marginalia-default",
    "line-height-normal": 1.72,
    "wf-no-autospace": false,
    "wf-syntax-mineral": false,
    "wf-tag-stamp": false,
    "wf-task-strike": false,
    "wf-list-guides-always": false,
    "wf-hr-asterism": false,
    "wf-print-single": false,
    "wf-cards-min-width": 13,
    "wf-caption-inline": false,
    "wf-hl-strength": 24,
    "wf-hl-plain-yellow": false,
  },
  "02-songti-marginalia": {
    "wf-voice-prose": "wf-prose-default",
    "wf-voice-marginalia": "wf-marginalia-songti",
    "line-height-normal": 1.74,
    "wf-hr-asterism": true,
  },
  "03-wenkai-manuscript": {
    "wf-voice-prose": "wf-prose-kaiti",
    "wf-voice-marginalia": "wf-marginalia-default",
    "line-height-normal": 1.78,
    "wf-hr-asterism": true,
  },
  "04-eink-monochrome": {
    "e-ink": true,
    "wf-no-grain": true,
    "wf-no-veil": true,
    "wf-chrome-solid": true,
  },
  "05-academic-density": {
    "wf-main-width": 46,
    "wf-caption-inline": true,
    "wf-syntax-mineral": true,
    "wf-tag-stamp": true,
  },
  "06-drafting-calm": {
    "wf-focus-mode": true,
    "wf-voice-prose": "wf-prose-kaiti",
    "wf-voice-marginalia": "wf-marginalia-default",
    "wf-hr-asterism": true,
  },
} as const;

export type WaitforitPreset = keyof typeof PROFILES;
export const WAITFORIT_PRESETS = Object.keys(PROFILES) as WaitforitPreset[];

export function isWaitforitPreset(value: unknown): value is WaitforitPreset {
  return typeof value === "string" && Object.hasOwn(PROFILES, value);
}

export function presetValues(preset: WaitforitPreset) {
  return { ...PROFILES["01-kaiti-marginalia-default"], ...PROFILES[preset] };
}

type SettingValue = string | number | boolean;
const STYLE_SETTINGS = "obsidian-style-settings";

function styleSettingsPlugins(app: App) {
  return (app as App & {
    plugins?: {
      manifests?: Record<string, unknown>;
      plugins?: Record<string, {
        settingsManager?: { setSettings(values: Record<string, SettingValue>): Promise<void> };
        settingsTab?: { rerender(): void };
      }>;
    };
  }).plugins;
}

export function hasLiveStyleSettings(app: App): boolean {
  return Boolean(styleSettingsPlugins(app)?.plugins?.[STYLE_SETTINGS]?.settingsManager);
}

export async function writeStyleSettingsPreset(app: App, preset: WaitforitPreset): Promise<void> {
  const plugins = styleSettingsPlugins(app);
  const plugin = plugins?.plugins?.[STYLE_SETTINGS];
  const values = Object.fromEntries(
    Object.entries(presetValues(preset)).map(([key, value]) => [`${SECTION}@@${key}`, value])
  );

  // Let the running plugin update its in-memory settings, classes, and saved data together.
  if (plugin?.settingsManager) {
    await plugin.settingsManager.setSettings(values);
    plugin.settingsTab?.rerender();
    return;
  }

  const { adapter, configDir } = app.vault;
  const path = `${configDir}/plugins/${STYLE_SETTINGS}/data.json`;
  if (await adapter.exists(path)) {
    await adapter.process(path, (data) => {
      const saved: unknown = JSON.parse(data);
      if (saved !== null && (typeof saved !== "object" || Array.isArray(saved))) {
        throw new Error("Invalid Style Settings data");
      }
      return JSON.stringify({ ...saved, ...values }, null, 2);
    });
  } else if (plugins?.manifests?.[STYLE_SETTINGS]) {
    await adapter.write(path, JSON.stringify(values, null, 2));
  }
}

export function companionPresetSettings(preset: WaitforitPreset) {
  const values = presetValues(preset);
  return {
    cjkFontPreset: values["wf-voice-prose"] === "wf-prose-kaiti" ? "wenkai" : "default",
    marginaliaFontPreset: values["wf-voice-marginalia"] === "wf-marginalia-songti" ? "songti" : "default",
    bookLineHeight: values["line-height-normal"],
    // The reader's margin scale controls its maximum text measure.
    bookMarginScale: preset === "05-academic-density" ? 0.5 : 1,
  } as const;
}

export class PresetFallback {
  private readonly ownedClasses = new WeakMap<HTMLElement, string[]>();
  private readonly cssProps = new WeakMap<HTMLElement, string[]>();

  apply(body: HTMLElement, preset: WaitforitPreset | ""): void {
    this.ownedClasses.get(body)?.forEach((cls) => body.classList.remove(cls));
    this.ownedClasses.delete(body);
    this.clearCssProps(body);
    if (!preset) return;

    const values = presetValues(preset);
    const classes: string[] = [];
    const variables: Record<string, string> = { "--file-line-width": "var(--wf-main-width)" };
    for (const [key, value] of Object.entries(values)) {
      if (key === "wf-focus-mode") {
        continue; // Companion's focus command owns this class.
      }
      if (typeof value === "number") {
        const unit = key === "line-height-normal" ? "" : key === "wf-hl-strength" ? "%" : "rem";
        variables[`--${key}`] = `${value}${unit}`;
      } else if (typeof value === "string") {
        classes.push(value);
      } else if (value) {
        classes.push(key);
      }
    }
    const added = classes.filter((cls) => !body.classList.contains(cls));
    body.classList.add(...added);
    this.ownedClasses.set(body, added);

    body.setCssProps(variables);
    this.cssProps.set(body, Object.keys(variables));
    if (!body.classList.contains("wf-companion-preset")) {
      body.classList.add("wf-companion-preset");
      added.push("wf-companion-preset");
    }
  }

  private clearCssProps(body: HTMLElement): void {
    const names = this.cssProps.get(body);
    if (names) body.setCssProps(Object.fromEntries(names.map((name) => [name, ""])));
    this.cssProps.delete(body);
  }
}
