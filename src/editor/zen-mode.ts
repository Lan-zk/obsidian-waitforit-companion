import {
  FuzzySuggestModal,
  MarkdownView,
  Modal,
  Notice,
  Platform,
  TFile,
  type App,
  type WorkspaceLeaf,
} from "obsidian";
import { t } from "../i18n";
import type WaitforitCompanionPlugin from "../main";
import { applySidebarState, type SidebarState } from "../reader/immersive";
import {
  findSelectedTextEndPosition,
  isEscBlockedByUi,
  planZenExit,
  type ZenExitLeafInfo,
} from "./zen-core";

interface ZenSession {
  doc: Document;
  win: Window;
  leaves: WorkspaceLeaf[];
  createdLeaves: Set<WorkspaceLeaf>;
  modifiedPaths: Set<string>;
  createdPaths: Set<string>;
  sessionTypewriter: boolean;
  sessionParaFocus: boolean;
  wasFocusMode: boolean;
  internalTransition: boolean;
  sidebarPrev?: SidebarState;
  pendingReadingSelection?: { leaf: WorkspaceLeaf; text: string; hintLine?: number };
  cleanupFns: Array<() => void>;
}

interface PickerItem {
  kind: "open-leaf" | "file" | "new-note";
  label: string;
  file?: TFile;
  leaf?: WorkspaceLeaf;
}

class ZenNotePickerModal extends FuzzySuggestModal<PickerItem> {
  private readonly items: PickerItem[];
  private readonly onPick: (item: PickerItem) => void;

  constructor(app: App, items: PickerItem[], placeholder: string, onPick: (item: PickerItem) => void) {
    super(app);
    this.items = items;
    this.onPick = onPick;
    this.setPlaceholder(placeholder);
  }

  getItems(): PickerItem[] {
    return this.items;
  }

  getItemText(item: PickerItem): string {
    return item.label;
  }

  onChooseItem(item: PickerItem): void {
    this.onPick(item);
  }
}

class ZenNewNoteModal extends Modal {
  private readonly defaultFolder: string;
  private readonly onCreate: (file: TFile) => void;

  constructor(app: App, defaultFolder: string, onCreate: (file: TFile) => void) {
    super(app);
    this.defaultFolder = defaultFolder;
    this.onCreate = onCreate;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("wf-zen-new-note-modal");

    contentEl.createEl("h3", { text: t("zen.newNoteTitle") });

    const nameWrap = contentEl.createDiv({ cls: "wf-zen-field" });
    nameWrap.createEl("label", { text: t("zen.newNoteNameLabel") });
    const nameInput = nameWrap.createEl("input", {
      type: "text",
      placeholder: t("zen.newNoteNamePlaceholder"),
    });

    const folderWrap = contentEl.createDiv({ cls: "wf-zen-field" });
    folderWrap.createEl("label", { text: t("zen.newNoteFolderLabel") });
    const folderInput = folderWrap.createEl("input", {
      type: "text",
      value: this.defaultFolder,
      placeholder: t("zen.newNoteFolderPlaceholder"),
    });

    const actions = contentEl.createDiv({ cls: "wf-zen-modal-actions" });
    const cancelBtn = actions.createEl("button", { text: t("common.cancel") });
    const createBtn = actions.createEl("button", {
      text: t("zen.newNoteConfirm"),
      cls: "mod-cta",
    });

    cancelBtn.addEventListener("click", () => this.close());

    const submit = async () => {
      const rawName = nameInput.value.trim();
      if (!rawName) return;
      const fileName = rawName.endsWith(".md") ? rawName : `${rawName}.md`;
      const folder = folderInput.value.trim().replace(/^\/+|\/+$/g, "");
      const targetPath = folder ? `${folder}/${fileName}` : fileName;

      try {
        if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
          await this.app.vault.createFolder(folder);
        }
        const existing = this.app.vault.getAbstractFileByPath(targetPath);
        const file =
          existing instanceof TFile
            ? existing
            : await this.app.vault.create(targetPath, "");
        this.close();
        this.onCreate(file);
      } catch {
        new Notice(t("zen.newNoteFailed"));
      }
    };

