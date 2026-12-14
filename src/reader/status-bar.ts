import { RovingTabStop } from "./roving-tab-stop";
import { setIcon } from "obsidian";
import { t } from "../i18n";

import { type ReaderNavigation } from "./navigation";
export interface ReaderStatusHandles {
  statusBar: HTMLDivElement;
  roving: RovingTabStop;
  scrubberEl: HTMLDivElement;
  scrubberFillEl: HTMLDivElement;
  scrubPreviewEl: HTMLDivElement;
  backBtn: HTMLButtonElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  aaBtn: HTMLButtonElement;
  bookmarkBtn: HTMLButtonElement;
  tocBtn: HTMLButtonElement;
  layoutToggleBtn: HTMLButtonElement;
  layoutToggleIcon: HTMLSpanElement;
  layoutToggleText: HTMLSpanElement;
  statusCounter: HTMLElement;
  statusMetaEl: HTMLSpanElement;
  remainingEl: HTMLSpanElement;
}

export function createReaderStatusBar(viewport: HTMLElement): ReaderStatusHandles {
  const statusBar = viewport.createDiv({ cls: "wf-reader-status" });
  const scrubberEl = statusBar.createDiv({
    cls: "wf-reader-scrubber",
    attr: {
      role: "slider",
      tabindex: "0",
      "aria-label": t("reader.scrubberAria"),
      "aria-valuemin": "0",
      "aria-valuemax": "100",
      "aria-valuenow": "0",
    },
  });
  const scrubberFillEl = scrubberEl.createDiv({ cls: "wf-reader-scrubber-fill" });
  const scrubPreviewEl = scrubberEl.createDiv({ cls: "wf-reader-scrub-preview" });
  scrubPreviewEl.hidden = true;

  const controls = statusBar.createDiv({
    cls: "wf-reader-status-controls",
    attr: { role: "toolbar", "aria-label": t("reader.statusToolbar") },
  });
  const navGroup = controls.createDiv({ cls: "wf-reader-status-group" });
  const attr = (label: string, extra?: Record<string, string>) => ({
    type: "button",
    "aria-label": label,
    "data-tooltip-position": "top",
    ...extra,
  });

  const backBtn = navGroup.createEl("button", {
    cls: "wf-reader-nav-btn wf-reader-back-btn clickable-icon",
    text: "↩",
    attr: attr(t("reader.historyBack"), { hidden: "true" }),
  });
  const prevBtn = navGroup.createEl("button", {
    cls: "wf-reader-nav-btn clickable-icon",
    text: "‹",
    attr: attr(t("reader.prevPage")),
  });
  const statusCounter = navGroup.createSpan({ cls: "wf-reader-counter" });
  const nextBtn = navGroup.createEl("button", {
    cls: "wf-reader-nav-btn clickable-icon",
    text: "›",
    attr: attr(t("reader.nextPage")),
  });
  const centerGroup = controls.createDiv({ cls: "wf-reader-status-center" });
  const statusMetaEl = centerGroup.createSpan({ cls: "wf-reader-meta-label" });
  const remainingEl = centerGroup.createSpan({ cls: "wf-reader-remaining-label" });
  remainingEl.hidden = true;

  const rightGroup = controls.createDiv({ cls: "wf-reader-status-actions" });
  const aaBtn = rightGroup.createEl("button", {
    cls: "wf-reader-layout-btn wf-reader-aa-btn clickable-icon",
    text: "Aa",
    attr: attr(t("action.readerAppearance"), { "aria-pressed": "false" }),
  });

  const bookmarkBtn = rightGroup.createEl("button", {
    cls: "wf-reader-layout-btn wf-reader-bookmark-btn clickable-icon",
    attr: attr(t("reader.bookmarkAdd"), { "aria-pressed": "false" }),
  });
  setIcon(bookmarkBtn.createSpan({ cls: "wf-reader-layout-icon" }), "bookmark");

  const tocBtn = rightGroup.createEl("button", {
    cls: "wf-reader-layout-btn wf-reader-toc-btn clickable-icon",
    attr: attr(t("reader.openToc")),
  });
  setIcon(tocBtn.createSpan({ cls: "wf-reader-layout-icon" }), "list");

  const layoutToggleBtn = rightGroup.createEl("button", {
    cls: "wf-reader-layout-btn clickable-icon",
    attr: attr(t("action.switchToSingle")),
  });
  const layoutToggleIcon = layoutToggleBtn.createSpan({ cls: "wf-reader-layout-icon" });
  const layoutToggleText = layoutToggleBtn.createSpan({ cls: "wf-reader-layout-text" });

  return {
    statusBar,
    roving: new RovingTabStop(controls),
    scrubberEl,
    scrubberFillEl,
    scrubPreviewEl,
    backBtn,
    prevBtn,
    nextBtn,
    aaBtn,
    bookmarkBtn,
    tocBtn,
    layoutToggleBtn,
    layoutToggleIcon,
    layoutToggleText,
    statusCounter,
    statusMetaEl,
    remainingEl,
  };
}

