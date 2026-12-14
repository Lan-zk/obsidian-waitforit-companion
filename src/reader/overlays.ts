/**
 * Floating editorial overlays for the book reader: minimalist Table of Contents
 * drawer (`BKR-02`), in-reader Footnote Popover (`MAR-02`), and inline Search
 * bar (`BKR-05`). Uses Obsidian's DOM helpers and CSS custom properties only.
 */
import { Component, MarkdownRenderer, setIcon, type App, type TFile } from "obsidian";
import { t } from "../i18n";
import type { WaitforitCompanionSettings, TocPosition } from "../settings";
import type { BookSource } from "./book-source";
import { extractAnnotationsIndex } from "./annotations";
import { extractFrontmatter } from "./chapters";
import type { TocEntry } from "./chapters";
import type { SearchHit } from "./search";
import { TocRailWidget, type TocBookmarkItem, type TocPreviewData } from "./toc-rail";
import { renderLinkedMentionsSection } from "./backlinks";

export function countReadableWords(rawMarkdown: string): number {
  const { body } = extractFrontmatter(rawMarkdown);
  const stripped = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/\[\^[^\]\s]+\]:[^\n]*/g, " ")
    .replace(/\[\^[^\]\s]+\]/g, " ")
    .replace(/==[🔴🟠🟡🟢🔵🟣]?/g, " ")
    .replace(/<\/?u>/gi, " ")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target, alias) => alias || target)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  const cjkMatches = stripped.match(/[\u3400-\u9fff\uf900-\ufaff]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const latinOnly = stripped.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, " ");
  const latinWords = latinOnly.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g);
  return cjkCount + (latinWords ? latinWords.length : 0);
}

export interface BookColophonStats {
  words: number;
  pages: number;
  annotations: number;
}

export function renderBookColophon(
  contentEl: HTMLElement,
  params: {
    title: string;
    stats: BookColophonStats;
    hasFile: boolean;
    onExportDigest: () => void;
    onOpenShelf: () => void;
    onExitReader: () => void;
  }
): HTMLDivElement {
  const box = contentEl.createDiv({ cls: "wf-reader-colophon" });
  box.createDiv({
    cls: "wf-reader-colophon-ornament",
    text: `❧ ${t("reader.colophonFinis")}`,
  });
  box.createDiv({ cls: "wf-reader-colophon-title", text: params.title });

  const meta = box.createDiv({ cls: "wf-reader-colophon-meta" });
  meta.createSpan({ text: t("reader.colophonWords", { n: params.stats.words }) });
  meta.createSpan({ cls: "wf-reader-colophon-dot", text: "·" });
  const pagesSpan = meta.createSpan({
    cls: "wf-reader-colophon-pages",
    text: t("reader.colophonPages", { n: params.stats.pages }),
  });
  void pagesSpan;
  meta.createSpan({ cls: "wf-reader-colophon-dot", text: "·" });
  meta.createSpan({ text: t("reader.colophonNotes", { n: params.stats.annotations }) });

  const actions = box.createDiv({ cls: "wf-reader-colophon-actions" });
  if (params.hasFile) {
    const exportBtn = actions.createEl("button", {
      cls: "wf-reader-colophon-btn",
      text: t("reader.colophonExport"),
      attr: { type: "button" },
    });
    exportBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      params.onExportDigest();
    });
  }

  const shelfBtn = actions.createEl("button", {
    cls: "wf-reader-colophon-btn",
    text: t("reader.colophonShelf"),
    attr: { type: "button" },
  });
  shelfBtn.addEventListener("click", (evt) => {
    evt.stopPropagation();
    params.onOpenShelf();
  });

  const exitBtn = actions.createEl("button", {
    cls: "wf-reader-colophon-btn",
    text: t("reader.colophonExit"),
    attr: { type: "button" },
  });
  exitBtn.addEventListener("click", (evt) => {
    evt.stopPropagation();
    params.onExitReader();
  });

  return box;
}

