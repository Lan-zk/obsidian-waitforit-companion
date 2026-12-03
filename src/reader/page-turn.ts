/**
 * Page-turn animation engine for `BookReaderView`.
 *
 * Provides two selectable physical paper transitions:
 * - `"curl"` (Plan 1, default): StPageFlip-inspired pure-DOM diagonal corner curl
 *   with inextensible spine constraints, exact mirrored back-face rigid transform,
 *   clip-path geometry, cast crease lighting, and interactive pointer dragging.
 * - `"cover"` (Plan 2): WeChat Read-inspired paper cover slide with soft edge
 *   drop shadow and subtle underlying depth dimming.
 */

export type PageTurnStyle = "curl" | "cover";
export type CurlCorner = "top" | "bottom";

export interface Point2D {
  x: number;
  y: number;
}

export interface CurlGeometry {
  tip: Point2D;
  midpoint: Point2D;
  normal: Point2D;
  polyKept: Point2D[];
  polyFlipped: Point2D[];
  polyBackUv: Point2D[];
  backVisible: boolean;
  backOrigin: Point2D;
  backAngleRad: number;
  castAngleRad: number;
  backCreaseMidUv: Point2D;
  backCreaseAngleRad: number;
  shadowIntensity: number;
}

export interface ComputeCurlOptions {
  sheetWidth: number;
  sheetHeight: number;
  direction: -1 | 1;
  tip: Point2D;
  anchorY: number;
  isSingleReverse?: boolean;
}

export interface PageTurnOptions {
  turnStyle: PageTurnStyle;
  stage: HTMLElement;
  sourceContent: HTMLElement;
  oldSnapshot?: HTMLElement | null;
  oldPage: number;
  newPage: number;
  direction: -1 | 1;
  isSpread: boolean;
  stageWidth: number;
  stageHeight?: number;
  pageWidth: number;
  pageHeight: number;
  pageStride: number;
  singlePad: number;
  corner?: CurlCorner;
  onFinish?: () => void;
}

export interface InteractiveCurlOptions extends Omit<PageTurnOptions, "turnStyle"> {
  pointerSheetPos: Point2D;
  corner: CurlCorner;
}

/** Gentle, tactile book-page S-curve with zero start/end velocity. */
export function easePageCurl(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  const smooth = x * x * x * (x * (x * 6 - 15) + 10);
  const skewed = Math.pow(x, 0.88);
  const glide = skewed * skewed * (3 - 2 * skewed);
  return smooth * 0.45 + glide * 0.55;
}

