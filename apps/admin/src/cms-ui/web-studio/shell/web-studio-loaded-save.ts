import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { runDetached } from "../../../../lib/detached";
import {
  readInstant,
  WEB_STUDIO_LOADED_AT_HEADER,
} from "../../../cms/stale-document";
import { useOpenEditor } from "./web-studio-open-editors";
import {
  readFinalRefusal,
  readSaveStatus,
  showMenuRestore,
  resetSaveStatus,
  settleSave,
} from "./web-studio-save-status";

import type {
  SaveCheckedCollection,
  StaleDocument,
} from "../../../cms/stale-document";
import type { EditorRequests } from "./web-studio-document-save";
import type { SaveResult } from "./web-studio-save-status";
import type { Data } from "payload";
import type { RefObject } from "react";

type DelayedAnswer = {
  attempt: number;
  key: string;
  result: SaveResult;
  savedAt: string | null;
  sentText: string | null;
  stale: StaleDocument | null;
};

type LockedDraft = {
  code: "locked";
  collection: "pages" | "navigation";
  id: string;
  editor: string | null;
  acknowledgedAt?: never;
};

type ChangeNotice = StaleDocument | LockedDraft;

export type LoadedSave = {
  readonly takeoverFailed?: boolean;
  readonly conflict: ChangeNotice | null;
  readonly original?: Data | null;
  readonly loadedAt: string | null;
  readonly owner: symbol | null;
  readonly seen: ReadonlySet<number>;
  readonly requests?: EditorRequests;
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

export function resumeEditing(key: string) {
  const result = readSaveStatus(key)?.menuRestore;

  if (result !== "restored" && result?.reloadFrom) {
    showMenuRestore(key, { ...result, message: null, reloadFrom: undefined });
  }

  const current = loadedSaves.get(key);

  const stopped = readFinalRefusal(key)?.outcome;

  if (
    current &&
    (current.conflict?.code === "editing_moved" ||
      current.conflict?.code === "locked" ||
      (!current.conflict &&
        stopped?.kind === "stopped" &&
        stopped.reason === "locked"))
  ) {
    publish(key, { ...current, conflict: null });
    resetSaveStatus(key);
  }
}

export function refuseTakeover(key: string) {
  const current = loadedSaves.get(key);

  if (current) {
    publish(key, { ...current, takeoverFailed: true });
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

export function holdLockedDraft(
  draft: LockedDraft,
  original: Data | null,
  loadedAt: string | null,
) {
  const key = loadedSaveKey(draft.collection, draft.id);
  const current = loadedSaves.get(key);

  if (
    !current ||
    (current.conflict?.code === "locked" &&
      (!draft.editor || draft.editor === current.conflict.editor))
  ) {
    return;
  }

  publish(key, {
    ...current,
    original: original ?? current.original,
    loadedAt: loadedAt ?? current.loadedAt,
    conflict: draft,
  });
}

export function readLoadedSave(key: string): LoadedSave | null {
  return loadedSaves.get(key) ?? null;
}

const isAwaitedSince = (
  requests: EditorRequests | undefined,
  instant: number,
): boolean => {
  const sentFrom = readInstant(
    requests?.unconfirmed?.request.headers.get(WEB_STUDIO_LOADED_AT_HEADER),
  );

  return sentFrom !== null && sentFrom >= instant;
};

export function isAnswerAwaited(key: string, savedAt: string): boolean {
  const instant = readInstant(savedAt);

  return (
    instant !== null && isAwaitedSince(readLoadedSave(key)?.requests, instant)
  );
}

export function isOutdatedRestore(
  {
    request: { method, headers },
    menuRestore,
  }: { request: Request; menuRestore: boolean },
  shownAt: string | null | undefined,
): boolean {
  const sentFrom = readInstant(headers.get(WEB_STUDIO_LOADED_AT_HEADER));
  const shown = readInstant(shownAt);

  return (
    (method === "POST" || menuRestore) &&
    sentFrom !== null &&
    shown !== null &&
    shown > sentFrom
  );
}

function openLoadedSave(
  key: string,
  owner: symbol,
  savedAt: string,
  whileAway: RefObject<DelayedAnswer | null>,
  requests: EditorRequests,
  original?: Data | null,
) {
  const instant = readInstant(savedAt);

  if (instant === null) {
    return;
  }

  const current = readLoadedSave(key);
  const isSameForm = current?.owner === owner;

  const mustAsk =
    requests.unconfirmed !== null &&
    !isOutdatedRestore(requests.unconfirmed, savedAt);

  if (
    isSameForm &&
    (current.conflict?.code === "locked" ||
      current.takeoverFailed ||
      current.seen.has(instant) ||
      mustAsk)
  ) {
    return;
  }

  if (!isAwaitedSince(requests, instant)) {
    requests.unconfirmed = null;
  }

  publish(key, {
    conflict: null,
    original,
    loadedAt: savedAt,
    owner,
    seen: new Set([...(isSameForm ? current.seen : []), instant]),
    whileAway,
    requests,
  });
  resetSaveStatus(key, Boolean(requests.unconfirmed));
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

export function takePageData(
  key: string,
  savedAt: string,
  original: Data | null | undefined,
): void {
  const current = readLoadedSave(key);
  const instant = readInstant(savedAt);

  if (!current || instant === null) {
    return;
  }

  const restore = readSaveStatus(key)?.menuRestore;

  if (restore !== "restored" && restore?.reloadFrom) {
    showMenuRestore(key, restore, savedAt);
  }

  if (
    current.requests?.unconfirmed &&
    !isAwaitedSince(current.requests, instant)
  ) {
    current.requests.unconfirmed = null;
  } else if (instant === readInstant(current.loadedAt)) {
    return;
  }

  publish(key, {
    ...current,
    conflict: null,
    original,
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
    original: current?.original,
    loadedAt: current?.loadedAt ?? null,
    owner: current?.owner ?? null,
    seen: current?.seen ?? new Set(),
    whileAway: current?.whileAway,
    requests: current?.requests,
  });
}

export function resumeSave(key: string, hasTypedText: boolean): string | null {
  const { whileAway: away, requests } = readLoadedSave(key) ?? {};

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

  settleSave(
    key,
    answer.attempt,
    answer.result,
    answer.sentText,
    Boolean(requests?.unconfirmed),
  );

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

type OpenRequests = {
  readonly key: string | null;
  readonly requests: EditorRequests;
};

const openRequests = (key: string | null): OpenRequests => ({
  key,
  requests: { active: null, unconfirmed: null },
});

export function useLoadedSave(
  collection: SaveCheckedCollection | null,
  id: string | null,
  savedAt: string | null,
  original?: Data | null,
): LoadedSave | null {
  const [owner] = useState(() => Symbol("loaded save"));
  const whileAway = useRef<DelayedAnswer | null>(null);
  const key = collection && id ? loadedSaveKey(collection, id) : null;
  const [opened, setOpened] = useState(() => openRequests(key));
  const { requests } = opened;

  if (opened.key !== key) {
    setOpened(openRequests(key));
  }

  useOpenEditor(key);

  useEffect(() => {
    if (key && savedAt) {
      openLoadedSave(key, owner, savedAt, whileAway, requests, original);
    }
  }, [key, owner, savedAt, requests, original]);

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

function firstConflict(): ChangeNotice | null {
  for (const { conflict } of loadedSaves.values()) {
    if (conflict) {
      return conflict;
    }
  }

  return null;
}

export function useStaleDocument(): ChangeNotice | null {
  return useSyncExternalStore(subscribe, firstConflict, () => null);
}
