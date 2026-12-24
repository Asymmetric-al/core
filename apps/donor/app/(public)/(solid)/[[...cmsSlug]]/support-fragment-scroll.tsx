"use client";

import { useEffect } from "react";

const SUPPORT_FRAGMENT = "#support-our-ministry";

export function isSupportAsked(): boolean {
  try {
    return decodeURIComponent(window.location.hash) === SUPPORT_FRAGMENT;
  } catch {
    return false;
  }
}

export function SupportFragmentScroll({
  isLateToShow = false,
}: {
  isLateToShow?: boolean;
}) {
  useEffect(() => {
    if (isSupportAsked() && (isLateToShow || window.scrollY === 0)) {
      document
        .querySelector(SUPPORT_FRAGMENT)
        ?.scrollIntoView({ block: "start" });
    }
  }, [isLateToShow]);

  return null;
}
