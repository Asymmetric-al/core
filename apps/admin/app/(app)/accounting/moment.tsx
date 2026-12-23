"use client";

import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";

const TIME_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
};

export function Moment({ at }: { at: string }) {
  const { formatDateTime } = useLocaleFormat();

  return <time dateTime={at}>{formatDateTime(at, TIME_FORMAT)}</time>;
}