export async function renderEndOfBookSections(params: {
  app: App;
  contentEl: HTMLElement;
  source: BookSource;
  totalChars: number;
  estimatedPages: number;
  isStale: () => boolean;
  onExportDigest: () => void;
  onOpenShelf: () => void;
  onExitReader: () => void;
  component: Component;
  onOpenMention: (file: TFile, line?: number) => void;
}): Promise<void> {
  const { app, contentEl, source, totalChars, estimatedPages, isStale } = params;
  const files = source.getFiles();
  let words = Math.max(1, Math.round(totalChars / 2));
  let annotations = 0;
  if (files.length > 0) {
    words = 0;
    for (const file of files) {
      const raw = await app.vault.cachedRead(file);
      if (isStale()) return;
      words += countReadableWords(raw);
      annotations += extractAnnotationsIndex(raw, { filePath: file.path }).length;
    }
  }
  if (isStale()) return;
  renderBookColophon(contentEl, {
    title: source.title,
    stats: { words, pages: estimatedPages, annotations },
    hasFile: files.length > 0,
    onExportDigest: params.onExportDigest,
    onOpenShelf: params.onOpenShelf,
    onExitReader: params.onExitReader,
  });
  await renderLinkedMentionsSection({
    app,
    contentEl,
    source,
    isStale,
    component: params.component,
    onOpenMention: params.onOpenMention,
  });
}

export class ReaderAppearancePopover {
  private rootEl: HTMLDivElement | null = null;
  private anchoredViewportWidth = 0;
  private scaleValEl: HTMLSpanElement | null = null;
  private layoutBtns = new Map<WaitforitCompanionSettings["bookPageMode"], HTMLButtonElement>();
  private styleBtns = new Map<WaitforitCompanionSettings["bookPageStyle"], HTMLButtonElement>();
  private animBtn: HTMLButtonElement | null = null;
  private readonly typographySync: (() => void)[] = [];

  constructor(
    private readonly viewport: HTMLElement,
    private readonly getSettings: () => WaitforitCompanionSettings,
    private readonly onUpdateSetting: <K extends keyof WaitforitCompanionSettings>(
      key: K,
      value: WaitforitCompanionSettings[K]
    ) => void,
    private readonly onClose?: (refocus: boolean) => void
  ) {}

  isOpen(): boolean {
    return this.rootEl !== null;
  }

  contains(target: EventTarget | null): boolean {
    return Boolean((target as Node | null)?.nodeType && this.rootEl?.contains(target as Node));
  }

  toggle(): boolean {
    if (this.rootEl) {
      this.close(true);
      return false;
    }
    this.open();
    return true;
  }

