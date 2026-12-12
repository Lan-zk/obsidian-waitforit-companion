import assert from "node:assert/strict";
import test from "node:test";
import esbuild from "esbuild";

async function loadModule(entry) {
  const { outputFiles } = await esbuild.build({
    entryPoints: [new URL(`../${entry}`, import.meta.url).pathname],
    bundle: true, format: "esm", write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);
}

const presets = await loadModule("src/waitforit-presets.ts");
const publish = await loadModule("src/export/publish-css.ts");
const { PropertiesCollapser } = await loadModule("src/reader/properties-collapser.ts");
const { RovingTabStop } = await loadModule("src/reader/roving-tab-stop.ts");

function makeVault(files = {}) {
  const data = new Map(Object.entries(files));
  return {
    data,
    configDir: ".custom",
    adapter: {
      exists: async (path) => data.has(path),
      read: async (path) => data.get(path),
      write: async (path, content) => data.set(path, content),
      process: async (path, change) => data.set(path, change(data.get(path))),
    },
  };
}

test("all presets resolve managed defaults, with independent font and spacing overrides", () => {
  assert.deepEqual(presets.WAITFORIT_PRESETS, [
    "01-kaiti-marginalia-default", "02-songti-marginalia", "03-wenkai-manuscript",
    "04-eink-monochrome", "05-academic-density", "06-drafting-calm",
  ]);
  assert.equal(presets.isWaitforitPreset("constructor"), false);
  assert.deepEqual(presets.companionPresetSettings("03-wenkai-manuscript"), {
    cjkFontPreset: "wenkai", marginaliaFontPreset: "default", bookLineHeight: 1.78, bookMarginScale: 1,
  });
  assert.equal(presets.companionPresetSettings("02-songti-marginalia").marginaliaFontPreset, "songti");
  assert.equal(presets.presetValues("06-drafting-calm")["wf-focus-mode"], true);
  assert.equal(presets.presetValues("05-academic-density")["wf-main-width"], 46);
  assert.equal(presets.companionPresetSettings("05-academic-density").bookMarginScale, 0.5);
});

test("preset switch uses the live plugin, existing data, or an installed plugin's new data", async () => {
  const id = "obsidian-style-settings";
  const path = `.custom/plugins/${id}/data.json`;
  const ink = "waitforit-settings@@e-ink";
  const vault = makeVault({ [path]: '{"other@@setting":true,"waitforit-settings@@custom-pigment":"#123456"}' });
  const app = { vault };
  await presets.writeStyleSettingsPreset(app, "04-eink-monochrome");
  assert.equal(JSON.parse(vault.data.get(path))[ink], true);
  await presets.writeStyleSettingsPreset(app, "05-academic-density");
  const stored = JSON.parse(vault.data.get(path));
  assert.equal(stored[ink], false);
  assert.equal(stored["other@@setting"], true);
  assert.equal(stored["waitforit-settings@@custom-pigment"], "#123456");

  const live = [];
  app.plugins = { plugins: { [id]: {
    settingsManager: { setSettings: async (data) => live.push(data) },
    settingsTab: { rerender: () => live.push("rerender") },
  } } };
  await presets.writeStyleSettingsPreset(app, "04-eink-monochrome");
  assert.equal(live[0][ink], true);
  assert.equal(live[1], "rerender");
  assert.equal(JSON.parse(vault.data.get(path))[ink], false);

  app.vault = makeVault();
  delete app.plugins;
  await presets.writeStyleSettingsPreset(app, "04-eink-monochrome");
  assert.equal(app.vault.data.size, 0);
  app.plugins = { manifests: { [id]: {} } };
  await presets.writeStyleSettingsPreset(app, "04-eink-monochrome");
  assert.equal(JSON.parse(app.vault.data.get(path))[ink], true);
});

test("publish export writes base then enhancement at the vault root and remains repeatable", async () => {
  const vault = makeVault({
    ".custom/themes/Waitforit/publish.css": " \uFEFF.base { color: black; }\n",
    ".custom/snippets/wf-publish-enhance.css": "\n.enhance { color: red; } ",
    "publish.css": "previous CSS",
  });
  const css = await publish.readCombinedPublishCss(vault, "Waitforit");
  assert.equal(css, ".base { color: black; }\n\n.enhance { color: red; }\n");
  await publish.writeCombinedPublishCss(vault, css);
  assert.equal(vault.data.get("publish.css"), css);
  assert.equal(await publish.readCombinedPublishCss(vault, "Waitforit"), css);
  assert.match(await publish.readCombinedPublishCss(vault, "Default"), /standalone paper[\s\S]*\.enhance/);
  assert.equal(await publish.readCombinedPublishCss(makeVault(), "Waitforit"), publish.STANDALONE_PUBLISH_CSS);
});

function classList(...initial) {
  const classes = new Set(initial);
  return {
    contains: (value) => classes.has(value),
    add: (...values) => values.forEach((value) => classes.add(value)),
    remove: (...values) => values.forEach((value) => classes.delete(value)),
    toggle(value, enabled) {
      if (enabled) classes.add(value);
      else classes.delete(value);
    },
  };
}

test("standalone presets remove their previous classes and variables without clearing host classes", () => {
  const props = {};
  const body = {
    classList: classList("wf-no-grain"),
    setCssProps(values) {
      for (const [k, v] of Object.entries(values)) {
        if (v === "") delete props[k]; else props[k] = v;
      }
    },
  };
  const fallback = new presets.PresetFallback();
  fallback.apply(body, "04-eink-monochrome");
  assert.equal(body.classList.contains("e-ink"), true);
  assert.equal(body.classList.contains("wf-no-veil"), true);
  fallback.apply(body, "05-academic-density");
  assert.equal(body.classList.contains("e-ink"), false);
  assert.equal(body.classList.contains("wf-no-grain"), true);
  assert.equal(props["--wf-main-width"], "46rem");
  fallback.apply(body, "");
  assert.equal(body.classList.contains("wf-companion-preset"), false);
  assert.equal(body.classList.contains("wf-no-grain"), true);
  assert.deepEqual(props, {});
});

test("properties only collapse once, preserve manual changes, and restore plugin-owned boxes", () => {
  let observe;
  globalThis.MutationObserver = class {
    constructor(fn) { observe = fn; }
    observe() {}
    takeRecords() { return []; }
    disconnect() {}
  };
  try {
    const closed = "is-collapsed";
    const makeBox = (...initial) => {
      const indicator = { classList: classList(...initial) };
      return { classList: classList(...initial), querySelector: () => indicator, indicator };
    };
    const [manual, untouched, originallyClosed, reclosed, sourceView] =
      [makeBox(), makeBox(), makeBox(closed), makeBox(), makeBox()];
    const boxes = [manual, untouched, originallyClosed, reclosed];
    const root = { querySelectorAll: (selector) => selector.startsWith(".markdown-preview-view")
      ? boxes : [...boxes, sourceView] };
    const collapser = new PropertiesCollapser();
    collapser.collapse(root);
    assert.ok(boxes.every((el) => el.classList.contains(closed) && el.indicator.classList.contains(closed)));
    assert.equal(sourceView.classList.contains(closed), false);
    manual.classList.toggle(closed, false);
    observe([{ target: manual, oldValue: closed }, { target: reclosed, oldValue: "" }]);
    collapser.collapse(root);
    assert.equal(manual.classList.contains(closed), false);
    collapser.restore([root]);
    assert.equal(untouched.classList.contains(closed), false);
    assert.equal(untouched.indicator.classList.contains(closed), false);
    assert.equal(originallyClosed.classList.contains(closed), true);
    assert.equal(reclosed.classList.contains(closed), true);
    collapser.collapse(root);
    assert.equal(manual.classList.contains(closed), true);
  } finally {
    delete globalThis.MutationObserver;
  }
});

test("roving stop skips hidden and disabled controls, wraps, and repairs the tab stop", () => {
  let focused;
  const listeners = new Map();
  const button = () => ({
    tabIndex: 0, hidden: false, disabled: false,
    closest() { return this.hidden ? this : null; },
    getClientRects: () => [1],
    focus() { focused = this; },
  });
  const buttons = [button(), button(), button(), button()];
  const [first, hidden, disabled, last] = buttons;
  hidden.hidden = true;
  disabled.disabled = true;
  const roving = new RovingTabStop({
    addEventListener: (type, fn) => listeners.set(type, fn),
    querySelectorAll: () => buttons,
  });
  const tabStops = () => buttons.filter((entry) => entry.tabIndex === 0);
  assert.deepEqual(tabStops(), [first]);
  const key = (target, value) => {
    let handled = false;
    listeners.get("keydown")({ target, key: value, preventDefault: () => { handled = true; }, stopPropagation() {} });
    return handled;
  };
  assert.equal(key(first, "ArrowLeft"), true);
  assert.equal(focused, last);
  assert.equal(key(last, "ArrowRight"), true);
  assert.equal(focused, first);
  key(first, "End");
  assert.deepEqual(tabStops(), [last]);
  key(last, "Home");
  assert.equal(focused, first);
  assert.equal(key(first, "Enter"), false);
  first.hidden = true;
  roving.ensure();
  assert.deepEqual(tabStops(), [last]);
  last.disabled = true;
  roving.ensure();
  assert.deepEqual(tabStops(), []);
});
