import { isCallable } from "./guards";
import { cn } from "./utils";
import type { ClassValue } from "./utils";

type BaseUIClassName<State> = string | ((state: State) => string | undefined);

export function mergeBaseUIClassName(
  baseClassName: ClassValue,
  className?: string,
): string;
export function mergeBaseUIClassName<State>(
  baseClassName: ClassValue,
  className: (state: State) => string | undefined,
): (state: State) => string;
export function mergeBaseUIClassName<State>(
  baseClassName: ClassValue,
  className?: BaseUIClassName<State>,
): string | ((state: State) => string);
/** Preserve Base UI's state callback while merging caller styles after defaults. */
export function mergeBaseUIClassName<State>(
  baseClassName: ClassValue,
  className?: BaseUIClassName<State>,
): string | ((state: State) => string) {
  if (isCallable(className)) {
    return (state) => cn(baseClassName, className(state));
  }

  return cn(baseClassName, className);
}

const modalPopupSelector =
  ':scope > [role="dialog"], :scope > [role="alertdialog"]';

export function holdTabOnPendingFocusGuard(
  event: Pick<
    KeyboardEvent,
    "key" | "defaultPrevented" | "target" | "preventDefault"
  >,
) {
  const guard = event.target;

  if (
    event.key !== "Tab" ||
    event.defaultPrevented ||
    !(guard instanceof HTMLElement) ||
    !guard.hasAttribute("data-base-ui-focus-guard")
  ) {
    return;
  }

  const popup =
    guard.parentElement?.querySelector<HTMLElement>(modalPopupSelector);

  if (!popup) {
    return;
  }

  event.preventDefault();
  requestAnimationFrame(() => {
    if (guard.ownerDocument.activeElement === guard) {
      popup.focus();
    }
  });
}
