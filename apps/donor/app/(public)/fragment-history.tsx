"use client";

import { useEffect } from "react";

export function FragmentHistory() {
  useEffect(() => {
    const handToRouter = () => {
      if (window.history.state === null) {
        window.history.replaceState({}, "", window.location.href);
      }
    };

    const handReplacedToRouter = (event: NavigationCurrentEntryChangeEvent) => {
      if (event.navigationType === "replace") {
        handToRouter();
      }
    };

    const entries = "navigation" in window ? window.navigation : null;

    window.addEventListener("hashchange", handToRouter);
    entries?.addEventListener("currententrychange", handReplacedToRouter);

    return () => {
      window.removeEventListener("hashchange", handToRouter);
      entries?.removeEventListener("currententrychange", handReplacedToRouter);
    };
  }, []);

  return null;
}
