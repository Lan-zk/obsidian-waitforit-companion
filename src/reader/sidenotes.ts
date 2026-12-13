/**
 * Automatic Tufte numbered sidenotes (`MAR-01`): transforms standard Obsidian
 * Reading View footnotes (`[^1]` + `<section class="footnotes">`) into
 * Waitforit's `.wf-margin-toggle.sidenote-number` + `.wf-margin-check` +
 * `.sidenote` hooks, with virtualized long-note fallback and live settings sync.
 */
import {
  MarkdownRenderChild,
  MarkdownRenderer,
  TFile,
  type App,
  type MarkdownPostProcessorContext,
} from "obsidian";
import {
  extractFootnoteKey,
  extractRenderHash,
  parseFootnoteMeta,
  resolveFootnoteFromMeta,
  type FootnoteMeta,
  type FootnoteRefDescriptor,
} from "./footnotes";
import { findInlineCitationMatches, parseReferenceBlock } from "./ai-citations";
import { stripFrontmatter } from "./markdown-utils";

export interface DomFootnoteRecord {
  rawId: string;
  key: string | null;
  ordinal: number;
  li: HTMLLIElement;
}

const INLINE_SKIP_SELECTOR =
  ".callout, .sidenote, .marginnote, section.footnotes, table";

/**
 * Normalizes cloned footnote DOM nodes into phrasing-safe content for `<span class="sidenote">`
 * using Obsidian's `createSpan` helpers (avoiding `<p>` inside `<span>`).
 */
function populateSidenoteSpan(sourceContainer: Element, targetSpan: HTMLElement): void {
  const children = Array.from(sourceContainer.childNodes);
  const meaningful = children.filter(
    (node) => node.nodeType !== Node.TEXT_NODE || Boolean(node.textContent?.trim())
  );

  if (meaningful.length === 1 && meaningful[0] instanceof Element && meaningful[0].tagName === "P") {
    for (const inner of Array.from(meaningful[0].childNodes)) {
      if (inner instanceof Element && inner.classList.contains("footnote-backref")) continue;
      targetSpan.appendChild(inner.cloneNode(true));
    }
    return;
  }

  for (const node of children) {
    if (node instanceof Element) {
      if (node.classList.contains("footnote-backref")) continue;
      if (/^(P|DIV|BLOCKQUOTE)$/i.test(node.tagName)) {
        const lineSpan = targetSpan.createSpan({ cls: "wf-sidenote-line" });
        for (const inner of Array.from(node.childNodes)) {
          if (inner instanceof Element && inner.classList.contains("footnote-backref")) continue;
          lineSpan.appendChild(inner.cloneNode(true));
        }
        if (!lineSpan.textContent?.trim() && lineSpan.children.length === 0) lineSpan.remove();
        continue;
      }
      if (/^(UL|OL)$/i.test(node.tagName)) {
        for (const li of Array.from(node.querySelectorAll(":scope > li"))) {
          const itemSpan = targetSpan.createSpan({ cls: "wf-sidenote-line" });
          itemSpan.appendText("• ");
          for (const inner of Array.from(li.childNodes)) {
            if (inner instanceof Element && inner.classList.contains("footnote-backref")) continue;
            itemSpan.appendChild(inner.cloneNode(true));
          }
        }
        continue;
      }
    }
    const cloned = node.cloneNode(true);
    if (cloned instanceof Element) {
      cloned.querySelectorAll(".footnote-backref").forEach((b) => b.remove());
    }
    targetSpan.appendChild(cloned);
  }
}

interface DocRenderState {
  sourcePath: string;
  metaPromise: Promise<FootnoteMeta | null> | null;
  domByRawId: Map<string, DomFootnoteRecord>;
  domByKey: Map<string, DomFootnoteRecord>;
  domByOrdinal: Map<number, DomFootnoteRecord>;
  floatedRawIds: Set<string>;
  floatedKeys: Set<string>;
  floatedOrdinals: Set<number>;
  footnoteSections: Set<HTMLElement>;
  activeChildren: number;
}

class SidenoteRenderChild extends MarkdownRenderChild {
  unloaded = false;

  constructor(
    containerEl: HTMLElement,
    private readonly docId: string,
    private readonly manager: SidenoteManager,
    private readonly sections: readonly HTMLElement[]
  ) {
    super(containerEl);
  }

  onload(): void {
    this.manager.retainDoc(this.docId);
  }

  onunload(): void {
    this.unloaded = true;
    this.manager.releaseDoc(this.docId, this.sections);
  }
}

