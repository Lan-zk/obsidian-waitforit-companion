import { remainingReadingLabel } from "./reading-pace";
import { ItemView, Menu, Notice, Platform, TFile, TFolder, setIcon, type WorkspaceLeaf } from "obsidian";
import { t, type MessageKey } from "../i18n";
import type WaitforitCompanionPlugin from "../main";
import type { ShelfViewMode } from "../settings";
import type { BookFormat } from "../storage";
import {
  buildShelfEntries,
  computeScrollEdgeState,
  filterShelfEntries,
  groupEntriesByShelves,
  type ScrollEdgeState,
  type ShelfEntry,
} from "./shelf-core";
import {
  resolveBookDetails,
  resolveQuickCoverUrl,
  type ResolvedBookDetails,
} from "./shelf-metadata";
import { ManageShelvesModal, NewShelfModal, RemoveFromShelfModal, ShelfPickerModal } from "./shelf-picker-modal";

export const BOOKSHELF_VIEW_TYPE = "waitforit-bookshelf";

type InspectorTab = "info" | "toc" | "edit";

const SWATCH_OPTIONS: ReadonlyArray<{ hex: string; labelKey: MessageKey }> = [
  { hex: "#546358", labelKey: "shelf.swatchPine" },
  { hex: "#52606e", labelKey: "shelf.swatchSlate" },
  { hex: "#87735b", labelKey: "shelf.swatchOchre" },
  { hex: "#7d564f", labelKey: "shelf.swatchClay" },
  { hex: "#665c6c", labelKey: "shelf.swatchPlum" },
];

const COVER_VARIANTS = ["quarter-cloth", "full-cloth", "monograph"] as const;

function coverVariantForBook(bookId: string): (typeof COVER_VARIANTS)[number] {
  let hash = 0;
  for (let i = 0; i < bookId.length; i++) {
    hash = (hash * 31 + bookId.charCodeAt(i)) | 0;
  }
  return COVER_VARIANTS[Math.abs(hash) % COVER_VARIANTS.length];
}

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

