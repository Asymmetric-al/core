"use client";

import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useEffect } from "react";

export function useSpokenAnswer(words: string | null) {
  const announce = useStatusAnnouncer();

  useEffect(() => {
    announce(words ?? "");
  }, [announce, words]);
}