/** Extracts raw ID, href, display ordinal, and original Markdown label from Obsidian's footnote `<sup>`. */
export function extractFootnoteRefDescriptor(sup: HTMLElement): FootnoteRefDescriptor {
  const link = sup.querySelector<HTMLAnchorElement>("a.footnote-link, a");
  const footref = link?.getAttribute("data-footref")?.trim() || null;
  const rawText = link?.textContent?.replace(/^\[|\]$/g, "").trim() || null;
  return {
    rawId: sup.getAttribute("data-footnote-id") ?? sup.id ?? null,
    href: link?.getAttribute("href") ?? null,
    footref,
    ordinalText: rawText ?? footref,
  };
}

export class SidenoteManager {
  private readonly docs = new Map<string, DocRenderState>();
  private readonly citations = new WeakMap<TFile, Promise<ReturnType<typeof parseReferenceBlock>>>();
  private nextId = 0;

  constructor(private readonly app: App) {}

  retainDoc(docId: string): void {
    const doc = this.docs.get(docId);
    if (doc) doc.activeChildren += 1;
  }

  releaseDoc(docId: string, sections: readonly HTMLElement[] = []): void {
    const doc = this.docs.get(docId);
    if (!doc) return;
    let removedSection = false;
    for (const sec of sections) {
      if (doc.footnoteSections.delete(sec)) removedSection = true;
    }
    doc.activeChildren = Math.max(0, doc.activeChildren - 1);
    if (doc.activeChildren === 0) {
      this.docs.delete(docId);
      return;
    }
    if (removedSection) {
      this.rebuildDomLookup(doc);
    }
  }

  invalidateFile(sourcePath: string): void {
    if (!sourcePath) return;
    const file = this.app.vault.getFileByPath(sourcePath);
    if (file) { this.citations.delete(file); }
    for (const doc of this.docs.values()) {
      if (doc.sourcePath === sourcePath) {
        doc.metaPromise = null;
        doc.domByRawId.clear();
        doc.domByKey.clear();
        doc.domByOrdinal.clear();
        doc.floatedRawIds.clear();
        doc.floatedKeys.clear();
        doc.floatedOrdinals.clear();
      }
    }
  }

  clear(): void {
    this.docs.clear();
  }

  private deriveDocKey(
    sections: readonly HTMLElement[],
    refs: readonly HTMLElement[],
    ctx: MarkdownPostProcessorContext
  ): string {
    for (const sup of refs) {
      const link = sup.querySelector<HTMLAnchorElement>("a.footnote-link, a");
      const hash =
        extractRenderHash(link?.getAttribute("href")) ??
        extractRenderHash(sup.getAttribute("data-footnote-id") ?? sup.id);
      if (hash) return `${ctx.sourcePath}::${hash}`;
    }
    for (const sec of sections) {
      const li = sec.querySelector<HTMLElement>("li");
      if (li) {
        const hash = extractRenderHash(li.getAttribute("data-footnote-id") ?? li.id);
        if (hash) return `${ctx.sourcePath}::${hash}`;
      }
    }
    return ctx.sourcePath ? `${ctx.sourcePath}::${ctx.docId}` : ctx.docId;
  }

  private getOrCreateDoc(docId: string, sourcePath: string): DocRenderState {
    let state = this.docs.get(docId);
    if (!state) {
      state = {
        sourcePath,
        metaPromise: null,
        domByRawId: new Map(),
        domByKey: new Map(),
        domByOrdinal: new Map(),
        floatedRawIds: new Set(),
        floatedKeys: new Set(),
        floatedOrdinals: new Set(),
        footnoteSections: new Set(),
        activeChildren: 0,
      };
      this.docs.set(docId, state);
    }
    return state;
  }

  private getMeta(state: DocRenderState): Promise<FootnoteMeta | null> {
    if (!state.metaPromise) {
      state.metaPromise = (async () => {
        if (!state.sourcePath) return null;
        const file = this.app.vault.getFileByPath(state.sourcePath);
        if (!(file instanceof TFile)) return null;
        const raw = await this.app.vault.cachedRead(file);
        return parseFootnoteMeta(stripFrontmatter(raw));
      })();
    }
    return state.metaPromise;
  }

