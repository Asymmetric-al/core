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

function didPageEndTooSoon(place: Element): boolean {
  const shownEnd =
    window.scrollY + window.innerHeight + place.getBoundingClientRect().height;

  return shownEnd >= document.documentElement.scrollHeight - 1;
}

export function SupportFragmentScroll({
  isLateToShow = false,
}: {
  isLateToShow?: boolean;
}) {
  useEffect(() => {
    const place = isSupportAsked()
      ? document.querySelector(SUPPORT_FRAGMENT)
      : null;

    if (
      place &&
      (isLateToShow ? didPageEndTooSoon(place) : window.scrollY === 0)
    ) {
      place.scrollIntoView({ block: "start" });
    }
  }, [isLateToShow]);

  return null;
}