/** Smooth cubic ease-out for interactive cancel / finish continuation. */
function easeOutQuad(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

/**
 * Filters macOS trackpad inertia tails and discrete mouse wheel clicks so each
 * physical swipe produces at most one page turn.
 */
export class WheelTurnDetector {
  private gestureLocked = false;
  private lastTurnAt = 0;
  private lastTurnDir: -1 | 0 | 1 = 0;
  private lastPacketAt = 0;
  private accumDelta = 0;
  private accumDir: -1 | 0 | 1 = 0;
  private tailMinDelta = Infinity;

  reset(): void {
    this.gestureLocked = false;
    this.lastTurnAt = 0;
    this.lastTurnDir = 0;
    this.lastPacketAt = 0;
    this.accumDelta = 0;
    this.accumDir = 0;
    this.tailMinDelta = Infinity;
  }

  feed(sample: { deltaX: number; deltaY: number; deltaMode?: number; now: number }): -1 | 0 | 1 {
    const mode = sample.deltaMode ?? 0;
    const scale = mode === 1 ? 24 : mode === 2 ? 100 : 1;
    const dx = sample.deltaX * scale;
    const dy = sample.deltaY * scale;
    const dominant = Math.abs(dx) > Math.abs(dy) ? dx : dy;
    if (dominant === 0) return 0;

    const now = sample.now;
    const gap = this.lastPacketAt > 0 ? now - this.lastPacketAt : Infinity;
    const sinceTurn = this.lastTurnAt > 0 ? now - this.lastTurnAt : Infinity;
    const dir: -1 | 1 = dominant > 0 ? 1 : -1;
    const mag = Math.abs(dominant);

    // Always advance packet timestamp, including low-magnitude inertia tail packets.
    this.lastPacketAt = now;

    const isDiscrete =
      mode !== 0 ||
      (sample.deltaX === 0 &&
        Math.abs(sample.deltaY) >= 50 &&
        Number.isInteger(sample.deltaY) &&
        sample.deltaY % 10 === 0);

    if (this.gestureLocked) {
      const shouldUnlock =
        gap >= 260 ||
        (dir !== this.lastTurnDir && sinceTurn >= 180 && mag >= 6) ||
        (isDiscrete && sinceTurn >= 280) ||
        (sinceTurn >= 520 &&
          this.tailMinDelta <= 8 &&
          mag >= 30 &&
          mag >= Math.max(24, this.tailMinDelta * 4));

      if (!shouldUnlock) {
        this.tailMinDelta = Math.min(this.tailMinDelta, mag);
        return 0;
      }

      this.gestureLocked = false;
      this.accumDelta = 0;
      this.accumDir = 0;
    }

    if (gap >= 160 || dir !== this.accumDir) {
      this.accumDelta = 0;
      this.accumDir = dir;
    }

    this.accumDelta += dominant;
    const threshold = isDiscrete ? 24 : 28;
    if (Math.abs(this.accumDelta) >= threshold && sinceTurn >= 180) {
      this.gestureLocked = true;
      this.lastTurnAt = now;
      this.lastTurnDir = dir;
      this.accumDelta = 0;
      this.accumDir = 0;
      this.tailMinDelta = mag;
      return dir;
    }

    return 0;
  }
}

/**
 * Enforces physical inextensibility of a rectangular sheet hinged along `spineX`
 * by clamping `tip` inside both spine corner radius circles (StPageFlip method).
 */
export function clampFoldTip(
  tip: Point2D,
  sheetWidth: number,
  sheetHeight: number,
  spineX: number,
  anchorY: number
): Point2D {
  let x = tip.x;
  let y = tip.y;
  const maxOppR = Math.hypot(sheetWidth, sheetHeight);
  const oppY = sheetHeight - anchorY;

  for (let pass = 0; pass < 2; pass += 1) {
    const dx2 = x - spineX;
    const dy2 = y - oppY;
    const r2 = Math.hypot(dx2, dy2);
    if (r2 > maxOppR && r2 > 0) {
      const scale = maxOppR / r2;
      x = spineX + dx2 * scale;
      y = oppY + dy2 * scale;
    }

    const dx1 = x - spineX;
    const dy1 = y - anchorY;
    const r1 = Math.hypot(dx1, dy1);
    if (r1 > sheetWidth && r1 > 0) {
      const scale = sheetWidth / r1;
      x = spineX + dx1 * scale;
      y = anchorY + dy1 * scale;
    }
  }

  return { x, y };
}

function polygonArea(poly: readonly Point2D[]): number {
  if (poly.length < 3) return 0;
  let area = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) * 0.5;
}

function dedupePolygon(poly: readonly Point2D[]): Point2D[] {
  const out: Point2D[] = [];
  for (const pt of poly) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.05) {
      out.push(pt);
    }
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 0.05) {
      out.pop();
    }
  }
  return polygonArea(out) >= 0.5 ? out : [];
}

/**
 * Sutherland-Hodgman convex polygon clipper against half-plane
 * `((p - origin) · normal) <= 0` (when `keepNonPositive` is true) or `>= 0`.
 */
export function clipPolygonByHalfPlane(
  poly: readonly Point2D[],
  origin: Point2D,
  normal: Point2D,
  keepNonPositive: boolean
): Point2D[] {
  if (poly.length === 0) return [];
  const sign = keepNonPositive ? -1 : 1;
  const insideDist = (p: Point2D): number =>
    ((p.x - origin.x) * normal.x + (p.y - origin.y) * normal.y) * sign;

  const out: Point2D[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = insideDist(a);
    const db = insideDist(b);
    const aIn = da >= 0;
    const bIn = db >= 0;

    if (aIn && bIn) {
      out.push(b);
    } else if (aIn && !bIn) {
      const t = da - db !== 0 ? da / (da - db) : 0;
      out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    } else if (!aIn && bIn) {
      const t = da - db !== 0 ? da / (da - db) : 0;
      out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      out.push(b);
    }
  }

  return dedupePolygon(out);
}

