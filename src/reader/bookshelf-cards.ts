import { ItemView, Menu, Notice, Platform, setIcon, type WorkspaceLeaf } from "obsidian";
import { t } from "../i18n";
import type WaitforitCompanionPlugin from "../main";
import type { ShelfViewMode } from "../settings";
import type { BookFormat } from "../storage";
import { type ShelfEntry } from "./shelf-core";
import { resolveQuickCoverUrl, type ResolvedBookDetails } from "./shelf-metadata";
import { RemoveFromShelfModal } from "./shelf-picker-modal";

export type InspectorTab = "info" | "toc" | "edit";

const COVER_VARIANTS = ["quarter-cloth", "full-cloth", "monograph"] as const;

export function coverVariantForBook(bookId: string): (typeof COVER_VARIANTS)[number] {
  let hash = 0;
  for (let i = 0; i < bookId.length; i++) {
    hash = (hash * 31 + bookId.charCodeAt(i)) | 0;
  }
  return COVER_VARIANTS[Math.abs(hash) % COVER_VARIANTS.length];
}

export function formatRelativeTime(ts: number): string {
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

export function formatBadgeLabel(entry: ShelfEntry): string {
  switch (entry.format) {
    case "canvas":
      return t("shelf.badgeCanvas");
    case "folder":
      return t("shelf.badgeFolder");
    case "moc":
      return t("shelf.badgeMoc");
    case "md":
      return "MD";
    case "pdf":
      return "PDF";
    case "epub":
      return "EPUB";
    case "txt":
      return "TXT";
    default:
      return entry.format.toUpperCase();
  }
}

export function engineLabel(entry: ShelfEntry): string {
  if (entry.format === "canvas" || entry.format === "folder" || entry.format === "moc") return t("shelf.engineCollection");
  if (entry.format === "md") return t("shelf.engineReader");
  if (entry.format === "pdf") return t("shelf.enginePdf");
  return t("shelf.engineDefault");
}

export function openButtonLabel(entry: ShelfEntry): string {
  if (entry.canOpenInReader) return t("shelf.openInReader");
  if (entry.format === "pdf") return t("shelf.openInPdf");
  return t("shelf.openDefault");
}

export abstract class BookshelfCards extends ItemView {
  protected entries: ShelfEntry[] = [];
  protected selectedId: string | null = null;
  protected openSpineId: string | null = null;
  protected inspectorTab: InspectorTab = "info";
  protected drawerOpen = false;
  protected shelfFilter = "all";
  protected formatFilter: BookFormat | "all" = "all";
  protected query = "";
  protected rootEl: HTMLDivElement | null = null;
  protected mainEl: HTMLDivElement | null = null;
  protected inspectorEl: HTMLElement | null = null;
  protected scrimEl: HTMLDivElement | null = null;
  protected statsEl: HTMLDivElement | null = null;
  protected resizeObserver: ResizeObserver | null = null;
  protected isTabletWidth = false;
  protected isPhoneWidth = false;
  protected readonly detailsCache = new Map<string, ResolvedBookDetails>();
  protected readonly scrollTimers = new Map<HTMLElement, number>();
  protected readonly scrollSyncs = new Map<HTMLElement, () => void>();
  protected lastInspectorBookId: string | null = null;
  protected lastInspectorTab: InspectorTab = "info";
  protected detailsSeq = 0;

  constructor(
    leaf: WorkspaceLeaf,
    protected readonly plugin: WaitforitCompanionPlugin
  ) {
    super(leaf);
  }

  abstract refresh(): void;
  protected abstract selectBook(bookId: string, openDrawerOnNarrow: boolean): void;
  protected renderRecentSection(
    parent: HTMLElement,
    hero: ShelfEntry,
    companions: readonly ShelfEntry[],
    hasRecentDesk: boolean
  ): void {
    const desk = parent.createDiv({ cls: "wf-bs-desk" });
    const deskHead = desk.createDiv({ cls: "wf-bs-desk-head" });
    deskHead.createSpan({
      cls: "wf-bs-kicker",
      text: hasRecentDesk ? t("shelf.recentReading") : t("shelf.featuredPick"),
    });
    deskHead.createSpan({ cls: "wf-bs-desk-tip", text: t("shelf.clickCoverTip") });

    const grid = desk.createDiv({ cls: "wf-bs-desk-grid" });
    const heroWrap = grid.createDiv({ cls: "wf-bs-desk-hero" });
    heroWrap.addEventListener("contextmenu", (evt) => this.openBookContextMenu(hero, evt));

    const coverBtn = heroWrap.createEl("button", {
      cls: hero.bookId === this.selectedId ? "wf-bs-hero-cover is-selected" : "wf-bs-hero-cover",
      attr: { type: "button", "aria-label": hero.title },
    });
    this.renderCoverVisual(coverBtn, hero);
    coverBtn.createDiv({ cls: "wf-bs-ribbon" });
    coverBtn.addEventListener("click", () => {
      this.selectBook(hero.bookId, true);
    });
    coverBtn.addEventListener("contextmenu", (evt) => this.openBookContextMenu(hero, evt));

    const info = heroWrap.createDiv({ cls: "wf-bs-hero-info" });
    info.createEl("h3", { cls: "wf-bs-hero-title", text: hero.title });
    info.createDiv({
      cls: "wf-bs-route",
      text: `${formatBadgeLabel(hero)} · ${engineLabel(hero)}`,
    });
    if (hero.blurb) {
      info.createDiv({ cls: "wf-bs-hero-blurb", text: hero.blurb });
    }

    const progRow = info.createDiv({ cls: "wf-bs-progress-row" });
    const track = progRow.createDiv({ cls: "wf-bs-track" });
    const fill = track.createDiv({ cls: "wf-bs-track-fill" });
    fill.setCssProps({ "--wf-bs-progress": `${hero.progressPct}%` });
    progRow.createSpan({ cls: "wf-bs-progress-text", text: `${hero.progressPct}%` });

    const btnRow = info.createDiv({ cls: "wf-bs-hero-actions" });
    const openBtn = btnRow.createEl("button", {
      cls: "wf-bs-btn-primary",
      text: t("shelf.continueReading"),
      attr: { type: "button" },
    });
    openBtn.addEventListener("click", () => {
      void this.openEntry(hero);
    });

    if (hero.onDesk) {
      const removeDeskBtn = btnRow.createEl("button", {
        cls: "wf-bs-link-btn",
        text: t("shelf.removeFromRecent"),
        attr: { type: "button" },
      });
      removeDeskBtn.addEventListener("click", () => {
        void this.plugin.updateBookShelfMeta(hero.bookId, { onDesk: false }).then(() => {
          this.refresh();
        });
      });
    }

    if (companions.length > 0) {
      const compEl = grid.createDiv({ cls: "wf-bs-companions" });
      for (const comp of companions) {
        const cBtn = compEl.createEl("button", {
          cls: comp.bookId === this.selectedId ? "wf-bs-mini-btn is-selected" : "wf-bs-mini-btn",
          attr: { type: "button" },
        });
        const cCover = cBtn.createDiv({ cls: "wf-bs-mini-cover" });
        this.renderCoverVisual(cCover, comp);
        cBtn.createDiv({ cls: "wf-bs-mini-title", text: comp.title });
        cBtn.createDiv({
          cls: "wf-bs-mini-sub",
          text: `${formatBadgeLabel(comp)} · ${comp.progressPct}%`,
        });
        cBtn.addEventListener("click", () => {
          this.selectBook(comp.bookId, true);
        });
        cBtn.addEventListener("contextmenu", (evt) => this.openBookContextMenu(comp, evt));
      }
    }
  }

  protected renderShelfBook(container: HTMLElement, entry: ShelfEntry, effView: ShelfViewMode): void {
    if (effView === "front") {
      const btn = container.createEl("button", {
        cls: entry.bookId === this.selectedId ? "wf-bs-front-btn is-selected" : "wf-bs-front-btn",
        attr: { type: "button" },
      });
      const coverBox = btn.createDiv({ cls: "wf-bs-front-cover" });
      coverBox.setCssProps({ "--wf-bs-accent": entry.spineColor });
      this.renderCoverVisual(coverBox, entry);
      const thread = coverBox.createDiv({ cls: "wf-bs-cover-thread" });
      const threadFill = thread.createDiv({ cls: "wf-bs-cover-thread-fill" });
      threadFill.setCssProps({ "--wf-bs-progress": `${entry.progressPct}%` });

      const cap = btn.createDiv({ cls: "wf-bs-front-cap" });
      cap.createSpan({ cls: "wf-bs-front-cap-title", text: entry.title });
      const hasCoverImg = Boolean(this.detailsCache.get(entry.bookId)?.coverUrl);
      cap.createSpan({
        cls: "wf-bs-front-cap-meta",
        text: hasCoverImg ? `${formatBadgeLabel(entry)} · ${entry.progressPct}%` : `${entry.progressPct}%`,
      });

      btn.addEventListener("click", () => {
        if (this.selectedId === entry.bookId && !Platform.isMobile) {
          void this.openEntry(entry);
          return;
        }
        this.selectBook(entry.bookId, true);
      });
      btn.addEventListener("contextmenu", (evt) => this.openBookContextMenu(entry, evt));
      return;
    }

    const isOpen = entry.bookId === this.openSpineId;
    const slot = container.createDiv({
      cls: isOpen ? "wf-bs-book3d-slot is-open" : "wf-bs-book3d-slot",
    });
    slot.setCssProps({
      "--wf-bs-bh": `${entry.spineHeight}px`,
      "--wf-bs-bw": `${entry.spineWidth}px`,
      "--wf-bs-spine-bg": entry.spineColor,
    });

    slot.createDiv({
      cls: "wf-bs-spine-tooltip",
      text: `${entry.title} · ${formatBadgeLabel(entry)} · ${entry.progressPct}%`,
    });

    const btn = slot.createEl("button", {
      cls: "wf-bs-book3d-btn",
      attr: { type: "button", "aria-label": entry.title },
    });

    const spine = btn.createDiv({ cls: "wf-bs-book3d-spine" });
    spine.createSpan({ cls: "wf-bs-spine-kind", text: formatBadgeLabel(entry) });
    spine.createSpan({ cls: "wf-bs-spine-title", text: entry.title });
    spine.createSpan({ cls: "wf-bs-spine-pct", text: `${entry.progressPct}%` });

    const front = btn.createDiv({ cls: "wf-bs-book3d-front" });
    front.setCssProps({ "--wf-bs-accent": entry.spineColor });
    this.renderCoverVisual(front, entry);
    const thread = front.createDiv({ cls: "wf-bs-cover-thread" });
    const threadFill = thread.createDiv({ cls: "wf-bs-cover-thread-fill" });
    threadFill.setCssProps({ "--wf-bs-progress": `${entry.progressPct}%` });

    btn.addEventListener("click", () => {
      if (this.openSpineId === entry.bookId && this.selectedId === entry.bookId) {
        void this.openEntry(entry);
        return;
      }
      this.openSpineId = entry.bookId;
      this.selectBook(entry.bookId, true);
    });
    btn.addEventListener("contextmenu", (evt) => this.openBookContextMenu(entry, evt));
  }

  protected openBookContextMenu(entry: ShelfEntry, evt: MouseEvent): void {
    evt.preventDefault();
    evt.stopPropagation();

    const menu = new Menu();
    menu.addItem((item) => item.setTitle(openButtonLabel(entry)).setIcon("book-open").onClick(() => {
      void this.openEntry(entry);
    }));
    menu.addItem((item) => item
      .setTitle(entry.onDesk ? t("shelf.removeFromRecent") : t("shelf.pinToRecent"))
      .setIcon(entry.onDesk ? "pin-off" : "pin")
      .onClick(() => {
        void this.plugin.updateBookShelfMeta(entry.bookId, { onDesk: !entry.onDesk }).then(() => this.refresh());
      }));
    menu.addItem((item) => item.setTitle(t("shelf.editBookDetails")).setIcon("pencil").onClick(() => {
      this.inspectorTab = "edit";
      this.selectBook(entry.bookId, true);
    }));

    const shelves = this.plugin.getShelves();
    if (shelves.length > 0) {
      menu.addSeparator();
      menu.addItem((item) => item.setTitle(t("shelf.categoryLabel")).setIsLabel(true));
      for (const shelf of [{ id: "", name: t("shelf.unclassified") }, ...shelves]) {
        menu.addItem((item) => item.setTitle(shelf.name).setChecked(entry.shelfId === shelf.id).onClick(() => {
          void this.plugin.updateBookShelfMeta(entry.bookId, { shelfId: shelf.id }).then(() => this.refresh());
        }));
      }
    }

    menu.addSeparator();
    if (entry.fromReadingFolder && !entry.hasRecord) {
      menu.addItem((item) => item.setTitle(t("shelf.autoIncludedMenu")).setIcon("folder").setDisabled(true));
    } else {
      menu.addItem((item) => item
        .setTitle(entry.fromReadingFolder ? t("shelf.clearShelfRecord") : t("shelf.removeFromShelf"))
        .setIcon("trash-2")
        .setWarning(true)
        .onClick(() => this.promptRemoveBook(entry)));
    }
    menu.showAtMouseEvent(evt);
  }

  protected promptRemoveBook(entry: ShelfEntry): void {
    new RemoveFromShelfModal(this.app, {
      title: entry.title,
      fromReadingFolder: entry.fromReadingFolder,
      readingFolder: this.plugin.settings.readingFolder.trim(),
      hasHistory: entry.hasHistory,
      bookmarkCount: entry.bookmarkCount,
    }, () => {
      void this.plugin.removeBookFromShelf(entry.bookId).then((removed) => {
        if (removed) {
          if (!entry.fromReadingFolder) {
            this.drawerOpen = false;
          }
          new Notice(entry.fromReadingFolder ? t("shelf.clearedRecordNotice") : t("shelf.removedNotice"));
        }
        this.refresh();
      });
    }).open();
  }

  protected renderAutoIncludedNote(container: HTMLElement, entry: ShelfEntry): void {
    const source = t("shelf.autoIncludedNote", { folder: this.plugin.settings.readingFolder.trim() });
    container.createDiv({
      cls: "wf-bs-insp-auto-note",
      text: entry.hasRecord ? source : `${source} ${t("shelf.autoIncludedMoveNote")}`,
    });
  }

  protected renderCoverVisual(container: HTMLElement, entry: ShelfEntry): void {
    const cached = this.detailsCache.get(entry.bookId);
    const coverUrl =
      cached?.coverUrl ??
      resolveQuickCoverUrl(this.app, entry, this.plugin.getBookRecord(entry.bookId));
    if (coverUrl) {
      container.classList.add("has-cover-img");
      container.createEl("img", {
        cls: "wf-bs-cover-img",
        attr: { src: coverUrl, alt: entry.title },
      });
      if (!container.classList.contains("wf-bs-insp-cover")) {
        const obi = container.createDiv({ cls: "wf-bs-cover-obi" });
        obi.createDiv({ cls: "wf-bs-cover-obi-title", text: entry.title });
        const status = entry.hasHistory ? `${entry.progressPct}%` : t("shelf.unread");
        obi.createDiv({
          cls: "wf-bs-cover-obi-meta",
          text: `${formatBadgeLabel(entry)} · ${status}`,
        });
      }
      return;
    }

    const variant = coverVariantForBook(entry.bookId);
    const typo = container.createDiv({
      cls: "wf-bs-typo-cover",
      attr: { "data-cover-style": variant },
    });
    typo.setCssProps({ "--wf-bs-accent": entry.spineColor });
    typo.createDiv({ cls: "wf-bs-typo-band" });
    typo.createDiv({ cls: "wf-bs-typo-seal", text: formatBadgeLabel(entry) });
    const plate = typo.createDiv({ cls: "wf-bs-typo-plate" });
    plate.createDiv({ cls: "wf-bs-typo-title", text: entry.title });
    plate.createDiv({ cls: "wf-bs-typo-rule" });
    typo.createDiv({
      cls: "wf-bs-typo-foot",
      text: entry.author || formatRelativeTime(entry.lastReadAt),
    });
  }

  protected async openEntry(entry: ShelfEntry, chapterIndex?: number): Promise<void> {
    await this.plugin.openBookById(
      entry.bookId,
      entry.canOpenInReader && typeof chapterIndex === "number" ? { chapterIndex } : undefined
    );
  }
}
