"use client";

import { useEffect, useRef } from "react";

export const ASK_AGAIN_EVERY_MS = 30_000;

export function useAskAgainWhile(
  active: boolean,
  ask: () => void,
  everyMs = ASK_AGAIN_EVERY_MS,
) {
  const askRef = useRef(ask);
  useEffect(() => {
    askRef.current = ask;
  }, [ask]);
  useEffect(() => {
    if (!active) return;
    const again = () => {
      if (document.visibilityState !== "hidden") askRef.current();
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    const timer = window.setInterval(again, everyMs);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
      window.clearInterval(timer);
    };
  }, [active, everyMs]);
}