  open(): void {
    if (this.rootEl) return;
    const pop = this.viewport.createDiv({
      cls: "wf-reader-aa-pop",
      attr: { role: "dialog", "aria-label": t("reader.aaTitle") },
    });
    if (this.viewport.clientWidth < 560) {
      pop.classList.add("is-sheet");
    }
    pop.addEventListener("pointerdown", (evt) => evt.stopPropagation());

    const head = pop.createDiv({ cls: "wf-reader-aa-head" });
    head.createSpan({ cls: "wf-reader-aa-title", text: t("reader.aaTitle") });
    const closeBtn = head.createEl("button", {
      cls: "wf-reader-overlay-close clickable-icon",
      text: "×",
      attr: { type: "button", "aria-label": t("reader.aaClose") },
    });
    closeBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.close(true);
    });

    const body = pop.createDiv({ cls: "wf-reader-aa-body" });

    // Font scale stepper
    const scaleRow = body.createDiv({ cls: "wf-reader-aa-row" });
    scaleRow.createSpan({ cls: "wf-reader-aa-label", text: t("reader.aaScale") });
    const scaleGroup = scaleRow.createDiv({ cls: "wf-reader-aa-seg" });
    const decBtn = scaleGroup.createEl("button", {
      cls: "wf-reader-aa-opt",
      text: "A−",
      attr: { type: "button", "aria-label": t("reader.aaDecrease") },
    });
    this.scaleValEl = scaleGroup.createSpan({ cls: "wf-reader-aa-val" });
    const incBtn = scaleGroup.createEl("button", {
      cls: "wf-reader-aa-opt",
      text: "A+",
      attr: { type: "button", "aria-label": t("reader.aaIncrease") },
    });
    decBtn.addEventListener("click", () => this.stepScale(-0.05));
    incBtn.addEventListener("click", () => this.stepScale(0.05));

    for (const [key, label, min, max, step] of [
      ["bookLineHeight", t("reader.aaLineHeight"), 1.5, 2, 0.04],
      ["bookMarginScale", t("reader.aaMargin"), 0.5, 1.5, 0.1],
    ] as const) {
      const row = body.createDiv({ cls: "wf-reader-aa-row" });
      row.createSpan({ cls: "wf-reader-aa-label", text: label });
      const group = row.createDiv({ cls: "wf-reader-aa-seg" });
      const change = (sign: -1 | 1) => {
        const current = this.getSettings()[key];
        const next = Math.max(min, Math.min(max, Math.round((current + sign * step) * 100) / 100));
        if (next !== current) {
          this.onUpdateSetting(key, next);
          this.syncState();
        }
      };
      const decrease = group.createEl("button", {
        cls: "wf-reader-aa-opt", text: "−",
        attr: { type: "button", "aria-label": t("reader.aaDecreaseValue", { label }) },
      });
      const value = group.createSpan({ cls: "wf-reader-aa-val", attr: { "aria-live": "polite" } });
      const increase = group.createEl("button", {
        cls: "wf-reader-aa-opt", text: "+",
        attr: { type: "button", "aria-label": t("reader.aaIncreaseValue", { label }) },
      });
      decrease.addEventListener("click", () => change(-1));
      increase.addEventListener("click", () => change(1));
      this.typographySync.push(() => {
        const current = this.getSettings()[key];
        value.setText(key === "bookLineHeight" ? current.toFixed(2) : `${Math.round(current * 100)}%`);
        decrease.disabled = current <= min;
        increase.disabled = current >= max;
      });
    }

    const justifyRow = body.createDiv({ cls: "wf-reader-aa-row" });
    const justifyLabel = t("reader.aaJustify");
    justifyRow.createSpan({ cls: "wf-reader-aa-label", text: justifyLabel });
    const justify = justifyRow.createEl("button", {
      cls: "wf-reader-aa-opt wf-reader-aa-toggle",
      attr: { type: "button", "aria-label": justifyLabel },
    });
    justify.addEventListener("click", () => {
      this.onUpdateSetting("bookJustify", !this.getSettings().bookJustify);
      this.syncState();
    });
    this.typographySync.push(() => {
      const active = this.getSettings().bookJustify;
      justify.classList.toggle("is-active", active);
      justify.setAttribute("aria-pressed", String(active));
      justify.setText(active ? t("reader.aaOn") : t("reader.aaOff"));
    });

    const footnoteRow = body.createEl("label", { cls: "wf-reader-aa-row" });
    footnoteRow.createSpan({ cls: "wf-reader-aa-label", text: t("reader.aaFootnotes") });
    const footnotes = footnoteRow.createEl("select", { cls: "wf-reader-aa-select" });
    for (const [value, text] of [
      ["popover", t("reader.aaFootnotePopover")],
      ["inline", t("reader.aaFootnoteInline")],
      ["hidden", t("reader.aaFootnoteHidden")],
    ] as const) {
      footnotes.createEl("option", { text, value });
    }
    footnotes.addEventListener("change", () => {
      const value = footnotes.value;
      if (value === "popover" || value === "inline" || value === "hidden") {
        this.onUpdateSetting("bookFootnoteMode", value);
        this.syncState();
      }
    });
    this.typographySync.push(() => { footnotes.value = this.getSettings().bookFootnoteMode; });

    // Page mode
    const modeRow = body.createDiv({ cls: "wf-reader-aa-row" });
    modeRow.createSpan({ cls: "wf-reader-aa-label", text: t("reader.aaLayout") });
    const modeGroup = modeRow.createDiv({ cls: "wf-reader-aa-seg" });
    this.layoutBtns.clear();
    const modes: Array<[WaitforitCompanionSettings["bookPageMode"], string]> = [
      ["auto", t("reader.aaLayoutAuto")],
      ["single", t("reader.aaLayoutSingle")],
      ["double", t("reader.aaLayoutDouble")],
    ];
    for (const [val, label] of modes) {
      const btn = modeGroup.createEl("button", {
        cls: "wf-reader-aa-opt",
        text: label,
        attr: { type: "button" },
      });
      btn.addEventListener("click", () => {
        this.onUpdateSetting("bookPageMode", val);
        this.syncState();
      });
      this.layoutBtns.set(val, btn);
    }

    // Turn style + animation
    const styleRow = body.createDiv({ cls: "wf-reader-aa-row" });
    styleRow.createSpan({ cls: "wf-reader-aa-label", text: t("reader.aaTurnStyle") });
    const styleGroup = styleRow.createDiv({ cls: "wf-reader-aa-seg" });
    this.styleBtns.clear();
    const styles: Array<[WaitforitCompanionSettings["bookPageStyle"], string]> = [
      ["curl", t("reader.aaStyleCurl")],
      ["cover", t("reader.aaStyleCover")],
    ];
    for (const [val, label] of styles) {
      const btn = styleGroup.createEl("button", {
        cls: "wf-reader-aa-opt",
        text: label,
        attr: { type: "button" },
      });
      btn.addEventListener("click", () => {
        this.onUpdateSetting("bookPageStyle", val);
        this.syncState();
      });
      this.styleBtns.set(val, btn);
    }

    const animRow = body.createDiv({ cls: "wf-reader-aa-row" });
    animRow.createSpan({ cls: "wf-reader-aa-label", text: t("reader.aaAnimate") });
    this.animBtn = animRow.createEl("button", {
      cls: "wf-reader-aa-opt wf-reader-aa-toggle",
      attr: { type: "button" },
    });
    this.animBtn.addEventListener("click", () => {
      const next = !this.getSettings().bookAnimate;
      this.onUpdateSetting("bookAnimate", next);
      this.syncState();
    });

    this.rootEl = pop;
    this.anchoredViewportWidth = 0;
    this.syncState();
    pop.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape") {
        evt.preventDefault();
        evt.stopPropagation();
        this.close(true);
      }
    });
    const win = pop.ownerDocument.defaultView ?? window;
    win.setTimeout(() => decBtn.focus(), 10);
  }

  private stepScale(delta: number): void {
    const cur = this.getSettings().bookFontScale;
    const next = Math.max(0.7, Math.min(1.6, Math.round((cur + delta) * 20) / 20));
    if (next === cur) return;
    this.onUpdateSetting("bookFontScale", next);
    this.syncState();
  }

  private lockHorizontalAnchor(): void {
    if (!this.rootEl) return;
    const vw = this.viewport.clientWidth;
    if (vw <= 0 || vw === this.anchoredViewportWidth) return;
    this.anchoredViewportWidth = vw;
    const win = this.rootEl.ownerDocument.defaultView ?? window;
    const rawStage = win.getComputedStyle(this.viewport).getPropertyValue("--wf-stage-width").trim();
    const stageWidth = rawStage.endsWith("px") ? parseFloat(rawStage) : vw;
    const rightPx = Number.isFinite(stageWidth) ? Math.max(16, Math.round((vw - stageWidth) / 2)) : 16;
    this.rootEl.setCssProps({ "--wf-aa-right": `${rightPx}px` });
  }

  reposition(): void {
    if (!this.rootEl) return;
    const isSheet = this.viewport.clientWidth < 560;
    this.rootEl.classList.toggle("is-sheet", isSheet);
    if (!isSheet) {
      this.lockHorizontalAnchor();
    }
  }

  syncState(): void {
    if (!this.rootEl) return;
    this.reposition();
    const s = this.getSettings();
    for (const sync of this.typographySync) { sync(); }
    this.scaleValEl?.setText(`${Math.round(s.bookFontScale * 100)}%`);
    for (const [mode, btn] of this.layoutBtns.entries()) {
      const active = s.bookPageMode === mode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
    for (const [style, btn] of this.styleBtns.entries()) {
      const active = s.bookPageStyle === style;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.disabled = !s.bookAnimate;
    }
    if (this.animBtn) {
      this.animBtn.classList.toggle("is-active", s.bookAnimate);
      this.animBtn.setText(s.bookAnimate ? t("reader.aaOn") : t("reader.aaOff"));
      this.animBtn.setAttribute("aria-pressed", s.bookAnimate ? "true" : "false");
    }
  }

  close(refocus = false): boolean {
    if (!this.rootEl) return false;
    this.rootEl.remove();
    this.rootEl = null;
    this.anchoredViewportWidth = 0;
    this.scaleValEl = null;
    this.animBtn = null;
    this.typographySync.length = 0;
    this.layoutBtns.clear();
    this.styleBtns.clear();
    this.onClose?.(refocus);
    return true;
  }
}

