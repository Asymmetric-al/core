/**
 * Loads `href` as a new document, leaving nothing of the current Web Studio
 * document behind (AL-2675, council C1 and C12). Its own module so tests can
 * observe it: jsdom cannot navigate.
 *
 * Payload calls this only through the router adapter, for an address outside
 * Web Studio's pages. When the page holds unsaved changes, Payload's
 * leave-without-saving dialog has already asked the person and they chose to
 * leave; its `beforeunload` listener, still attached, would ask a second
 * time. The leave guard stops it for this load, and only for this load.
 *
 * The load goes through slice A's crossing load, which marks the task so a
 * `refresh()` Payload makes in it does not render the current page again on
 * the document that is going away (AR14; council on the joined release,
 * JC8).
 */

import { loadCrossing } from "@asym/auth/tenant-navigation";
import { reloadDocument } from "@asym/database/document-reload";
import { isDocumentSessionAuthorityWithheld } from "@asym/database/document-scope";

const GUARD = Symbol.for("asym.webStudio.leaveGuard");

type GuardedWindow = Window & { [GUARD]?: true };

/**
 * Set when the person chose to leave, for the one load that choice began:
 * its `beforeunload`, which the browser dispatches as the load starts, in
 * the same task, is the one prompt stopped. The mark ends with that event,
 * or with the task if no such event came. A document still here afterwards
 * (Stop, Escape, a 204 or a download at the target, a page restored from the
 * back/forward cache) asks again before it is closed (council on the joined
 * release, JC4, as slice A's AR14 bounds its own mark).
 */
let leaving = false;

const ROUTER_LOAD_LIMIT_MS = 30_000;
const LOAD_START_LIMIT_MS = 1000;
let markEnds: ReturnType<typeof setTimeout> | undefined;
let routerMayLoad = false;
const unsavedForms = new Set<symbol>();

function endLeaving() {
  leaving = false;
  routerMayLoad = false;
}

function endLeavingAfter(limitMs: number) {
  clearTimeout(markEnds);
  markEnds = setTimeout(endLeaving, limitMs);
}

export const hasUnsavedForm = () => unsavedForms.size > 0;

const formListeners = new Set<() => void>();

export function subscribeUnsavedForms(listener: () => void) {
  formListeners.add(listener);

  return () => {
    formListeners.delete(listener);
  };
}

function notifyForms() {
  for (const listener of formListeners) {
    listener();
  }
}

export function holdUnsavedForm(): () => void {
  const form = Symbol("unsaved form");
  unsavedForms.add(form);
  notifyForms();

  return () => {
    unsavedForms.delete(form);
    notifyForms();

    if (!hasUnsavedForm()) {
      endLeaving();
    }
  };
}

function stopSecondPrompt(event: Event) {
  if (!leaving && !isDocumentSessionAuthorityWithheld()) {
    return;
  }

  endLeaving();
  event.stopImmediatePropagation();
}

function letOwnLoadGo({ destination, userInitiated }: NavigateEvent) {
  const isAgreedPage = destination.url === location.href;

  if (
    routerMayLoad &&
    !destination.sameDocument &&
    (isAgreedPage || !userInitiated)
  ) {
    leaving = true;
    endLeavingAfter(LOAD_START_LIMIT_MS);
  }
}

function askAgainWhenRestored(event: PageTransitionEvent) {
  if (event.persisted) {
    endLeaving();
  }
}

/**
 * Installs the leave guard once per document. It must come before Payload's
 * own listener, which Payload adds when a form first holds a change: Chromium
 * runs a window's `beforeunload` listeners in the order they were added,
 * whatever their capture flag. The Web Studio document installs it as it
 * first renders, before any Payload form mounts.
 */
export function installWebStudioLeaveGuard(
  target: GuardedWindow = window,
): void {
  if (target[GUARD]) {
    return;
  }

  target.addEventListener("beforeunload", stopSecondPrompt, { capture: true });
  target.addEventListener("pageshow", askAgainWhenRestored);
  target.addEventListener("beforeinput", endLeaving, { capture: true });
  target.addEventListener("input", endLeaving, { capture: true });

  if ("navigation" in target) {
    target.navigation.addEventListener("navigate", letOwnLoadGo);
  }

  target[GUARD] = true;
}

function chooseToLeave() {
  installWebStudioLeaveGuard();
  leaving = true;
  endLeavingAfter(0);
}

export function letRouterLoad(): void {
  if (hasUnsavedForm()) {
    routerMayLoad = true;
    endLeavingAfter(ROUTER_LOAD_LIMIT_MS);
  }
}

export function reloadWebStudioDocument(): void {
  chooseToLeave();
  reloadDocument();
}

export function loadDocument(
  href: string,
  { replace }: { replace: boolean },
): void {
  chooseToLeave();
  // The shared document load (slice B), which the tenant navigation rule
  // requires for every write of the address, through slice A's crossing.
  loadCrossing(href, replace);
}
