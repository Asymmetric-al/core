import { useSyncExternalStore } from "react";

import { documentCreates } from "./web-studio-document-create";
import { isWebStudioRefusal } from "../../../cms/auth/web-studio-refusal";

import type { WebStudioRefusal } from "../../../cms/auth/web-studio-refusal";

let openRefusal: WebStudioRefusal | null = null;

const refusals = new Map<string | undefined, WebStudioRefusal>();
const listeners = new Set<() => void>();

function publish() {
  for (const listener of listeners) {
    listener();
  }
}

export function noticeWebStudioRefusal(
  header: string | null,
  key?: string,
): boolean {
  if (!isWebStudioRefusal(header) || documentCreates.keptOpen()) {
    return false;
  }

  if (refusals.size > 0) {
    if (
      openRefusal === null &&
      key !== undefined &&
      refusals.get(key) !== header
    ) {
      refusals.set(key, header);
      publish();
    }

    return false;
  }

  openRefusal = header;
  refusals.set(key, header);
  publish();

  return true;
}

export function dismissWebStudioRefusal(retryCreate = false): void {
  if (openRefusal === null) {
    return;
  }

  if (retryCreate) {
    documentCreates.keepOpen();
    refusals.clear();
  }

  openRefusal = null;
  publish();
}

export function clearStaleRefusalAfterSave(key: string) {
  if (openRefusal === null && refusals.delete(key)) {
    publish();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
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
    () =>
      openRefusal === null ? (refusals.values().next().value ?? null) : null,
    () => null,
  );
}
