import { z } from "zod";

import {
  DOCUMENT_RELOAD_CLAIM_KEYS,
  pruneRefusedDocumentReloadClaims,
} from "./document-reload-claim";
import { readBrowserSessionSignal } from "./document-session";

const SCOPED_LOCAL_KEY_PATTERN = /^.+::[^:]+::[^:]+$/;
const CHECKOUT_GIFT_KEY_PREFIX = "asym.checkout.gift-key.v3:";
const CHECKOUT_GIFT_PAYMENT_KEY = "asym.checkout.gift-payment.v2";

export const PENDING_TASK_COMMANDS_KEY =
  "asym.missionary.pending-task-commands.v1";

const WEB_STUDIO_CLIPBOARD_KEY = "_payloadClipboard";

const STAFF_IDLE_STORAGE_KEYS = [
  "asym-staff-activity-sent",
  "asym-staff-activity-sending",
  "asym-staff-end-acknowledged",
] as const;

interface ClearScopedBrowserStorageOptions {
  reloadClaims?: "all" | "crossing";
  owner?: string | null;
  liveOwner?: string | null;
  userId?: string | null;
  explicitSignOut?: boolean;
  currentHref?: string | null;
}

function readBrowserStorage(kind: "local" | "session"): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }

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

      if (name !== null) {
        keys.push(name);
      }
    }
  } catch {
    return keys;
  }

  return keys;
}

function safeRemove(storage: Storage, key: string): boolean {
  try {
    storage.removeItem(key);

    return true;
  } catch {
    return false;
  }
}

const checkoutRecordSchema = z.object({
  mode: z.string().optional(),
  target: z.string().optional().catch(undefined),
  owner: z.string().min(1).nullable().catch(null),
  key: z.string().min(1).nullable().catch(null),
});

type CheckoutRecord = z.output<typeof checkoutRecordSchema>;

function parseCheckoutRecord(raw: string | null): CheckoutRecord | null {
  if (raw === null || raw === "") {
    return null;
  }

  try {
    const parsed = checkoutRecordSchema.safeParse(JSON.parse(raw));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function shouldClearSignedInCheckoutRecord(
  entryOwner: string | null,
  retiringOwner: string | null,
  liveOwner: string | null,
  hasDifferentLiveSession: boolean,
): boolean {
  if (entryOwner !== null) {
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

const scopedStateCleanups = new Set<() => void>();

export function registerScopedStateCleanup(cleanup: () => void) {
  scopedStateCleanups.add(cleanup);

  return () => {
    scopedStateCleanups.delete(cleanup);
  };
}

export function clearScopedBrowserStorage(
  options: ClearScopedBrowserStorageOptions = {},
): void {
  const cleanups = [...scopedStateCleanups];

  for (const cleanup of cleanups) {
    cleanup();
  }

  const reloadClaims = options.reloadClaims ?? "all";
  const retiringOwner = options.owner ?? null;

  const liveOwner =
    options.liveOwner === undefined
      ? (readBrowserSessionSignal() ?? null)
      : options.liveOwner;

  const hasDifferentLiveSession =
    liveOwner !== null &&
    (retiringOwner === null || liveOwner !== retiringOwner);

  const userId = options.userId ?? null;
  const explicitSignOut = options.explicitSignOut === true;
  const removedSignedInGiftKeys = new Set<string>();

  const local = readBrowserStorage("local");

  if (local) {
    for (const key of listStorageKeys(local)) {
      if (SCOPED_LOCAL_KEY_PATTERN.test(key)) {
        if (!hasDifferentLiveSession) {
          safeRemove(local, key);
        } else if (userId && key.includes(`::${userId}::`)) {
          safeRemove(local, key);
        }

        continue;
      }

      if (key.startsWith(CHECKOUT_GIFT_KEY_PREFIX)) {
        let raw: string | null = null;

        try {
          raw = local.getItem(key);
        } catch {
          raw = null;
        }

        const entry = parseCheckoutRecord(raw);

        if (entry === null) {
          continue;
        }

        const legacySignedIn =
          entry.mode === undefined &&
          !hasDifferentLiveSession &&
          entry.target !== undefined &&
          (entry.target.startsWith("user:") ||
            entry.target.startsWith("login:"));

        const retiringSignedIn =
          entry.mode === "signed_in" &&
          shouldClearSignedInCheckoutRecord(
            entry.owner,
            retiringOwner,
            liveOwner,
            hasDifferentLiveSession,
          );

        if (legacySignedIn || retiringSignedIn) {
          if (entry.key !== null) {
            removedSignedInGiftKeys.add(entry.key);
          }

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

  const session = readBrowserStorage("session");

  if (session) {
    for (const key of listStorageKeys(session)) {
      if (key.startsWith("web-studio-confirmation:")) {
        safeRemove(session, key);
      }
    }

    safeRemove(session, PENDING_TASK_COMMANDS_KEY);
    let rawPayment: string | null = null;

    try {
      rawPayment = session.getItem(CHECKOUT_GIFT_PAYMENT_KEY);
    } catch {
      rawPayment = null;
    }

    const payment = parseCheckoutRecord(rawPayment);

    if (payment !== null && payment.mode !== "guest") {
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
          (payment.key !== null && removedSignedInGiftKeys.has(payment.key)));

      if (clearSignedIn || clearLegacyUntagged) {
        safeRemove(session, CHECKOUT_GIFT_PAYMENT_KEY);
      }
    }

    safeRemove(session, DOCUMENT_RELOAD_CLAIM_KEYS.crossing);

    if (reloadClaims === "all") {
      safeRemove(session, DOCUMENT_RELOAD_CLAIM_KEYS.refused);
    } else {
      pruneRefusedDocumentReloadClaims(options.currentHref);
    }
  }
}
