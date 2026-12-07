import { setIcon } from "obsidian";
import { t } from "../i18n";

export const LIGHTBOX_MIN_SCALE = 0.5;
export const LIGHTBOX_MAX_SCALE = 4.0;

let nextSvgNamespaceId = 1;

export function clampLightboxScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.max(LIGHTBOX_MIN_SCALE, Math.min(LIGHTBOX_MAX_SCALE, Math.round(scale * 100) / 100));
}

export function stepLightboxScale(current: number, deltaY: number): number {
  const factor = deltaY < 0 ? 1.15 : 1 / 1.15;
  return clampLightboxScale(current * factor);
}

export interface LightboxMediaTarget {
  kind: "image" | "mermaid";
  el: HTMLElement;
}

export function findLightboxTarget(eventTarget: EventTarget | null): LightboxMediaTarget | null {
  if (!(eventTarget instanceof Element)) return null;
  const mermaidHost = eventTarget.closest<HTMLElement>(".mermaid");
  if (mermaidHost) {
    const svg = mermaidHost.querySelector<SVGElement>("svg");
    if (svg) return { kind: "mermaid", el: mermaidHost };
  }
  const svg = eventTarget.closest<SVGElement>("svg");
  if (svg && svg.closest(".mermaid")) {
    return { kind: "mermaid", el: svg.closest(".mermaid") as HTMLElement };
  }
  const img = eventTarget.closest<HTMLImageElement>("img");
  if (img && !img.classList.contains("emoji") && !img.closest("a, button, .wf-lightbox")) {
    return { kind: "image", el: img };
  }
  return null;
}

function prepareClonedMermaidSvg(original: SVGElement, frame: HTMLElement): SVGElement {
  const cloned = original.cloneNode(true) as SVGElement;
  const prefix = `wf-lb-${nextSvgNamespaceId++}-`;

  const idMap = new Map<string, string>();
  cloned.querySelectorAll("[id]").forEach((el) => {
    const oldId = el.getAttribute("id");
    if (!oldId) return;
    const nextId = `${prefix}${oldId}`;
    idMap.set(oldId, nextId);
    el.setAttribute("id", nextId);
  });
  if (cloned.hasAttribute("id")) {
    const oldId = cloned.getAttribute("id")!;
    const nextId = `${prefix}${oldId}`;
    idMap.set(oldId, nextId);
    cloned.setAttribute("id", nextId);
  }

  if (idMap.size > 0) {
    cloned.querySelectorAll("*").forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        if (attr.value.includes("url(#")) {
          el.setAttribute(
            attr.name,
            attr.value.replace(/url\(#([^)]+)\)/g, (_m, id: string) => `url(#${idMap.get(id) ?? id})`)
          );
        } else if ((attr.name === "href" || attr.name === "xlink:href") && attr.value.startsWith("#")) {
          const id = attr.value.slice(1);
          if (idMap.has(id)) el.setAttribute(attr.name, `#${idMap.get(id)}`);
        }
      }
    });
    cloned.querySelectorAll("style").forEach((styleEl) => {
      let css = styleEl.textContent ?? "";
      for (const [oldId, nextId] of idMap.entries()) {
        css = css.split(`#${oldId}`).join(`#${nextId}`);
      }
      styleEl.textContent = css;
    });
  }

  cloned.removeAttribute("style");
  const vb = cloned.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
  const origRect = original.getBoundingClientRect();
  const natW = vb && vb.length === 4 && vb[2] > 0 ? vb[2] : origRect.width;
  const natH = vb && vb.length === 4 && vb[3] > 0 ? vb[3] : origRect.height;
  if (natW > 0 && natH > 0) {
    frame.setCssProps({
      "--wf-lb-svg-w": `${Math.round(natW)}px`,
      "--wf-lb-svg-h": `${Math.round(natH)}px`,
    });
  }
  return cloned;
}

/**
 * Paper-and-ink fullscreen Lightbox for images and Mermaid diagrams across
 * BookReaderView and Markdown Reading View. Supports wheel zoom, two-pointer pinch-zoom,
 * drag pan, double-click/double-tap reset, Escape/backdrop dismissal, and focus restoration.
 */
export class PaperLightbox {
  private rootEl: HTMLDivElement | null = null;
  private stageEl: HTMLDivElement | null = null;
  private mediaEl: HTMLElement | null = null;
  private zoomLabelEl: HTMLSpanElement | null = null;
  private restoreFocusTarget: HTMLElement | null = null;
  private focusTimer: number | null = null;

  private scale = 1;
  private panX = 0;
  private panY = 0;
  private dragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragBaseX = 0;
  private dragBaseY = 0;
  private readonly activePointers = new Map<number, { x: number; y: number }>();
  private pinchStartDist = 0;
  private pinchStartScale = 1;
  private lastTapAt = 0;
  private lastTapX = 0;
  private lastTapY = 0;

  private readonly keyCleanupDoc: Map<Document, () => void> = new Map();

  isOpen(): boolean {
    return this.rootEl !== null;
  }

