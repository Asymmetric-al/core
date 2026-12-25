"use client";

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

export function LockedFields({
  locked,
  children,
}: {
  locked: boolean;
  children: ReactNode;
}) {
  const last = useRef<HTMLElement | null>(null);
  const wasLocked = useRef(false);

  useEffect(() => {
    if (
      wasLocked.current &&
      !locked &&
      document.activeElement === document.body
    ) {
      last.current?.focus();
    }

    wasLocked.current = locked;
  }, [locked]);

  return (
    <fieldset
      disabled={locked}
      className="contents"
      onFocusCapture={({ target }) => {
        last.current = target instanceof HTMLElement ? target : null;
      }}
    >
      {children}
    </fieldset>
  );
}
