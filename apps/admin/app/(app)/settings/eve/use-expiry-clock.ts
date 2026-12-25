"use client";

import { useEffect, useState } from "react";

const LONGEST_TIMEOUT_MS = 2_147_483_647;

export function useExpiryClock(
  ends: readonly number[],
  readAt: number,
): number {
  const [checkedAt, setCheckedAt] = useState(0);
  const now = Math.max(readAt, checkedAt);

  useEffect(() => {
    const nextEnd = Math.min(...ends.filter((end) => end > now));

    const timer = Number.isFinite(nextEnd)
      ? window.setTimeout(
          () => setCheckedAt(Date.now()),
          Math.min(nextEnd - Date.now(), LONGEST_TIMEOUT_MS),
        )
      : undefined;

    return () => window.clearTimeout(timer);
  }, [ends, now]);

  return now;
}
