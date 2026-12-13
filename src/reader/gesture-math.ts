/** Touch swipe & drag thresholds (borrowed from MD Reader). */
export const DRAG_CLAIM_PX = 10;
export const SWIPE_DISTANCE_PX = 48;
export const FLICK_DISTANCE_PX = 20;
export const FLICK_VELOCITY_PX_MS = 0.35;
export const OS_EDGE_GUARD_PX = 28;

export function canScrollElement(el: HTMLElement, dx: number, dy: number): boolean {
  const win = el.ownerDocument.defaultView;
  if (!win) return false;
  const style = win.getComputedStyle(el);
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (!/(auto|scroll)/.test(style.overflowX)) return false;
    return dx > 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollLeft > 0;
  }
  if (!/(auto|scroll)/.test(style.overflowY)) return false;
  return dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0;
}

export function touchDistance(touches: TouchList): number {
  return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
}

export function computePinchScale(baseScale: number, d0: number, d1: number): number {
  if (!(d0 > 0) || !(d1 > 0)) return baseScale;
  const raw = baseScale * (d1 / d0);
  return Math.max(0.7, Math.min(1.6, Math.round(raw * 20) / 20));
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
