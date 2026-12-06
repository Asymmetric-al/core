"use client";

import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";

export type GrantKind = "budget" | "model";

export type GrantScope = { scopeId: string; scopeType: string };

export type GrantBody = GrantScope & { expiresAt: string; overrideId: string };

const STORE_KEY = "asym.admin.unresolved-grants";

const entrySchema = z.object({
  body: z.looseObject({
    expiresAt: z.string(),
    overrideId: z.string().uuid(),
    scopeId: z.string(),
    scopeType: z.string(),
  }),
  retried: z.boolean(),
});

type Entry = z.infer<typeof entrySchema>;

let memory = "{}";
let storageWorks = true;
const listeners = new Set<() => void>();

function readStored() {
  if (storageWorks) {
    try {
      return window.localStorage.getItem(STORE_KEY) ?? "{}";
    } catch {
      storageWorks = false;
    }
  }
  return memory;
}

function parse(raw: string): Record<string, Entry> {
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!stored || typeof stored !== "object") return {};
  const now = Date.now();
  const live: Record<string, Entry> = {};
  for (const [key, value] of Object.entries(stored)) {
    const entry = entrySchema.safeParse(value);
    if (entry.success && Date.parse(entry.data.body.expiresAt) > now)
      live[key] = entry.data;
  }
  return live;
}

function write(entries: Record<string, Entry>) {
  memory = JSON.stringify(entries);
  if (storageWorks) {
    try {
      window.localStorage.setItem(STORE_KEY, memory);
    } catch {
      storageWorks = false;
    }
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORE_KEY) listener();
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

export function useUnresolvedGrants<Body extends GrantBody>(
  kind: GrantKind,
): Body[] {
  const raw = useSyncExternalStore(subscribe, readStored, () => "{}");
  return useMemo(
    () =>
      Object.entries(parse(raw))
        .filter(([key]) => key.startsWith(`${kind}:`))
        .map(([, entry]) => entry.body as Body),
    [raw, kind],
  );
}

export function pressGrant<Body extends GrantBody>(
  kind: GrantKind,
  scope: GrantScope,
  make: (overrideId: string) => Body,
): Body {
  const entries = parse(readStored());
  const key = keyOf(kind, scope);
  const pending = entries[key];
  if (pending) {
    write({ ...entries, [key]: { body: pending.body, retried: true } });
    return pending.body as Body;
  }
  const body = make(crypto.randomUUID());
  write({ ...entries, [key]: { body, retried: false } });
  return body;
}

export function settleGrant(kind: GrantKind, body: GrantBody) {
  const entries = parse(readStored());
  const key = keyOf(kind, body);
  if (entries[key]?.body.overrideId !== body.overrideId) return;
  write(without(entries, key));
}

export function refuseGrant(kind: GrantKind, body: GrantBody) {
  const entries = parse(readStored());
  const key = keyOf(kind, body);
  const entry = entries[key];
  if (entry?.body.overrideId !== body.overrideId || entry.retried) return;
  write(without(entries, key));
}

export function settleShownGrants(
  kind: GrantKind,
  grants: ReadonlyArray<GrantBody>,
  shown: ReadonlyArray<string>,
) {
  const ids = new Set(shown);
  for (const grant of grants)
    if (ids.has(grant.overrideId)) settleGrant(kind, grant);
}
