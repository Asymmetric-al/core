"use client";

import { announce, prepareAnnouncements } from "@ui-sdk/core";
import { useCallback, useEffect, useRef } from "react";

const MESSAGE_TURN_MS = 1000;
const DELIVERY_DELAY_MS = 100;

interface StatusMessage {
  message: string;
  signal: AbortSignal | undefined;
  onSpoken: (() => void) | undefined;
}

const waiting: StatusMessage[] = [];
let speaking = false;

function speakUntilCancelled(
  message: string,
  signal: AbortSignal,
  onSpoken: (() => void) | undefined,
) {
  prepareAnnouncements(document);
  const region = document.querySelector('[data-ui-sdk-announcer=""]');
  const previous = region?.firstChild;
  const text = document.createTextNode(message);

  const timer = setTimeout(() => {
    if (region && (!region.firstChild || region.firstChild === previous)) {
      region.replaceChildren(text);
      onSpoken?.();
    }
  }, DELIVERY_DELAY_MS);

  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
      text.remove();
    },
    { once: true },
  );
}

function speakNext() {
  let next = waiting.shift();

  while (next?.signal?.aborted) {
    next = waiting.shift();
  }

  speaking = next !== undefined;

  if (next === undefined) {
    return;
  }

  if (next.signal) {
    speakUntilCancelled(next.message, next.signal, next.onSpoken);
  } else {
    announce(next.message);
    next.onSpoken?.();
  }

  setTimeout(speakNext, MESSAGE_TURN_MS);
}

function queueMessage(message: StatusMessage) {
  waiting.push(message);

  if (!speaking) {
    speakNext();
  }
}

export type AnnounceStatus = (
  message: string,
  signal?: AbortSignal,
  onSpoken?: () => void,
) => void;

export function useStatusAnnouncer(): AnnounceStatus {
  const last = useRef<StatusMessage | null>(null);

  useEffect(() => {
    prepareAnnouncements(document);
  }, []);

  return useCallback<AnnounceStatus>((message, signal, onSpoken) => {
    if (
      signal?.aborted ||
      (message === last.current?.message && !last.current.signal?.aborted)
    ) {
      return;
    }

    last.current = { message, signal, onSpoken };

    if (message) {
      queueMessage(last.current);
    }
  }, []);
}
