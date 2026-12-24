"use client";

import { useEffect } from "react";

export function FragmentHistory() {
  useEffect(() => {
    const handToRouter = () => {
      if (window.history.state === null) {
        window.history.replaceState(null, "", window.location.href);
      }
    };

    window.addEventListener("hashchange", handToRouter);

    return () => {
      window.removeEventListener("hashchange", handToRouter);
    };
  }, []);

  return null;
}
