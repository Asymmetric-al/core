import { holdTabOnPendingFocusGuard } from "./base-ui";
import { guardTraversals } from "./traversals";

const COVER = ".staff-session-status-portal";

const PRESS_OF = new Map([
  ["keyup", "keydown"],
  ["pointerup", "pointerdown"],
  ["pointercancel", "pointerdown"],
  ["mouseup", "mousedown"],
  ["touchend", "touchstart"],
  ["touchcancel", "touchstart"],
]);

const PRESSES = new Set(PRESS_OF.values());
const FOCUS = new Set(["focus", "blur", "focusin", "focusout"]);

const NOTHING_BESIDE_THE_COVER = new Set([
  "mousedown",
  "click",
  "submit",
  "paste",
  "cut",
  "dragover",
  "drop",
]);

const SHIELDED = [
  ...PRESSES,
  ...PRESS_OF.keys(),
  ...FOCUS,
  ...NOTHING_BESIDE_THE_COVER,
  "keypress",
  "copy",
  "dblclick",
  "auxclick",
  "contextmenu",
  "wheel",
  "touchmove",
  "pointermove",
  "pointerover",
  "pointerout",
  "pointerenter",
  "pointerleave",
  "mousemove",
  "mouseover",
  "mouseout",
  "mouseenter",
  "mouseleave",
  "dragstart",
  "dragenter",
  "dragleave",
];

function elementOf(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : null;
}

function idOf(press: string, event: Event): string {
  return event instanceof KeyboardEvent ? `${press} ${event.code}` : press;
}

function shieldPage(): () => void {
  const watch = new AbortController();
  const { signal } = watch;
  const state: unknown = window.history.state;
  const address = new URL(window.location.href);
  const stopped = new Set<string>();
  let lastFocus: HTMLElement | null = null;

  function returnFocusToCover() {
    if (!signal.aborted) {
      lastFocus?.focus({ preventScroll: true });
    }
  }

  function endsPressThePageSaw(event: Event): boolean {
    const press = PRESS_OF.get(event.type);

    return press !== undefined && !stopped.has(idOf(press, event));
  }

  function shieldFocus(event: Event, target: Element | null) {
    if (target && !target.closest(COVER)) {
      event.stopImmediatePropagation();
    } else if (event.type === "focusin" && target instanceof HTMLElement) {
      lastFocus = target;
    }
  }

  function shield(event: Event) {
    const target = elementOf(event.target);

    if (FOCUS.has(event.type)) {
      shieldFocus(event, target);

      return;
    }

    const control = target?.closest(`${COVER} [role="alertdialog"]`);

    if (
      endsPressThePageSaw(event) ||
      (control && event.type === "click" && target?.closest("button"))
    ) {
      return;
    }

    event.stopImmediatePropagation();

    if (PRESSES.has(event.type)) {
      stopped.add(idOf(event.type, event));
    }

    if (event instanceof KeyboardEvent && event.type === "keydown") {
      holdTabOnPendingFocusGuard(event);
    }

    if (control) {
      return;
    }

    if (NOTHING_BESIDE_THE_COVER.has(event.type)) {
      event.preventDefault();
    }

    setTimeout(returnFocusToCover, 0);
  }

  for (const type of SHIELDED) {
    window.addEventListener(type, shield, { capture: true, signal });
  }

  const letTraversalsPass = guardTraversals((event) => {
    event.stopImmediatePropagation();

    if (event.type === "popstate") {
      History.prototype.pushState.call(history, state, "", address);
    }
  });

  const fallback = document.createElement("style");
  fallback.textContent = `
    body > :not(${COVER}) { display: none !important; transition: none !important; }
    :root::view-transition { display: none !important; }
  `;
  document.head.append(fallback);
  const hidden = new Set<Element>();

  function hideExposedContent() {
    for (const child of document.body.children) {
      if (!child.matches(`${COVER}, [hidden]`)) {
        child.setAttribute("hidden", "");
        hidden.add(child);
      }
    }
  }

  const portals = new MutationObserver(hideExposedContent);
  portals.observe(document.body, { childList: true });
  hideExposedContent();

  return () => {
    portals.disconnect();
    fallback.remove();

    for (const child of hidden) {
      child.removeAttribute("hidden");
    }

    watch.abort();
    letTraversalsPass();
  };
}

export function shieldPageWhile(
  marker: Element | null,
  attribute: string,
): () => void {
  let dropShield: (() => void) | null = null;

  function follow() {
    if (marker?.hasAttribute(attribute)) {
      dropShield ??= shieldPage();
    } else {
      dropShield?.();
      dropShield = null;
    }
  }

  const watch = new MutationObserver(follow);

  if (marker) {
    watch.observe(marker, { attributeFilter: [attribute] });
    follow();
  }

  return () => {
    watch.disconnect();
    dropShield?.();
  };
}
