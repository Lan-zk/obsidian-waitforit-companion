import { Platform, TFile, TFolder, setIcon } from "obsidian";
import { t } from "../i18n";
import type { ShelfViewMode } from "../settings";
import type { BookFormat } from "../storage";
import { buildShelfEntries, computeScrollEdgeState, filterShelfEntries, groupEntriesByShelves, pickReadingNowEntries, type ScrollEdgeState } from "./shelf-core";
import { ManageShelvesModal, NewShelfModal, ShelfPickerModal } from "./shelf-picker-modal";

import { BookshelfInspector } from "./bookshelf-inspector";
export const BOOKSHELF_VIEW_TYPE = "waitforit-bookshelf";

export class BookshelfView extends BookshelfInspector {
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

  protected syncAllScrollEdges(): void {
    this.clearScrollTimers(true);
    for (const sync of this.scrollSyncs.values()) {
      sync();
    }
  }

  protected bindScrollFeedback(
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
    const bookFiles = this.app.vault.getFiles().filter(f => f.extension === "md" || f.extension.toLowerCase() === "canvas").map((f) => ({ path: f.path, basename: f.basename }));
    this.entries = buildShelfEntries({
      records: this.plugin.getRecentBooks(),
      vaultFiles: bookFiles,
      readingFolder: this.plugin.settings.readingFolder,
      pathExists: (relPath, kind) => {
        const file = this.app.vault.getAbstractFileByPath(relPath);
        if (kind === "folder") return file instanceof TFolder;
        if (kind === "canvas") { return file instanceof TFile && file.extension.toLowerCase() === "canvas"; }
        if (kind === "moc") return file instanceof TFile && file.extension === "md";
        return file instanceof TFile;
      },
      isBookEmpty: (relPath, kind) => {
        if (kind !== "folder") return false;
        const folder = this.app.vault.getAbstractFileByPath(relPath);
        return !(folder instanceof TFolder) || !folder.children.some((c) => c instanceof TFile && c.extension === "md");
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

  protected syncDrawerState(): void {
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
    const { hero, companions, hasRecentDesk } = pickReadingNowEntries(this.entries);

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
        { value: "canvas", label: t("shelf.badgeCanvas") },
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
    if (hero) {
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
        this.renderRecentSection(this.mainEl, hero, companions, hasRecentDesk);
      }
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

  protected selectBook(bookId: string, openDrawerOnNarrow: boolean): void {
    this.selectedId = bookId;
    if (openDrawerOnNarrow) this.drawerOpen = true;
    this.renderBody();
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

}
