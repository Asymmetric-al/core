"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  PERIODS_QUERY_KEY,
  closeForGood,
  closeQueryKey,
  loadClose,
} from "./accounting-api";
import { useChange } from "./use-change";

import { PERIODS_CHANGED } from "@asym/api/admin/accounting/periods-answer";
import type {
  AccountingPeriods,
  AccountingPeriodsAnswer,
} from "@asym/api/admin/accounting/periods-answer";
import type { CloseAsked } from "./accounting-api";
import type { ChangeRules } from "./use-change";

export function useClose(legalEntityId: string, periodStart: string) {
  const { data, isError, refetch } = useQuery({
    queryKey: closeQueryKey(legalEntityId, periodStart),
    queryFn: ({ signal }) => loadClose({ legalEntityId, periodStart }, signal),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });

  return {
    found: data?.state === "found" ? data.found : null,
    failed: isError || data?.state === "blocked",
    retry: () => runDetached(refetch()),
  };
}

const RULES: ChangeRules<CloseAsked, AccountingPeriods> = {
  send: closeForGood,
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
      next.toState === "hard_closed"
      ? "stored"
      : "earlier";
  },
  titlesOf: () => ({
    refused: "The month wasn’t closed for good",
    lost: "The close isn’t confirmed",
    saved: "The month was closed for good",
  }),
  overtaken: PERIODS_CHANGED,
  finalWords: (stored) =>
    stored === null
      ? "Your earlier request went through."
      : `Your earlier request went through. What you said you checked: “${stored.reason}”`,
};

export const useCloseChange = (
  shown: AccountingPeriods,
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) => {
  const change = useChange(RULES, shown, heading, close);
  const { stored } = change.sending;
  const settle = useEffectEvent(() => change.sending.onStored(true));

  useEffect(() => {
    if (stored !== null) {
      settle();
    }
  }, [stored]);

  return change;
};
