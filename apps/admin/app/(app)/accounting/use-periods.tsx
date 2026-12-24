"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { PERIODS_QUERY_KEY, changePeriod, loadPeriods } from "./accounting-api";
import { useChange } from "./use-change";

import { PERIODS_CHANGED } from "@asym/api/admin/accounting/periods-answer";
import type {
  AccountingPeriods,
  AccountingPeriodsAnswer,
} from "@asym/api/admin/accounting/periods-answer";
import type { PeriodAsked } from "./accounting-api";
import type { ChangeRules } from "./use-change";

export function usePeriods() {
  const { data, isError, refetch } = useQuery({
    queryKey: PERIODS_QUERY_KEY,
    queryFn: ({ signal }) => loadPeriods(signal),
    retry: false,
  });

  return {
    shown: data?.state === "found" ? data.periods : null,
    failed: isError || data?.state === "blocked",
    retry: () => runDetached(refetch()),
  };
}

export function PeriodsStatus({
  shown,
  failed,
  retry,
}: ReturnType<typeof usePeriods>) {
  if (failed) {
    return (
      <Alert variant={shown ? "warning" : "destructive"}>
        <AlertCircle aria-hidden="true" />
        <AlertTitle>
          {shown ? "These periods may be old" : "Your periods couldn’t load"}
        </AlertTitle>
        <AlertDescription>
          <Button type="button" variant="outline" size="sm" onClick={retry}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return shown ? null : (
    <div role="status" aria-label="Loading your periods">
      <Skeleton className="h-40 rounded-lg" />
    </div>
  );
}

const RULES: ChangeRules<PeriodAsked, AccountingPeriods> = {
  send: changePeriod,
  latest: (queryClient) => {
    const latest =
      queryClient.getQueryData<AccountingPeriodsAnswer>(PERIODS_QUERY_KEY);

    return latest?.state === "found" ? latest.periods : null;
  },
  fateOf: ({ change, commandId }, { periods }) => {
    const next = periods
      .flatMap(({ periodStart, changes }) =>
        changes.map((one) => ({ ...one, periodStart })),
      )
      .find(({ sequence }) => sequence === change.expectedRevision + 1);

    if (!next) {
      return "unknown";
    }

    if (next.commandId !== commandId) {
      return "overtaken";
    }

    return next.periodStart === change.periodStart &&
      next.reason === change.reason &&
      next.toState ===
        (change.action === "reopen_to_open" ? "open" : "soft_closed")
      ? "stored"
      : "earlier";
  },
  titlesOf: ({ action }) =>
    action === "soft_close"
      ? {
          refused: "The month wasn’t closed",
          lost: "The close isn’t confirmed",
          saved: "The month was soft closed",
        }
      : {
          refused: "The month wasn’t reopened",
          lost: "Your change isn’t confirmed",
          saved: "The month was reopened",
        },
  overtaken: PERIODS_CHANGED,
};

export const usePeriodChange = (
  shown: AccountingPeriods,
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) => useChange(RULES, shown, heading, close);