  private rebuildDomLookup(state: DocRenderState): void {
    state.domByRawId.clear();
    state.domByKey.clear();
    state.domByOrdinal.clear();
    for (const section of state.footnoteSections) {
      const items = Array.from(section.querySelectorAll<HTMLLIElement>(":scope > ol > li, :scope li"));
      items.forEach((li, index) => {
        const rawId = li.getAttribute("data-footnote-id") ?? li.id ?? "";
        const key = extractFootnoteKey(rawId);
        const ordinal = index + 1;
        const record: DomFootnoteRecord = { rawId, key, ordinal, li };
        if (rawId) state.domByRawId.set(rawId, record);
        if (key && !state.domByKey.has(key)) state.domByKey.set(key, record);
        if (!state.domByOrdinal.has(ordinal)) state.domByOrdinal.set(ordinal, record);
      });
    }
    this.syncBottomSections(state);
  }

  private registerFootnoteSection(state: DocRenderState, section: HTMLElement): void {
    state.footnoteSections.add(section);
    this.rebuildDomLookup(state);
  }

  private syncBottomSections(state: DocRenderState): void {
    for (const section of state.footnoteSections) {
      const items = Array.from(section.querySelectorAll<HTMLLIElement>(":scope > ol > li, :scope li"));
      if (items.length === 0) continue;

      let floatedCount = 0;
      items.forEach((li, index) => {
        const rawId = li.getAttribute("data-footnote-id") ?? li.id ?? "";
        const key = extractFootnoteKey(rawId);
        const ordinal = index + 1;
        const isFloated =
          (rawId && state.floatedRawIds.has(rawId)) ||
          (key && state.floatedKeys.has(key)) ||
          state.floatedOrdinals.has(ordinal);
        li.classList.toggle("wf-footnote-floated", Boolean(isFloated));
        if (isFloated) floatedCount++;
      });

      section.classList.toggle("wf-footnotes-all-floated", floatedCount === items.length);
    }
  }