function formatBadgeLabel(entry: ShelfEntry): string {
  switch (entry.format) {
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

function engineLabel(entry: ShelfEntry): string {
  if (entry.format === "folder" || entry.format === "moc") return t("shelf.engineCollection");
  if (entry.format === "md") return t("shelf.engineReader");
  if (entry.format === "pdf") return t("shelf.enginePdf");
  return t("shelf.engineDefault");
}

function openButtonLabel(entry: ShelfEntry): string {
  if (entry.canOpenInReader) return t("shelf.openInReader");
  if (entry.format === "pdf") return t("shelf.openInPdf");
  return t("shelf.openDefault");
}

export class BookshelfView extends ItemView {
  private entries: ShelfEntry[] = [];
  private selectedId: string | null = null;
  private openSpineId: string | null = null;
  private inspectorTab: InspectorTab = "info";
  private drawerOpen = false;
  private shelfFilter = "all";
  private formatFilter: BookFormat | "all" = "all";
  private query = "";
  private rootEl: HTMLDivElement | null = null;
  private mainEl: HTMLDivElement | null = null;
  private inspectorEl: HTMLElement | null = null;
  private scrimEl: HTMLDivElement | null = null;
  private statsEl: HTMLDivElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private isTabletWidth = false;
  private isPhoneWidth = false;
  private readonly detailsCache = new Map<string, ResolvedBookDetails>();
  private readonly scrollTimers = new Map<HTMLElement, number>();
  private readonly scrollSyncs = new Map<HTMLElement, () => void>();
  private lastInspectorBookId: string | null = null;
  private lastInspectorTab: InspectorTab = "info";
  private detailsSeq = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: WaitforitCompanionPlugin
  ) {
    super(leaf);
  }

  getViewType(): string {
    return BOOKSHELF_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t("shelf.title");
  }

  getIcon(): string {
    return "library";
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.classList.add("wf-bookshelf-view");
    this.rootEl = this.contentEl.createDiv({ cls: "wf-bs-root" });
    this.setupResizeObserver();
    this.loadEntries();
    this.renderShell();
    this.renderBody();
    this.registerDomEvent(this.contentEl, "keydown", (evt: KeyboardEvent) => {
      if (evt.key === "Escape" && this.drawerOpen) {
        evt.stopPropagation();
        this.drawerOpen = false;
        this.syncDrawerState();
      }
    });
  }

  async onClose(): Promise<void> {
    this.clearScrollTimers();
    this.scrollSyncs.clear();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.contentEl.empty();
    this.rootEl = null;
    this.mainEl = null;
    this.inspectorEl = null;
    this.scrimEl = null;
    this.statsEl = null;
  }

  private clearScrollTimers(onlyDetached = false): void {
    for (const [el, timerId] of this.scrollTimers.entries()) {
      if (onlyDetached && el.isConnected) continue;
      const win = el.ownerDocument.defaultView ?? window;
      win.clearTimeout(timerId);
      this.scrollTimers.delete(el);
    }
    if (onlyDetached) {
      for (const el of this.scrollSyncs.keys()) {
        if (!el.isConnected) {
          this.scrollSyncs.delete(el);
        }
      }
    }
  }

  private syncAllScrollEdges(): void {
    this.clearScrollTimers(true);
    for (const sync of this.scrollSyncs.values()) {
      sync();
    }
  }

  private bindScrollFeedback(
    el: HTMLElement,
    axis: "y" | "x",
    options?: { onState?: (state: ScrollEdgeState) => void }
  ): void {
    const sync = () => {
      const state = computeScrollEdgeState(
        axis === "y"
          ? { scrollPos: el.scrollTop, clientSize: el.clientHeight, scrollSize: el.scrollHeight }
          : { scrollPos: el.scrollLeft, clientSize: el.clientWidth, scrollSize: el.scrollWidth }
      );
      if (axis === "y") {
        el.classList.toggle("has-scroll-top", state.start);
        el.classList.toggle("has-scroll-bottom", state.end);
      } else {
        el.classList.toggle("has-scroll-left", state.start);
        el.classList.toggle("has-scroll-right", state.end);
      }
      options?.onState?.(state);
    };

    this.scrollSyncs.set(el, sync);
    el.addEventListener(
      "scroll",
      () => {
        el.classList.add("is-scrolling");
        const win = el.ownerDocument.defaultView ?? window;
        const prevTimer = this.scrollTimers.get(el);
        if (prevTimer !== undefined) win.clearTimeout(prevTimer);
        const timerId = win.setTimeout(() => {
          this.scrollTimers.delete(el);
          el.classList.remove("is-scrolling");
        }, 700);
        this.scrollTimers.set(el, timerId);
        sync();
      },
      { passive: true }
    );

    sync();
    const win = el.ownerDocument.defaultView ?? window;
    win.requestAnimationFrame(() => {
      if (el.isConnected) sync();
    });
  }

  private setupResizeObserver(): void {
    this.resizeObserver?.disconnect();
    if (!this.rootEl || typeof ResizeObserver === "undefined") return;
    const applyWidth = (width: number) => {
      if (!this.rootEl || width <= 0) return;
      const nextPhone = Platform.isPhone || width <= 540;
      const nextTablet = !nextPhone && width <= 900;
      const modeChanged = nextPhone !== this.isPhoneWidth && this.plugin.settings.shelfViewMode === "hybrid";
      this.isPhoneWidth = nextPhone;
      this.isTabletWidth = nextTablet;
      this.rootEl.classList.toggle("is-phone", nextPhone);
      this.rootEl.classList.toggle("is-tablet", nextTablet);
      if (modeChanged && this.mainEl) {
        const mainScrollTop = this.mainEl.scrollTop;
        const inspectorScrollTop = this.inspectorEl?.scrollTop ?? 0;
        this.renderShell();
        this.renderBody();
        if (this.mainEl) this.mainEl.scrollTop = mainScrollTop;
        if (this.inspectorEl) this.inspectorEl.scrollTop = inspectorScrollTop;
      }
      this.syncAllScrollEdges();
    };
    this.resizeObserver = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width ?? this.rootEl?.clientWidth ?? 0;
      applyWidth(w);
    });
    this.resizeObserver.observe(this.rootEl);
    applyWidth(this.rootEl.clientWidth);
  }

  refresh(): void {
    if (!this.rootEl) return;
    const mainScrollTop = this.mainEl?.scrollTop ?? 0;
    const inspectorScrollTop = this.inspectorEl?.scrollTop ?? 0;
    this.detailsCache.clear();
    this.loadEntries();
    this.renderShell();
    this.renderBody();
    if (this.mainEl) this.mainEl.scrollTop = mainScrollTop;
    if (this.inspectorEl) this.inspectorEl.scrollTop = inspectorScrollTop;
    this.syncAllScrollEdges();
  }

  private loadEntries(): void {
    const mdFiles = this.app.vault.getMarkdownFiles().map((f) => ({ path: f.path, basename: f.basename }));
    this.entries = buildShelfEntries({
      records: this.plugin.getRecentBooks(),
      vaultFiles: mdFiles,
      readingFolder: this.plugin.settings.readingFolder,
      pathExists: (relPath, kind) => {
        const file = this.app.vault.getAbstractFileByPath(relPath);
        if (kind === "folder") return file instanceof TFolder;
        if (kind === "moc") return file instanceof TFile && file.extension === "md";
        return file instanceof TFile;
      },
    });
    if (!this.selectedId || !this.entries.some((e) => e.bookId === this.selectedId)) {
      this.selectedId = this.entries[0]?.bookId ?? null;
    }
    if (!this.openSpineId || !this.entries.some((e) => e.bookId === this.openSpineId)) {
      this.openSpineId = null;
    }
  }

  private getEffectiveViewMode(): ShelfViewMode {
    const mode = this.plugin.settings.shelfViewMode;
    if ((Platform.isPhone || this.isPhoneWidth) && mode === "hybrid") return "front";
    return mode;
  }

  private renderShell(): void {
    if (!this.rootEl) return;
    this.clearScrollTimers();
    this.scrollSyncs.clear();
    this.rootEl.empty();
    this.rootEl.classList.remove("is-main-scrolled");
    this.rootEl.dataset.material = this.plugin.settings.shelfMaterial;
    this.rootEl.classList.toggle("is-phone", Platform.isPhone || this.isPhoneWidth);
    this.rootEl.classList.toggle("is-tablet", !Platform.isPhone && !this.isPhoneWidth && this.isTabletWidth);

    const header = this.rootEl.createDiv({ cls: "wf-bs-header" });
    const titleBlock = header.createDiv({ cls: "wf-bs-title-block" });
    titleBlock.createEl("h1", { cls: "wf-bs-title", text: t("shelf.title") });
    this.statsEl = titleBlock.createDiv({ cls: "wf-bs-stats" });

    const controls = header.createDiv({ cls: "wf-bs-controls" });
    const searchWrap = controls.createDiv({ cls: "wf-bs-search-wrap" });
    const searchIcon = searchWrap.createSpan({ cls: "wf-bs-search-icon" });
    setIcon(searchIcon, "search");
    const searchInput = searchWrap.createEl("input", {
      cls: "wf-bs-search-input",
      attr: {
        type: "search",
        value: this.query,
        placeholder: t("shelf.searchPlaceholder"),
        "aria-label": t("shelf.searchPlaceholder"),
      },
    });
    searchInput.addEventListener("input", () => {
      this.query = searchInput.value;
      this.renderBody({ resetScroll: true });
    });

    const picker = this.contentEl.createEl("input", {
      attr: { type: "file", accept: ".epub,.txt,.fb2", hidden: "" },
    });
    // Keep the picker in the rebuilt header so refreshes discard the old input.
    controls.appendChild(picker);
    picker.addEventListener("change", () => {
      const file = picker.files?.[0];
      picker.value = "";
      if (file) {
        void this.plugin.importBook(file.name, () => file.arrayBuffer());
      }
    });
    const importBtn = controls.createEl("button", {
      cls: "wf-bs-btn-ghost",
      text: `+ ${t("import.pick")}`,
      attr: { type: "button" },
    });
    importBtn.addEventListener("click", () => picker.click());

    const addBtn = controls.createEl("button", {
      cls: "wf-bs-btn-ghost",
      text: `+ ${t("shelf.addToShelf")}`,
      attr: { type: "button" },
    });
    addBtn.addEventListener("click", () => this.openPicker("md"));

    const body = this.rootEl.createDiv({ cls: "wf-bs-body" });
    this.mainEl = body.createDiv({ cls: "wf-bs-main" });
    this.bindScrollFeedback(this.mainEl, "y", {
      onState: (state) => {
        this.rootEl?.classList.toggle("is-main-scrolled", state.start);
      },
    });
    this.scrimEl = body.createDiv({ cls: "wf-bs-scrim" });
    this.scrimEl.addEventListener("click", () => {
      this.drawerOpen = false;
      this.syncDrawerState();
    });
    this.inspectorEl = body.createEl("aside", { cls: "wf-bs-inspector" });
    this.bindScrollFeedback(this.inspectorEl, "y");
  }

  private syncDrawerState(): void {
    this.inspectorEl?.classList.toggle("is-open", this.drawerOpen);
    this.scrimEl?.classList.toggle("is-open", this.drawerOpen);
    const narrow = Platform.isPhone || Platform.isTablet || this.isPhoneWidth || this.isTabletWidth;
    if (this.inspectorEl) {
      if (narrow && this.drawerOpen) {
        this.inspectorEl.setAttribute("role", "dialog");
        this.inspectorEl.setAttribute("aria-modal", "true");
      } else {
        this.inspectorEl.removeAttribute("role");
        this.inspectorEl.removeAttribute("aria-modal");
      }
    }
  }

  private renderBody(options?: { resetScroll?: boolean }): void {
    if (!this.mainEl || !this.statsEl) return;
    const prevScrollTop = options?.resetScroll ? 0 : this.mainEl.scrollTop;
    this.mainEl.empty();

    const shelves = this.plugin.getShelves();
    if (this.shelfFilter !== "all" && !shelves.some((s) => s.id === this.shelfFilter)) {
      this.shelfFilter = "all";
    }
    const deskCount = this.entries.filter((e) => e.onDesk).length;
    this.statsEl.setText(
      t("shelf.statsSummary", {
        books: this.entries.length,
        categories: shelves.length,
        recent: deskCount,
      })
    );

    if (this.entries.length === 0) {
      this.renderEmptyState(this.mainEl);
      this.renderInspector();
      return;
    }

    const effView = this.getEffectiveViewMode();
    const deskBooks = this.entries.filter((e) => e.onDesk);
    const hero = deskBooks[0] ?? this.entries[0];
    const companions = deskBooks.slice(1, 3);

    // Phone horizontal shelf tabs
    const phoneTabs = this.mainEl.createDiv({ cls: "wf-bs-phone-tabs" });
    const allChip = phoneTabs.createEl("button", {
      cls: this.shelfFilter === "all" ? "wf-bs-phone-chip is-active" : "wf-bs-phone-chip",
      text: t("shelf.allCategories"),
      attr: { type: "button" },
    });
    allChip.addEventListener("click", () => {
      this.shelfFilter = "all";
      this.renderBody({ resetScroll: true });
    });
    for (const s of shelves) {
      const chip = phoneTabs.createEl("button", {
        cls: this.shelfFilter === s.id ? "wf-bs-phone-chip is-active" : "wf-bs-phone-chip",
        text: s.name,
        attr: { type: "button" },
      });
      chip.addEventListener("click", () => {
        this.shelfFilter = s.id;
        this.renderBody({ resetScroll: true });
      });
    }
    this.bindScrollFeedback(phoneTabs, "x");
    const activeChip = phoneTabs.querySelector<HTMLElement>(".wf-bs-phone-chip.is-active");
    if (activeChip && phoneTabs.scrollWidth > phoneTabs.clientWidth) {
      activeChip.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    const addFormatSelect = (parentEl: HTMLElement) => {
      const fmtSelect = parentEl.createEl("select", {
        cls: "wf-bs-quiet-select",
        attr: { "aria-label": t("shelf.allFormats") },
      });
      const fmtOptions: Array<{ value: BookFormat | "all"; label: string }> = [
        { value: "all", label: t("shelf.allFormats") },
        { value: "md", label: "Markdown" },
        { value: "folder", label: t("shelf.badgeFolder") },
        { value: "moc", label: t("shelf.badgeMoc") },
        { value: "pdf", label: "PDF" },
        { value: "epub", label: "EPUB" },
        { value: "txt", label: "TXT" },
      ];
      for (const opt of fmtOptions) {
        const el = fmtSelect.createEl("option", { value: opt.value, text: opt.label });
        if (this.formatFilter === opt.value) el.selected = true;
      }
      fmtSelect.addEventListener("change", () => {
        this.formatFilter = fmtSelect.value as BookFormat | "all";
        this.renderBody({ resetScroll: true });
      });
    };

    const addManageCategoriesBtn = (parentEl: HTMLElement) => {
      const btn = parentEl.createEl("button", {
        cls: "wf-bs-link-btn",
        text: shelves.length > 0 ? t("shelf.manageCategories") : `+ ${t("shelf.newCategory")}`,
        attr: { type: "button" },
      });
      btn.addEventListener("click", () => {
        if (shelves.length > 0) {
          new ManageShelvesModal(this.app, this.plugin, () => {
            this.renderBody();
          }).open();
        } else {
          new NewShelfModal(this.app, (name) => {
            void this.plugin.addShelfCategory(name).then(() => {
              this.renderBody();
            });
          }).open();
        }
      });
    };

    const phoneTools = this.mainEl.createDiv({ cls: "wf-bs-phone-tools" });
    addFormatSelect(phoneTools);
    addManageCategoriesBtn(phoneTools);

    // Recent reading section
    if (effView === "spine") {
      const strip = this.mainEl.createDiv({ cls: "wf-bs-resume-strip" });
      strip.createSpan({
        text: t("shelf.resumeSummary", {
          label: t("shelf.lastReadLabel"),
          title: hero.title,
          pct: hero.progressPct,
        }),
      });
      const goBtn = strip.createEl("button", {
        cls: "wf-bs-btn-primary",
        text: t("shelf.continueReading"),
        attr: { type: "button" },
      });
      goBtn.addEventListener("click", () => {
        void this.openEntry(hero);
      });
    } else {
      this.renderRecentSection(this.mainEl, hero, companions, deskBooks.length > 0);
    }

    // Category filter bar
    const shelfBar = this.mainEl.createDiv({ cls: "wf-bs-shelf-bar" });
    const catTabs = shelfBar.createDiv({ cls: "wf-bs-tab-strip" });
    const allBtn = catTabs.createEl("button", {
      cls: this.shelfFilter === "all" ? "wf-bs-ed-tab is-active" : "wf-bs-ed-tab",
      text: t("shelf.allCategories"),
      attr: { type: "button" },
    });
    allBtn.addEventListener("click", () => {
      this.shelfFilter = "all";
      this.renderBody({ resetScroll: true });
    });
    for (const s of shelves) {
      const sBtn = catTabs.createEl("button", {
        cls: this.shelfFilter === s.id ? "wf-bs-ed-tab is-active" : "wf-bs-ed-tab",
        text: s.name,
        attr: { type: "button" },
      });
      sBtn.addEventListener("click", () => {
        this.shelfFilter = s.id;
        this.renderBody({ resetScroll: true });
      });
    }

    const barRight = shelfBar.createDiv({ cls: "wf-bs-shelf-bar-right" });
    addFormatSelect(barRight);
    addManageCategoriesBtn(barRight);

    // Bookcase tiers
    const filtered = filterShelfEntries(this.entries, this.query, this.formatFilter);
    const allGroups = groupEntriesByShelves(
      filtered,
      shelves,
      t("shelf.unclassified"),
      t("shelf.allBooks")
    );
    const visibleGroups =
      this.shelfFilter === "all"
        ? allGroups
        : allGroups.filter((g) => g.id === this.shelfFilter);

    const bookcase = this.mainEl.createDiv({ cls: "wf-bs-bookcase" });
    if (visibleGroups.length === 0) {
      bookcase.createDiv({ cls: "wf-bs-empty-inline", text: t("shelf.noMatches") });
    } else {
      visibleGroups.forEach((group, idx) => {
        const tier = bookcase.createDiv({ cls: "wf-bs-tier" });
        const head = tier.createDiv({ cls: "wf-bs-tier-head" });
        const titleEl = head.createDiv({ cls: "wf-bs-tier-title", text: group.name });
        titleEl.createSpan({ cls: "wf-bs-tier-count", text: ` ${group.items.length}` });

        const itemsEl = tier.createDiv({
          cls: effView === "front" ? "wf-bs-tier-items is-front-mode" : "wf-bs-tier-items",
        });

        for (const item of group.items) {
          this.renderShelfBook(itemsEl, item, effView);
        }

        if (idx === 0) {
          const ghost = itemsEl.createEl("button", {
            cls: "wf-bs-ghost-bookend",
            text: `+ ${t("shelf.addShort")}`,
            attr: { type: "button" },
          });
          ghost.addEventListener("click", () => this.openPicker("md"));
        }

        this.bindScrollFeedback(itemsEl, "x");
        tier.createDiv({ cls: "wf-bs-ledge" });
      });
    }

    this.mainEl.scrollTop = prevScrollTop;
    this.renderInspector();
    this.syncDrawerState();
    this.syncAllScrollEdges();
  }

  private renderRecentSection(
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

  private renderShelfBook(container: HTMLElement, entry: ShelfEntry, effView: ShelfViewMode): void {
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

  private openBookContextMenu(entry: ShelfEntry, evt: MouseEvent): void {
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

  private promptRemoveBook(entry: ShelfEntry): void {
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

  private renderAutoIncludedNote(container: HTMLElement, entry: ShelfEntry): void {
    const source = t("shelf.autoIncludedNote", { folder: this.plugin.settings.readingFolder.trim() });
    container.createDiv({
      cls: "wf-bs-insp-auto-note",
      text: entry.hasRecord ? source : `${source} ${t("shelf.autoIncludedMoveNote")}`,
    });
  }

  private renderCoverVisual(container: HTMLElement, entry: ShelfEntry): void {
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

  private selectBook(bookId: string, openDrawerOnNarrow: boolean): void {
    this.selectedId = bookId;
    if (openDrawerOnNarrow) this.drawerOpen = true;
    this.renderBody();
  }

  private renderInspector(): void {
    if (!this.inspectorEl) return;
    const entry = this.entries.find((e) => e.bookId === this.selectedId) ?? null;
    const nextBookId = entry?.bookId ?? null;
    const sameContext = nextBookId === this.lastInspectorBookId && this.inspectorTab === this.lastInspectorTab;
    const nextScrollTop = sameContext ? this.inspectorEl.scrollTop : 0;
    this.lastInspectorBookId = nextBookId;
    this.lastInspectorTab = this.inspectorTab;

    this.inspectorEl.empty();

    try {
      this.inspectorEl.createDiv({ cls: "wf-bs-drag-handle" });

      const head = this.inspectorEl.createDiv({ cls: "wf-bs-insp-head" });
      head.createSpan({ cls: "wf-bs-kicker", text: t("shelf.detailsTitle") });
      const headRight = head.createDiv({ cls: "wf-bs-insp-head-right" });
      if (entry) {
        headRight.createSpan({ cls: "wf-bs-insp-time", text: formatRelativeTime(entry.lastReadAt) });
      }
      const closeBtn = headRight.createEl("button", {
        cls: "wf-bs-link-btn wf-bs-insp-close",
        text: "×",
        attr: { type: "button", "aria-label": t("reader.tocClose") },
      });
      closeBtn.addEventListener("click", () => {
        this.drawerOpen = false;
        this.syncDrawerState();
      });

      if (!entry) {
        this.inspectorEl.createDiv({ cls: "wf-bs-insp-empty", text: t("shelf.detailsEmpty") });
        return;
      }

    const seq = ++this.detailsSeq;
    const cached = this.detailsCache.get(entry.bookId);
    if (!cached) {
      const record = this.plugin.getBookRecord(entry.bookId);
      void resolveBookDetails(this.app, entry, record).then((details) => {
        if (seq !== this.detailsSeq) return;
        this.detailsCache.set(entry.bookId, details);
        if (
          record &&
          // A pending metadata read must not recreate a record the user cleared.
          this.plugin.getBookRecord(entry.bookId) &&
          (details.extractedBlurb !== record.shelf?.extractedBlurb ||
            details.extractedAuthor !== record.shelf?.extractedAuthor)
        ) {
          void this.plugin.updateBookShelfMeta(entry.bookId, {
            extractedAuthor: details.extractedAuthor,
            extractedBlurb: details.extractedBlurb,
            extractedMtime: details.extractedMtime,
          });
        }
        this.renderInspector();
      });
    }

    const hero = this.inspectorEl.createDiv({ cls: "wf-bs-insp-hero" });
    const cover = hero.createDiv({ cls: "wf-bs-insp-cover" });
    this.renderCoverVisual(cover, entry);

    const heroText = hero.createDiv({ cls: "wf-bs-insp-hero-text" });
    heroText.createEl("h2", { cls: "wf-bs-insp-title", text: entry.title });
    const authorText = cached?.author || entry.author;
    if (authorText) {
      heroText.createDiv({ cls: "wf-bs-insp-author", text: authorText });
    }
    heroText.createSpan({ cls: "wf-bs-engine-tag", text: engineLabel(entry) });

    const tabs = this.inspectorEl.createDiv({ cls: "wf-bs-insp-tabs" });
    const tocCount = cached?.toc.length ?? 0;
    const tabDefs: Array<{ id: InspectorTab; label: string }> = [
      { id: "info", label: t("shelf.tabSummary") },
      { id: "toc", label: tocCount > 0 ? `${t("reader.tocTitle")} (${tocCount})` : t("reader.tocTitle") },
      { id: "edit", label: t("shelf.tabEdit") },
    ];
    for (const def of tabDefs) {
      const btn = tabs.createEl("button", {
        cls: this.inspectorTab === def.id ? "wf-bs-ed-tab is-active" : "wf-bs-ed-tab",
        text: def.label,
        attr: { type: "button" },
      });
      btn.addEventListener("click", () => {
        this.inspectorTab = def.id;
        this.renderInspector();
      });
    }

    if (this.inspectorTab === "info") {
      const blurbText = cached?.blurb || entry.blurb || t("shelf.loadingMeta");
      this.inspectorEl.createDiv({ cls: "wf-bs-insp-blurb", text: blurbText });
      if (cached?.sourceNote) {
        this.inspectorEl.createDiv({ cls: "wf-bs-provenance", text: cached.sourceNote });
      }

      const kv = this.inspectorEl.createDiv({ cls: "wf-bs-meta-kv" });
      const shelfName =
        this.plugin.getShelves().find((s) => s.id === entry.shelfId)?.name ?? t("shelf.unclassified");
      const addKv = (label: string, val: string, wide = false) => {
        const cell = kv.createDiv({ cls: wide ? "wf-bs-kv-cell is-wide" : "wf-bs-kv-cell" });
        cell.createEl("b", { text: label });
        cell.createSpan({ text: val });
      };
      addKv(t("shelf.categoryLabel"), shelfName);
      addKv(t("shelf.progressLabel"), `${entry.progressPct}%`);
      const stats = this.plugin.getBookRecord(entry.bookId)?.stats;
      const remaining = this.plugin.settings.showRemainingReadingTime
        ? remainingReadingLabel(stats?.totalChars, stats?.lastProgressRatio ?? 0, this.plugin.getReadingCpm())
        : null;
      if (remaining) {
        addKv(t("shelf.remainingReadingTime"), remaining);
      }
      addKv(t("shelf.marksLabel"), `${entry.annotationCount} · ${entry.bookmarkCount}`);
      addKv(t("shelf.pathLabel"), entry.path, true);

      const actions = this.inspectorEl.createDiv({ cls: "wf-bs-insp-actions" });
      const openBtn = actions.createEl("button", {
        cls: "wf-bs-btn-primary",
        text: openButtonLabel(entry),
        attr: { type: "button" },
      });
      openBtn.addEventListener("click", () => {
        void this.openEntry(entry);
      });

      const pinBtn = actions.createEl("button", {
        cls: "wf-bs-btn-ghost",
        text: entry.onDesk ? t("shelf.removeFromRecent") : t("shelf.pinToRecent"),
        attr: { type: "button" },
      });
      pinBtn.addEventListener("click", () => {
        void this.plugin.updateBookShelfMeta(entry.bookId, { onDesk: !entry.onDesk }).then(() => {
          this.refresh();
        });
      });

      if (entry.fromReadingFolder) {
        this.renderAutoIncludedNote(actions, entry);
      }
      return;
    }

    if (this.inspectorTab === "toc") {
      if (cached?.sourceNote) {
        this.inspectorEl.createDiv({ cls: "wf-bs-provenance", text: cached.sourceNote });
      }
      const tocList = this.inspectorEl.createDiv({ cls: "wf-bs-toc-list" });
      this.bindScrollFeedback(tocList, "y");
      const items = cached?.toc ?? [];
      if (items.length === 0) {
        tocList.createDiv({ cls: "wf-bs-insp-empty", text: t("shelf.tocUnavailable") });
      } else {
        for (const item of items) {
          const row = tocList.createEl("button", {
            cls: "wf-bs-toc-row",
            attr: { type: "button" },
          });
          row.createSpan({ cls: "wf-bs-toc-label", text: item.label });
          row.createSpan({ cls: "wf-bs-toc-sub", text: item.sub });
          row.addEventListener("click", () => {
            void this.openEntry(entry, item.chapterIndex);
          });
        }
      }
      const openBtn = this.inspectorEl.createEl("button", {
        cls: "wf-bs-btn-primary",
        text: openButtonLabel(entry),
        attr: { type: "button" },
      });
      openBtn.addEventListener("click", () => {
        void this.openEntry(entry);
      });
      return;
    }

    // Edit tab
    const catField = this.inspectorEl.createDiv({ cls: "wf-bs-edit-field" });
    const catHead = catField.createDiv({ cls: "wf-bs-cat-field-head" });
    catHead.createEl("label", { text: t("shelf.categoryLabel"), attr: { for: "wf-bs-edit-cat" } });
    const catTools = catHead.createDiv({ cls: "wf-bs-cat-field-tools" });
    const catNewBtn = catTools.createEl("button", {
      cls: "wf-bs-link-btn",
      text: `+ ${t("shelf.newShort")}`,
      attr: { type: "button" },
    });
    const catManageBtn = catTools.createEl("button", {
      cls: "wf-bs-link-btn",
      text: t("shelf.manageShort"),
      attr: { type: "button" },
    });
    const catSelect = catField.createEl("select", { attr: { id: "wf-bs-edit-cat" } });
    const populateCatOptions = (selectedVal: string) => {
      catSelect.empty();
      catSelect.createEl("option", { value: "", text: t("shelf.unclassified") });
      for (const s of this.plugin.getShelves()) {
        const opt = catSelect.createEl("option", { value: s.id, text: s.name });
        if (s.id === selectedVal) opt.selected = true;
      }
    };
    populateCatOptions(entry.shelfId);
    catNewBtn.addEventListener("click", () => {
      new NewShelfModal(this.app, (name) => {
        void this.plugin.addShelfCategory(name).then((created) => {
          populateCatOptions(created.id);
        });
      }).open();
    });
    catManageBtn.addEventListener("click", () => {
      new ManageShelvesModal(this.app, this.plugin, (createdId) => {
        populateCatOptions(createdId ?? catSelect.value);
      }).open();
    });

    const titleField = this.inspectorEl.createDiv({ cls: "wf-bs-edit-field" });
    titleField.createEl("label", { text: t("shelf.fieldTitle"), attr: { for: "wf-bs-edit-title" } });
    const titleInput = titleField.createEl("input", {
      attr: { id: "wf-bs-edit-title", type: "text", value: entry.title },
    });

    const authorField = this.inspectorEl.createDiv({ cls: "wf-bs-edit-field" });
    authorField.createEl("label", { text: t("shelf.fieldAuthor"), attr: { for: "wf-bs-edit-author" } });
    const authorInput = authorField.createEl("input", {
      attr: { id: "wf-bs-edit-author", type: "text", value: cached?.author || entry.author },
    });

    const coverField = this.inspectorEl.createDiv({ cls: "wf-bs-edit-field" });
    coverField.createEl("label", { text: t("shelf.fieldCover"), attr: { for: "wf-bs-edit-cover" } });
    const coverInput = coverField.createEl("input", {
      attr: {
        id: "wf-bs-edit-cover",
        type: "text",
        value: entry.coverPath,
        placeholder: "Attachments/cover.jpg",
      },
    });

    const blurbField = this.inspectorEl.createDiv({ cls: "wf-bs-edit-field" });
    blurbField.createEl("label", { text: t("shelf.fieldBlurb"), attr: { for: "wf-bs-edit-blurb" } });
    const blurbInput = blurbField.createEl("textarea", { attr: { id: "wf-bs-edit-blurb" } });
    blurbInput.value = cached?.blurb || entry.blurb || "";

    const swatchField = this.inspectorEl.createDiv({ cls: "wf-bs-edit-field" });
    swatchField.createEl("label", { text: t("shelf.fieldColor") });
    const swatchRow = swatchField.createDiv({ cls: "wf-bs-swatch-row" });
    let pickedColor = entry.spineColor;
    const swatchButtons: HTMLButtonElement[] = [];
    for (const swOpt of SWATCH_OPTIONS) {
      const label = t(swOpt.labelKey);
      const isSelected = swOpt.hex === pickedColor;
      const sw = swatchRow.createEl("button", {
        cls: isSelected ? "wf-bs-swatch is-active" : "wf-bs-swatch",
        attr: {
          type: "button",
          "aria-label": label,
          "aria-pressed": isSelected ? "true" : "false",
          title: label,
        },
      });
      sw.setCssProps({ "--wf-bs-swatch": swOpt.hex });
      sw.addEventListener("click", () => {
        pickedColor = swOpt.hex;
        for (const b of swatchButtons) {
          b.classList.remove("is-active");
          b.setAttribute("aria-pressed", "false");
        }
        sw.classList.add("is-active");
        sw.setAttribute("aria-pressed", "true");
        const previewTypo = cover.querySelector<HTMLElement>(".wf-bs-typo-cover");
        previewTypo?.setCssProps({ "--wf-bs-accent": swOpt.hex });
      });
      swatchButtons.push(sw);
    }

    const editBtns = this.inspectorEl.createDiv({ cls: "wf-bs-edit-actions" });
    const saveBtn = editBtns.createEl("button", {
      cls: "wf-bs-btn-primary",
      text: t("anno.noteSave"),
      attr: { type: "button" },
    });
    saveBtn.addEventListener("click", () => {
      void this.plugin
        .updateBookShelfMeta(entry.bookId, {
          shelfId: catSelect.value,
          customTitle: titleInput.value.trim(),
          customAuthor: authorInput.value.trim(),
          customCoverPath: coverInput.value.trim(),
          customBlurb: blurbInput.value.trim(),
          spineColor: pickedColor,
        })
        .then(() => {
          this.inspectorTab = "info";
          new Notice(t("shelf.savedNotice"));
          this.refresh();
        });
    });

    if (entry.fromReadingFolder && !entry.hasRecord) {
      this.renderAutoIncludedNote(this.inspectorEl, entry);
      return;
    }

    const removeBtn = editBtns.createEl("button", {
      cls: "wf-bs-btn-ghost wf-bs-danger",
      text: entry.fromReadingFolder ? t("shelf.clearShelfRecord") : t("shelf.removeFromShelf"),
      attr: { type: "button" },
    });
    removeBtn.addEventListener("click", () => this.promptRemoveBook(entry));
    } finally {
      this.inspectorEl.scrollTop = nextScrollTop;
      this.syncAllScrollEdges();
    }
  }

  private renderEmptyState(parent: HTMLElement): void {
    const wrap = parent.createDiv({ cls: "wf-bs-empty-study" });
    wrap.createEl("h2", { text: t("shelf.emptyHeadline") });
    wrap.createEl("p", { text: t("shelf.emptySub") });

    const cards = wrap.createDiv({ cls: "wf-bs-empty-cards" });
    const c1 = cards.createEl("button", { cls: "wf-bs-empty-card", attr: { type: "button" } });
    c1.createEl("strong", { text: t("shelf.emptyCardMdTitle") });
    c1.createSpan({ text: t("shelf.emptyCardMdDesc") });
    c1.addEventListener("click", () => this.openPicker("md"));

    const c2 = cards.createEl("button", { cls: "wf-bs-empty-card", attr: { type: "button" } });
    c2.createEl("strong", { text: t("shelf.emptyCardEbookTitle") });
    c2.createSpan({ text: t("shelf.emptyCardEbookDesc") });
    c2.addEventListener("click", () => this.openPicker("ebooks"));
  }

  private openPicker(tab: "md" | "collections" | "ebooks"): void {
    new ShelfPickerModal(
      this.app,
      this.plugin,
      (picked) => {
        void this.plugin
          .addBookToShelf(picked.bookId, picked.title, picked.shelfId)
          .then(() => {
            this.selectedId = picked.bookId;
            this.refresh();
          });
      },
      tab
    ).open();
  }

  private async openEntry(entry: ShelfEntry, chapterIndex?: number): Promise<void> {
    await this.plugin.openBookById(
      entry.bookId,
      entry.canOpenInReader && typeof chapterIndex === "number" ? { chapterIndex } : undefined
    );
  }
}