export function computeWholeBookPages(params: {
  page: number;
  totalPages: number;
  chapterIndex: number;
  chapterCount: number;
  charsBefore?: number;
  chapterChars?: number;
  totalChars?: number;
}): { currentPage: number; totalPages: number } {
  const safeTotal = Math.max(1, params.totalPages);
  const safePage = Math.max(0, Math.min(safeTotal - 1, params.page));
  if (
    params.chapterCount <= 1 ||
    typeof params.charsBefore !== "number" ||
    typeof params.chapterChars !== "number" ||
    typeof params.totalChars !== "number" ||
    params.chapterChars <= 0 ||
    params.totalChars <= 0
  ) {
    return { currentPage: safePage, totalPages: safeTotal };
  }
  const charsPerPage = params.chapterChars / safeTotal;
  const pagesBefore = Math.round(params.charsBefore / Math.max(1, charsPerPage));
  const wholeTotal = Math.max(safeTotal, Math.round(params.totalChars / Math.max(1, charsPerPage)));
  const wholePage = Math.max(0, Math.min(wholeTotal - 1, pagesBefore + safePage));
  return { currentPage: wholePage, totalPages: wholeTotal };
}

export function formatReaderCounter(params: {
  page: number;
  totalPages: number;
  chapterIndex: number;
  chapterCount: number;
  isSpread: boolean;
  globalProgress: number;
  charsBefore?: number;
  chapterChars?: number;
  totalChars?: number;
}): string {
  const pct = Math.max(0, Math.min(100, Math.round(params.globalProgress * 100)));
  const whole = computeWholeBookPages(params);
  const pageSpan = params.isSpread
    ? `${whole.currentPage * 2 + 1}–${whole.currentPage * 2 + 2} / ${whole.totalPages * 2}`
    : `${whole.currentPage + 1} / ${whole.totalPages}`;
  return `${pageSpan} · ${pct}%`;
}

