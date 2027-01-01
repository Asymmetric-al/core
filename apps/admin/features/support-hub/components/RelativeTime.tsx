"use client";

import { cn } from "@asym/ui/lib/utils";

import { useSupportNow } from "../lib/now";
import { formatRelative, minutesBetween } from "../lib/time";

export function RelativeTime({
  value,
  compact = false,
  className,
}: {
  value: string;
  compact?: boolean;
  className?: string;
}) {
  const now = useSupportNow();
  const minutesAhead = minutesBetween(now, value) ?? 0;
  const isSinceLastTick = minutesAhead > 0 && minutesAhead < 1;
  const relative = isSinceLastTick ? "just now" : formatRelative(value, now);
  const date = new Date(value);

  if (!Number.isFinite(date.getTime())) {
    return (
      <span className={cn("font-sans tabular-nums", className)}>
        Time unavailable
      </span>
    );
  }

  const exact = date.toLocaleString(undefined, {
    dateStyle: "full",
    timeStyle: "long",
  });

  let label = `${relative} ago`;

  if (compact || relative === "just now") {
    label = relative;
  } else if (minutesAhead > 0) {
    label = `in ${relative}`;
  }

  return (
    <time
      dateTime={value}
      title={exact}
      className={cn("font-sans tabular-nums", className)}
    >
      {label}
    </time>
  );
}
