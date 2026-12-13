import { getLinkpath, type MarkdownView, type TFile } from "obsidian";
import type Plugin from "../main";
import { t } from "../i18n";
import { buildReferenceExcerpt } from "../editor/marginalia-reference";
import { matchFenceLine, stripFrontmatter, type FenceState } from "./markdown-utils";
import { extractMentionPassages, MENTION_HOVER_SOURCE } from "./backlinks";

export function collectUniqueOutlinks(markdown: string, limit = 5): string[] {
  const paths = new Set<string>();
  let fence: FenceState | null = null;
  for (const line of stripFrontmatter(markdown).split(/\r?\n/)) {
    const next = matchFenceLine(line, fence);
    if (next !== null) {
      fence = next === "close" ? null : next;
      continue;
    }
    if (fence || /^(?: {4}|\t)/.test(line)) { continue; }
    for (const match of line.replace(/(`+).*?\1/g, "").matchAll(/(?<!!|\\)\[\[([^#|\]]+)(?:[#|][^\]]*)?\]\]/g)) {
      if (paths.size >= limit) { return [...paths]; }
      if (match[1].trim()) { paths.add(match[1].trim()); }
    }
  }
  return [...paths];
}

export function formatBacklinkMarginaliaEntries(passages: readonly { markdown: string; line: number }[]) {
  return passages.map(({ markdown, line }) => ({ line, excerpt: markdown.trim().replace(/\s+/g, " ").slice(0, 240) }));
}

export class LinkMarginaliaController {
  private generation = 0;
  private panels = new Map<HTMLElement, ResizeObserver>();

  constructor(private plugin: Plugin) {}

  clear() {
    this.generation++;
    for (const [panel, observer] of this.panels) {
      observer.disconnect();
      panel.parentElement?.classList.remove("wf-link-marginalia-host");
      panel.remove();
    }
    this.panels.clear();
  }

  async render(view: MarkdownView, host: HTMLElement, file: TFile) {
    const generation = this.generation;
    const { metadataCache, vault, workspace } = this.plugin.app;
    const settings = this.plugin.settings;
    if (host.closest(".print") || !(settings.enableBacklinkMarginalia || settings.enableOutlinkPreviewMarginalia)) { return; }
    const panel = createDiv({ cls: "wf-link-marginalia" });
    const card = (title: string) => {
      const details = panel.createEl("details");
      details.createEl("summary", { text: title });
      return details;
    };
    if (settings.enableBacklinkMarginalia) {
      for (const [path, links] of Object.entries(metadataCache.resolvedLinks)) {
        if (!links[file.path] || path === file.path) { continue; }
        const source = vault.getFileByPath(path);
        const cache = source && metadataCache.getFileCache(source);
        if (!source || !cache) { continue; }
        const raw = await vault.cachedRead(source);
        if (generation !== this.generation) { return; }
        const result = extractMentionPassages(raw, cache, link => metadataCache.getFirstLinkpathDest(getLinkpath(link), path)?.path === file.path);
        if (!result.passages.length && !result.propertyOnly) { continue; }
        const details = card(source.basename);
        const entries = formatBacklinkMarginaliaEntries(result.passages);
        if (result.propertyOnly) { entries.push({ excerpt: t("reader.mentionsFrontmatter"), line: 0 }); }
        for (const { line, excerpt } of entries) {
          const button = details.createEl("button", { text: excerpt });
          button.onclick = () => void view.leaf.openFile(source, { eState: { line } });
          button.onmouseover = event => workspace.trigger("hover-link", {
            event, source: MENTION_HOVER_SOURCE, hoverParent: view, targetEl: button, linktext: path, sourcePath: file.path,
          });
        }
      }
    }
    if (settings.enableOutlinkPreviewMarginalia) {
      for (const path of collectUniqueOutlinks(await vault.cachedRead(file))) {
        const target = metadataCache.getFirstLinkpathDest(path, file.path);
        if (!target || target.extension !== "md") { continue; }
        const excerpt = buildReferenceExcerpt(await vault.cachedRead(target));
        if (generation !== this.generation) { return; }
        card(target.basename).createEl("p", { text: excerpt.match(/^.*?(?:[。！？]|[.!?](?=\s|$))/)?.[0] ?? excerpt });
      }
    }
    if (generation === this.generation && view.file === file && panel.childElementCount && host.isConnected) {
      host.classList.add("wf-link-marginalia-host");
      host.append(panel);
      // Follow the pane breakpoint while preserving manual toggles within each layout.
      let previousWide: boolean | undefined;
      const syncDisclosure = () => {
        const wide = panel.win.getComputedStyle(panel).position === "absolute";
        if (previousWide === wide) { return; }
        previousWide = wide;
        for (const details of panel.querySelectorAll("details")) { details.open = wide; }
      };
      syncDisclosure();
      const observer = new ResizeObserver(syncDisclosure);
      observer.observe(host);
      this.panels.set(panel, observer);
    }
  }
}
