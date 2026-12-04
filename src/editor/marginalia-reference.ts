import { Notice, TFile, setIcon, type App, type MarkdownView } from "obsidian";
import { t } from "../i18n";

/** First inline wikilink target on a line, ignoring embeds/aliases/anchors. */
export function extractFirstWikiLink(line: string): string | null {
  const match = line.match(/(?<!!)\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/);
  return match ? match[1].trim() || null : null;
}

/** First prose paragraph of a note as a compact reference excerpt. */
export function buildReferenceExcerpt(raw: string, maxLen = 240): string {
  const body = raw.replace(/^---[ \t]*\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\n|$)/, "");
  const paragraph = body
    .split(/\n{2,}/)
    .map((block) =>
      block
        .replace(/^ {0,3}#{1,6}\s+.*$/gm, "")
        .replace(/^ {0,3}(?:```|~~~).*$/gm, "")
        .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) =>
          alias ?? target
        )
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/<[^>]+>/g, "")
        .replace(/[*_~`=]/g, "")
        .replace(/\s+/g, " ")
        .trim()
    )
    .find((text) => text.length > 0);
  if (!paragraph) return "";
  return paragraph.length > maxLen ? `${paragraph.slice(0, maxLen - 1).trimEnd()}…` : paragraph;
}

/**
 * Pins one linked note's excerpt in the right margin as a comparison reference.
 * Wide panes only (CSS `@container wf-leaf`); closing or replacing never blocks
 * editor focus because the card lives outside the CodeMirror content.
 */
export class MarginaliaReference {
  private card: HTMLElement | null = null;
  private host: HTMLElement | null = null;
  private currentPath: string | null = null;
  private requestId = 0;

  constructor(private readonly app: App) {}

  get activePath(): string | null {
    return this.currentPath;
  }

  async pinFromView(view: MarkdownView): Promise<boolean> {
    const file = view.file;
    if (!file) return false;
    const editor = view.editor;
    const link = extractFirstWikiLink(editor.getLine(editor.getCursor().line));
    if (!link) {
      new Notice(t("margRef.noLinkNotice"));
      return false;
    }

    const dest = this.app.metadataCache.getFirstLinkpathDest(link, file.path);
    if (!(dest instanceof TFile)) {
      new Notice(t("margRef.missingNotice", { name: link }));
      return false;
    }

    const host = view.containerEl.querySelector<HTMLElement>(".markdown-source-view");
    if (!host) return false;
    const requestId = ++this.requestId;
    const excerpt = buildReferenceExcerpt(await this.app.vault.cachedRead(dest));
    if (requestId !== this.requestId) return false;
    this.render(host, dest, excerpt);
    return true;
  }

  private render(host: HTMLElement, file: TFile, excerpt: string): void {
    this.clear();
    host.classList.add("wf-marg-ref-host");
    this.host = host;

    const card = host.createDiv({ cls: "wf-marg-ref", attr: { role: "complementary" } });
    const head = card.createDiv({ cls: "wf-marg-ref-head" });
    head.createSpan({ cls: "wf-marg-ref-label", text: t("margRef.title") });
    const closeBtn = head.createEl("button", {
      cls: "wf-marg-ref-close",
      attr: { type: "button", "aria-label": t("margRef.close") },
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.clear();
    });

    card.createDiv({ cls: "wf-marg-ref-title", text: file.basename });
    card.createDiv({ cls: "wf-marg-ref-excerpt", text: excerpt || t("margRef.emptyExcerpt") });
    this.card = card;
    this.currentPath = file.path;
  }

  clear(): void {
    this.card?.remove();
    this.host?.classList.remove("wf-marg-ref-host");
    this.card = null;
    this.host = null;
    this.currentPath = null;
  }
}