  openTarget(target: LightboxMediaTarget, restoreFocusTarget?: HTMLElement | null): void {
    this.close(false);
    const doc = target.el.ownerDocument;
    if (!doc?.body) return;
    const win = doc.defaultView ?? window;

    this.restoreFocusTarget = restoreFocusTarget ?? (doc.activeElement instanceof HTMLElement ? doc.activeElement : null);
    this.scale = 1;
    this.panX = 0;
    this.panY = 0;
    this.activePointers.clear();

    const root = doc.body.createDiv({
      cls: "wf-lightbox",
      attr: {
        role: "dialog",
        "aria-modal": "true",
        "aria-label": t("lightbox.title"),
        tabindex: "-1",
      },
    });

    const toolbar = root.createDiv({ cls: "wf-lightbox-toolbar" });
    const decBtn = toolbar.createEl("button", {
      cls: "wf-lightbox-btn",
      attr: { type: "button", "aria-label": t("lightbox.zoomOut") },
    });
    setIcon(decBtn, "zoom-out");

    const zoomBtn = toolbar.createEl("button", {
      cls: "wf-lightbox-btn wf-lightbox-zoom-readout",
      text: "100%",
      attr: { type: "button", "aria-label": t("lightbox.reset") },
    });
    this.zoomLabelEl = zoomBtn;

    const incBtn = toolbar.createEl("button", {
      cls: "wf-lightbox-btn",
      attr: { type: "button", "aria-label": t("lightbox.zoomIn") },
    });
    setIcon(incBtn, "zoom-in");

    const closeBtn = toolbar.createEl("button", {
      cls: "wf-lightbox-btn",
      text: "×",
      attr: { type: "button", "aria-label": t("lightbox.close") },
    });

    const stage = root.createDiv({ cls: "wf-lightbox-stage" });
    let mediaNode: HTMLElement | null = null;
    if (target.kind === "image" && target.el instanceof HTMLImageElement) {
      mediaNode = stage.createEl("img", {
        cls: "wf-lightbox-media is-image",
        attr: {
          src: target.el.currentSrc || target.el.src,
          alt: target.el.alt || "",
          draggable: "false",
        },
      });
    } else if (target.kind === "mermaid") {
      const svg = target.el.querySelector("svg");
      if (svg) {
        const frame = stage.createDiv({ cls: "wf-lightbox-media is-mermaid" });
        frame.appendChild(prepareClonedMermaidSvg(svg, frame));
        mediaNode = frame;
      }
    }

    if (!mediaNode) {
      root.remove();
      return;
    }

    this.rootEl = root;
    this.stageEl = stage;
    this.mediaEl = mediaNode;
    this.applyTransform();

    if (target.kind === "image" && target.el instanceof HTMLImageElement) {
      const altText = target.el.alt.trim();
      if (altText && !altText.includes("|")) {
        root.createDiv({ cls: "wf-lightbox-caption", text: altText });
      }
    }

    decBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.setScale(this.scale - 0.25);
    });
    incBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.setScale(this.scale + 0.25);
    });
    zoomBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.reset();
    });
    closeBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.close(true);
    });
    toolbar.addEventListener("click", (evt) => evt.stopPropagation());

    stage.addEventListener("click", (evt) => {
      if (evt.target === stage) {
        this.close(true);
      }
    });
    root.addEventListener("click", (evt) => {
      if (evt.target === root) {
        this.close(true);
      }
    });

    stage.addEventListener(
      "wheel",
      (evt) => {
        evt.preventDefault();
        evt.stopPropagation();
        this.setScale(stepLightboxScale(this.scale, evt.deltaY));
      },
      { passive: false }
    );

    const toggleDoubleZoom = () => {
      if (Math.abs(this.scale - 1) > 0.05) {
        this.reset();
      } else {
        this.scale = 2;
        this.panX = 0;
        this.panY = 0;
        this.applyTransform();
      }
    };

    mediaNode.addEventListener("dblclick", (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      toggleDoubleZoom();
    });

    mediaNode.addEventListener("pointerdown", (evt) => {
      if (evt.pointerType === "mouse" && evt.button !== 0) return;
      if (evt.pointerType !== "mouse") evt.preventDefault();
      evt.stopPropagation();
      this.activePointers.set(evt.pointerId, { x: evt.clientX, y: evt.clientY });

      if (this.activePointers.size === 2) {
        const pts = Array.from(this.activePointers.values());
        this.pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        this.pinchStartScale = this.scale;
        this.dragging = false;
        mediaNode?.classList.remove("is-dragging");
        return;
      }

      if (this.activePointers.size === 1) {
        this.dragging = true;
        this.dragStartX = evt.clientX;
        this.dragStartY = evt.clientY;
        this.dragBaseX = this.panX;
        this.dragBaseY = this.panY;
        mediaNode?.classList.add("is-dragging");
        try {
          mediaNode?.setPointerCapture(evt.pointerId);
        } catch {
          // Ignore capture failures
        }
      }
    });

    mediaNode.addEventListener("pointermove", (evt) => {
      if (!this.activePointers.has(evt.pointerId)) return;
      this.activePointers.set(evt.pointerId, { x: evt.clientX, y: evt.clientY });
      if (this.activePointers.size === 2 && this.pinchStartDist > 0) {
        evt.stopPropagation();
        const pts = Array.from(this.activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        this.setScale(this.pinchStartScale * (dist / this.pinchStartDist));
        return;
      }
      if (!this.dragging) return;
      evt.stopPropagation();
      this.panX = this.dragBaseX + (evt.clientX - this.dragStartX);
      this.panY = this.dragBaseY + (evt.clientY - this.dragStartY);
      this.applyTransform();
    });

    const endDrag = (evt: PointerEvent) => {
      this.activePointers.delete(evt.pointerId);
      if (this.activePointers.size < 2) {
        this.pinchStartDist = 0;
      }
      if (this.dragging && evt.pointerType !== "mouse" && this.activePointers.size === 0) {
        const moved = Math.hypot(evt.clientX - this.dragStartX, evt.clientY - this.dragStartY);
        const now = Date.now();
        if (moved < 10 && now - this.lastTapAt < 300 && Math.hypot(evt.clientX - this.lastTapX, evt.clientY - this.lastTapY) < 28) {
          this.lastTapAt = 0;
          toggleDoubleZoom();
        } else if (moved < 10) {
          this.lastTapAt = now;
          this.lastTapX = evt.clientX;
          this.lastTapY = evt.clientY;
        }
      }
      if (this.dragging) {
        this.dragging = false;
        mediaNode?.classList.remove("is-dragging");
        try {
          mediaNode?.releasePointerCapture(evt.pointerId);
        } catch {
          // Ignore
        }
      }
    };
    mediaNode.addEventListener("pointerup", endDrag);
    mediaNode.addEventListener("pointercancel", endDrag);

    const trapOrder = [decBtn, zoomBtn, incBtn, closeBtn];
    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") {
        evt.preventDefault();
        evt.stopPropagation();
        this.close(true);
      } else if (evt.key === "Tab") {
        evt.preventDefault();
        const curIdx = trapOrder.indexOf(doc.activeElement as HTMLButtonElement);
        const dir = evt.shiftKey ? -1 : 1;
        const nextIdx =
          curIdx === -1 ? (evt.shiftKey ? trapOrder.length - 1 : 0) : (curIdx + dir + trapOrder.length) % trapOrder.length;
        trapOrder[nextIdx].focus();
      } else if (evt.key === "+" || evt.key === "=") {
        evt.preventDefault();
        this.setScale(this.scale + 0.25);
      } else if (evt.key === "-") {
        evt.preventDefault();
        this.setScale(this.scale - 0.25);
      } else if (evt.key === "0") {
        evt.preventDefault();
        this.reset();
      }
    };
    doc.addEventListener("keydown", onKeyDown, true);
    this.keyCleanupDoc.set(doc, () => doc.removeEventListener("keydown", onKeyDown, true));

    this.focusTimer = win.setTimeout(() => {
      this.focusTimer = null;
      root.focus();
    }, 10);
  }

  setScale(next: number): void {
    this.scale = clampLightboxScale(next);
    if (this.scale <= 1) {
      this.panX = 0;
      this.panY = 0;
    }
    this.applyTransform();
  }

  reset(): void {
    this.scale = 1;
    this.panX = 0;
    this.panY = 0;
    this.applyTransform();
  }

  private applyTransform(): void {
    if (this.mediaEl) {
      this.mediaEl.setCssProps({
        "--wf-lb-x": `${Math.round(this.panX)}px`,
        "--wf-lb-y": `${Math.round(this.panY)}px`,
        "--wf-lb-scale": String(this.scale),
      });
    }
    if (this.zoomLabelEl) {
      this.zoomLabelEl.setText(`${Math.round(this.scale * 100)}%`);
    }
  }

  close(restoreFocus = false): boolean {
    if (!this.rootEl) return false;
    const doc = this.rootEl.ownerDocument;
    const win = doc.defaultView ?? window;
    if (this.focusTimer !== null) {
      win.clearTimeout(this.focusTimer);
      this.focusTimer = null;
    }
    const cleanup = doc ? this.keyCleanupDoc.get(doc) : undefined;
    cleanup?.();
    if (doc) this.keyCleanupDoc.delete(doc);

    this.dragging = false;
    this.activePointers.clear();
    this.rootEl.remove();
    this.rootEl = null;
    this.stageEl = null;
    this.mediaEl = null;
    this.zoomLabelEl = null;

    const focusEl = this.restoreFocusTarget;
    this.restoreFocusTarget = null;
    if (restoreFocus && focusEl && focusEl.isConnected) {
      focusEl.focus();
    }
    return true;
  }

  destroy(): void {
    this.close(false);
    for (const fn of this.keyCleanupDoc.values()) fn();
    this.keyCleanupDoc.clear();
  }
}