/** Formats a convex polygon for CSS `clip-path`, defaulting empty polygons to a 0-area point. */
export function polygonToCss(poly: readonly Point2D[]): string {
  if (poly.length < 3) return "polygon(0px 0px, 0px 0px, 0px 0px)";
  return `polygon(${poly.map((p) => `${p.x.toFixed(2)}px ${p.y.toFixed(2)}px`).join(", ")})`;
}

/** Computes exact StPageFlip-style fold polygons, mirrored rigid back transform, and lighting vectors. */
export function computeCurlGeometry(opts: ComputeCurlOptions): CurlGeometry {
  const { sheetWidth: W, sheetHeight: H, direction, anchorY, isSingleReverse = false } = opts;
  const fromRight = direction > 0 || isSingleReverse;
  const outerX = fromRight ? W : 0;
  const spineX = fromRight ? 0 : W;
  const corner: Point2D = { x: outerX, y: anchorY };
  const clampedTip = clampFoldTip(opts.tip, W, H, spineX, anchorY);

  const rect: Point2D[] = [
    { x: 0, y: 0 },
    { x: W, y: 0 },
    { x: W, y: H },
    { x: 0, y: H },
  ];

  const dx = corner.x - clampedTip.x;
  const dy = corner.y - clampedTip.y;
  const dist = Math.hypot(dx, dy);
  const s = Math.max(0, Math.min(1, Math.abs(clampedTip.x - outerX) / Math.max(1, 2 * W)));
  const shadowIntensity =
    Math.min(1, s / 0.1) * Math.min(1, (1 - s) / 0.12) * (0.65 + 0.35 * Math.sin(Math.PI * s));

  if (dist < 0.75) {
    return {
      tip: corner,
      midpoint: corner,
      normal: { x: fromRight ? 1 : -1, y: 0 },
      polyKept: rect,
      polyFlipped: [],
      polyBackUv: [],
      backVisible: false,
      backOrigin: { x: 0, y: 0 },
      backAngleRad: 0,
      castAngleRad: fromRight ? 0 : Math.PI,
      backCreaseMidUv: { x: W - corner.x, y: corner.y },
      backCreaseAngleRad: fromRight ? Math.PI : 0,
      shadowIntensity: 0,
    };
  }

  const normal: Point2D = { x: dx / dist, y: dy / dist };
  const midpoint: Point2D = {
    x: (corner.x + clampedTip.x) * 0.5,
    y: (corner.y + clampedTip.y) * 0.5,
  };

  const polyKept = clipPolygonByHalfPlane(rect, midpoint, normal, true);
  const polyFlipped = clipPolygonByHalfPlane(rect, midpoint, normal, false);
  const polyBackUv = polyFlipped.map((p) => ({ x: W - p.x, y: p.y })).reverse();

  // Composing horizontal back-face flip `(x = W - u)` with crease reflection yields a pure 2D rotation.
  const cosT = 2 * normal.x * normal.x - 1;
  const sinT = 2 * normal.x * normal.y;
  const backAngleRad = Math.atan2(sinT, cosT);
  const uCorner = W - outerX;
  const vCorner = anchorY;
  const backOrigin: Point2D = {
    x: clampedTip.x - (uCorner * cosT - vCorner * sinT),
    y: clampedTip.y - (uCorner * sinT + vCorner * cosT),
  };

  return {
    tip: clampedTip,
    midpoint,
    normal,
    polyKept,
    polyFlipped,
    polyBackUv,
    backVisible: polyBackUv.length >= 3,
    backOrigin,
    backAngleRad,
    castAngleRad: Math.atan2(normal.y, normal.x),
    backCreaseMidUv: { x: W - midpoint.x, y: midpoint.y },
    backCreaseAngleRad: Math.atan2(normal.y, -normal.x),
    shadowIntensity,
  };
}

