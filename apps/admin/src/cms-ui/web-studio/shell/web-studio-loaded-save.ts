import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { runDetached } from "../../../../lib/detached";
import {
  isSavedLater,
  readInstant,
  WEB_STUDIO_LOADED_AT_HEADER,
} from "../../../cms/stale-document";
import { useOpenEditor } from "./web-studio-open-editors";
import {
  readSaveStatus,
  showMenuRestore,
  resetSaveStatus,
  settleSave,
} from "./web-studio-save-status";

import type { Editing } from "../../../cms/editor-calls";
import type {
  SaveCheckedCollection,
  StaleDocument,
} from "../../../cms/stale-document";
import type { EditorRequests } from "./web-studio-document-save";
import type { SaveResult } from "./web-studio-save-status";
import type { Data } from "payload";
import type { RefObject } from "react";

export type Holder = Extract<Editing["state"], "another" | "another_tab">;

type DelayedAnswer = {
  attempt: number;
  heldBy: Holder | null;
  key: string;
  result: SaveResult;
  savedAt: string | null;
  sentText: string | null;
  stale: StaleDocument | null;
};

export type Deletion = "done" | "failed" | "sent";

export type LoadedSave = {
  readonly conflict: StaleDocument | null;
  readonly deletion: Deletion | null;
  readonly editing: Editing | null;
  readonly heard: number;
  readonly heldBy: Holder | "gone";
  readonly isHeld: boolean;
  readonly opensByItself: boolean;
  readonly refusals: number;
  readonly original?: Data | null;
  readonly loadedAt: string | null;
  readonly owner: symbol | null;
  readonly seen: ReadonlySet<number>;
  readonly requests?: EditorRequests;
  readonly whileAway?: RefObject<DelayedAnswer | null>;
};

type Hold = Pick<LoadedSave, "editing" | "heldBy"> | null;

const NEVER_LOADED: LoadedSave = {
  conflict: null,
  deletion: null,
  editing: null,
  heard: 0,
  heldBy: "another",
  isHeld: false,
  opensByItself: false,
  refusals: 0,
  loadedAt: null,
  owner: null,
  seen: new Set(),
};

const loadedSaves = new Map<string, LoadedSave>();

const pendingSaves = new Map<
  string,
  Promise<PromiseSettledResult<unknown>[]>
>();

const listeners = new Set<() => void>();

const editingTurns = new Map<string, number>();
const turnsHere = new Set<string>();

let lastQuestion = 0;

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

export const readEditingTurn = (key: string): number | undefined =>
  editingTurns.get(key);

export const readTurnsHere = (): string[] => [...turnsHere];

export function keepTurnHere(key: string): void {
  turnsHere.add(key);
}

export const giveTurnBack = (key: string): boolean => turnsHere.delete(key);

export function numberQuestion(): number {
  lastQuestion += 1;

  return lastQuestion;
}

export const isLastQuestion = (question: number): boolean =>
  question === lastQuestion;

export const isElsewhere = ({ state }: Pick<Editing, "state">): boolean =>
  state === "another" || state === "another_tab";

export const namesTheTab = (key: string): boolean =>
  /^(?:navigation|pages)\//.test(key);

function keepTurn(key: string, { generation, state }: Editing) {
  if (state === "mine") {
    editingTurns.set(key, generation);

    if (namesTheTab(key)) {
      keepTurnHere(key);
    }
  }
}

export function noteEditing(
  key: string,
  question: number,
  editing: Editing,
): Editing | null {
  const current = readLoadedSave(key);

  if (!current || question < current.heard) {
    return current?.editing ?? null;
  }

  const opensByItself = current.opensByItself && !isElsewhere(editing);

  const staysHeld =
    current.isHeld &&
    (!opensByItself || isSavedLater(editing.savedAt, current.loadedAt));

  keepTurn(key, editing);
  publish(key, {
    ...current,
    editing,
    heard: question,
    isHeld: isElsewhere(editing) || staysHeld,
    opensByItself,
  });

  return editing;
}

export function refuseEditing(key: string, heldBy: Holder, holds = true): void {
  const current = readLoadedSave(key);

  if (current) {
    publish(key, {
      ...current,
      editing: holds && !current.isHeld ? null : current.editing,
      heard: numberQuestion(),
      heldBy: holds ? heldBy : current.heldBy,
      isHeld: holds || current.isHeld,
      opensByItself: !holds && current.opensByItself,
      refusals: current.refusals + 1,
    });
  }
}

export function noteGone(key: string, question: number): void {
  const current = readLoadedSave(key);

  if (current && question >= current.heard) {
    publish(key, {
      ...current,
      editing: null,
      heard: question,
      heldBy: "gone",
      isHeld: true,
      opensByItself: false,
    });
  }
}

