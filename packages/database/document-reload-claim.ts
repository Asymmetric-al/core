import { z } from "zod";

import { loadDocument, reloadDocument } from "./document-reload";
import { readBrowserSessionSignal } from "./document-session";

/**
 * The one bounded reload every scope guard uses (council on the joined
 * release, JB2): the scope provider, the tenant segment's watcher and
 * reload, `TenantDocument`, and a retired scope (JB1). A tab reloads an
 * address at most once in `RELOAD_CLAIM_MS`, so a fault that a reload does
 * not cure ends on a page with a way out instead of reloading for ever.
 * Each address keeps its own record.
 *
 * Two causes, bounded differently (check of the fix lists, JR3):
 *
 * - `"crossing"`: a navigation that landed outside the document's scope.
 *   The new document cures it, so a document that renders in its scope
 *   forgets these claims (`forgetDocumentReload`), and switching
 *   organization twice in a few seconds reloads both times. And the claim
 *   stops only the document its own reload loaded: that document meeting
 *   the crossing again is the loop. A document the person navigated to (a
 *   link, an address, the history) makes a new crossing, so a reloaded page
 *   left before it hydrated, which never rendered and never forgot its
 *   claim, does not leave the next switch on the notice (Web Studio's suite
 *   on a production build, after the develop merge). Where the browser
 *   cannot say how the document was loaded, the claim stops it, as before.
 * - `"refused"`: the server refused the scope, or another person signed in.
 *   A page that renders and is then refused every time would claim, reload,
 *   render and forget for ever, so this claim is kept for the window
 *   whatever renders.
 *
 * Its own module, beside `./document-reload`, which tests replace.
 */

/** Why a guard asks for the reload. */
export type DocumentReloadCause = "crossing" | "refused";

/** This tab's memory of the reloads it tried, by cause: each address, and when. */
export const DOCUMENT_RELOAD_CLAIM_KEYS: Record<DocumentReloadCause, string> = {
  crossing: "asym:document-reload",
  refused: "asym:document-reload-refused",
};

const RELOAD_CLAIMS = DOCUMENT_RELOAD_CLAIM_KEYS;

/** How long a reload of an address counts as the one already tried. */
export const RELOAD_CLAIM_MS = 30_000;

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;

  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.codePointAt(i) ?? 0;
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }

  return hash.toString(16).padStart(8, "0");
}

export function opaqueReloadAddressKey(href: string): string {
  return `h:${fnv1a32(href, 0x81_1c_9d_c5)}${fnv1a32(`${href.length}:${href}`, 0x01_00_01_93)}`;
}

const storedClaimsSchema = z.record(
  z.string(),
  z.number().nullable().catch(null),
);

const navigationEntrySchema = z.object({ type: z.string().min(1) });

function readClaims(key: string, now: number): Map<string, number> {
  const raw = window.sessionStorage.getItem(key);

  const stored = storedClaimsSchema.safeParse(
    raw === null || raw === "" ? null : JSON.parse(raw),
  );

  const claims = new Map<string, number>();

  if (!stored.success) {
    return claims;
  }

  for (const [entryKey, at] of Object.entries(stored.data)) {
    if (at !== null && now - at < RELOAD_CLAIM_MS) {
      claims.set(entryKey, at);
    }
  }

  return claims;
}

/**
 * Whether a reload loaded this document, from the navigation timing entry:
 * `false` when the person navigated to it, `null` where the browser cannot
 * say.
 */
function loadedByReload(): boolean | null {
  try {
    const [entry] = performance.getEntriesByType("navigation");
    const navigation = navigationEntrySchema.safeParse(entry);

    return navigation.success ? navigation.data.type === "reload" : null;
  } catch {
    return null;
  }
}

