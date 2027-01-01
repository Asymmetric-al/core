import { useSyncExternalStore } from "react";

import { documentCreates } from "./web-studio-document-create";
import {
  isEditorOpen,
  openEditors,
  subscribeOpenEditors,
} from "./web-studio-open-editors";
import { isWebStudioRefusal } from "../../../cms/auth/web-studio-refusal";

import type { OpenEditor } from "./web-studio-open-editors";
import type { WebStudioRefusal } from "../../../cms/auth/web-studio-refusal";

type Notice = {
  readonly refusal: WebStudioRefusal;
  readonly editors: readonly OpenEditor[];
};

let openRefusal: WebStudioRefusal | null = null;

const notices = new Map<string | undefined, Notice>();
const listeners = new Set<() => void>();

function publish() {
  for (const listener of listeners) {
    listener();
  }
}

function shownRefusal(): WebStudioRefusal | null {
  const shown = [...notices.values()].filter(
    ({ editors }) => editors.length === 0 || editors.some(isEditorOpen),
  );

  return shown.at(-1)?.refusal ?? null;
}

export function noticeWebStudioRefusal(
  header: string | null,
  key?: string,
): boolean {
  if (!isWebStudioRefusal(header) || documentCreates.keptOpen()) {
    return false;
  }

  const isFirst = openRefusal === null && shownRefusal() === null;
  const own = key === undefined ? [] : openEditors(key);
  const place = own.length > 0 ? key : undefined;

  notices.delete(place);
  notices.set(place, {
    refusal: header,
    editors: own.length > 0 ? own : openEditors(),
  });

  if (isFirst) {
    openRefusal = header;
  }

  publish();

  return isFirst;
}

export function dismissWebStudioRefusal(retryCreate = false): void {
  if (openRefusal === null) {
    return;
  }

  if (retryCreate) {
    documentCreates.keepOpen();
    notices.clear();
  }

  openRefusal = null;
  publish();
}

export function clearStaleRefusal(key?: string): void {
  if (openRefusal !== null) {
    return;
  }

  notices.delete(key);
  notices.delete(undefined);
  publish();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const ignoreEditors = subscribeOpenEditors(listener);

  return () => {
    ignoreEditors();
    listeners.delete(listener);
  };
}

/** The refusal the open notice is about, or `null` when none is open. */
export function useWebStudioRefusalNotice(): WebStudioRefusal | null {
  return useSyncExternalStore(
    subscribe,
    () => openRefusal,
    () => null,
  );
}

export function useWebStudioStaleRefusal(): WebStudioRefusal | null {
  return useSyncExternalStore(
    subscribe,
    () => (openRefusal === null ? shownRefusal() : null),
    () => null,
  );
}
