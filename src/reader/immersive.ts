export interface SidebarState {
  left: boolean;
  right: boolean;
}

interface Sidebar {
  collapsed: boolean;
  collapse(): void;
  expand(): void;
}

export function sanitizeSidebarState(value: unknown): SidebarState | undefined {
  if (!value || typeof value !== "object" || !("left" in value) || !("right" in value) ||
      typeof value.left !== "boolean" || typeof value.right !== "boolean") {
    return undefined;
  }
  return { left: value.left, right: value.right };
}

export function applySidebarState(left: Sidebar, right: Sidebar, state: SidebarState): void {
  if (left.collapsed !== state.left) {
    if (state.left) { left.collapse(); } else { left.expand(); }
  }
  if (right.collapsed !== state.right) {
    if (state.right) { right.collapse(); } else { right.expand(); }
  }
}

export function readerEscapeAction(focus: boolean, chromeHidden: boolean): "reveal" | "leave" {
  return focus || chromeHidden ? "reveal" : "leave";
}
