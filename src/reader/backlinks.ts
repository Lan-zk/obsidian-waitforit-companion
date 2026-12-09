import { getLinkpath, Keymap, MarkdownRenderer, type App, type CachedMetadata, type Component, type Pos, type TFile } from "obsidian";
import { t } from "../i18n";
import type { BookSource } from "./book-source";

export const MENTION_HOVER_SOURCE = "waitforit-linked-mentions";

export function withoutEmbeds(markdown: string): string {
  return markdown.replace(/!\[\[/g, "[[").replace(/!\[([^\]\n]*)\](?=\(|\[)/g, "[$1]");
}

export function extractMentionPassages(
  raw: string, cache: CachedMetadata, matches: (link: string) => boolean
): { passages: { markdown: string; line: number }[]; propertyOnly: boolean } {
  const links = [...(cache.links ?? []), ...(cache.embeds ?? [])]
    .filter((link) => matches(link.link))
    .sort((a, b) => a.position.start.offset - b.position.start.offset);
  const contains = (block: Pos, link: Pos) =>
    block.start.offset <= link.start.offset && link.end.offset <= block.end.offset;
  const seen = new Set<number>();
  const passages: { markdown: string; line: number }[] = [];
  const lines = raw.split(/\r?\n/);
  for (const { position } of links) {
    const item = cache.listItems?.reduce<Pos | undefined>((inner, candidate) => {
      const next = candidate.position;
      return contains(next, position) && (!inner || contains(inner, next)) ? next : inner;
    }, undefined);
    const block = item ?? cache.sections?.find((section) => contains(section.position, position))?.position;
    const line = position.start.line;
    const start = block?.start.offset ?? position.start.offset;
    if (seen.has(start)) continue;
    seen.add(start);
    let markdown = block ? raw.slice(start, block.end.offset) : lines[line] ?? "";
    if (markdown.length > 2000) {
      markdown = lines.slice(Math.max(block?.start.line ?? line, line - 2),
        Math.min(block?.end.line ?? line, line + 2) + 1).join("\n");
    }
    if (markdown.trim()) {
      passages.push({ markdown: withoutEmbeds(markdown), line });
    }
  }
  return {
    passages,
    propertyOnly: links.length === 0 && Boolean(cache.frontmatterLinks?.some((link) => matches(link.link))),
  };
}

export function balanceMentionColumns(cards: readonly (readonly { markdown: string }[])[]): number[] {
  const heights = [0, 0];
  return cards.map((passages) => {
    const column = heights[0] <= heights[1] ? 0 : 1;
    heights[column] += 80 + passages.reduce((sum, passage) => sum + 40 + passage.markdown.length, 0);
    return column;
  });
}

export function layoutMentionColumns(content: HTMLElement, wide: boolean): void {
  const list = content.querySelector<HTMLElement>(".wf-reader-mentions-list");
  if (!list || list.classList.contains("wf-reader-mentions-wide") === wide) return;
  const cards = [...list.querySelectorAll<HTMLElement>(".wf-reader-mention-card")];
  list.classList.toggle("wf-reader-mentions-wide", wide);
  if (wide) {
    const columns = [list.createDiv({ cls: "wf-reader-mention-column" }), list.createDiv({ cls: "wf-reader-mention-column" })];
    for (const card of cards) {
      columns[Number(card.dataset.wfMentionColumn)].append(card);
    }
  } else {
    cards.sort((a, b) => Number(a.dataset.wfMentionOrder) - Number(b.dataset.wfMentionOrder));
    list.replaceChildren(...cards);
  }
}

export async function renderLinkedMentionsSection(params: {
  app: App;
  contentEl: HTMLElement;
  source: BookSource;
  component: Component;
  isStale: () => boolean;
  onOpenMention: (file: TFile, line?: number) => void;
}): Promise<void> {
  const { app, contentEl, source, component, isStale, onOpenMention } = params;
  const targets = new Set(source.getFiles().map((file) => file.path));
  if (source.primaryFile) {
    targets.add(source.primaryFile.path);
  }
  const { metadataCache, vault, workspace } = app;
  const cards: { file: TFile; passages: ReturnType<typeof extractMentionPassages>["passages"] }[] = [];
  const properties: TFile[] = [];
  for (const path of Object.keys(metadataCache.resolvedLinks).sort((a, b) => a.localeCompare(b))) {
    if (targets.has(path) || !Object.keys(metadataCache.resolvedLinks[path]).some((dest) => targets.has(dest))) continue;
    const file = vault.getFileByPath(path);
    const cache = file && metadataCache.getFileCache(file);
    if (!file || !cache) continue;
    const matches = (link: string) => targets.has(metadataCache.getFirstLinkpathDest(getLinkpath(link), path)?.path ?? "");
    const result = extractMentionPassages(await vault.cachedRead(file), cache, matches);
    if (isStale()) return;
    if (result.passages.length) {
      cards.push({ file, passages: result.passages });
    } else if (result.propertyOnly) {
      properties.push(file);
    }
  }
  if (!cards.length && !properties.length) return;

  const names = new Map<string, number>();
  for (const file of [...cards.map((card) => card.file), ...properties]) {
    names.set(file.basename, (names.get(file.basename) ?? 0) + 1);
  }
  const fileLabel = (file: TFile) => names.get(file.basename) === 1 ? file.basename : file.path;
  const box = contentEl.createDiv({ cls: "wf-reader-mentions" });
  box.createEl("h2", { cls: "wf-reader-mentions-title", text: t("reader.linkedMentions") });
  const list = box.createDiv({ cls: "wf-reader-mentions-list" });
  const columns = balanceMentionColumns(cards.map((card) => card.passages));
  for (const [index, { file, passages }] of cards.entries()) {
    const card = list.createEl("article", {
      cls: "wf-reader-mention-card",
      attr: { "data-wf-mention-order": String(index), "data-wf-mention-column": String(columns[index]) },
    });
    for (const [passageIndex, passage] of passages.entries()) {
      const excerpt = card.createDiv({ cls: "wf-reader-mention-passage" });
      const open = excerpt.createEl("button", {
        cls: "wf-reader-mention-open",
        text: passageIndex === 0 ? fileLabel(file) : t("reader.mentionLine", { n: passage.line + 1 }),
        attr: {
          type: "button",
          "aria-label": `${fileLabel(file)} · ${t("reader.mentionLine", { n: passage.line + 1 })}`,
        },
      });
      open.addEventListener("click", (event) => {
        event.stopPropagation();
        onOpenMention(file, passage.line);
      });
      const body = excerpt.createDiv({ cls: "wf-reader-mention-excerpt" });
      await MarkdownRenderer.render(app, passage.markdown, body, file.path, component);
      if (isStale()) return;
      for (const link of body.querySelectorAll<HTMLAnchorElement>("a.internal-link")) {
        const linktext = link.dataset.href ?? link.getAttribute("href") ?? "";
        link.classList.toggle("wf-reader-mention-self", targets.has(
          metadataCache.getFirstLinkpathDest(getLinkpath(linktext), file.path)?.path ?? ""
        ));
        link.addEventListener("mouseover", (event) => {
          workspace.trigger("hover-link", {
            event, source: MENTION_HOVER_SOURCE, hoverParent: component, targetEl: link,
            linktext, sourcePath: file.path,
          });
        });
      }
      body.addEventListener("click", (event) => {
        event.stopPropagation();
        const target = event.target as Element | null;
        const link = target?.closest?.<HTMLAnchorElement>("a");
        if (link?.classList.contains("internal-link")) {
          event.preventDefault();
          void workspace.openLinkText(link.dataset.href ?? link.getAttribute("href") ?? "", file.path, Keymap.isModEvent(event));
        } else if (!link && body.win.getSelection()?.isCollapsed !== false) {
          onOpenMention(file, passage.line);
        }
      });
    }
  }
  if (properties.length) {
    const row = box.createDiv({ cls: "wf-reader-mention-properties" });
    row.createSpan({ text: t("reader.mentionsFrontmatter") });
    for (const file of properties) {
      const button = row.createEl("button", {
        cls: "wf-reader-mention-open", text: fileLabel(file), attr: { type: "button" },
      });
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        onOpenMention(file);
      });
    }
  }
}