export class BookTocRail {
  private readonly widget: TocRailWidget<TocEntry>;

  constructor(
    viewport: HTMLElement,
    onSelect: (entry: TocEntry) => void,
    onClose?: (refocus: boolean) => void,
    getPreview?: (entry: TocEntry, index: number) => TocPreviewData,
    bookmarkHooks?: {
      onSelectBookmark: (id: string) => void;
      onDeleteBookmark: (id: string) => void;
    }
  ) {
    this.widget = new TocRailWidget<TocEntry>({
      parentEl: viewport,
      boundsEl: viewport,
      hostClass: "wf-reader-toc-host",
      cardClass: "wf-reader-toc",
      initiallyHidden: true,
      enableBookmarksTab: Boolean(bookmarkHooks),
      onSelect: (entry) => onSelect(entry),
      getPreview:
        getPreview ??
        ((entry) => ({
          title: entry.text.trim() || t("reader.tocUntitled"),
          excerpt: t("reader.tocEmptySection"),
          isMuted: true,
        })),
      onSelectBookmark: bookmarkHooks?.onSelectBookmark,
      onDeleteBookmark: bookmarkHooks?.onDeleteBookmark,
      onClose,
    });
  }

  setBookmarks(items: readonly TocBookmarkItem[]): void {
    this.widget.setBookmarks(items);
  }

