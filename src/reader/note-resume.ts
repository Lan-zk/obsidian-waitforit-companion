import type { MarkdownView, TFile } from "obsidian";

function clamp(value: number) {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

export function computeScrollRatio(scrollTop: number, scrollHeight: number, clientHeight: number) {
  return scrollHeight > clientHeight ? clamp(scrollTop / (scrollHeight - clientHeight)) : 0;
}

export function computeRestoreScrollTop(ratio: number, scrollHeight: number, clientHeight: number) {
  const range = scrollHeight - clientHeight;
  return Number.isFinite(range) ? clamp(ratio) * Math.max(0, range) : 0;
}

export class NoteResumeController {
  private positions = new WeakMap<TFile, number>();
  private bindings = new Map<HTMLElement, { file: TFile; stop: () => void }>();

  sync(views: MarkdownView[]) {
    const live = new Set<HTMLElement>();
    for (const view of views) {
      const el = view.contentEl.querySelector<HTMLElement>(".markdown-preview-view");
      const file = view.file;
      if (!el || !file || view.getMode() !== "preview") { continue; }
      live.add(el);
      if (this.bindings.get(el)?.file === file) { continue; }
      this.bindings.get(el)?.stop();
      const ratio = this.positions.get(file);
      const frame = el.win.requestAnimationFrame(() => {
        if (view.file === file && ratio !== undefined) {
          el.scrollTop = computeRestoreScrollTop(ratio, el.scrollHeight, el.clientHeight);
        }
      });
      const save = () => {
        if (view.file === file && el.scrollHeight > el.clientHeight) {
          this.positions.set(file, computeScrollRatio(el.scrollTop, el.scrollHeight, el.clientHeight));
        }
      };
      el.addEventListener("scroll", save);
      this.bindings.set(el, { file, stop: () => {
        el.win.cancelAnimationFrame(frame);
        el.removeEventListener("scroll", save);
      } });
    }
    for (const [el, binding] of this.bindings) {
      if (!live.has(el)) { binding.stop(); this.bindings.delete(el); }
    }
  }
}
