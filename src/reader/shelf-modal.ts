import { Modal, setIcon, TFile, type App } from "obsidian";
import { t } from "../i18n";
import type WaitforitCompanionPlugin from "../main";
import { buildShelfEntries, filterShelfEntries, type ShelfEntry } from "./shelf-core";

function formatRelativeTime(ts: number): string {
  if (!ts) return t("shelf.unread");
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return t("shelf.justNow");
  if (diffMin < 60) return t("shelf.minutesAgo", { n: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t("shelf.hoursAgo", { n: diffHr });
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return t("shelf.daysAgo", { n: diffDays });
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Minimalist paper-and-ink reading shelf modal powered by `storage.ts` records. */
export class ReadingShelfModal extends Modal {
  private entries: ShelfEntry[] = [];
  private query = "";
  private listEl: HTMLDivElement | null = null;

  constructor(
    app: App,
    private readonly plugin: WaitforitCompanionPlugin,
    private readonly onOpenEntry: (entry: ShelfEntry) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.classList.add("wf-shelf-modal");
    contentEl.empty();

    const head = contentEl.createDiv({ cls: "wf-shelf-head" });
    head.createEl("h2", { cls: "wf-shelf-title", text: t("shelf.title") });

    const searchWrap = contentEl.createDiv({ cls: "wf-shelf-search-wrap" });
    const searchIcon = searchWrap.createSpan({ cls: "wf-shelf-search-icon" });
    setIcon(searchIcon, "search");
    const searchInput = searchWrap.createEl("input", {
      cls: "wf-shelf-search-input",
      attr: {
        type: "search",
        placeholder: t("shelf.searchPlaceholder"),
        "aria-label": t("shelf.searchPlaceholder"),
      },
    });
    searchInput.addEventListener("input", () => {
      this.query = searchInput.value;
      this.renderList();
    });

    this.listEl = contentEl.createDiv({ cls: "wf-shelf-list" });
    this.loadEntries();
    this.renderList();
    window.setTimeout(() => searchInput.focus(), 20);
  }

  private loadEntries(): void {
    const mdFiles = this.app.vault.getMarkdownFiles().map((f) => ({ path: f.path, basename: f.basename }));
    this.entries = buildShelfEntries({
      records: this.plugin.getRecentBooks(),
      vaultFiles: mdFiles,
      readingFolder: this.plugin.settings.readingFolder,
      pathExists: (relPath) => this.app.vault.getAbstractFileByPath(relPath) !== null,
    });
  }

  private renderList(): void {
    if (!this.listEl) return;
    this.listEl.empty();

    const visible = filterShelfEntries(this.entries, this.query);
    if (visible.length === 0) {
      this.listEl.createDiv({
        cls: "wf-shelf-empty",
        text: this.entries.length === 0 ? t("shelf.empty") : t("shelf.noMatches"),
      });
      return;
    }

    for (const item of visible) {
      const row = this.listEl.createEl("button", {
        cls: "wf-shelf-item",
        attr: { type: "button" },
      });
      row.addEventListener("click", () => {
        this.close();
        this.onOpenEntry(item);
      });

      const top = row.createDiv({ cls: "wf-shelf-item-top" });
      top.createSpan({ cls: "wf-shelf-item-title", text: item.title });
      top.createSpan({ cls: "wf-shelf-item-pct", text: `${item.progressPct}%` });

      const sub = row.createDiv({ cls: "wf-shelf-item-sub" });
      sub.createSpan({ cls: "wf-shelf-item-path", text: item.path });
      sub.createSpan({ cls: "wf-shelf-item-time", text: formatRelativeTime(item.lastReadAt) });

      const bar = row.createDiv({ cls: "wf-shelf-progress-track" });
      const fill = bar.createDiv({ cls: "wf-shelf-progress-fill" });
      fill.setCssProps({ "--wf-shelf-progress": `${item.progressPct}%` });
    }
  }

  onClose(): void {
    this.contentEl.empty();
    this.listEl = null;
  }
}

export function resolveFileForShelfEntry(app: App, entry: ShelfEntry): TFile | null {
  const found = app.vault.getAbstractFileByPath(entry.path);
  return found instanceof TFile ? found : null;
}
