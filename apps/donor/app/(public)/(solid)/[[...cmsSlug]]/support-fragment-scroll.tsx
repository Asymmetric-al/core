"use client";

import { useEffect } from "react";

export function SupportFragmentScroll() {
  useEffect(() => {
    const fragment = window.location.hash;

    if (fragment === "#support-our-ministry" && window.scrollY === 0) {
      document
        .getElementById(fragment.slice(1))
        ?.scrollIntoView({ block: "start" });
    }
  }, []);

  return null;
}
