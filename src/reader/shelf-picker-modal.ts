import { Modal, TFile, TFolder, setIcon, type App } from "obsidian";
import { t } from "../i18n";
import type WaitforitCompanionPlugin from "../main";
import { toBookId } from "../storage";
import { basenameWithoutExt, computeScrollEdgeState } from "./shelf-core";

function bindVerticalListScroll(el: HTMLElement): { sync: () => void; cleanup: () => void } {
  let idleTimer: number | null = null;
  const win = el.ownerDocument.defaultView ?? window;
  const sync = () => {
    const state = computeScrollEdgeState({
      scrollPos: el.scrollTop,
      clientSize: el.clientHeight,
      scrollSize: el.scrollHeight,
    });
    el.classList.toggle("has-scroll-top", state.start);
    el.classList.toggle("has-scroll-bottom", state.end);
  };
  el.addEventListener(
    "scroll",
    () => {
      el.classList.add("is-scrolling");
      if (idleTimer !== null) win.clearTimeout(idleTimer);
      idleTimer = win.setTimeout(() => {
        idleTimer = null;
        el.classList.remove("is-scrolling");
      }, 700);
      sync();
    },
    { passive: true }
  );
  sync();
  win.requestAnimationFrame(() => {
    if (el.isConnected) sync();
  });
  return {
    sync,
    cleanup: () => {
      if (idleTimer !== null) {
        win.clearTimeout(idleTimer);
        idleTimer = null;
      }
    },
  };
}

type PickerTab = "md" | "collections" | "ebooks";

interface PickerCandidate {
  bookId: string;
  title: string;
  subtitle: string;
  badge: string;
}

const EBOOK_EXTENSIONS = new Set(["pdf", "epub", "txt"]);

export class ShelfPickerModal extends Modal {
  private activeTab: PickerTab = "md";
  private query = "";
  private targetShelfId = "";
  private listEl: HTMLDivElement | null = null;
  private listScroll: { sync: () => void; cleanup: () => void } | null = null;
  private tabButtons = new Map<PickerTab, HTMLButtonElement>();

  constructor(
    app: App,
    private readonly plugin: WaitforitCompanionPlugin,
    private readonly onPick: (item: { bookId: string; title: string; shelfId: string }) => void,
    initialTab: PickerTab = "md"
  ) {
    super(app);
    this.activeTab = initialTab;
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.classList.add("wf-bs-picker-modal");
    contentEl.empty();

    const head = contentEl.createDiv({ cls: "wf-bs-picker-head" });
    head.createEl("h2", { cls: "wf-bs-picker-title", text: t("shelf.pickerTitle") });

    const sub = contentEl.createDiv({ cls: "wf-bs-picker-sub" });
    const tabsEl = sub.createDiv({ cls: "wf-bs-tab-strip" });
    const tabs: Array<{ id: PickerTab; label: string }> = [
      { id: "md", label: t("shelf.pickerTabMd") },
      { id: "collections", label: t("shelf.pickerTabCollections") },
      { id: "ebooks", label: t("shelf.pickerTabEbooks") },
    ];
    for (const tab of tabs) {
      const btn = tabsEl.createEl("button", {
        cls: tab.id === this.activeTab ? "wf-bs-ed-tab is-active" : "wf-bs-ed-tab",
        text: tab.label,
        attr: { type: "button" },
      });
      btn.addEventListener("click", () => {
        this.activeTab = tab.id;
        for (const [k, b] of this.tabButtons.entries()) {
          b.classList.toggle("is-active", k === this.activeTab);
        }
        this.renderList();
      });
      this.tabButtons.set(tab.id, btn);
    }

    const shelfWrap = sub.createDiv({ cls: "wf-bs-picker-shelf-wrap" });
    shelfWrap.createSpan({ cls: "wf-bs-picker-shelf-label", text: t("shelf.pickerTargetShelf") });
    const shelfSelect = shelfWrap.createEl("select", { cls: "wf-bs-quiet-select" });
    shelfSelect.createEl("option", { value: "", text: t("shelf.unclassified") });
    for (const s of this.plugin.getShelves()) {
      shelfSelect.createEl("option", { value: s.id, text: s.name });
    }
    shelfSelect.addEventListener("change", () => {
      this.targetShelfId = shelfSelect.value;
    });

    const searchWrap = contentEl.createDiv({ cls: "wf-bs-picker-search" });
    const icon = searchWrap.createSpan({ cls: "wf-bs-search-icon" });
    setIcon(icon, "search");
    const input = searchWrap.createEl("input", {
      cls: "wf-bs-search-input",
      attr: {
        type: "search",
        placeholder: t("shelf.searchPlaceholder"),
        "aria-label": t("shelf.searchPlaceholder"),
      },
    });
    input.addEventListener("input", () => {
      this.query = input.value;
      this.renderList();
    });

    this.listEl = contentEl.createDiv({ cls: "wf-bs-picker-list" });
    this.listScroll = bindVerticalListScroll(this.listEl);
    this.renderList();
    const win = this.containerEl.ownerDocument.defaultView ?? window;
    win.setTimeout(() => input.focus(), 20);
  }

