import {
  DOCUMENT_RELOAD_CLAIM_KEYS,
  pruneRefusedDocumentReloadClaims,
} from "./document-reload-claim";
import { readBrowserSessionSignal } from "./document-session";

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
  owner?: string | null;
  liveOwner?: string | null;
  userId?: string | null;
  explicitSignOut?: boolean;
  currentHref?: string | null;
}

function readBrowserStorage(kind: "local" | "session"): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function listStorageKeys(storage: Pick<Storage, "key" | "length">): string[] {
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

function safeRemove(storage: Pick<Storage, "removeItem">, key: string): void {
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

function shouldClearSignedInCheckoutRecord(
  recordOwner: unknown,
  retiringOwner: string | null,
  liveOwner: string | null,
  hasDifferentLiveSession: boolean,
): boolean {
  const entryOwner =
    typeof recordOwner === "string" && recordOwner.length > 0
      ? recordOwner
      : null;
  if (entryOwner) {
    if (
      liveOwner !== null &&
      entryOwner === liveOwner &&
      (retiringOwner === null || retiringOwner !== liveOwner)
    ) {
      return false;
    }
    if (retiringOwner !== null) {
      return entryOwner === retiringOwner;
    }
    return liveOwner === null || entryOwner !== liveOwner;
  }
  return !hasDifferentLiveSession;
}

export function clearSignedInCheckoutStorage(
  local: Pick<Storage, "getItem" | "removeItem" | "key" | "length"> | null,
  session: Pick<Storage, "getItem" | "removeItem"> | null,
  options: Pick<
    ClearScopedBrowserStorageOptions,
    "owner" | "liveOwner" | "explicitSignOut"
  > = {},
): void {
  const retiringOwner = options.owner ?? null;
  const liveOwner = options.liveOwner ?? null;
  const hasDifferentLiveSession =
    liveOwner !== null && liveOwner !== retiringOwner;
  const explicitSignOut = options.explicitSignOut === true;
  const removedSignedInGiftKeys = new Set<string>();
  if (local) {
    for (const key of listStorageKeys(local)) {
      if (!key.startsWith(CHECKOUT_GIFT_KEY_PREFIX)) continue;
      let entry: Record<string, unknown> | null;
      try {
        entry = parseJsonRecord(local.getItem(key));
      } catch {
        continue;
      }
      if (!entry) continue;
      const legacySignedIn =
        entry.mode === undefined &&
        !hasDifferentLiveSession &&
        typeof entry.target === "string" &&
        (entry.target.startsWith("user:") || entry.target.startsWith("login:"));
      const retiringSignedIn =
        entry.mode === "signed_in" &&
        shouldClearSignedInCheckoutRecord(
          entry.owner,
          retiringOwner,
          liveOwner,
          hasDifferentLiveSession,
        );
      if (legacySignedIn || retiringSignedIn) {
        if (typeof entry.key === "string" && entry.key !== "") {
          removedSignedInGiftKeys.add(entry.key);
        }
        safeRemove(local, key);
      }
    }
  }
  if (session) {
    let rawPayment: string | null = null;
    try {
      rawPayment = session.getItem(CHECKOUT_GIFT_PAYMENT_KEY);
    } catch {
      rawPayment = null;
    }
    const payment = parseJsonRecord(rawPayment);
    if (payment && payment.mode !== "guest") {
      const clearSignedIn =
        payment.mode === "signed_in" &&
        shouldClearSignedInCheckoutRecord(
          payment.owner,
          retiringOwner,
          liveOwner,
          hasDifferentLiveSession,
        );
      const clearLegacyUntagged =
        payment.mode === undefined &&
        ((explicitSignOut && !hasDifferentLiveSession) ||
          (typeof payment.key === "string" &&
            removedSignedInGiftKeys.has(payment.key)));
      if (clearSignedIn || clearLegacyUntagged) {
        safeRemove(session, CHECKOUT_GIFT_PAYMENT_KEY);
      }
    }
  }
}

export function clearScopedBrowserStorage(
  options: ClearScopedBrowserStorageOptions = {},
): void {
  const reloadClaims = options.reloadClaims ?? "all";
  const retiringOwner = options.owner ?? null;
  const liveOwner =
    options.liveOwner !== undefined
      ? options.liveOwner
      : (readBrowserSessionSignal() ?? null);
  const hasDifferentLiveSession =
    liveOwner !== null &&
    (retiringOwner === null || liveOwner !== retiringOwner);
  const userId = options.userId ?? null;

  const local = readBrowserStorage("local");
  const session = readBrowserStorage("session");
  clearSignedInCheckoutStorage(local, session, { ...options, liveOwner });
  if (local) {
    for (const key of listStorageKeys(local)) {
      if (SCOPED_LOCAL_KEY_PATTERN.test(key)) {
        if (!hasDifferentLiveSession) {
          safeRemove(local, key);
        } else if (userId && key.includes(`::${userId}::`)) {
          safeRemove(local, key);
        }
      }
    }
    if (!hasDifferentLiveSession) {
      safeRemove(local, WEB_STUDIO_CLIPBOARD_KEY);
      for (const key of STAFF_IDLE_STORAGE_KEYS) {
        safeRemove(local, key);
      }
    }
  }

  if (session) {
    safeRemove(session, DOCUMENT_RELOAD_CLAIM_KEYS.crossing);
    if (reloadClaims === "all") {
      safeRemove(session, DOCUMENT_RELOAD_CLAIM_KEYS.refused);
    } else {
      pruneRefusedDocumentReloadClaims(options.currentHref);
    }
  }
}
