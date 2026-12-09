const COLLAPSED = "is-collapsed";

export class PropertiesCollapser {
  private collapsedByUs = new WeakSet<HTMLElement>();
  private seen = new WeakSet<HTMLElement>();
  private observer?: MutationObserver;

  collapse(root: ParentNode): void {
    for (const box of root.querySelectorAll<HTMLElement>(".markdown-preview-view .metadata-container")) {
      if (this.seen.has(box)) {
        continue;
      }
      this.seen.add(box);
      if (box.classList.contains(COLLAPSED)) {
        continue;
      }
      setCollapsed(box, true);
      this.collapsedByUs.add(box);
      this.observer ??= new MutationObserver((records) => this.releaseManualChanges(records));
      this.observer.observe(box, { attributes: true, attributeFilter: ["class"], attributeOldValue: true });
    }
  }

  restore(roots: Iterable<ParentNode>): void {
    if (this.observer) {
      this.releaseManualChanges(this.observer.takeRecords());
      this.observer.disconnect();
      this.observer = undefined;
    }
    for (const root of roots) {
      for (const box of root.querySelectorAll<HTMLElement>(".metadata-container")) {
        if (this.collapsedByUs.has(box)) {
          setCollapsed(box, false);
        }
      }
    }
    this.collapsedByUs = new WeakSet();
    this.seen = new WeakSet();
  }

  private releaseManualChanges(records: MutationRecord[]): void {
    for (const { target, oldValue } of records) {
      const box = target as HTMLElement;
      // The old class also catches an expand followed immediately by a manual collapse.
      if (!box.classList.contains(COLLAPSED) || !oldValue?.split(/\s+/).includes(COLLAPSED)) {
        this.collapsedByUs.delete(box);
      }
    }
  }
}

function setCollapsed(box: HTMLElement, collapsed: boolean): void {
  box.classList.toggle(COLLAPSED, collapsed);
  box.querySelector(".metadata-properties-heading .collapse-indicator")?.classList.toggle(COLLAPSED, collapsed);
}
