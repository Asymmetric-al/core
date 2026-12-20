"use client";

import { useEffect, useRef } from "react";

export const ASK_AGAIN_EVERY_MS = 30_000;

export function useAskAgainWhile<Answer>(
  active: boolean,
  ask: () => Answer | PromiseLike<Answer>,
  everyMs = ASK_AGAIN_EVERY_MS,
) {
  const askRef = useRef(ask);
  const askingRef = useRef(false);
  useEffect(() => {
    askRef.current = ask;
  }, [ask]);
  useEffect(() => {
    if (!active) {
      return () => undefined;
    }

    const again = () => {
      if (askingRef.current || document.visibilityState === "hidden") {
        return;
      }

      askingRef.current = true;

      const done = () => {
        askingRef.current = false;
      };

      try {
        // oxlint-disable-next-line promise/no-callback-in-promise -- done only clears the in-flight flag and cannot throw, so it never runs twice (AL-2728)
        void Promise.resolve(askRef.current()).then(done).catch(done);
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
