"use client";

import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useEffect, useRef } from "react";
import type { RefObject } from "react";

export function useSpokenChange(
  words: string,
  shown?: RefObject<HTMLElement | null>,
) {
  const announce = useStatusAnnouncer();
  const last = useRef(words);

  useEffect(() => {
    if (words === last.current) {
      return;
    }

    last.current = words;

    if (!shown?.current?.contains(document.activeElement)) {
      announce(words);
    }
  }, [announce, shown, words]);
}