/** Sanitizes a cloned `.wf-reader-content` node for non-interactive page-turn rendering. */
function buildContentSlice(
  source: HTMLElement,
  offsetPx: number,
  pageWidth: number,
  pageHeight: number,
  singlePad: number
): HTMLElement {
  const clone = source.cloneNode(true) as HTMLElement;
  clone.removeAttribute("id");
  clone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  clone.querySelectorAll("video, audio").forEach((media) => {
    (media as HTMLMediaElement).autoplay = false;
  });
  clone.classList.remove("is-turning", "is-dragging");
  clone.classList.add("is-repaginating", "wf-turn-clone");
  clone.setAttribute("aria-hidden", "true");
  clone.setCssProps({
    "--wf-page-offset": `${-offsetPx}px`,
    "--wf-page-width": `${pageWidth}px`,
    "--wf-page-height": `${pageHeight}px`,
    "--wf-single-pad": `${singlePad}px`,
  });
  return clone;
}

interface ActiveCurlSession {
  layer: HTMLDivElement;
  frontPage: HTMLDivElement;
  backPage: HTMLDivElement;
  backSheen: HTMLDivElement;
  castShadow: HTMLDivElement;
  sheetWidth: number;
  sheetHeight: number;
  sheetOffsetX: number;
  direction: -1 | 1;
  anchorY: number;
  isSpread: boolean;
  isSingleReverse: boolean;
  currentTip: Point2D;
  rafId: number | null;
  win: Window;
  finishCb: (() => void) | null;
  isInteractive: boolean;
}

export class PageTurnController {
  private layerEl: HTMLDivElement | null = null;
  private stageEl: HTMLElement | null = null;
  private animations: Animation[] = [];
  private cleanupTimer: number | null = null;
  private timerWin: Window | null = null;
  private finishCb: (() => void) | null = null;
  private curlSession: ActiveCurlSession | null = null;

