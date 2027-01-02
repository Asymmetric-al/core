"use client";

import { prepareAnnouncements } from "@ui-sdk/core";
import { useCallback, useEffect, useRef } from "react";

const MESSAGE_TURN_MS = 1000;
const DELIVERY_DELAY_MS = 100;
const OPEN_MODAL = 'dialog[open][aria-modal="true"]:not([aria-hidden="true"])';

interface StatusMessage {
  page: Document;
  message: string;
  signal: AbortSignal | undefined;
  onSpoken: (() => void) | undefined;
}

const waiting: StatusMessage[] = [];
let speaking = false;

function placeRegion(page: Document) {
  prepareAnnouncements(page);
  const region = page.querySelector('[data-ui-sdk-announcer=""]');
  const place = [...page.querySelectorAll(OPEN_MODAL)].at(-1) ?? page.body;
  region?.removeAttribute("role");

  if (region && region.parentElement !== place) {
    region.replaceChildren();
    place.append(region);
  }

  return region;
}

function speak({ page, message, signal, onSpoken }: StatusMessage) {
  const text = page.createTextNode(message);
  placeRegion(page)?.replaceChildren();

  const timer = setTimeout(() => {
    const region = placeRegion(page);

    if (region && (!signal || !region.firstChild)) {
      region.replaceChildren(text);
      onSpoken?.();
    }
  }, DELIVERY_DELAY_MS);

  signal?.addEventListener(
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

  speak(next);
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
    placeRegion(document);

    return () => {
      placeRegion(document);
    };
  }, []);

  return useCallback<AnnounceStatus>((message, signal, onSpoken) => {
    if (
      signal?.aborted ||
      (message === last.current?.message && !last.current.signal?.aborted)
    ) {
      return;
    }

    last.current = { page: document, message, signal, onSpoken };

    if (message) {
      queueMessage(last.current);
    }
  }, []);
}