/**
 * Claims this tab's one reload of the current address for `cause`: `false`
 * when a reload of it for that cause was already tried within
 * `RELOAD_CLAIM_MS` (and, for a crossing, no document has rendered in its
 * scope since and this document is not one the person navigated to), which
 * would make another one a loop. Without session storage a tab cannot
 * remember the reload, so it does not reload (a person whose browser refuses
 * storage cannot sign in either).
 */
export function claimDocumentReload(
  cause: DocumentReloadCause = "crossing",
): boolean {
  const href = window.location.href;
  const now = Date.now();

  try {
    const key = RELOAD_CLAIMS[cause];
    const claims = readClaims(key, now);

    if (cause === "refused") {
      const marker = opaqueReloadAddressKey(href);

      if (claims.has(marker)) {
        return false;
      }

      window.sessionStorage.setItem(key, JSON.stringify({ [marker]: now }));

      return true;
    }

    const newCrossing = loadedByReload() === false;

    if (claims.has(href) && !newCrossing) {
      return false;
    }

    claims.set(href, now);
    window.sessionStorage.setItem(
      key,
      JSON.stringify(Object.fromEntries(claims)),
    );

    return true;
  } catch {
    return false;
  }
}

/**
 * A document rendered in its scope: a later crossing of any address is a
 * new one. A refused scope's claims stay for their window (JR3).
 */
export function forgetDocumentReload(): void {
  try {
    window.sessionStorage.removeItem(RELOAD_CLAIMS.crossing);
  } catch {
    // Nothing was remembered.
  }
}

export function pruneRefusedDocumentReloadClaims(
  currentHref: string | null = typeof window === "undefined"
    ? null
    : window.location.href,
): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  try {
    const key = RELOAD_CLAIMS.refused;
    const now = Date.now();
    const claims = readClaims(key, now);
    const marker = currentHref ? opaqueReloadAddressKey(currentHref) : null;

    const kept = marker === null ? undefined : claims.get(marker);

    if (marker !== null && kept !== undefined) {
      window.sessionStorage.setItem(key, JSON.stringify({ [marker]: kept }));

      return true;
    }

    window.sessionStorage.removeItem(key);

    return false;
  } catch {
    return false;
  }
}

/** Whether this document has begun its reload: one per document. */
let reloadBegun = false;

let leaving: {
  readonly startsSession: boolean;
  owedReload: DocumentReloadCause | null;
} | null = null;

/**
 * Reloads the document if this tab may (`claimDocumentReload`); `false`
 * when the bound is reached, and the caller then offers a way out.
 *
 * The one owner of the claim (check of the fix lists, JR10): a document
 * claims and begins at most one reload, and every guard that asks again,
 * such as `TenantDocument` after the segment's watcher on the same
 * crossing, is told it is under way instead of finding the claim taken.
 */
export function requestDocumentReload(
  cause: DocumentReloadCause = "crossing",
): boolean {
  if (reloadBegun) {
    return true;
  }

  if (
    leaving &&
    (leaving.startsSession || readBrowserSessionSignal() === null)
  ) {
    leaving.owedReload = cause;

    return true;
  }

  if (!claimDocumentReload(cause)) {
    return false;
  }

  reloadBegun = true;
  reloadDocument();

  return true;
}

export interface DocumentLeave {
  readonly go: () => void;
  readonly stay: () => void;
}

function forgetNavigation() {
  reloadBegun = false;
  leaving = null;
}

export function leaveInsteadOfReloading(
  href: string,
  { startsSession = false, replace = false } = {},
): DocumentLeave {
  const leave: NonNullable<typeof leaving> = {
    startsSession,
    owedReload: null,
  };

  leaving = leave;
  reloadBegun = false;

  return {
    go() {
      reloadBegun = true;
      window.addEventListener("pagehide", forgetNavigation, { once: true });
      loadDocument(href, { replace });
    },
    stay() {
      if (leaving === leave) {
        leaving = null;
      }

      if (leave.owedReload) {
        requestDocumentReload(leave.owedReload);
      }
    },
  };
}
