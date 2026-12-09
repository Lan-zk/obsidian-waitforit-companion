export class RovingTabStop {
  constructor(
    private readonly root: HTMLElement,
    private readonly selector = "button",
  ) {
    root.addEventListener("focusin", (event) => this.set(event.target));
    root.addEventListener("keydown", (event) => this.onKeydown(event));
    this.ensure();
  }

  ensure(): void {
    const buttons = this.buttons();
    const visible = buttons.filter(isAvailable);
    const current = visible.find((button) => button.tabIndex === 0) ?? visible[0];
    for (const button of buttons) {
      button.tabIndex = button === current ? 0 : -1;
    }
  }

  private set(target: EventTarget | null): void {
    const buttons = this.buttons();
    const selected = buttons.find((button) => button === target);
    if (!selected || !isAvailable(selected)) {
      return;
    }
    for (const button of buttons) {
      button.tabIndex = button === selected ? 0 : -1;
    }
  }

  private onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    const buttons = this.buttons().filter(isAvailable);
    const index = buttons.findIndex((button) => button === event.target);
    if (index < 0) {
      return;
    }

    let next: HTMLButtonElement;
    switch (event.key) {
      case "ArrowLeft": next = buttons[(index + buttons.length - 1) % buttons.length]; break;
      case "ArrowRight": next = buttons[(index + 1) % buttons.length]; break;
      case "Home": next = buttons[0]; break;
      case "End": next = buttons[buttons.length - 1]; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.set(next);
    next.focus();
  }

  private buttons(): HTMLButtonElement[] {
    return Array.from(this.root.querySelectorAll<HTMLButtonElement>(this.selector));
  }
}

function isAvailable(button: HTMLButtonElement): boolean {
  return !button.disabled && !button.closest("[hidden]") && button.getClientRects().length > 0;
}