  setPosition(position: TocPosition): void {
    if (position === "hidden") {
      this.widget.setDisabled(true);
      return;
    }
    this.widget.setSide(position);
    this.widget.setDisabled(false);
  }

  setEntries(entries: readonly TocEntry[], activeIndex: number): void {
    this.widget.setEntries(entries, activeIndex);
  }

  setActiveIndex(activeIndex: number): void {
    this.widget.setActiveIndex(activeIndex);
  }

  isOpen(): boolean {
    return this.widget.isOpen();
  }

  isModalOpen(): boolean {
    return this.widget.isModalOpen();
  }

  isExpanded(): boolean {
    return this.widget.isExpanded();
  }

  contains(target: EventTarget | null): boolean {
    return this.widget.contains(target);
  }

  toggleModal(): void {
    this.widget.toggleModal();
  }

  close(refocus = false, unpin = false): boolean {
    return this.widget.close(refocus, unpin);
  }

  handleKey(event: KeyboardEvent): boolean {
    return this.widget.handleKey(event);
  }

  destroy(): void {
    this.widget.destroy();
  }
}

interface ActiveFootnoteState {
  pop: HTMLDivElement;
  component: Component;
  anchor: HTMLElement;
}

export class FootnotePopover {
  private state: ActiveFootnoteState | null = null;

  constructor(
    private readonly app: App,
    private readonly host: Component,
    private readonly viewport: HTMLElement,
    private readonly onNestedMarker: (marker: HTMLElement) => void,
    private readonly onClose: (refocus: boolean) => void,
    private readonly onInternalLink?: (linkEl: HTMLAnchorElement, event: MouseEvent) => void,
    private readonly onEdit?: (marker: HTMLElement) => void
  ) {}

  isOpen(): boolean {
    return this.state !== null;
  }

  contains(target: EventTarget | null): boolean {
    return target instanceof Node && this.state !== null && this.state.pop.contains(target);
  }

