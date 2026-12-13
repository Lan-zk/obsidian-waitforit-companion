import { remainingReadingLabel } from "./reading-pace";
import { Notice } from "obsidian";
import { t, type MessageKey } from "../i18n";
import { resolveBookDetails } from "./shelf-metadata";
import { ManageShelvesModal, NewShelfModal } from "./shelf-picker-modal";

import { BookshelfCards, type InspectorTab, formatRelativeTime, engineLabel, openButtonLabel } from "./bookshelf-cards";
const SWATCH_OPTIONS: ReadonlyArray<{ hex: string; labelKey: MessageKey }> = [
  { hex: "#546358", labelKey: "shelf.swatchPine" },
  { hex: "#52606e", labelKey: "shelf.swatchSlate" },
  { hex: "#87735b", labelKey: "shelf.swatchOchre" },
  { hex: "#7d564f", labelKey: "shelf.swatchClay" },
  { hex: "#665c6c", labelKey: "shelf.swatchPlum" },
];

export abstract class BookshelfInspector extends BookshelfCards {
  protected abstract syncDrawerState(): void;
  protected abstract syncAllScrollEdges(): void;
  protected abstract bindScrollFeedback(el: HTMLElement, axis: "x" | "y"): void;
  protected renderInspector(): void {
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

}
