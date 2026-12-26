"use client";

import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";

const TIME_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
};

const DAY_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: "long",
  timeZone: "UTC",
};

export function Moment({ at }: { at: string }) {
  const { formatDateTime } = useLocaleFormat();

  return <time dateTime={at}>{formatDateTime(at, TIME_FORMAT)}</time>;
}

export function useDayName() {
  const { formatDate } = useLocaleFormat();

  return (on: string) => formatDate(`${on}T00:00:00Z`, DAY_FORMAT);
}

export function Day({ on }: { on: string }) {
  return <time dateTime={on}>{useDayName()(on)}</time>;
}

const MONTH_FORMAT: Intl.DateTimeFormatOptions = {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
};

export function useMonthName() {
  const { formatDate } = useLocaleFormat();

  return (start: string) => formatDate(`${start}T00:00:00Z`, MONTH_FORMAT);
}
