"use client";

import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";

export function useAgentDates() {
  const { formatDate, formatDateTime } = useLocaleFormat();

  return {
    lastDay: (end: string) =>
      formatDate(new Date(Date.parse(end) - 1), { dateStyle: "long" }),
    moment: (at: string) =>
      formatDateTime(at, { dateStyle: "medium", timeStyle: "short" }),
  };
}