export function updateReaderStatusBar(
  handles: ReaderStatusHandles,
  params: {
    chapterIndex: number;
    chapterCount: number;
    page: number;
    totalPages: number;
    isSpread: boolean;
    hasHistoryBack: boolean;
    isBookmarked?: boolean;
    globalProgress: number;
    sectionTitle: string;
    remainingLabel?: string | null;
    tocHidden?: boolean;
    charsBefore?: number;
    chapterChars?: number;
    totalChars?: number;
  }
): void {
  const {
    chapterIndex,
    chapterCount,
    page,
    totalPages,
    isSpread,
    hasHistoryBack,
    isBookmarked = false,
    globalProgress,
    sectionTitle,
    remainingLabel = null,
    tocHidden = false,
  } = params;

  handles.prevBtn.disabled = chapterIndex === 0 && page === 0;
  handles.nextBtn.disabled = chapterIndex >= chapterCount - 1 && page >= totalPages - 1;
  if (hasHistoryBack) handles.backBtn.removeAttribute("hidden");
  else handles.backBtn.setAttribute("hidden", "true");
  if (tocHidden) handles.tocBtn.setAttribute("hidden", "true");
  else handles.tocBtn.removeAttribute("hidden");

  handles.bookmarkBtn.classList.toggle("is-active", isBookmarked);
  handles.bookmarkBtn.setAttribute("aria-pressed", isBookmarked ? "true" : "false");
  handles.bookmarkBtn.setAttribute(
    "aria-label",
    isBookmarked ? t("reader.bookmarkRemove") : t("reader.bookmarkAdd")
  );

  setIcon(handles.layoutToggleIcon, isSpread ? "book-open" : "file");
  handles.layoutToggleText.setText(isSpread ? t("reader.doubleShort") : t("reader.singleShort"));
  handles.layoutToggleBtn.setAttribute(
    "aria-label",
    isSpread ? t("action.switchToSingle") : t("action.switchToDouble")
  );
  handles.prevBtn.setAttribute("aria-label", t("reader.prevPage"));
  handles.nextBtn.setAttribute("aria-label", t("reader.nextPage"));
  handles.backBtn.setAttribute("aria-label", t("reader.historyBack"));

  const pct = Math.max(0, Math.min(100, Math.round(globalProgress * 100)));
  if (!handles.scrubberEl.classList.contains("is-scrubbing")) {
    handles.scrubberEl.setAttribute("aria-valuenow", String(pct));
    handles.scrubberEl.setCssProps({ "--wf-scrub-pct": `${pct}%` });
  }
  handles.statusCounter.setText(
    formatReaderCounter({
      page,
      totalPages,
      chapterIndex,
      chapterCount,
      isSpread,
      globalProgress,
      charsBefore: params.charsBefore,
      chapterChars: params.chapterChars,
      totalChars: params.totalChars,
    })
  );
  handles.statusMetaEl.setText(sectionTitle);
  handles.remainingEl.setText(remainingLabel ?? "");
  handles.remainingEl.hidden = !remainingLabel;
  handles.roving.ensure();
}

export function attachScrubberEvents(
  handles: ReaderStatusHandles,
  nav: ReaderNavigation,
  registerDomEvent: <K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    cb: (ev: HTMLElementEventMap[K]) => unknown
  ) => void,
  updateStatus: () => void
): void {
  let scrubbing = false;
  let activeRatio = 0;

  const computeRatio = (clientX: number): number => {
    const rect = handles.scrubberEl.getBoundingClientRect();
    if (!(rect.width > 0)) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const updateScrubUi = (ratio: number) => {
    activeRatio = ratio;
    const preview = nav.previewGlobalRatio(ratio);
    handles.scrubberEl.setCssProps({ "--wf-scrub-pct": `${(ratio * 100).toFixed(2)}%` });
    handles.scrubPreviewEl.setText(`${preview.pct}% · ${preview.label}`);
    handles.scrubPreviewEl.hidden = false;
  };

  registerDomEvent(handles.scrubberEl, "pointerdown", (e: PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    scrubbing = true;
    handles.scrubberEl.classList.add("is-scrubbing");
    try {
      handles.scrubberEl.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture failure on synthetic pointers
    }
    updateScrubUi(computeRatio(e.clientX));
  });

  registerDomEvent(handles.scrubberEl, "pointermove", (e: PointerEvent) => {
    if (!scrubbing) return;
    e.stopPropagation();
    updateScrubUi(computeRatio(e.clientX));
  });

  const endScrub = (commit: boolean, e: PointerEvent) => {
    if (!scrubbing) return;
    scrubbing = false;
    handles.scrubberEl.classList.remove("is-scrubbing");
    handles.scrubPreviewEl.hidden = true;
    try {
      handles.scrubberEl.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    if (commit) void nav.goToGlobalRatio(activeRatio);
    else updateStatus();
  };

  registerDomEvent(handles.scrubberEl, "pointerup", (e: PointerEvent) => {
    e.stopPropagation();
    endScrub(true, e);
  });
  registerDomEvent(handles.scrubberEl, "pointercancel", (e: PointerEvent) => {
    endScrub(false, e);
  });
  registerDomEvent(handles.scrubberEl, "keydown", (e: KeyboardEvent) => {
    const cur = Number(handles.scrubberEl.getAttribute("aria-valuenow") ?? "0") / 100;
    let next: number | null = null;
    if (e.key === "ArrowRight") next = Math.min(1, cur + 0.05);
    else if (e.key === "ArrowLeft") next = Math.max(0, cur - 0.05);
    else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      void nav.goToBookEdge(e.key === "Home" ? "start" : "end");
      return;
    }
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    void nav.goToGlobalRatio(next);
  });
}
