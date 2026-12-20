"use client";

import { useSyncExternalStore } from "react";

export type CalendarGrain = "day" | "month" | "year";

type CalendarStore = {
  subscribe: (onStoreChange: () => void) => () => void;
  getSnapshot: () => string;
};

const LONGEST_TIMER_MS = 2_147_483_647;
const CALENDAR_KEY = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

function calendarKey(date: Date, grain: CalendarGrain): string {
  const year = String(date.getFullYear()).padStart(4, "0");

  if (grain === "year") {
    return year;
  }

  const month = `${year}-${twoDigits(date.getMonth() + 1)}`;

  if (grain === "month") {
    return month;
  }

  return `${month}-${twoDigits(date.getDate())}`;
}

function nextBoundary(date: Date, grain: CalendarGrain): Date {
  if (grain === "year") {
    return new Date(date.getFullYear() + 1, 0, 1);
  }

  if (grain === "month") {
    return new Date(date.getFullYear(), date.getMonth() + 1, 1);
  }

  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
}

function createCalendarStore(grain: CalendarGrain): CalendarStore {
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function refresh() {
    clearTimeout(timer);

    for (const listener of listeners) {
      listener();
    }

    const now = new Date();
    const wait = nextBoundary(now, grain).getTime() - now.getTime();
    timer = setTimeout(refresh, Math.min(wait, LONGEST_TIMER_MS));
  }

  function stop() {
    clearTimeout(timer);
    timer = undefined;
    document.removeEventListener("visibilitychange", refresh);
    globalThis.removeEventListener("focus", refresh);
  }

  return {
    getSnapshot: () => calendarKey(new Date(), grain),
    subscribe(listener) {
      listeners.add(listener);

      if (listeners.size === 1) {
        refresh();
        document.addEventListener("visibilitychange", refresh);
        globalThis.addEventListener("focus", refresh);
      }

      return () => {
        listeners.delete(listener);

        if (listeners.size === 0) {
          stop();
        }
      };
    },
  };
}

const CALENDAR_STORES: Readonly<Record<CalendarGrain, CalendarStore>> = {
  day: createCalendarStore("day"),
  month: createCalendarStore("month"),
  year: createCalendarStore("year"),
};

function serverSnapshot(): null {
  return null;
}

export function useCalendarNow(grain: CalendarGrain): string | null {
  const store = CALENDAR_STORES[grain];

  return useSyncExternalStore<string | null>(
    store.subscribe,
    store.getSnapshot,
    serverSnapshot,
  );
}

export function calendarStart(key: string): Date {
  const match = CALENDAR_KEY.exec(key);

  if (!match) {
    throw new Error(`Not a calendar key: ${key}`);
  }

  const [, year, month = "01", day = "01"] = match;

  return new Date(Number(year), Number(month) - 1, Number(day));
}
