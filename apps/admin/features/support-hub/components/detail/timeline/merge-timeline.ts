import type { SupportMessage } from "../../../types";
import type { SupportMove } from "@asym/database/collections/support-hub.schema";

export type TimelineEntryKind = "email" | "note" | "draft" | "activity";

interface TimelinePosition {
  /** Stable key for React rendering. */
  id: string;
  /** Local-day grouping label ("Today", "Yesterday", or `MMM d, yyyy`). */
  dayLabel: string;
  /** The entry's local calendar day ("YYYY-MM-DD"); groups consecutive entries. */
  dayKey: string;
  /** True for the first entry of each day group. */
  isFirstOfDay: boolean;
}

type TimelineEntry = TimelinePosition &
  (
    | { kind: TimelineEntryKind; message: SupportMessage }
    | { kind: "activity"; message: SupportMove }
  );

interface MergeOptions {
  moves?: SupportMove[];
  /** Stable "now" used to compute Today / Yesterday day labels. */
  nowIso: string;
}

export function classifyMessage(message: SupportMessage): TimelineEntryKind {
  if (message.type === "system") {
    return "activity";
  }

  if (message.type === "note") {
    return "note";
  }

  if (message.deliveryState === "draft") {
    return "draft";
  }

  return "email";
}

function startOfDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function addDays(date: Date, delta: number): Date {
  const next = new Date(date);
  next.setDate(date.getDate() + delta);

  return next;
}

function labelForDay(
  dayKey: string,
  todayKey: string,
  yesterdayKey: string,
  rawDate: Date,
): string {
  if (dayKey === todayKey) {
    return "Today";
  }

  if (dayKey === yesterdayKey) {
    return "Yesterday";
  }

  return LONG_DATE_FORMAT.format(rawDate);
}

/**
 * Sort messages chronologically (oldest first) and tag each one with the
 * timeline entry kind plus a day-grouping key. Pure: same inputs always
 * produce the same output, so the function is safe to call during render.
 */
export function mergeTimeline(
  messages: SupportMessage[],
  options: MergeOptions,
): TimelineEntry[] {
  const sorted = [...messages, ...(options.moves ?? [])].sort((left, right) => {
    if (left.postedAt === right.postedAt) {
      return left.id.localeCompare(right.id);
    }

    return left.postedAt < right.postedAt ? -1 : 1;
  });

  const now = new Date(options.nowIso);
  const today = startOfDayKey(now);
  const yesterday = startOfDayKey(addDays(now, -1));
  let lastDayKey = "";

  return sorted.map((message) => {
    const posted = new Date(message.postedAt);
    const dayKey = startOfDayKey(posted);
    const isFirstOfDay = dayKey !== lastDayKey;
    lastDayKey = dayKey;

    const position = {
      dayKey,
      dayLabel: labelForDay(dayKey, today, yesterday, posted),
      isFirstOfDay,
    };

    return "type" in message
      ? { ...position, id: message.id, kind: classifyMessage(message), message }
      : { ...position, id: `move:${message.id}`, kind: "activity", message };
  });
}

const LONG_DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