export const isGone = (key: string): boolean => {
  const { editing, heldBy, isHeld } = readLoadedSave(key) ?? NEVER_LOADED;

  return isHeld && !editing && heldBy === "gone";
};

export const hasHeardGone = (key: string): boolean =>
  isGone(key) && !readLoadedSave(key)?.opensByItself;

export function noteDeletion(key: string, deletion: Deletion | null): void {
  const current = readLoadedSave(key);

  if (current) {
    publish(key, { ...current, deletion });
  }
}

export function resumeEditing(key: string, editing: Editing): void {
  const current = readLoadedSave(key);

  if (current) {
    keepTurn(key, editing);
    publish(key, { ...current, conflict: null, editing, isHeld: false });
    resetSaveStatus(key, Boolean(current.requests?.unconfirmed));
  }
}

export function hasTaken(
  key: string,
  savedAt: string,
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    let stop = (): void => undefined;

    const finish = (taken: boolean) => {
      stop();
      resolve(taken);
    };

    const check = () => {
      if (!isSavedLater(savedAt, readLoadedSave(key)?.loadedAt)) {
        finish(true);
      }
    };

    stop = subscribe(check);
    signal.addEventListener("abort", () => finish(false), { once: true });
    check();
  });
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
  hold: Hold,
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

  if (isSameForm && (current.seen.has(instant) || mustAsk)) {
    return;
  }

  if (!isAwaitedSince(requests, instant)) {
    requests.unconfirmed = null;
  }

  publish(key, {
    ...(isSameForm
      ? current
      : {
          ...NEVER_LOADED,
          ...hold,
          heard: numberQuestion(),
          isHeld: hold !== null,
          opensByItself: hold !== null,
        }),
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

function closeLoadedSave(key: string, owner: symbol): Hold {
  const current = readLoadedSave(key);

  if (current && (current.owner === owner || current.owner === null)) {
    publish(key, null);
  }

  return current?.isHeld
    ? { editing: current.editing, heldBy: current.heldBy }
    : null;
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

export function noteNewerVersion(key: string, conflict: StaleDocument): void {
  const current = readLoadedSave(key);

  if (current) {
    publish(key, { ...current, conflict });
  }
}

export function refuseLoadedSave(key: string, conflict: StaleDocument): void {
  const current = readLoadedSave(key) ?? NEVER_LOADED;
  publish(key, { ...current, conflict, refusals: current.refusals + 1 });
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

  if (answer.heldBy) {
    refuseEditing(key, answer.heldBy);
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

export function useLoadedSaveOf(key: string | null): LoadedSave | null {
  return useSyncExternalStore(
    subscribe,
    () => (key ? readLoadedSave(key) : null),
    () => null,
  );
}

export function useIsDocumentHeld(
  key: string | null,
  otherEditor: Editing | null = null,
): boolean {
  return useLoadedSaveOf(key)?.isHeld ?? otherEditor !== null;
}

export function useHasHeardGone(key: string | null): boolean {
  return useSyncExternalStore(
    subscribe,
    () => key !== null && hasHeardGone(key),
    () => false,
  );
}

export function useLoadedSave(
  collection: SaveCheckedCollection | null,
  id: string | null,
  savedAt: string | null,
  original?: Data | null,
  otherEditor: Editing | null = null,
): LoadedSave | null {
  const [owner] = useState(() => Symbol("loaded save"));
  const whileAway = useRef<DelayedAnswer | null>(null);
  const left = useRef<{ hold: Hold; key: string }>(null);
  const key = collection && id ? loadedSaveKey(collection, id) : null;
  const [opened, setOpened] = useState(() => openRequests(key));
  const { requests } = opened;

  if (opened.key !== key) {
    setOpened(openRequests(key));
  }

  useOpenEditor(key);

  useEffect(() => {
    if (key && savedAt) {
      const hold: Hold =
        left.current?.key === key
          ? left.current.hold
          : otherEditor && { editing: otherEditor, heldBy: "another" };

      openLoadedSave(key, owner, savedAt, whileAway, requests, hold, original);
    }
  }, [key, owner, savedAt, requests, original, otherEditor]);

  useEffect(
    () => () => {
      if (key) {
        left.current = { hold: closeLoadedSave(key, owner), key };
      }
    },
    [key, owner],
  );

  return useLoadedSaveOf(key);
}

function firstConflict(): StaleDocument | null {
  for (const { conflict, isHeld } of loadedSaves.values()) {
    if (conflict && !isHeld) {
      return conflict;
    }
  }

  return null;
}

export function useStaleDocument(): StaleDocument | null {
  return useSyncExternalStore(subscribe, firstConflict, () => null);
}
