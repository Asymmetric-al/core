import { useSyncExternalStore } from "react";

import { documentCreates } from "./web-studio-document-create";
import { openEditors, subscribeOpenEditors } from "./web-studio-open-editors";
import { isWebStudioRefusal } from "../../../cms/auth/web-studio-refusal";

import type { OpenEditor } from "./web-studio-open-editors";
import type { WebStudioRefusal } from "../../../cms/auth/web-studio-refusal";

type Refused = {
  readonly order: number;
  readonly refusal: WebStudioRefusal;
  readonly savedKey?: string;
  readonly restore: boolean;
};

type Fetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

let sentCalls = 0;
let newestAccepted = 0;
let refusedInTab: Refused | null = null;
let openRefusal: Refused | null = null;

const refusedSaves = new WeakMap<OpenEditor, Refused>();
const listeners = new Set<() => void>();

function publish() {
  for (const listener of listeners) {
    listener();
  }
}

function newestRefused(): Refused | null {
  let newest =
    refusedInTab && refusedInTab.order > newestAccepted ? refusedInTab : null;

  for (const editor of openEditors()) {
    const refused = refusedSaves.get(editor);

    if (refused && (!newest || refused.order > newest.order)) {
      newest = refused;
    }
  }

  return newest;
}

function closedRefusal(): WebStudioRefusal | null {
  return openRefusal === null && !documentCreates.recovery()
    ? (newestRefused()?.refusal ?? null)
    : null;
}

function clearEarlierRefusals(order: number, savedBy: readonly OpenEditor[]) {
  let changes = false;

  for (const editor of savedBy) {
    const refused = refusedSaves.get(editor);

    if (refused && refused.order < order) {
      refusedSaves.delete(editor);
      changes = true;
    }
  }

  return changes;
}

function recordAccepted(order: number, savedBy: readonly OpenEditor[] = []) {
  if (clearEarlierRefusals(order, savedBy) || order > newestAccepted) {
    newestAccepted = Math.max(newestAccepted, order);
    publish();
  }
}

function recordRefused(
  refused: Refused,
  savedBy: readonly OpenEditor[],
): boolean {
  const isTold =
    openRefusal !== null ||
    documentCreates.keptOpen() ||
    closedRefusal() !== null;

  for (const editor of savedBy) {
    refusedSaves.set(editor, refused);
  }

  if (
    savedBy.length === 0 &&
    (!refusedInTab || refused.order > refusedInTab.order)
  ) {
    refusedInTab = refused;
  }

  const isFirst = !isTold && newestRefused() === refused;

  if (isFirst) {
    openRefusal = refused;
  }

  publish();

  return isFirst;
}

export function followCall({
  fetch,
  provesChoice,
  savedKey,
  restore = false,
  isSaveAnswer,
}: {
  fetch: Fetch;
  provesChoice: boolean;
  savedKey?: string;
  restore?: boolean;
  isSaveAnswer?: (response: Response) => boolean;
}) {
  const savedBy = savedKey === undefined ? [] : openEditors(savedKey);
  let order = 0;

  return {
    send: async (input: RequestInfo | URL, init?: RequestInit) => {
      sentCalls += 1;
      const sent = sentCalls;
      order = sent;
      const response = await fetch(input, init);

      if (isSaveAnswer?.(response)) {
        recordAccepted(sent, savedBy);
      } else if (response.ok && provesChoice) {
        recordAccepted(sent);
      }

      return response;
    },
    accepted: () => recordAccepted(order, savedBy),
    refused: (refusal: string | null): boolean => {
      if (order > 0 && isWebStudioRefusal(refusal)) {
        return recordRefused({ order, refusal, savedKey, restore }, savedBy);
      }

      if (clearEarlierRefusals(order, savedBy)) {
        publish();
      }

      return false;
    },
  };
}

export function dismissWebStudioRefusal(retryCreate = false): void {
  if (openRefusal === null) {
    return;
  }

  if (retryCreate) {
    documentCreates.keepOpen();
  }

  openRefusal = null;
  publish();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const ignoreEditors = subscribeOpenEditors(listener);
  const ignoreCreates = documentCreates.subscribe(listener);

  return () => {
    ignoreCreates();
    ignoreEditors();
    listeners.delete(listener);
  };
}

/** The refusal the open notice is about, or `null` when none is open. */
export function useWebStudioRefusalNotice(): WebStudioRefusal | null {
  return useSyncExternalStore(
    subscribe,
    () => openRefusal?.refusal ?? null,
    () => null,
  );
}

export function useWebStudioStaleRefusal(): WebStudioRefusal | null {
  return useSyncExternalStore(subscribe, closedRefusal, () => null);
}

export function useRefusedCall() {
  return useSyncExternalStore(
    subscribe,
    () => openRefusal ?? (documentCreates.recovery() ? null : newestRefused()),
    () => null,
  );
}
