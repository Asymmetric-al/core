"use client";

import { useEffect, useRef } from "react";

import { focusIsLost } from "./load-retry";

export function useRefusalFocus<T extends HTMLElement>(
  refusal: string | null,
  busy: boolean,
) {
  const alert = useRef<T>(null);

  useEffect(() => {
    if (refusal !== null && !busy && focusIsLost()) {
      alert.current?.focus();
    }
  }, [refusal, busy]);

  return alert;
}
