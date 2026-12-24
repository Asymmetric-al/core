"use client";

import { useEffect } from "react";

export const SUPPORT_FRAGMENT = "#support-our-ministry";

export function SupportFragmentScroll() {
  useEffect(() => {
    const fragment = window.location.hash;

    if (fragment === SUPPORT_FRAGMENT && window.scrollY === 0) {
      document
        .querySelector(SUPPORT_FRAGMENT)
        ?.scrollIntoView({ block: "start" });
    }
  }, []);

  return null;
}
