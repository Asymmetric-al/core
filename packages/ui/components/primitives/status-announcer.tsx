"use client";

import { announce, prepareAnnouncements } from "@ui-sdk/core";
import { useCallback, useEffect, useRef } from "react";

const MESSAGE_TURN_MS = 1000;

const waiting: string[] = [];
let speaking = false;

function speakNext() {
  const message = waiting.shift();
  speaking = message !== undefined;

  if (message === undefined) {
    return;
  }

  announce(message);
  setTimeout(speakNext, MESSAGE_TURN_MS);
}

function queueMessage(message: string) {
  waiting.push(message);

  if (!speaking) {
    speakNext();
  }
}

export type AnnounceStatus = (message: string) => void;

export function useStatusAnnouncer(): AnnounceStatus {
  const last = useRef("");

  useEffect(() => {
    prepareAnnouncements(document);
  }, []);

  return useCallback((message: string) => {
    if (message === last.current) {
      return;
    }

    last.current = message;

    if (message) {
      queueMessage(message);
    }
  }, []);
}
