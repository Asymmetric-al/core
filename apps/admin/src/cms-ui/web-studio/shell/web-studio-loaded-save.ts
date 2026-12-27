import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { runDetached } from "../../../../lib/detached";
import { readInstant } from "../../../cms/stale-document";
import {
  resetSaveStatus,
  settleSave,
  startSave,
} from "./web-studio-save-status";

import type {
  SaveCheckedCollection,
  StaleDocument,
} from "../../../cms/stale-document";
import type { SaveResult } from "./web-studio-save-status";
import type { RefObject } from "react";

type DelayedAnswer = {
  key: string;
  result: SaveResult;
  savedAt: string | null;
  sentText: string | null;
  stale: StaleDocument | null;
};

export type LoadedSave = {
  readonly conflict: StaleDocument | null;
  readonly loadedAt: string | null;
  readonly owner: symbol | null;
  readonly seen: ReadonlySet<number>;
  readonly whileAway?: RefObject<DelayedAnswer | null>;
};

const loadedSaves = new Map<string, LoadedSave>();

const pendingSaves = new Map<
  string,
  Promise<PromiseSettledResult<unknown>[]>
>();

const listeners = new Set<() => void>();

function publish(key: string, next: LoadedSave | null) {
  if (next) {
    loadedSaves.set(key, next);
  } else {
    loadedSaves.delete(key);
  }

  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function loadedSaveKey(
  collection: SaveCheckedCollection,
  id: string,
): string {
  return `${collection}/${id.toLowerCase()}`;
}

export function readLoadedSave(key: string): LoadedSave | null {
  return loadedSaves.get(key) ?? null;
}

function openLoadedSave(
  key: string,
  owner: symbol,
  savedAt: string,
  whileAway: RefObject<DelayedAnswer | null>,
) {
  const instant = readInstant(savedAt);

  if (instant === null) {
    return;
  }

  const current = readLoadedSave(key);
  const isSameForm = current?.owner === owner;

  if (isSameForm && current.seen.has(instant)) {
    return;
  }

  publish(key, {
    conflict: null,
    loadedAt: savedAt,
    owner,
    seen: new Set([...(isSameForm ? current.seen : []), instant]),
    whileAway,
  });
  resetSaveStatus(key);
}

function closeLoadedSave(key: string, owner: symbol) {
  const current = readLoadedSave(key);

  if (current && (current.owner === owner || current.owner === null)) {
    publish(key, null);
  }
}

export function advanceLoadedSave(
  key: string,
  sentFrom: LoadedSave | null,
  savedAt: string,
): void {
  const current = readLoadedSave(key);
  const instant = readInstant(savedAt);

  if (!current || current.owner !== sentFrom?.owner || instant === null) {
    return;
  }

  publish(key, {
    ...current,
    loadedAt: savedAt,
    seen: new Set([...current.seen, instant]),
  });
}

export function takePageData(key: string, savedAt: string): void {
  const current = readLoadedSave(key);
  const instant = readInstant(savedAt);

  if (
    !current ||
    instant === null ||
    instant === readInstant(current.loadedAt)
  ) {
    return;
  }

  publish(key, {
    ...current,
    conflict: null,
    loadedAt: savedAt,
    seen: new Set([...current.seen, instant]),
  });
  resetSaveStatus(key);
}

export function passOverPageData(
  key: string,
  loadedAt: string | null,
  savedAt: string,
): void {
  const current = readLoadedSave(key);
  const instant = readInstant(savedAt);

  if (current && instant !== null) {
    publish(key, {
      ...current,
      loadedAt,
      seen: new Set([...current.seen, instant]),
    });
  }
}

export function refuseLoadedSave(key: string, conflict: StaleDocument): void {
  const current = readLoadedSave(key);

  publish(key, {
    conflict,
    loadedAt: current?.loadedAt ?? null,
    owner: current?.owner ?? null,
    seen: current?.seen ?? new Set(),
    whileAway: current?.whileAway,
  });
}

export function resumeSave(key: string, hasTypedText: boolean): string | null {
  const away = readLoadedSave(key)?.whileAway;

  if (!away?.current) {
    return null;
  }

  const { current: answer } = away;
  away.current = null;

  if (answer.key !== key || !hasTypedText) {
    return null;
  }

  if (answer.stale) {
    refuseLoadedSave(key, answer.stale);
  }

  settleSave(key, startSave(key, answer.sentText), answer.result);

  return readInstant(answer.savedAt) === null ? null : answer.savedAt;
}

export function afterPendingSave<Result>(
  key: string,
  save: () => Promise<Result>,
): Promise<Result> {
  const previous = pendingSaves.get(key);

  const answer = (async () => {
    await previous;

    return await save();
  })();

  const pending = Promise.allSettled([answer]);
  pendingSaves.set(key, pending);

  runDetached(
    pending.finally(() => {
      if (pendingSaves.get(key) === pending) {
        pendingSaves.delete(key);
      }
    }),
  );

  return answer;
}

export function useLoadedSave(
  collection: SaveCheckedCollection | null,
  id: string | null,
  savedAt: string | null,
): LoadedSave | null {
  const [owner] = useState(() => Symbol("loaded save"));
  const whileAway = useRef<DelayedAnswer | null>(null);
  const key = collection && id ? loadedSaveKey(collection, id) : null;

  useEffect(() => {
    if (key && savedAt) {
      openLoadedSave(key, owner, savedAt, whileAway);
    }
  }, [key, owner, savedAt]);

  useEffect(
    () => () => {
      if (key) {
        closeLoadedSave(key, owner);
      }
    },
    [key, owner],
  );

  return useSyncExternalStore(
    subscribe,
    () => (key ? readLoadedSave(key) : null),
    () => null,
  );
}

function firstConflict(): StaleDocument | null {
  for (const { conflict } of loadedSaves.values()) {
    if (conflict) {
      return conflict;
    }
  }

  return null;
}

export function useStaleDocument(): StaleDocument | null {
  return useSyncExternalStore(subscribe, firstConflict, () => null);
}
