import { Notice, TFile, setIcon, type App, type MarkdownView } from "obsidian";
import { t } from "../i18n";
import { matchFenceLine, stripFrontmatter, type FenceState } from "../reader/markdown-utils";

export interface WikiLinkTarget {
  path: string;
  subpath: string | null;
}

/** Wikilink under `ch` on `line`, or the first inline wikilink on the line, ignoring embeds. */
export function extractWikiLinkAtCursor(line: string, ch?: number): WikiLinkTarget | null {
  const re = /(?<!!)\[\[([^\]|#]+)(?:(#[^\]|]+))?(?:\|[^\]]*)?\]\]/g;
  let first: WikiLinkTarget | null = null;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line)) !== null) {
    const linkPath = match[1].trim();
    if (!linkPath) continue;
    const target: WikiLinkTarget = {
      path: linkPath,
      subpath: match[2] ? match[2].slice(1).trim() || null : null,
    };
    if (!first) first = target;
    if (typeof ch === "number" && ch >= match.index && ch <= match.index + match[0].length) {
      return target;
    }
  }
  return first;
}

/** First inline wikilink target on a line, ignoring embeds/aliases/anchors. */
export function extractFirstWikiLink(line: string): string | null {
  return extractWikiLinkAtCursor(line)?.path ?? null;
}

function cleanExcerptBlock(lines: readonly string[]): string {
  return lines
    .join(" ")
    .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => alias ?? target)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[*_~`=]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** First prose paragraph of a note (or under `heading`) as a compact reference excerpt. */
export function buildReferenceExcerpt(raw: string, maxLen = 240, heading?: string | null): string {
  const body = stripFrontmatter(raw);
  const lines = body.split(/\r?\n/);
  const wantHeading = heading ? heading.replace(/\s+/g, " ").trim().toLowerCase() : null;

  let fence: FenceState | null = null;
  let startIdx = 0;
  if (wantHeading) {
    let found = false;
    for (let i = 0; i < lines.length; i++) {
      const nextFence = matchFenceLine(lines[i], fence);
      if (nextFence !== null) {
        fence = nextFence === "close" ? null : nextFence;
        continue;
      }
      if (fence) continue;
      const hm = lines[i].match(/^ {0,3}#{1,6}\s+(.*)$/);
      if (hm && hm[1].replace(/\s+/g, " ").trim().toLowerCase() === wantHeading) {
        startIdx = i + 1;
        found = true;
        break;
      }
    }
    if (!found) fence = null;
  }

  let currentBlock: string[] = [];
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    const nextFence = matchFenceLine(line, fence);
    if (nextFence !== null) {
      fence = nextFence === "close" ? null : nextFence;
      if (currentBlock.length > 0) {
        const text = cleanExcerptBlock(currentBlock);
        if (text) return text.length > maxLen ? `${text.slice(0, maxLen - 1).trimEnd()}…` : text;
        currentBlock = [];
      }
      continue;
    }
    if (fence) continue;
    if (/^ {0,3}#{1,6}\s+/.test(line) || line.trim() === "") {
      if (currentBlock.length > 0) {
        const text = cleanExcerptBlock(currentBlock);
        if (text) return text.length > maxLen ? `${text.slice(0, maxLen - 1).trimEnd()}…` : text;
        currentBlock = [];
      }
      continue;
    }
    currentBlock.push(line);
  }
  if (currentBlock.length > 0) {
    const text = cleanExcerptBlock(currentBlock);
    if (text) return text.length > maxLen ? `${text.slice(0, maxLen - 1).trimEnd()}…` : text;
  }
  return "";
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
    const cursor = editor.getCursor();
    const link = extractWikiLinkAtCursor(editor.getLine(cursor.line), cursor.ch);
    if (!link) {
      new Notice(t("margRef.noLinkNotice"));
      return false;
    }

    const dest = this.app.metadataCache.getFirstLinkpathDest(link.path, file.path);
    if (!(dest instanceof TFile)) {
      new Notice(t("margRef.missingNotice", { name: link.path }));
      return false;
    }

    const host = view.containerEl.querySelector<HTMLElement>(".markdown-source-view");
    if (!host) return false;
    const requestId = ++this.requestId;
    const excerpt = buildReferenceExcerpt(await this.app.vault.cachedRead(dest), 240, link.subpath);
    if (requestId !== this.requestId) return false;
    return this.render(host, dest, excerpt);
  }

  private render(host: HTMLElement, file: TFile, excerpt: string): boolean {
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

    const titleBtn = card.createEl("button", {
      cls: "wf-marg-ref-title",
      text: file.basename,
      attr: { type: "button" },
    });
    titleBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      void this.app.workspace.getLeaf("split").openFile(file);
    });
    card.createDiv({ cls: "wf-marg-ref-excerpt", text: excerpt || t("margRef.emptyExcerpt") });
    this.card = card;
    this.currentPath = file.path;

    const win = host.ownerDocument.defaultView ?? window;
    if (win.getComputedStyle(card).display === "none") {
      this.clear();
      new Notice(t("margRef.narrowPaneNotice"));
      return false;
    }
    return true;
  }

  clear(): void {
    this.card?.remove();
    this.host?.classList.remove("wf-marg-ref-host");
    this.card = null;
    this.host = null;
    this.currentPath = null;
  }
}