  open(marker: HTMLElement, num: number, markdown: string, sourcePath: string): void {
    if (this.state && this.state.anchor === marker) {
      this.close(true);
      return;
    }
    const insideExisting = this.state?.pop.contains(marker) ?? false;
    const anchor = insideExisting && this.state ? this.state.anchor : marker;
    this.close(false);

    const pop = this.viewport.createDiv({
      cls: "wf-reader-fn-pop",
      attr: { role: "dialog", "aria-label": t("reader.fnAria", { n: num }) },
    });

    const head = pop.createDiv({ cls: "wf-reader-fn-pop-head" });
    head.createSpan({ cls: "wf-reader-fn-pop-title", text: t("reader.fnTitle", { n: num }) });
    const headActions = head.createDiv({ cls: "wf-reader-fn-pop-actions" });
    if (this.onEdit) {
      const editBtn = headActions.createEl("button", {
        cls: "wf-reader-fn-edit clickable-icon",
        attr: { type: "button", "aria-label": t("anno.editNote") },
      });
      setIcon(editBtn, "pencil");
      editBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        const targetMarker = anchor;
        this.close(false);
        this.onEdit?.(targetMarker);
      });
    }
    const closeBtn = headActions.createEl("button", {
      cls: "wf-reader-overlay-close clickable-icon",
      text: "×",
      attr: { type: "button", "aria-label": t("reader.fnClose") },
    });
    closeBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.close(true);
    });

    const body = pop.createDiv({ cls: "wf-reader-fn-pop-body markdown-rendered" });
    const component = new Component();
    this.host.addChild(component);
    anchor.classList.add("is-active");
    this.state = { pop, component, anchor };

    body.addEventListener("click", (evt) => {
      const target = evt.target instanceof HTMLElement ? evt.target : null;
      const nestedMarker = target?.closest<HTMLElement>(".wf-reader-fn");
      if (nestedMarker) {
        evt.stopPropagation();
        this.onNestedMarker(nestedMarker);
        return;
      }
      const internalLink = target?.closest<HTMLAnchorElement>("a.internal-link");
      if (internalLink) {
        this.close(false);
        this.onInternalLink?.(internalLink, evt);
        return;
      }
      if (target?.closest("a[href]")) {
        this.viewport.ownerDocument.defaultView?.setTimeout(() => this.close(false), 0);
      }
    });

    this.reposition();
    void MarkdownRenderer.render(this.app, markdown, body, sourcePath, component).then(() => {
      if (!this.state || this.state.pop !== pop) return;
      component.load();
      this.reposition();
    });
  }

  reposition(): void {
    if (!this.state) return;
    const { pop, anchor } = this.state;
    const vr = this.viewport.getBoundingClientRect();
    const mr = anchor.isConnected ? anchor.getBoundingClientRect() : null;
    const sheet = vr.width < 600 || !mr;
    pop.classList.toggle("is-sheet", sheet);
    if (sheet || !mr) return;

    const width = pop.offsetWidth || 320;
    const height = pop.offsetHeight || 120;
    const margin = 12;
    const gap = 8;

    const left = Math.max(
      margin,
      Math.min(mr.left - vr.left + mr.width / 2 - width / 2, vr.width - width - margin)
    );
    let top = mr.bottom - vr.top + gap;
    let originY = "top";
    if (top + height > vr.height - 44) {
      top = Math.max(margin, mr.top - vr.top - height - gap);
      originY = "bottom";
    }
    const anchorCenterX = mr.left - vr.left + mr.width / 2;
    const originX = `${Math.max(16, Math.min(width - 16, Math.round(anchorCenterX - left)))}px`;

    pop.setCssProps({
      "--wf-pop-left": `${Math.round(left)}px`,
      "--wf-pop-top": `${Math.round(top)}px`,
      "--wf-pop-origin": `${originX} ${originY}`,
    });
  }

  close(refocus = false): boolean {
    const active = this.state;
    if (!active) return false;
    this.state = null;
    active.pop.remove();
    this.host.removeChild(active.component);
    active.anchor.classList.remove("is-active");
    this.onClose(refocus);
    return true;
  }
}

export class SearchOverlay {
  private rootEl: HTMLDivElement | null = null;
  private inputEl: HTMLInputElement | null = null;
  private countEl: HTMLSpanElement | null = null;
  private hits: SearchHit[] = [];
  private currentIndex = -1;
  private lastSelectedIndex = 0;
  private lastQuery = "";

  constructor(
    private readonly viewport: HTMLElement,
    private readonly runSearch: (query: string) => SearchHit[],
    private readonly onSelectHit: (hit: SearchHit) => void,
    private readonly onClear: () => void,
    private readonly onClose: (refocus: boolean) => void,
    private readonly getCurrentFraction?: () => number
  ) {}

  isOpen(): boolean {
    return this.rootEl !== null;
  }

  contains(target: EventTarget | null): boolean {
    return target instanceof Node && this.rootEl !== null && this.rootEl.contains(target);
  }

  resetPosition(): void {
    this.lastSelectedIndex = 0;
  }

