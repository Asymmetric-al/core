"use client";

import {
  registerSessionChangeCleanup,
  registerSessionEndCleanup,
} from "@asym/auth/client-session";
import { useFixedDocumentScope } from "@asym/database/document-scope";
import type { DocumentScope } from "@asym/database/document-scope";
import { documentStorageKey } from "@asym/database/document-storage";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { z } from "zod";

export type GrantKind = "budget" | "model";

export type GrantScope = { scopeId: string; scopeType: string };

export type GrantBody = GrantScope & {
  action?: unknown;
  expiresAt: string;
  overrideId: string;
};

type GrantReceipt = { action: "override_budget"; overrideId: string };

export function grantReceipt(body: GrantBody): GrantReceipt {
  if (body.action !== "override_budget") {
    throw new Error(
      "The earlier allowance could not be read. Check it before starting a new one.",
    );
  }

  return { action: body.action, overrideId: body.overrideId };
}

const STORE_BASE = "asym.admin.unresolved-grants";
const LONGEST_TIMER = 2_147_483_647;

const entrySchema = z.object({
  body: z.looseObject({
    expiresAt: z.string(),
    overrideId: z.uuid(),
    scopeId: z.string(),
    scopeType: z.string(),
  }),
  retried: z.boolean(),
});

type Entry = z.infer<typeof entrySchema>;

const storedEntries = z.record(z.string(), z.unknown());

type StoredGrants = { dropped: boolean; live: Record<string, Entry> };

const memory = new Map<string, string>();
let storageWorks = true;
const listeners = new Set<() => void>();

const storeKey = () => documentStorageKey(STORE_BASE);

function readStored(key: string | null): string {
  if (key === null) {
    return "{}";
  }

  if (storageWorks) {
    try {
      return window.localStorage.getItem(key) ?? "{}";
    } catch {
      storageWorks = false;
    }
  }

  return memory.get(key) ?? "{}";
}

function parse(raw: string): StoredGrants {
  let stored: unknown;

  try {
    stored = JSON.parse(raw);
  } catch {
    return { dropped: true, live: {} };
  }

  const entries = storedEntries.safeParse(stored);

  if (!entries.success) {
    return { dropped: true, live: {} };
  }

  const now = Date.now();
  const live: Record<string, Entry> = {};
  let dropped = false;

  for (const [key, value] of Object.entries(entries.data)) {
    const entry = entrySchema.safeParse(value);

    if (entry.success && Date.parse(entry.data.body.expiresAt) > now) {
      live[key] = entry.data;
    } else {
      dropped = true;
    }
  }

  return { dropped, live };
}

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

function write(key: string | null, entries: Record<string, Entry>) {
  if (key === null) {
    return;
  }

  const raw = JSON.stringify(entries);
  memory.set(key, raw);

  if (storageWorks) {
    try {
      if (Object.keys(entries).length === 0) {
        window.localStorage.removeItem(key);
      } else {
        window.localStorage.setItem(key, raw);
      }
    } catch {
      storageWorks = false;
    }
  }

  notify();
}

export function clearUnresolvedGrants() {
  memory.clear();

  if (storageWorks) {
    try {
      const stored = Array.from(
        { length: window.localStorage.length },
        (_, index) => window.localStorage.key(index),
      ).filter((key): key is string => key?.startsWith(STORE_BASE) ?? false);

      for (const key of stored) {
        window.localStorage.removeItem(key);
      }
    } catch {
      storageWorks = false;
    }
  }

  notify();
}

function forgetScope(scope: DocumentScope) {
  write(`${STORE_BASE}::${scope.userId}::${scope.tenantId}`, {});
}

export function UnresolvedGrantsGuard() {
  const scope = useFixedDocumentScope();
  const fixed = useRef<DocumentScope | null>(null);
  useEffect(() => {
    if (scope) {
      fixed.current = scope;
    } else if (fixed.current) {
      forgetScope(fixed.current);
    }
  }, [scope]);
  useEffect(() => {
    const atEnd = registerSessionEndCleanup(clearUnresolvedGrants);
    const atChange = registerSessionChangeCleanup(clearUnresolvedGrants);

    return () => {
      atEnd();
      atChange();
    };
  }, []);

  return null;
}

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(STORE_BASE)) {
      listener();
    }
  };

  listeners.add(listener);
  window.addEventListener("storage", onStorage);

  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

const keyOf = (kind: GrantKind, scope: GrantScope) =>
  `${kind}:${scope.scopeType}:${scope.scopeId}`;

function without(entries: Record<string, Entry>, key: string) {
  return Object.fromEntries(
    Object.entries(entries).filter(([stored]) => stored !== key),
  );
}

export function useUnresolvedGrants(kind: GrantKind): GrantBody[] {
  const key = storeKey();

  const raw = useSyncExternalStore(
    subscribe,
    () => readStored(key),
    () => "{}",
  );

  useEffect(() => {
    let timer = 0;

    const drop = (stored: string) => {
      const { dropped, live } = parse(stored);

      if (dropped) {
        write(key, live);

        return;
      }

      const ends = Object.values(live).map((entry) =>
        Date.parse(entry.body.expiresAt),
      );

      if (ends.length === 0) {
        return;
      }

      timer = window.setTimeout(
        () => drop(readStored(key)),
        Math.min(Math.min(...ends) - Date.now() + 1, LONGEST_TIMER),
      );
    };

    drop(raw);

    return () => window.clearTimeout(timer);
  }, [key, raw]);

  return useMemo(
    () =>
      Object.entries(parse(raw).live)
        .filter(([grant]) => grant.startsWith(`${kind}:`))
        .map(([, entry]) => entry.body),
    [raw, kind],
  );
}

export function pressGrant(
  kind: GrantKind,
  scope: GrantScope,
  make: (overrideId: string) => GrantBody,
): GrantBody {
  const key = storeKey();
  const entries = parse(readStored(key)).live;
  const grant = keyOf(kind, scope);
  const pending = entries[grant];

  if (pending) {
    write(key, { ...entries, [grant]: { body: pending.body, retried: true } });

    return pending.body;
  }

  const body = make(crypto.randomUUID());
  write(key, { ...entries, [grant]: { body, retried: false } });

  return body;
}

export function resendGrant(
  kind: GrantKind,
  scope: GrantScope,
  overrideId: string,
): GrantBody | null {
  const key = storeKey();
  const { dropped, live } = parse(readStored(key));
  const grant = keyOf(kind, scope);
  const pending = live[grant];

  if (pending?.body.overrideId !== overrideId) {
    if (dropped) {
      write(key, live);
    }

    return null;
  }

  write(key, { ...live, [grant]: { body: pending.body, retried: true } });

  return pending.body;
}

export function settleGrant(kind: GrantKind, body: GrantBody) {
  const key = storeKey();
  const entries = parse(readStored(key)).live;
  const grant = keyOf(kind, body);

  if (entries[grant]?.body.overrideId !== body.overrideId) {
    return;
  }

  write(key, without(entries, grant));
}

export function refuseGrant(kind: GrantKind, body: GrantBody) {
  const key = storeKey();
  const entries = parse(readStored(key)).live;
  const grant = keyOf(kind, body);
  const entry = entries[grant];

  if (entry?.body.overrideId !== body.overrideId || entry.retried) {
    return;
  }

  write(key, without(entries, grant));
}

export function settleShownGrants(
  kind: GrantKind,
  grants: readonly GrantBody[],
  shown: readonly string[],
) {
  const ids = new Set(shown);

  for (const grant of grants) {
    if (ids.has(grant.overrideId)) {
      settleGrant(kind, grant);
    }
  }
}
