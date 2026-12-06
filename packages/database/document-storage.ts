import { DOCUMENT_RELOAD_CLAIM_KEYS } from "./document-reload-claim";
import { getDocumentScope } from "./document-scope";

/**
 * A key in browser storage for this document's person and tenant (plan 5.2,
 * "The browser data layer is scoped…": keys in browser storage carry the
 * person and the tenant; WP2b, AL-2675), or `null` when the document has no
 * scope. Read when each key is needed and never remembered. With `null`,
 * nothing is stored or read: browser storage outlives the document load that
 * switching organization performs, so a key without the scope would hand one
 * person's or organization's rows to the next page.
 */
export function documentStorageKey(base: string): string | null {
  const scope = getDocumentScope();
  return scope ? `${base}::${scope.userId}::${scope.tenantId}` : null;
}

const SCOPED_LOCAL_KEY_PATTERN = /^.+::[^:]+::[^:]+$/;
const CHECKOUT_GIFT_KEY_PREFIX = "asym.checkout.gift-key.v3:";
const CHECKOUT_GIFT_PAYMENT_KEY = "asym.checkout.gift-payment.v2";
const WEB_STUDIO_CLIPBOARD_KEY = "_payloadClipboard";
const STAFF_IDLE_STORAGE_KEYS = [
  "asym-staff-activity-sent",
  "asym-staff-activity-sending",
  "asym-staff-end-acknowledged",
] as const;

export interface ClearScopedBrowserStorageOptions {
  reloadClaims?: "all" | "crossing";
}

function readBrowserStorage(kind: "local" | "session"): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function listStorageKeys(storage: Storage): string[] {
  const keys: string[] = [];
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const name = storage.key(i);
      if (name !== null) keys.push(name);
    }
  } catch {
    return keys;
  }
  return keys;
}

function safeRemove(storage: Storage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    return;
  }
}

function parseJsonRecord(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function clearScopedBrowserStorage(
  options: ClearScopedBrowserStorageOptions = {},
): void {
  const reloadClaims = options.reloadClaims ?? "all";
  const removedSignedInGiftKeys = new Set<string>();

  const local = readBrowserStorage("local");
  if (local) {
    for (const key of listStorageKeys(local)) {
      if (SCOPED_LOCAL_KEY_PATTERN.test(key)) {
        safeRemove(local, key);
        continue;
      }
      if (key.startsWith(CHECKOUT_GIFT_KEY_PREFIX)) {
        let raw: string | null = null;
        try {
          raw = local.getItem(key);
        } catch {
          raw = null;
        }
        const entry = parseJsonRecord(raw);
        if (entry?.mode === "signed_in") {
          if (typeof entry.key === "string" && entry.key !== "") {
            removedSignedInGiftKeys.add(entry.key);
          }
          safeRemove(local, key);
        }
      }
    }
    safeRemove(local, WEB_STUDIO_CLIPBOARD_KEY);
    for (const key of STAFF_IDLE_STORAGE_KEYS) {
      safeRemove(local, key);
    }
  }

  const session = readBrowserStorage("session");
  if (session) {
    let rawPayment: string | null = null;
    try {
      rawPayment = session.getItem(CHECKOUT_GIFT_PAYMENT_KEY);
    } catch {
      rawPayment = null;
    }
    const payment = parseJsonRecord(rawPayment);
    if (
      payment &&
      (payment.mode === "signed_in" ||
        (typeof payment.key === "string" &&
          removedSignedInGiftKeys.has(payment.key)))
    ) {
      safeRemove(session, CHECKOUT_GIFT_PAYMENT_KEY);
    }
    safeRemove(session, DOCUMENT_RELOAD_CLAIM_KEYS.crossing);
    if (reloadClaims === "all") {
      safeRemove(session, DOCUMENT_RELOAD_CLAIM_KEYS.refused);
    }
  }
}