  open(): void {
    if (this.rootEl) {
      this.inputEl?.focus();
      this.inputEl?.select();
      return;
    }

    const bar = this.viewport.createDiv({
      cls: "wf-reader-search",
      attr: { role: "search", "aria-label": t("reader.searchLabel") },
    });

    const input = bar.createEl("input", {
      cls: "wf-reader-search-input",
      attr: {
        type: "search",
        placeholder: t("reader.searchPlaceholder"),
        "aria-label": t("reader.searchAria"),
      },
    });
    if (this.lastQuery) input.value = this.lastQuery;

    const count = bar.createSpan({ cls: "wf-reader-search-count", text: "" });
    const prevBtn = bar.createEl("button", {
      cls: "wf-reader-nav-btn clickable-icon",
      text: "‹",
      attr: { type: "button", "aria-label": t("reader.searchPrev") },
    });
    const nextBtn = bar.createEl("button", {
      cls: "wf-reader-nav-btn clickable-icon",
      text: "›",
      attr: { type: "button", "aria-label": t("reader.searchNext") },
    });
    const closeBtn = bar.createEl("button", {
      cls: "wf-reader-overlay-close clickable-icon",
      text: "×",
      attr: { type: "button", "aria-label": t("reader.searchClose") },
    });

    this.rootEl = bar;
    this.inputEl = input;
    this.countEl = count;

    const pickNearestHitIndex = (): number => {
      if (this.hits.length === 0) return -1;
      const nowFraction = this.getCurrentFraction?.();
      if (typeof nowFraction !== "number" || !Number.isFinite(nowFraction)) return 0;
      const idx = this.hits.findIndex((hit) => hit.fraction >= nowFraction - 0.01);
      return idx >= 0 ? idx : 0;
    };

    const refreshQuery = (jumpToHit: boolean, preserveSavedIndex = false) => {
      const q = input.value;
      this.lastQuery = q;
      this.hits = this.runSearch(q);
      if (this.hits.length === 0) {
        this.currentIndex = -1;
        this.lastSelectedIndex = 0;
        this.updateCounter();
        this.onClear();
        return;
      }
      this.currentIndex = preserveSavedIndex
        ? Math.max(0, Math.min(this.lastSelectedIndex, this.hits.length - 1))
        : pickNearestHitIndex();
      this.lastSelectedIndex = this.currentIndex;
      this.updateCounter();
      if (jumpToHit) {
        this.onSelectHit(this.hits[this.currentIndex]);
      }
    };

    input.addEventListener("input", () => refreshQuery(true, false));
    input.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        evt.preventDefault();
        evt.stopPropagation();
        this.step(evt.shiftKey ? -1 : 1);
      } else if (evt.key === "Escape") {
        evt.preventDefault();
        evt.stopPropagation();
        this.close(true);
      }
    });

    prevBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.step(-1);
    });
    nextBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.step(1);
    });
    closeBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.close(true);
    });

    if (this.lastQuery) refreshQuery(true, true);
    const win = this.viewport.ownerDocument.defaultView ?? window;
    const focusInput = () => {
      if (this.rootEl !== bar) return;
      input.focus();
      input.select();
    };
    focusInput();
    win.requestAnimationFrame(focusInput);
  }

  step(delta: number): void {
    if (this.hits.length === 0) return;
    this.currentIndex = (this.currentIndex + delta + this.hits.length) % this.hits.length;
    this.lastSelectedIndex = this.currentIndex;
    this.updateCounter();
    this.onSelectHit(this.hits[this.currentIndex]);
  }

  close(refocus = false): boolean {
    if (!this.rootEl) return false;
    if (this.currentIndex >= 0) this.lastSelectedIndex = this.currentIndex;
    this.rootEl.remove();
    this.rootEl = null;
    this.inputEl = null;
    this.countEl = null;
    this.hits = [];
    this.currentIndex = -1;
    this.onClear();
    this.onClose(refocus);
    return true;
  }

  private updateCounter(): void {
    if (!this.countEl) return;
    if (!this.lastQuery.trim()) {
      this.countEl.setText("");
      return;
    }
    this.countEl.setText(
      this.hits.length > 0 ? `${this.currentIndex + 1} / ${this.hits.length}` : "0 / 0"
    );
  }
}