  private resolveDomRecord(
    state: DocRenderState,
    ref: FootnoteRefDescriptor
  ): DomFootnoteRecord | null {
    const cleanHref = ref.href?.replace(/^#/, "") ?? "";
    if (cleanHref && state.domByRawId.has(cleanHref)) {
      return state.domByRawId.get(cleanHref)!;
    }
    const key = extractFootnoteKey(ref.href) ?? extractFootnoteKey(ref.rawId);
    const labelCompatible = !ref.footref || !key || ref.footref === key;
    if (labelCompatible && key && state.domByKey.has(key)) {
      return state.domByKey.get(key)!;
    }
    const ord = parseInt(ref.ordinalText ?? "", 10);
    if (labelCompatible && Number.isFinite(ord) && state.domByOrdinal.has(ord)) {
      const byOrd = state.domByOrdinal.get(ord)!;
      if (!key || !byOrd.key || byOrd.key === key) {
        return byOrd;
      }
    }
    return null;
  }

  private injectSidenote(
    refEl: HTMLElement,
    sourceContainer: Element,
    state: DocRenderState,
    tracking: { rawId?: string; key?: string | null; ordinal?: number }
  ): void {
    if (!refEl.parentElement) return;
    const id = `wf-sn-${++this.nextId}`;
    const numAttr = tracking.ordinal && tracking.ordinal > 0 ? String(tracking.ordinal) : null;
    const label = refEl.createEl("label", {
      cls: "wf-margin-toggle sidenote-number wf-auto-sidenote-toggle",
      text: "⊕",
      attr: {
        for: id,
        ...(numAttr ? { "data-sidenote-num": numAttr } : {}),
      },
    });
    const checkbox = refEl.createEl("input", {
      cls: "wf-margin-check wf-auto-sidenote-check",
      attr: { type: "checkbox", id },
    });
    const sidenote = refEl.createSpan({
      cls: "sidenote wf-auto-sidenote",
      attr: numAttr ? { "data-sidenote-num": numAttr } : undefined,
    });
    populateSidenoteSpan(sourceContainer, sidenote);

    refEl.classList.add("wf-fn-replaced");
    refEl.after(label, checkbox, sidenote);

    if (tracking.rawId) state.floatedRawIds.add(tracking.rawId);
    if (tracking.key) state.floatedKeys.add(tracking.key);
    if (tracking.ordinal && tracking.ordinal > 0) state.floatedOrdinals.add(tracking.ordinal);
    this.syncBottomSections(state);
  }

  private async renderCitations(el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> {
    const file = this.app.vault.getFileByPath(ctx.sourcePath);
    if (!file || !/\[\d/.test(el.textContent ?? "")) { return; }
    let pending = this.citations.get(file);
    if (!pending) {
      pending = this.app.vault.cachedRead(file).then(parseReferenceBlock);
      this.citations.set(file, pending);
    }
    const { refs, start } = await pending;
    if (!refs.size || (ctx.getSectionInfo(el)?.lineStart ?? -1) >= start) { return; }

    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!node.parentElement?.closest("code, pre, a, input, .cm-inline-code, sup, .footnotes, .sidenote, .marginnote")) {
        nodes.push(node);
      }
    }
    for (const node of nodes) {
      for (const match of findInlineCitationMatches(node.data, refs).reverse()) {
        // Split from the right so earlier offsets remain valid.
        node.splitText(match.end);
        const marker = node.splitText(match.start);
        const host = createFragment();
        const id = `wf-ai-ref-${++this.nextId}`;
        const sup = host.createEl("sup", { cls: "wf-ai-citation-ref" });
        sup.createEl("label", { text: marker.data, attr: { for: id } });
        host.createEl("input", { cls: "wf-margin-check", attr: { type: "checkbox", id } });
        host.createSpan({ cls: "sidenote wf-ai-citation-aside",
          text: match.keys.map(key => `[${key}] ${refs.get(key)}`).join(" ") });
        marker.replaceWith(host);
      }
    }
  }

  async process(el: HTMLElement, ctx: MarkdownPostProcessorContext, enableAiCitations: boolean): Promise<void> {
    // Native PDF export renders footnotes inside a print container.
    if (el.closest(".print")) {
      return;
    }
    if (el.closest(".wf-reader-content, .wf-reader-fn-pop, .wf-companion-offscreen")) return;

    if (enableAiCitations) { await this.renderCitations(el, ctx); }

    const sections = Array.from(el.querySelectorAll<HTMLElement>("section.footnotes"));
    const refs = Array.from(el.querySelectorAll<HTMLElement>("sup.footnote-ref")).filter(
      (sup) => !sup.hasAttribute("data-wf-sidenote") && !sup.closest(INLINE_SKIP_SELECTOR)
    );
    if (sections.length === 0 && refs.length === 0) return;

    const docKey = this.deriveDocKey(sections, refs, ctx);
    const state = this.getOrCreateDoc(docKey, ctx.sourcePath);
    const child = new SidenoteRenderChild(el, docKey, this, sections);
    ctx.addChild(child);

    for (const section of sections) {
      this.registerFootnoteSection(state, section);
    }
    if (refs.length === 0) return;

    const pendingMetaRefs: { sup: HTMLElement; desc: FootnoteRefDescriptor }[] = [];

    for (const sup of refs) {
      sup.setAttribute("data-wf-sidenote", "1");
      const desc = extractFootnoteRefDescriptor(sup);

      const domHit = this.resolveDomRecord(state, desc);
      if (domHit) {
        const parsedOrd = parseInt(desc.ordinalText ?? "", 10);
        this.injectSidenote(sup, domHit.li, state, {
          rawId: domHit.rawId,
          key: domHit.key,
          ordinal: Number.isFinite(parsedOrd) && parsedOrd > 0 ? parsedOrd : domHit.ordinal,
        });
      } else {
        pendingMetaRefs.push({ sup, desc });
      }
    }

    if (pendingMetaRefs.length === 0) return;
    const meta = await this.getMeta(state);
    if (!meta || child.unloaded) return;

    for (const { sup, desc } of pendingMetaRefs) {
      if (child.unloaded || !sup.parentElement) continue;
      const domHit = this.resolveDomRecord(state, desc);
      if (domHit) {
        const parsedOrd = parseInt(desc.ordinalText ?? "", 10);
        this.injectSidenote(sup, domHit.li, state, {
          rawId: domHit.rawId,
          key: domHit.key,
          ordinal: Number.isFinite(parsedOrd) && parsedOrd > 0 ? parsedOrd : domHit.ordinal,
        });
        continue;
      }

      const resolved = resolveFootnoteFromMeta(desc, meta);
      if (!resolved) continue;

      const tempHost = el.createDiv({ cls: "wf-companion-offscreen" });
      tempHost.remove();
      await MarkdownRenderer.render(this.app, resolved.markdown, tempHost, ctx.sourcePath, child);
      if (child.unloaded || !sup.parentElement) continue;

      const cleanHref = desc.href?.replace(/^#/, "");
      this.injectSidenote(sup, tempHost, state, {
        rawId: cleanHref,
        key: resolved.key,
        ordinal: resolved.ordinal,
      });
    }
  }
}
