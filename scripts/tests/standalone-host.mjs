// Minimal Obsidian host for Chromium. The views, state machines and styles come from Companion.
const namespace = "http://www.w3.org/1999/xhtml";
function createTag(tag, options = {}) {
  const node = document.createElementNS(namespace, tag);
  if (typeof options === "string") {
    options = { cls: options };
  }
  if (options.cls) node.className = [].concat(options.cls).join(" ");
  if (options.text !== undefined) node.textContent = options.text;
  for (const [key, value] of Object.entries(options.attr ?? {})) {
    node.setAttribute(key, String(value));
  }
  return node;
}

Object.assign(HTMLElement.prototype, {
  createEl(tag, options) { return this.appendChild(createTag(tag, options)); },
  createDiv(options) { return this.createEl("div", options); },
  createSpan(options) { return this.createEl("span", options); },
  empty() { this.replaceChildren(); },
  setText(text) { this.textContent = text; },
  setCssProps(values) {
    const elementStyle = this.attributeStyleMap;
    for (const [key, value] of Object.entries(values)) {
      elementStyle.set(key, new CSSUnparsedValue([value]));
    }
  },
  addClass(...names) { this.classList.add(...names); },
  removeClass(...names) { this.classList.remove(...names); },
  toggleClass(name, enabled) { this.classList.toggle(name, enabled); },
  setAttr(key, value) { this.setAttribute(key, value); },
  onWindowMigrated() { return () => {}; },
});
Object.defineProperties(HTMLElement.prototype, {
  win: { get() { return this.ownerDocument.defaultView; } },
  doc: { get() { return this.ownerDocument; } },
});

export class Component {
  register() {}
  registerEvent() {}
  registerDomEvent(node, type, callback, options) { node.addEventListener(type, callback, options); }
  addChild(child) { return child; }
  removeChild(child) { return child; }
  load() {}
  unload() {}
}

export class ItemView extends Component {
  constructor(leaf) {
    super();
    this.leaf = leaf;
    this.app = leaf.app;
    this.containerEl = leaf.containerEl;
    this.headerEl = this.containerEl.createDiv({ cls: "view-header" });
    this.contentEl = this.containerEl.createDiv({ cls: "view-content" });
  }

  addAction(icon, label, handler) {
    const button = this.headerEl.createEl("button", { attr: { "aria-label": label } });
    setIcon(button, icon);
    button.onclick = handler;
    return button;
  }
}
export class MarkdownRenderChild extends Component {}
export class PluginSettingTab {}
export class MarkdownView {}
export class Scope { register() {} }
export class Notice {}
export class Menu {}
export class Modal {}
export class TFolder {}
export class TFile {
  constructor(basename) {
    this.basename = basename;
    this.extension = "md";
    this.path = `Books/${basename}.md`;
    this.stat = { mtime: 100 };
  }
}

export const MarkdownRenderer = {
  async render(_app, source, target) {
    // This fixture uses plain headings and paragraphs. Obsidian owns Markdown rendering.
    for (const block of source.trim().split(/\n\s*\n/)) {
      const heading = /^(#{1,6}) (.*)$/.exec(block);
      target.createEl(heading ? `h${heading[1].length}` : "p", { text: heading?.[2] ?? block });
    }
  },
};

export function setIcon(target) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  const circle = document.createElementNS(ns, "circle");
  circle.setAttribute("cx", "8");
  circle.setAttribute("cy", "8");
  circle.setAttribute("r", "5");
  circle.setAttribute("fill", "currentColor");
  svg.append(circle);
  target.replaceChildren(svg);
}
export const Platform = { isMobile: false, isPhone: false };
export const Keymap = { isModEvent: () => false };
export const normalizePath = (value) => value;
export const getLinkpath = (value) => value.split("#")[0];
export const parseLinktext = (value) => ({ path: getLinkpath(value), subpath: value.slice(getLinkpath(value).length) });
