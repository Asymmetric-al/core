import { useSyncExternalStore } from "react";

import { documentCreates } from "./web-studio-document-create";
import { isWebStudioRefusal } from "../../../cms/auth/web-studio-refusal";

import type { WebStudioRefusal } from "../../../cms/auth/web-studio-refusal";

let asked = false;
let openRefusal: WebStudioRefusal | null = null;

let staleRefusal: WebStudioRefusal | null = null;
const listeners = new Set<() => void>();

function publish() {
  for (const listener of listeners) {
    listener();
  }
}

export function noticeWebStudioRefusal(header: string | null): boolean {
  if (asked || !isWebStudioRefusal(header)) {
    return false;
  }

  if (documentCreates.keptOpen()) {
    return false;
  }

  asked = true;
  openRefusal = header;
  staleRefusal = header;
  publish();

  return true;
}

export function dismissWebStudioRefusal(retryCreate = false): void {
  if (openRefusal === null) {
    return;
  }

  if (retryCreate) {
    asked = false;
    documentCreates.keepOpen();
    staleRefusal = null;
  }

  openRefusal = null;
  publish();
}

export function clearStaleRefusalAfterSave() {
  if (openRefusal === null && staleRefusal !== null) {
    asked = false;
    staleRefusal = null;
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
    () => (openRefusal === null ? staleRefusal : null),
    () => null,
  );
}