  /** Cancels any active cover animation, curl animation, or drag session cleanly. */
  cancel(): void {
    this.stageEl?.classList.remove("wf-turn-surface");
    this.stageEl = null;

    if (this.curlSession) {
      if (this.curlSession.rafId !== null) {
        this.curlSession.win.cancelAnimationFrame(this.curlSession.rafId);
        this.curlSession.rafId = null;
      }
      const cb = this.curlSession.finishCb;
      this.curlSession.finishCb = null;
      this.curlSession.layer.remove();
      this.curlSession = null;
      this.layerEl = null;
      this.finishCb = null;
      cb?.();
      return;
    }

    if (this.cleanupTimer !== null) {
      (this.timerWin ?? window).clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    this.timerWin = null;

    for (const anim of this.animations) {
      anim.onfinish = null;
      anim.oncancel = null;
      try {
        anim.cancel();
      } catch {
        // Ignore already-detached animations
      }
    }
    this.animations = [];
    this.layerEl?.remove();
    this.layerEl = null;
    const cb = this.finishCb;
    this.finishCb = null;
    cb?.();
  }

  destroy(): void {
    this.cancel();
  }

  isActive(): boolean {
    return this.layerEl !== null || this.curlSession !== null;
  }

  isInteractive(): boolean {
    return Boolean(this.curlSession?.isInteractive);
  }

  /** Plays either the `"curl"` (Plan 1) or `"cover"` (Plan 2) page turn transition. */
  play(opts: PageTurnOptions): boolean {
    this.cancel();
    opts.stage.classList.add("wf-turn-surface");
    this.stageEl = opts.stage;
    const ok = opts.turnStyle === "cover" ? this.playCoverSlide(opts) : this.playDiagonalCurl(opts);
    if (!ok) {
      opts.stage.classList.remove("wf-turn-surface");
      this.stageEl = null;
    }
    return ok;
  }

  /** Begins an interactive pointer-drag curl session while live content remains on `oldPage`. */
  beginInteractiveCurl(opts: InteractiveCurlOptions): boolean {
    this.cancel();
    const win = opts.stage.ownerDocument.defaultView ?? window;
    const built = this.buildCurlDom(opts, true);
    if (!built) return false;

    opts.stage.classList.add("wf-turn-surface");
    this.stageEl = opts.stage;
    const session: ActiveCurlSession = { ...built, win, isInteractive: true };
    this.curlSession = session;
    this.layerEl = session.layer;
    this.finishCb = opts.onFinish ?? null;
    this.updateInteractiveCurl(opts.pointerSheetPos);
    return true;
  }

  /** Updates an active drag curl from stage-relative pointer coordinates `(px, py)`. */
  updateInteractiveCurl(stagePointer: Point2D): void {
    const session = this.curlSession;
    if (!session || !session.isInteractive) return;
    const tip = this.pointerToTip(session, stagePointer);
    this.applyCurlFrame(session, tip);
  }

  /** Completes (`commit = true`) or springs back (`commit = false`) an interactive drag curl. */
  finishInteractiveCurl(commit: boolean, onComplete?: () => void): void {
    const session = this.curlSession;
    if (!session) {
      onComplete?.();
      return;
    }
    session.isInteractive = false;
    if (onComplete) {
      const prev = session.finishCb;
      session.finishCb = () => {
        prev?.();
        onComplete();
      };
    }

    const { sheetWidth: W, anchorY, direction, isSingleReverse, currentTip } = session;
    const targetTip: Point2D = commit
      ? isSingleReverse
        ? { x: W, y: anchorY }
        : { x: direction > 0 ? -W : 2 * W, y: anchorY }
      : isSingleReverse
        ? { x: -W, y: anchorY }
        : { x: direction > 0 ? W : 0, y: anchorY };

    const remainRatio = Math.max(
      0.18,
      Math.min(1, Math.hypot(targetTip.x - currentTip.x, targetTip.y - currentTip.y) / Math.max(1, 2 * W))
    );
    const durationMs = Math.round((commit ? 320 : 240) * remainRatio + 90);
    const startTip = { ...currentTip };
    let startTime: number | null = null;

    const step = (now: number) => {
      if (this.curlSession !== session) return;
      if (startTime === null) {
        startTime = now;
        session.rafId = session.win.requestAnimationFrame(step);
        return;
      }
      const rawT = Math.min(1, (now - startTime) / durationMs);
      const e = easeOutQuad(rawT);
      const nextTip: Point2D = {
        x: startTip.x + (targetTip.x - startTip.x) * e,
        y: startTip.y + (targetTip.y - startTip.y) * e,
      };
      this.applyCurlFrame(session, nextTip);
      if (rawT < 1) {
        session.rafId = session.win.requestAnimationFrame(step);
      } else {
        session.rafId = session.win.requestAnimationFrame(() => {
          if (this.curlSession !== session) return;
          session.rafId = null;
          this.cancel();
        });
      }
    };

    session.rafId = session.win.requestAnimationFrame(step);
  }

  private pointerToTip(session: ActiveCurlSession, stagePointer: Point2D): Point2D {
    const W = session.sheetWidth;
    const H = session.sheetHeight;
    const y = Math.max(0, Math.min(H, stagePointer.y));
    if (session.isSpread) {
      return { x: stagePointer.x - session.sheetOffsetX, y };
    }
    // Single-page drag maps `[0, W]` linearly onto `[-W, W]` so the fold ridge tracks cursor X.
    return { x: 2 * stagePointer.x - W, y };
  }

  private playDiagonalCurl(opts: PageTurnOptions): boolean {
    const win = opts.stage.ownerDocument.defaultView ?? window;
    const built = this.buildCurlDom(opts, false);
    if (!built) return false;

    const session: ActiveCurlSession = { ...built, win, isInteractive: false };
    this.curlSession = session;
    this.layerEl = session.layer;
    this.finishCb = opts.onFinish ?? null;

    const { sheetWidth: W, sheetHeight: H, direction, anchorY, isSingleReverse } = session;
    const startX = isSingleReverse ? -W : direction > 0 ? W : 0;
    const endX = isSingleReverse ? W : direction > 0 ? -W : 2 * W;
    const liftAmp = Math.min(H * 0.11, W * 0.18);
    const durationMs = opts.isSpread ? 620 : 520;
    let startTime: number | null = null;

    const step = (now: number) => {
      if (this.curlSession !== session) return;
      if (startTime === null) {
        startTime = now;
        session.rafId = win.requestAnimationFrame(step);
        return;
      }
      const rawT = Math.min(1, (now - startTime) / durationMs);
      const e = easePageCurl(rawT);
      const lift = Math.pow(Math.sin(Math.PI * e), 1.15) * liftAmp;
      const y = anchorY === 0 ? lift : H - lift;
      this.applyCurlFrame(session, {
        x: startX + (endX - startX) * e,
        y,
      });
      if (rawT < 1) {
        session.rafId = win.requestAnimationFrame(step);
      } else {
        session.rafId = win.requestAnimationFrame(() => {
          if (this.curlSession !== session) return;
          session.rafId = null;
          this.cancel();
        });
      }
    };

    this.applyCurlFrame(session, { x: startX, y: anchorY });
    session.rafId = win.requestAnimationFrame(step);
    return true;
  }

  private buildCurlDom(
    opts: Omit<PageTurnOptions, "turnStyle">,
    revealTargetUnderlay: boolean
  ): Omit<ActiveCurlSession, "win" | "isInteractive"> | null {
    const {
      stage,
      sourceContent,
      oldSnapshot,
      oldPage,
      newPage,
      direction,
      isSpread,
      stageWidth,
      pageWidth,
      pageHeight,
      pageStride,
      singlePad,
      corner = "bottom",
      onFinish,
    } = opts;

    const oldSource = oldSnapshot ?? sourceContent;
    const halfWidth = stageWidth / 2;
    const sheetWidth = isSpread ? halfWidth : stageWidth;
    const sheetHeight = Math.max(1, opts.stageHeight ?? (stage.clientHeight || pageHeight));
    const sheetOffsetX = isSpread && direction > 0 ? halfWidth : 0;
    const anchorY = corner === "top" ? 0 : sheetHeight;
    const isSingleReverse = !isSpread && direction < 0;

    const layer = stage.createDiv({
      cls: `wf-curl-layer ${isSpread ? "is-spread" : "is-single"} ${direction > 0 ? "dir-next" : "dir-prev"}`,
      attr: { "aria-hidden": "true" },
    });

    if (isSpread) {
      const oldLeftOffset = oldPage * pageStride;
      const oldRightOffset = oldPage * pageStride + halfWidth;
      const newLeftOffset = newPage * pageStride;
      const newRightOffset = newPage * pageStride + halfWidth;

      if (revealTargetUnderlay) {
        const reveal = layer.createDiv({
          cls: `wf-curl-underlay ${direction > 0 ? "is-right" : "is-left"}`,
        });
        reveal.appendChild(
          buildContentSlice(
            sourceContent,
            direction > 0 ? newRightOffset : newLeftOffset,
            pageWidth,
            pageHeight,
            0
          )
        );
      }

      // Keeps opposite spread side steady until the turning leaf crosses over it.
      const underlay = layer.createDiv({
        cls: `wf-curl-underlay ${direction > 0 ? "is-left" : "is-right"}`,
      });
      underlay.appendChild(
        buildContentSlice(
          oldSource,
          direction > 0 ? oldLeftOffset : oldRightOffset,
          pageWidth,
          pageHeight,
          0
        )
      );

      const frontPage = layer.createDiv({
        cls: `wf-curl-front ${direction > 0 ? "is-right" : "is-left"}`,
      });
      frontPage.appendChild(
        buildContentSlice(
          oldSource,
          direction > 0 ? oldRightOffset : oldLeftOffset,
          pageWidth,
          pageHeight,
          0
        )
      );

      const castShadow = layer.createDiv({ cls: "wf-curl-cast-shadow" });

      const backPage = layer.createDiv({ cls: "wf-curl-back" });
      backPage.appendChild(
        buildContentSlice(
          sourceContent,
          direction > 0 ? newLeftOffset : newRightOffset,
          pageWidth,
          pageHeight,
          0
        )
      );
      const backSheen = backPage.createDiv({ cls: "wf-curl-back-sheen" });

      return {
        layer,
        frontPage,
        backPage,
        backSheen,
        castShadow,
        sheetWidth,
        sheetHeight,
        sheetOffsetX,
        direction,
        anchorY,
        isSpread,
        isSingleReverse: false,
        currentTip: { x: direction > 0 ? sheetWidth : 0, y: anchorY },
        rafId: null,
        finishCb: onFinish ?? null,
      };
    }

    // Single-page mode
    const oldOffset = oldPage * pageStride;
    const newOffset = newPage * pageStride;

    if (isSingleReverse) {
      const underlay = layer.createDiv({ cls: "wf-curl-underlay is-full" });
      underlay.appendChild(
        buildContentSlice(oldSource, oldOffset, pageWidth, pageHeight, singlePad)
      );
    } else if (revealTargetUnderlay) {
      const reveal = layer.createDiv({ cls: "wf-curl-underlay is-full" });
      reveal.appendChild(
        buildContentSlice(sourceContent, newOffset, pageWidth, pageHeight, singlePad)
      );
    }

    const frontPage = layer.createDiv({ cls: "wf-curl-front is-full" });
    frontPage.appendChild(
      buildContentSlice(
        isSingleReverse ? sourceContent : oldSource,
        isSingleReverse ? newOffset : oldOffset,
        pageWidth,
        pageHeight,
        singlePad
      )
    );

    const castShadow = layer.createDiv({ cls: "wf-curl-cast-shadow" });
    const backPage = layer.createDiv({ cls: "wf-curl-back is-paper-back" });
    const backSheen = backPage.createDiv({ cls: "wf-curl-back-sheen" });

    return {
      layer,
      frontPage,
      backPage,
      backSheen,
      castShadow,
      sheetWidth,
      sheetHeight,
      sheetOffsetX: 0,
      direction,
      anchorY,
      isSpread: false,
      isSingleReverse,
      currentTip: { x: isSingleReverse ? -sheetWidth : sheetWidth, y: anchorY },
      rafId: null,
      finishCb: onFinish ?? null,
    };
  }

  private applyCurlFrame(session: ActiveCurlSession, rawTip: Point2D): void {
    const geom = computeCurlGeometry({
      sheetWidth: session.sheetWidth,
      sheetHeight: session.sheetHeight,
      direction: session.direction,
      tip: rawTip,
      anchorY: session.anchorY,
      isSingleReverse: session.isSingleReverse,
    });
    session.currentTip = geom.tip;

    if (geom.polyKept.length >= 3) {
      session.frontPage.setCssProps({
        "--wf-curl-clip": polygonToCss(geom.polyKept),
        "--wf-curl-opacity": "1",
      });
    } else {
      session.frontPage.setCssProps({
        "--wf-curl-clip": "polygon(0px 0px, 0px 0px, 0px 0px)",
        "--wf-curl-opacity": "0",
      });
    }

    if (geom.backVisible) {
      const bx = session.sheetOffsetX + geom.backOrigin.x;
      const by = geom.backOrigin.y;
      session.backPage.setCssProps({
        "--wf-curl-width": `${session.sheetWidth}px`,
        "--wf-curl-height": `${session.sheetHeight}px`,
        "--wf-curl-transform": `translate(${bx.toFixed(2)}px, ${by.toFixed(2)}px) rotate(${geom.backAngleRad.toFixed(5)}rad)`,
        "--wf-curl-clip": polygonToCss(geom.polyBackUv),
        "--wf-curl-opacity": "1",
        "--wf-curl-edge-opacity": Math.min(1, geom.shadowIntensity * 1.35).toFixed(3),
      });

      const creaseSpan = Math.hypot(session.sheetWidth, session.sheetHeight) * 2.2;
      session.backSheen.setCssProps({
        "--wf-curl-sheen-span": `${creaseSpan.toFixed(0)}px`,
        "--wf-curl-sheen-transform": `translate(${geom.backCreaseMidUv.x.toFixed(2)}px, ${geom.backCreaseMidUv.y.toFixed(2)}px) rotate(${geom.backCreaseAngleRad.toFixed(5)}rad) translateY(-50%)`,
        "--wf-curl-sheen-opacity": geom.shadowIntensity.toFixed(3),
      });
    } else {
      session.backPage.setCssProps({
        "--wf-curl-opacity": "0",
        "--wf-curl-edge-opacity": "0",
        "--wf-curl-clip": "polygon(0px 0px, 0px 0px, 0px 0px)",
      });
      session.backSheen.setCssProps({
        "--wf-curl-sheen-opacity": "0",
      });
    }

    const shadowMidX = session.sheetOffsetX + geom.midpoint.x;
    const shadowSpan = Math.hypot(session.sheetWidth, session.sheetHeight) * 2.2;
    session.castShadow.setCssProps({
      "--wf-curl-shadow-span": `${shadowSpan.toFixed(0)}px`,
      "--wf-curl-shadow-transform": `translate(${shadowMidX.toFixed(2)}px, ${geom.midpoint.y.toFixed(2)}px) rotate(${geom.castAngleRad.toFixed(5)}rad) translateY(-50%)`,
      "--wf-curl-shadow-opacity": geom.shadowIntensity.toFixed(3),
    });
  }

  /** Plays the Plan 2 WeChat Read-inspired paper cover slide transition. */
  private playCoverSlide(opts: PageTurnOptions): boolean {
    const {
      stage,
      sourceContent,
      oldSnapshot,
      oldPage,
      newPage,
      direction,
      isSpread,
      stageWidth,
      pageWidth,
      pageHeight,
      pageStride,
      singlePad,
      onFinish,
    } = opts;

    if (typeof stage.animate !== "function") return false;
    const oldSource = oldSnapshot ?? sourceContent;
    const oldOffset = oldPage * pageStride;
    const newOffset = newPage * pageStride;
    const slicePad = isSpread ? 0 : singlePad;

    const layer = stage.createDiv({
      cls: `wf-cover-layer ${isSpread ? "is-spread " : ""}${direction > 0 ? "dir-next" : "dir-prev"}`,
      attr: { "aria-hidden": "true" },
    });

    if (direction < 0) {
      const underlay = layer.createDiv({ cls: "wf-cover-underlay" });
      underlay.appendChild(buildContentSlice(oldSource, oldOffset, pageWidth, pageHeight, slicePad));
    }

    const dim = layer.createDiv({ cls: "wf-cover-dim" });
    const sheet = layer.createDiv({ cls: "wf-cover-sheet" });
    sheet.appendChild(
      buildContentSlice(
        direction > 0 ? oldSource : sourceContent,
        direction > 0 ? oldOffset : newOffset,
        pageWidth,
        pageHeight,
        slicePad
      )
    );
    const edgeShadow = sheet.createDiv({ cls: "wf-cover-edge-shadow" });

    this.layerEl = layer;
    this.finishCb = onFinish ?? null;

    const durationMs = isSpread ? 440 : 380;
    const timing: KeyframeAnimationOptions = {
      duration: durationMs,
      easing: "cubic-bezier(0.32, 0.04, 0.22, 1)",
      fill: "forwards",
    };

    const sheetKeyframes: Keyframe[] =
      direction > 0
        ? [
            { transform: "translateX(0px)" },
            { transform: `translateX(${-stageWidth}px)` },
          ]
        : [
            { transform: `translateX(${-stageWidth}px)` },
            { transform: "translateX(0px)" },
          ];

    const dimKeyframes: Keyframe[] =
      direction > 0
        ? [{ opacity: 0.14 }, { opacity: 0 }]
        : [{ opacity: 0 }, { opacity: 0.14 }];

    const edgeKeyframes: Keyframe[] =
      direction > 0
        ? [{ opacity: 1 }, { opacity: 1, offset: 0.72 }, { opacity: 0 }]
        : [{ opacity: 0 }, { opacity: 1, offset: 0.28 }, { opacity: 1 }];

    const sheetAnim = sheet.animate(sheetKeyframes, timing);
    const dimAnim = dim.animate(dimKeyframes, { duration: durationMs, easing: "linear", fill: "forwards" });
    const edgeAnim = edgeShadow.animate(edgeKeyframes, {
      duration: durationMs,
      easing: "linear",
      fill: "forwards",
    });
    this.animations = [sheetAnim, dimAnim, edgeAnim];

    const win = stage.ownerDocument.defaultView ?? window;
    const done = () => {
      if (this.layerEl !== layer) return;
      win.requestAnimationFrame(() => {
        if (this.layerEl !== layer) return;
        this.cancel();
      });
    };
    sheetAnim.onfinish = done;
    sheetAnim.oncancel = done;
    this.timerWin = win;
    this.cleanupTimer = win.setTimeout(() => {
      if (this.layerEl !== layer) return;
      this.cancel();
    }, durationMs + 80);
    return true;
  }
}
