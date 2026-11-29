"use client";

import { useEffect, useRef } from "react";

export const ASK_AGAIN_EVERY_MS = 30_000;

export function useAskAgainWhile(
  active: boolean,
  ask: () => unknown,
  everyMs = ASK_AGAIN_EVERY_MS,
) {
  const askRef = useRef(ask);
  const askingRef = useRef(false);
  useEffect(() => {
    askRef.current = ask;
  }, [ask]);
  useEffect(() => {
    if (!active) return;
    const again = () => {
      if (askingRef.current || document.visibilityState === "hidden") return;
      askingRef.current = true;
      const done = () => {
        askingRef.current = false;
      };
      try {
        void Promise.resolve(askRef.current()).then(done, done);
      } catch {
        done();
      }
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