    createBtn.addEventListener("click", () => void submit());
    nameInput.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        evt.preventDefault();
        void submit();
      }
    });
    nameInput.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class ZenModeController {
  private readonly sessions = new Map<Document, ZenSession>();
  private readonly paraFocusActions = new WeakMap<MarkdownView, HTMLElement>();
  private readonly splitActions = new WeakMap<MarkdownView, HTMLElement>();
  private readonly closePaneActions = new WeakMap<MarkdownView, HTMLElement>();
  private readonly exitActions = new WeakMap<MarkdownView, HTMLElement>();
  private readonly actionElements = new Set<HTMLElement>();

  constructor(private readonly plugin: WaitforitCompanionPlugin) {}

  isActiveInDoc(doc: Document): boolean {
    return this.sessions.has(doc);
  }

  isActiveAnywhere(): boolean {
    return this.sessions.size > 0;
  }

  getSessionForDoc(doc: Document): ZenSession | undefined {
    return this.sessions.get(doc);
  }

  getLeafCountInDoc(doc: Document): number {
    return this.sessions.get(doc)?.leaves.length ?? 0;
  }

  toggle(leaf: WorkspaceLeaf): void {
    const doc = leaf.view.containerEl.ownerDocument;
    if (this.sessions.has(doc)) {
      this.exit(doc);
      return;
    }
    this.enter(leaf);
  }

  enter(leaf: WorkspaceLeaf, secondLeaf?: WorkspaceLeaf): void {
    if (Platform.isMobile) return;
    if (!(leaf.view instanceof MarkdownView)) return;

    const doc = leaf.view.containerEl.ownerDocument;
    const win = doc.defaultView ?? window;
    if (this.sessions.has(doc)) return;

    const anchorRatio = this.captureScrollRatio(leaf);
    const leaves: WorkspaceLeaf[] = [leaf];
    if (
      secondLeaf &&
      secondLeaf !== leaf &&
      secondLeaf.view instanceof MarkdownView &&
      secondLeaf.view.containerEl.ownerDocument === doc
    ) {
      leaves.push(secondLeaf);
    }

    const wasFocusMode = doc === document && this.plugin.isFocusMode();
    if (wasFocusMode) {
      this.plugin.setFocusMode(false);
    }

    let sidebarPrev: SidebarState | undefined;
    if (doc === document) {
      const { leftSplit, rightSplit } = this.plugin.app.workspace;
      sidebarPrev = { left: leftSplit.collapsed, right: rightSplit.collapsed };
      applySidebarState(leftSplit, rightSplit, { left: true, right: true });
    }

    const session: ZenSession = {
      doc,
      win,
      leaves,
      createdLeaves: new Set(),
      modifiedPaths: new Set(),
      createdPaths: new Set(),
      sessionTypewriter: this.plugin.settings.typewriterMode,
      sessionParaFocus: this.plugin.settings.paragraphFocus,
      wasFocusMode,
      internalTransition: false,
      sidebarPrev,
      cleanupFns: [],
    };

    this.sessions.set(doc, session);
    this.bindSessionDomListeners(session);
    this.syncSessionDom(session);
    this.plugin.syncMarkdownHeaderActions();
    this.plugin.syncLpFootnotes();
    this.restoreScrollRatio(leaf, anchorRatio);
  }

  enterWithAdjacentPicker(activeLeaf: WorkspaceLeaf): void {
    if (Platform.isMobile) return;
    const candidates = this.getAdjacentMarkdownLeaves(activeLeaf);
    if (candidates.length === 0) {
      this.enter(activeLeaf);
      return;
    }
    if (candidates.length === 1) {
      this.enter(activeLeaf, candidates[0]);
      return;
    }
    const items: PickerItem[] = candidates.map((leaf) => ({
      kind: "open-leaf",
      label: (leaf.view as MarkdownView).file?.basename ?? leaf.getDisplayText(),
      leaf,
    }));
    new ZenNotePickerModal(
      this.plugin.app,
      items,
      t("zen.pickAdjacentPlaceholder"),
      (picked) => {
        if (picked.leaf) this.enter(activeLeaf, picked.leaf);
      }
    ).open();
  }

  exit(doc: Document): void {
    const session = this.sessions.get(doc);
    if (!session) return;

    const activeLeaf = session.leaves[0];
    const anchorRatio = activeLeaf ? this.captureScrollRatio(activeLeaf) : null;

    this.sessions.delete(doc);
    for (const cleanup of session.cleanupFns) {
      cleanup();
    }
    this.clearZenClasses(doc);

    const leafInfos: ZenExitLeafInfo[] = session.leaves.map((leaf, idx) => {
      const file = leaf.view instanceof MarkdownView ? leaf.view.file : null;
      const path = file?.path ?? null;
      return {
        id: String(idx),
        createdByZen: session.createdLeaves.has(leaf),
        path,
        modifiedInZen: Boolean(path && session.modifiedPaths.has(path)),
        createdInZen: Boolean(path && session.createdPaths.has(path)),
      };
    });

    const plan = planZenExit({ leaves: leafInfos, wasFocusMode: session.wasFocusMode });
    for (const idxStr of plan.detachIds) {
      const leaf = session.leaves[Number(idxStr)];
      if (leaf) leaf.detach();
    }

    if (session.sidebarPrev && doc === document) {
      const { leftSplit, rightSplit } = this.plugin.app.workspace;
      applySidebarState(leftSplit, rightSplit, session.sidebarPrev);
    }

    if (plan.restoreFocusMode && doc === document) {
      this.plugin.setFocusMode(true);
    }

    this.syncBodyClassesForDoc(doc);
    this.plugin.syncMarkdownHeaderActions();
    this.plugin.syncLpFootnotes();
    if (activeLeaf && anchorRatio !== null) {
      this.restoreScrollRatio(activeLeaf, anchorRatio);
    }
  }

  toggleSessionTypewriter(doc: Document): boolean {
    const session = this.sessions.get(doc);
    if (!session) return false;
    session.sessionTypewriter = !session.sessionTypewriter;
    this.syncBodyClassesForDoc(doc);
    this.plugin.syncMarkdownHeaderActions();
    this.plugin.syncLpFootnotes();
    return true;
  }

  toggleSessionParaFocus(doc: Document): boolean {
    const session = this.sessions.get(doc);
    if (!session) return false;
    session.sessionParaFocus = !session.sessionParaFocus;
    this.syncBodyClassesForDoc(doc);
    this.plugin.syncMarkdownHeaderActions();
    this.plugin.syncLpFootnotes();
    return true;
  }

  syncBodyClassesForDoc(doc: Document): void {
    const session = this.sessions.get(doc);
    const body = doc.body;
    if (!session) {
      body.classList.remove("wf-zen-mode", "wf-zen-dual");
      body.classList.toggle("wf-typewriter-mode", this.plugin.settings.typewriterMode);
      body.classList.toggle("wf-para-focus", this.plugin.settings.paragraphFocus);
      return;
    }
    body.classList.add("wf-zen-mode");
    body.classList.toggle("wf-zen-dual", session.leaves.length > 1);
    body.classList.toggle("wf-typewriter-mode", session.sessionTypewriter);
    body.classList.toggle("wf-para-focus", session.sessionParaFocus);
  }

  openSplitPicker(activeLeaf: WorkspaceLeaf): void {
    if (!(activeLeaf.view instanceof MarkdownView)) return;
    const doc = activeLeaf.view.containerEl.ownerDocument;
    const session = this.sessions.get(doc);
    if (!session) return;

    const currentFile = activeLeaf.view.file;
    const openLeaves = this.getAdjacentMarkdownLeaves(activeLeaf);
    const openPaths = new Set(
      openLeaves
        .map((l) => (l.view instanceof MarkdownView ? l.view.file?.path : undefined))
        .filter((p): p is string => Boolean(p))
    );

    const items: PickerItem[] = [];
    for (const l of openLeaves) {
      const f = (l.view as MarkdownView).file;
      if (f) {
        items.push({
          kind: "open-leaf",
          label: `${f.basename} (${t("zen.openTabHint")})`,
          file: f,
          leaf: l,
        });
      }
    }

    const allFiles = this.plugin.app.vault.getMarkdownFiles();
    for (const f of allFiles) {
      if (currentFile && f.path === currentFile.path) continue;
      if (openPaths.has(f.path)) continue;
      items.push({ kind: "file", label: f.path, file: f });
    }

    items.push({ kind: "new-note", label: t("zen.newNoteItem") });

    new ZenNotePickerModal(
      this.plugin.app,
      items,
      t("zen.splitPickerPlaceholder"),
      (picked) => {
        if (picked.kind === "new-note") {
          const defaultFolder = currentFile?.parent?.path ?? "";
          new ZenNewNoteModal(this.plugin.app, defaultFolder, (createdFile) => {
            session.createdPaths.add(createdFile.path);
            void this.attachSecondFile(session, activeLeaf, createdFile);
          }).open();
          return;
        }
        if (picked.kind === "open-leaf" && picked.leaf) {
          this.attachExistingSecondLeaf(session, picked.leaf);
          return;
        }
        if (picked.file) {
          void this.attachSecondFile(session, activeLeaf, picked.file);
        }
      }
    ).open();
  }

  async openFileInOtherPane(file: TFile, sourceLeaf?: WorkspaceLeaf): Promise<void> {
    const active = sourceLeaf ?? this.plugin.app.workspace.getActiveViewOfType(MarkdownView)?.leaf;
    if (!active) return;
    const doc = active.view.containerEl.ownerDocument;
    if (!this.sessions.has(doc)) {
      this.enter(active);
    }
    const session = this.sessions.get(doc);
    if (!session) return;

    const other = session.leaves.find((l) => l !== active);
    if (other) {
      await other.openFile(file);
      this.syncSessionDom(session);
      return;
    }
    await this.attachSecondFile(session, active, file);
  }

  syncHeaderActions(view: MarkdownView): void {
    const doc = view.containerEl.ownerDocument;
    const session = this.sessions.get(doc);
    const inZen = Boolean(session);

    let paraBtn = this.paraFocusActions.get(view);
    if (!paraBtn || !paraBtn.isConnected) {
      paraBtn = view.addAction("align-center", t("cmd.toggleParagraphFocus"), () => {
        if (this.sessions.has(doc)) {
          this.toggleSessionParaFocus(doc);
        } else {
          this.plugin.settings.paragraphFocus = !this.plugin.settings.paragraphFocus;
          void this.plugin.saveSettings().then(() => this.plugin.syncWritingModes());
        }
      });
      paraBtn.classList.add("wf-para-focus-action");
      this.paraFocusActions.set(view, paraBtn);
      this.actionElements.add(paraBtn);
    }

    let splitBtn = this.splitActions.get(view);
    if (!splitBtn || !splitBtn.isConnected) {
      splitBtn = view.addAction("columns-2", t("zen.splitAction"), () => {
        this.openSplitPicker(view.leaf);
      });
      splitBtn.classList.add("wf-zen-split-action");
      this.splitActions.set(view, splitBtn);
      this.actionElements.add(splitBtn);
    }

    let closePaneBtn = this.closePaneActions.get(view);
    if (!closePaneBtn || !closePaneBtn.isConnected) {
      closePaneBtn = view.addAction("x", t("zen.closePaneAction"), () => {
        if (!this.sessions.has(doc)) return;
        view.leaf.detach();
      });
      closePaneBtn.classList.add("wf-zen-close-pane-action");
      this.closePaneActions.set(view, closePaneBtn);
      this.actionElements.add(closePaneBtn);
    }

    let exitBtn = this.exitActions.get(view);
    if (!exitBtn || !exitBtn.isConnected) {
      exitBtn = view.addAction("minimize-2", t("zen.exitAction"), () => {
        this.exit(doc);
      });
      exitBtn.classList.add("wf-zen-exit-action");
      this.exitActions.set(view, exitBtn);
      this.actionElements.add(exitBtn);
    }

    const isDual = Boolean(session && session.leaves.length > 1);
    const activePara = session ? session.sessionParaFocus : this.plugin.settings.paragraphFocus;
    paraBtn.classList.toggle("is-active", activePara);
    paraBtn.setAttribute("aria-pressed", activePara ? "true" : "false");
    paraBtn.hidden = !inZen || view.getMode() !== "source";
    splitBtn.hidden = !inZen || isDual;
    closePaneBtn.hidden = !inZen || !isDual;
    exitBtn.hidden = !inZen;

    if (inZen) {
      const actionsContainer = exitBtn.parentElement;
      const twBtn = actionsContainer?.querySelector(".wf-typewriter-action");
      if (actionsContainer) {
        if (twBtn && twBtn.nextElementSibling !== paraBtn) {
          twBtn.after(paraBtn);
        }
        if (paraBtn.nextElementSibling !== splitBtn) {
          paraBtn.after(splitBtn);
        }
        if (splitBtn.nextElementSibling !== closePaneBtn) {
          splitBtn.after(closePaneBtn);
        }
        if (actionsContainer.lastElementChild !== exitBtn) {
          actionsContainer.append(exitBtn);
        }
      }
    }

    if (session) {
      const twBtn = view.containerEl.querySelector(".wf-typewriter-action");
      if (twBtn instanceof HTMLElement) {
        twBtn.classList.toggle("is-active", session.sessionTypewriter);
        twBtn.setAttribute("aria-pressed", session.sessionTypewriter ? "true" : "false");
      }
    }
  }

  handleLayoutChange(): void {
    for (const [doc, session] of Array.from(this.sessions.entries())) {
      if (session.internalTransition) continue;
      session.leaves = session.leaves.filter((leaf) => leaf.view.containerEl.isConnected);
      if (session.leaves.length === 0) {
        this.exit(doc);
        continue;
      }
      this.syncSessionDom(session);
      this.plugin.syncMarkdownHeaderActions();
      this.applyPendingReadingSelection(session);
    }
  }

  handleActiveLeafChange(leaf: WorkspaceLeaf | null): void {
    if (!leaf) return;
    const doc = leaf.view.containerEl.ownerDocument;
    const session = this.sessions.get(doc);
    if (!session || session.internalTransition) return;

    const inRoot = Boolean(leaf.view.containerEl.closest(".mod-root"));
    if (inRoot && !session.leaves.includes(leaf)) {
      this.exit(doc);
    }
  }

  handleVaultModify(file: TFile): void {
    for (const session of this.sessions.values()) {
      session.modifiedPaths.add(file.path);
    }
  }

  handleVaultCreate(file: TFile): void {
    for (const session of this.sessions.values()) {
      session.createdPaths.add(file.path);
    }
  }

  destroy(): void {
    for (const doc of Array.from(this.sessions.keys())) {
      this.exit(doc);
    }
    for (const el of this.actionElements) {
      el.remove();
    }
    this.actionElements.clear();
  }

  private attachExistingSecondLeaf(session: ZenSession, leaf: WorkspaceLeaf): void {
    if (!session.leaves.includes(leaf)) {
      session.leaves.push(leaf);
    }
    this.syncSessionDom(session);
    this.plugin.syncMarkdownHeaderActions();
    this.plugin.app.workspace.setActiveLeaf(leaf, { focus: true });
  }

  private async attachSecondFile(
    session: ZenSession,
    activeLeaf: WorkspaceLeaf,
    file: TFile
  ): Promise<void> {
    session.internalTransition = true;
    try {
      const newLeaf = this.plugin.app.workspace.createLeafBySplit(activeLeaf, "vertical");
      session.createdLeaves.add(newLeaf);
      session.leaves.push(newLeaf);
      await newLeaf.openFile(file);
      this.syncSessionDom(session);
      this.plugin.syncMarkdownHeaderActions();
      this.plugin.app.workspace.setActiveLeaf(newLeaf, { focus: true });
    } finally {
      session.internalTransition = false;
    }
  }

  private getAdjacentMarkdownLeaves(activeLeaf: WorkspaceLeaf): WorkspaceLeaf[] {
    const doc = activeLeaf.view.containerEl.ownerDocument;
    const out: WorkspaceLeaf[] = [];
    this.plugin.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf === activeLeaf) return;
      if (!(leaf.view instanceof MarkdownView)) return;
      if (leaf.view.containerEl.ownerDocument !== doc) return;
      if (!leaf.view.containerEl.closest(".mod-root")) return;
      out.push(leaf);
    });
    return out;
  }

  private bindSessionDomListeners(session: ZenSession): void {
    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") {
        const activeLeaf = session.leaves.find((l) => l.view.containerEl.closest(".workspace-leaf.mod-active"));
        const searchEl = activeLeaf?.view.containerEl.querySelector(".document-search-container");
        const hasSearch =
          (searchEl instanceof HTMLElement && searchEl.offsetParent !== null) ||
          Boolean(session.doc.activeElement?.closest(".document-search-container"));
        const blocked = isEscBlockedByUi({
          isComposing: evt.isComposing,
          hasModal: Boolean(session.doc.querySelector(".modal-container")),
          hasMenu: Boolean(session.doc.querySelector(".menu")),
          hasSearch,
          hasPopover: Boolean(session.doc.querySelector(".popover, .wf-lp-fn-editor-pop")),
          hasTocCard: Boolean(session.doc.querySelector(".wf-md-toc-card.is-open")),
        });
        if (blocked) return;
        evt.preventDefault();
        this.exit(session.doc);
        return;
      }

      if ((evt.metaKey || evt.ctrlKey) && evt.key.toLowerCase() === "e" && !evt.shiftKey && !evt.altKey) {
        this.captureReadingSelectionForSession(session);
      }
    };

    const onPointerDown = (evt: MouseEvent) => {
      const target = evt.target instanceof Element ? evt.target : null;
      if (target?.closest(".view-action[aria-label]") && target.closest(".wf-zen-leaf")) {
        this.captureReadingSelectionForSession(session);
      }
    };

    session.doc.addEventListener("keydown", onKeyDown, true);
    session.doc.addEventListener("pointerdown", onPointerDown, true);
    session.cleanupFns.push(() => {
      session.doc.removeEventListener("keydown", onKeyDown, true);
      session.doc.removeEventListener("pointerdown", onPointerDown, true);
    });
  }

  private captureReadingSelectionForSession(session: ZenSession): void {
    const sel = session.win.getSelection();
    const text = sel && !sel.isCollapsed ? sel.toString() : "";
    if (!text.trim()) return;

    const activeLeaf = session.leaves.find(
      (l) => l.view instanceof MarkdownView && l.view.getMode() === "preview" &&
        l.view.containerEl.contains(sel?.anchorNode ?? null)
    );
    if (!activeLeaf || !(activeLeaf.view instanceof MarkdownView)) return;

    const scrollTop = activeLeaf.view.previewMode?.getScroll?.() ?? 0;
    const hintLine = typeof scrollTop === "number" ? Math.max(0, Math.round(scrollTop)) : undefined;
    session.pendingReadingSelection = { leaf: activeLeaf, text, hintLine };
  }

  private applyPendingReadingSelection(session: ZenSession): void {
    const pending = session.pendingReadingSelection;
    if (!pending) return;
    const view = pending.leaf.view;
    if (!(view instanceof MarkdownView) || view.getMode() !== "source") return;

    session.pendingReadingSelection = undefined;
    const docText = view.editor.getValue();
    const pos = findSelectedTextEndPosition(docText, pending.text, pending.hintLine);
    if (!pos) return;

    session.win.requestAnimationFrame(() => {
      view.editor.focus();
      view.editor.setCursor(pos);
      view.editor.scrollIntoView({ from: pos, to: pos }, true);
    });
  }

  private syncSessionDom(session: ZenSession): void {
    this.clearZenClasses(session.doc);
    this.syncBodyClassesForDoc(session.doc);

    const root = session.doc.querySelector(".workspace-split.mod-root");
    for (const leaf of session.leaves) {
      const leafEl = leaf.view.containerEl.closest(".workspace-leaf");
      if (leafEl) leafEl.classList.add("wf-zen-leaf");
      let cur = leafEl?.parentElement ?? null;
      while (cur && cur !== root) {
        if (cur.classList.contains("workspace-tabs") || cur.classList.contains("workspace-split")) {
          cur.classList.add("wf-zen-branch");
        }
        cur = cur.parentElement;
      }
    }
  }

  private clearZenClasses(doc: Document): void {
    for (const el of Array.from(doc.querySelectorAll(".wf-zen-leaf, .wf-zen-branch"))) {
      el.classList.remove("wf-zen-leaf", "wf-zen-branch");
    }
  }

  private captureScrollRatio(leaf: WorkspaceLeaf): number | null {
    if (!(leaf.view instanceof MarkdownView)) return null;
    const scroller = leaf.view.containerEl.querySelector(".cm-scroller, .markdown-preview-view");
    if (!(scroller instanceof HTMLElement)) return null;
    const max = scroller.scrollHeight - scroller.clientHeight;
    return max > 0 ? scroller.scrollTop / max : 0;
  }

  private restoreScrollRatio(leaf: WorkspaceLeaf, ratio: number | null): void {
    if (ratio === null || !(leaf.view instanceof MarkdownView)) return;
    const win = leaf.view.containerEl.ownerDocument.defaultView ?? window;
    win.requestAnimationFrame(() => {
      if (!(leaf.view instanceof MarkdownView)) return;
      const scroller = leaf.view.containerEl.querySelector(".cm-scroller, .markdown-preview-view");
      if (!(scroller instanceof HTMLElement)) return;
      const max = scroller.scrollHeight - scroller.clientHeight;
      if (max > 0) scroller.scrollTop = Math.round(ratio * max);
    });
  }
}