  private collectCandidates(): PickerCandidate[] {
    const out: PickerCandidate[] = [];
    if (this.activeTab === "md") {
      for (const file of this.app.vault.getMarkdownFiles()) {
        out.push({
          bookId: toBookId(file.path, "file"),
          title: file.basename,
          subtitle: file.path,
          badge: "MD",
        });
      }
    } else if (this.activeTab === "collections") {
      const all = this.app.vault.getAllLoadedFiles();
      for (const item of all) {
        if (item instanceof TFolder && item.path) {
          if (!item.children.some((c) => c instanceof TFile && c.extension === "md")) continue;
          out.push({
            bookId: toBookId(item.path, "folder"),
            title: item.name,
            subtitle: item.path,
            badge: t("shelf.badgeFolder"),
          });
        } else if (item instanceof TFile && item.extension.toLowerCase() === "canvas") {
          out.push({ bookId: toBookId(item.path, "canvas"), title: item.basename, subtitle: item.path, badge: t("shelf.badgeCanvas") });
        } else if (item instanceof TFile && item.extension === "md") {
          out.push({
            bookId: toBookId(item.path, "moc"),
            title: item.basename,
            subtitle: item.path,
            badge: t("shelf.badgeMoc"),
          });
        }
      }
    } else {
      for (const file of this.app.vault.getFiles()) {
        const ext = file.extension.toLowerCase();
        if (!EBOOK_EXTENSIONS.has(ext)) continue;
        out.push({
          bookId: toBookId(file.path, "file"),
          title: basenameWithoutExt(file.path),
          subtitle: file.path,
          badge: ext.toUpperCase(),
        });
      }
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }

  private renderList(): void {
    if (!this.listEl) return;
    this.listEl.empty();

    const q = this.query.trim().toLowerCase();
    const items = this.collectCandidates().filter(
      (c) => !q || c.title.toLowerCase().includes(q) || c.subtitle.toLowerCase().includes(q)
    );

    if (items.length === 0) {
      this.listEl.createDiv({ cls: "wf-bs-picker-empty", text: t("shelf.noMatches") });
      this.listScroll?.sync();
      return;
    }

    const slice = items.slice(0, 80);
    for (const item of slice) {
      const exists = Boolean(this.plugin.getBookRecord(item.bookId));
      const row = this.listEl.createEl("button", {
        cls: exists ? "wf-bs-picker-row is-added" : "wf-bs-picker-row",
        attr: { type: "button" },
      });
      const left = row.createDiv({ cls: "wf-bs-picker-row-main" });
      left.createDiv({ cls: "wf-bs-picker-row-title", text: item.title });
      left.createDiv({ cls: "wf-bs-picker-row-sub", text: item.subtitle });

      row.createSpan({
        cls: "wf-bs-engine-tag",
        text: exists ? `${item.badge} · ${t("shelf.alreadyAdded")}` : `${item.badge} · +`,
      });

      row.addEventListener("click", () => {
        this.onPick({ bookId: item.bookId, title: item.title, shelfId: this.targetShelfId });
        this.close();
      });
    }
    this.listScroll?.sync();
  }

  onClose(): void {
    this.listScroll?.cleanup();
    this.listScroll = null;
    this.contentEl.empty();
    this.listEl = null;
    this.tabButtons.clear();
  }
}

export class NewShelfModal extends Modal {
  constructor(
    app: App,
    private readonly onCreate: (name: string) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.classList.add("wf-bs-new-shelf-modal");
    contentEl.empty();

    contentEl.createEl("h2", { cls: "wf-bs-picker-title", text: t("shelf.newCategoryTitle") });

    const input = contentEl.createEl("input", {
      cls: "wf-bs-modal-input",
      attr: {
        type: "text",
        placeholder: t("shelf.newCategoryPlaceholder"),
      },
    });

    const actions = contentEl.createDiv({ cls: "wf-bs-modal-actions" });
    const cancelBtn = actions.createEl("button", {
      cls: "wf-bs-btn-ghost",
      text: t("anno.noteCancel"),
      attr: { type: "button" },
    });
    const saveBtn = actions.createEl("button", {
      cls: "wf-bs-btn-primary",
      text: t("shelf.newCategoryConfirm"),
      attr: { type: "button" },
    });

    const submit = () => {
      const val = input.value.trim();
      if (!val) return;
      this.onCreate(val);
      this.close();
    };

    cancelBtn.addEventListener("click", () => this.close());
    saveBtn.addEventListener("click", submit);
    input.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        evt.preventDefault();
        submit();
      }
    });

    const win = this.containerEl.ownerDocument.defaultView ?? window;
    win.setTimeout(() => input.focus(), 20);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class RemoveFromShelfModal extends Modal {
  constructor(
    app: App,
    private readonly options: {
      title: string;
      fromReadingFolder: boolean;
      readingFolder: string;
      hasHistory: boolean;
      bookmarkCount: number;
    },
    private readonly onConfirm: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    const { title, fromReadingFolder, readingFolder } = this.options;
    modalEl.classList.add("wf-bs-confirm-modal");
    contentEl.empty();

    contentEl.createEl("h2", {
      cls: "wf-bs-picker-title",
      text: t(fromReadingFolder ? "shelf.clearRecordTitle" : "shelf.removeBookTitle", { title }),
    });
    contentEl.createEl("p", {
      cls: "wf-bs-confirm-desc",
      text: fromReadingFolder
        ? [
          t("shelf.autoIncludedNote", { folder: readingFolder }),
          t("shelf.clearRecordDescription"),
          t("shelf.clearRecordRemains"),
          t("shelf.autoIncludedMoveNote"),
        ].join(" ")
        : t("shelf.removeBookDescription"),
    });

    const actions = contentEl.createDiv({ cls: "wf-bs-modal-actions" });
    const cancelBtn = actions.createEl("button", {
      cls: "wf-bs-btn-ghost",
      text: t("anno.noteCancel"),
      attr: { type: "button" },
    });
    const confirmBtn = actions.createEl("button", {
      cls: "wf-bs-btn-ghost wf-bs-danger",
      text: fromReadingFolder ? t("shelf.clearShelfRecord") : t("shelf.removeFromShelf"),
      attr: { type: "button" },
    });

    cancelBtn.addEventListener("click", () => this.close());
    confirmBtn.addEventListener("click", () => {
      this.close();
      this.onConfirm();
    });
    cancelBtn.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class ManageShelvesModal extends Modal {
  private listEl: HTMLDivElement | null = null;
  private listScroll: { sync: () => void; cleanup: () => void } | null = null;

  constructor(
    app: App,
    private readonly plugin: WaitforitCompanionPlugin,
    private readonly onChange?: (createdId?: string) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.classList.add("wf-bs-manage-shelves-modal");
    contentEl.empty();

    contentEl.createEl("h2", { cls: "wf-bs-picker-title", text: t("shelf.manageCategoriesTitle") });

    const createRow = contentEl.createDiv({ cls: "wf-bs-cat-create-row" });
    const createInput = createRow.createEl("input", {
      cls: "wf-bs-modal-input",
      attr: {
        type: "text",
        placeholder: t("shelf.newCategoryPlaceholder"),
        "aria-label": t("shelf.newCategoryPlaceholder"),
      },
    });
    const createBtn = createRow.createEl("button", {
      cls: "wf-bs-btn-primary",
      text: t("shelf.newCategoryConfirm"),
      attr: { type: "button" },
    });

    const submitCreate = () => {
      const val = createInput.value.trim();
      if (!val) return;
      createInput.value = "";
      void this.plugin.addShelfCategory(val).then((created) => {
        this.renderList();
        this.onChange?.(created.id);
      });
    };

    createBtn.addEventListener("click", submitCreate);
    createInput.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        evt.preventDefault();
        submitCreate();
      }
    });

    this.listEl = contentEl.createDiv({ cls: "wf-bs-cat-manage-list" });
    this.listScroll = bindVerticalListScroll(this.listEl);
    this.renderList();

    const actions = contentEl.createDiv({ cls: "wf-bs-modal-actions" });
    const doneBtn = actions.createEl("button", {
      cls: "wf-bs-btn-ghost",
      text: t("reader.tocClose"),
      attr: { type: "button" },
    });
    doneBtn.addEventListener("click", () => this.close());

    const win = this.containerEl.ownerDocument.defaultView ?? window;
    win.setTimeout(() => createInput.focus(), 20);
  }

  private renderList(): void {
    if (!this.listEl) return;
    this.listEl.empty();

    const shelves = this.plugin.getShelves();
    if (shelves.length === 0) {
      this.listEl.createDiv({ cls: "wf-bs-picker-empty", text: t("shelf.noCategoriesYet") });
      this.listScroll?.sync();
      return;
    }

    const counts = new Map<string, number>();
    for (const rec of this.plugin.getRecentBooks()) {
      const sid = rec.shelf?.shelfId;
      if (sid) counts.set(sid, (counts.get(sid) ?? 0) + 1);
    }

    for (const shelf of shelves) {
      const row = this.listEl.createDiv({ cls: "wf-bs-cat-manage-row" });
      const nameInput = row.createEl("input", {
        cls: "wf-bs-cat-name-input",
        attr: {
          type: "text",
          value: shelf.name,
          "aria-label": shelf.name,
        },
      });
      row.createSpan({
        cls: "wf-bs-cat-count",
        text: t("shelf.categoryBookCount", { n: counts.get(shelf.id) ?? 0 }),
      });

      const commitRename = () => {
        const nextName = nameInput.value.trim();
        if (!nextName || nextName === shelf.name) {
          nameInput.value = shelf.name;
          return;
        }
        void this.plugin.renameShelfCategory(shelf.id, nextName).then((ok) => {
          if (ok) this.onChange?.();
        });
      };

      const renameBtn = row.createEl("button", {
        cls: "wf-bs-btn-ghost",
        text: t("shelf.categoryRename"),
        attr: { type: "button" },
      });
      renameBtn.addEventListener("click", commitRename);
      nameInput.addEventListener("keydown", (evt) => {
        if (evt.key === "Enter") {
          evt.preventDefault();
          commitRename();
        }
      });

      const delBtn = row.createEl("button", {
        cls: "wf-bs-btn-ghost wf-bs-danger",
        text: t("shelf.categoryDelete"),
        attr: { type: "button" },
      });
      delBtn.addEventListener("click", () => {
        void this.plugin.deleteShelfCategory(shelf.id).then((ok) => {
          if (ok) {
            this.renderList();
            this.onChange?.();
          }
        });
      });
    }
    this.listScroll?.sync();
  }

  onClose(): void {
    this.listScroll?.cleanup();
    this.listScroll = null;
    this.contentEl.empty();
    this.listEl = null;
  }
}
