"use client";

import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";

import { rightsExpiry } from "./agent-text";

export function useAgentDates() {
  const { formatDate, formatDateTime, formatTime } = useLocaleFormat();

  return {
    rightsEnd: (end: string) => {
      const { lastDay, atMidnight } = rightsExpiry(end);
      const day = formatDate(lastDay, { dateStyle: "long" });

      if (atMidnight) {
        return `the end of ${day}`;
      }

      const time = formatTime(end, {
        timeStyle: lastDay.getSeconds() === 0 ? "short" : "medium",
      });

      return `${time} on ${day}`;
    },
    moment: (at: string) =>
      formatDateTime(at, { dateStyle: "medium", timeStyle: "short" }),
  };
}
