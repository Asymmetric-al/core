"use client";

import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { useCallback } from "react";

import type { SupportReportBucket, SupportReportGroupBy } from "../types";

const ISO_DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH_KEY = /^\d{4}-\d{2}$/;

export function useReportPeriodLabel(groupBy?: SupportReportGroupBy) {
  const { formatDate } = useLocaleFormat();

  return useCallback(
    ({ key, label }: SupportReportBucket) => {
      if (!groupBy || key === "unknown") {
        return label;
      }

      const monthly = groupBy === "month";

      if (!(monthly ? ISO_MONTH_KEY : ISO_DAY_KEY).test(key)) {
        return label;
      }

      const date = formatDate(monthly ? `${key}-01` : key, {
        calendar: "gregory",
        month: "short",
        day: monthly ? undefined : "numeric",
        year: "numeric",
      });

      if (date === "Invalid Date") {
        return label;
      }

      return groupBy === "week" ? `Week of ${date}` : date;
    },
    [formatDate, groupBy],
  );
}
