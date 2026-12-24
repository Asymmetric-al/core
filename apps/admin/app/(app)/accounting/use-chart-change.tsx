"use client";

import type { RefObject } from "react";

import { CHART_QUERY_KEY, changeChart } from "./accounting-api";
import { useChange } from "./use-change";

import { CHART_CHANGED } from "@asym/api/admin/accounting/chart-answer";
import type {
  Account,
  AccountingChart,
  AccountingChartAnswer,
} from "@asym/api/admin/accounting/chart-answer";
import type { ChartEntry } from "@asym/api/admin/accounting/native-choices";
import type { ChartChange } from "./accounting-api";
import type { ChangeRules, ChangeTitles, Fate, Sent } from "./use-change";

const TITLES: Record<ChartChange["kind"], ChangeTitles> = {
  add: {
    refused: "Your account wasn’t added",
    lost: "Your account isn’t confirmed",
    saved: "The account was added",
  },
  change: {
    refused: "Your change wasn’t saved",
    lost: "Your change isn’t confirmed",
    saved: "The account was changed",
  },
  retire: {
    refused: "Your request wasn’t used",
    lost: "Your request isn’t confirmed",
    saved: "The account was retired",
  },
  designate: {
    refused: "Your decision wasn’t saved",
    lost: "Your decision isn’t confirmed",
    saved: "The designation was saved",
  },
};

function designationFate(
  body: Extract<ChartChange, { kind: "designate" }>["body"],
  commandId: string,
  { designations }: AccountingChart,
): Fate {
  const next = designations.find(
    ({ designationId, revision }) =>
      designationId === (body.designationId ?? commandId) &&
      revision === body.expectedRevision + 1,
  );

  if (!next) {
    return "unknown";
  }

  const other = body.designationId === null ? "earlier" : "overtaken";

  return next.name === body.name &&
    next.amountCents === body.amountCents &&
    next.decidedBy === body.decidedBy &&
    next.decidedOn === body.decidedOn &&
    next.reason === body.reason
    ? "stored"
    : other;
}

const isWritten = (account: Account, asked: ChartEntry) =>
  account.number === asked.number &&
  account.name === asked.name &&
  account.accountRole === asked.accountRole;

function fateOf(
  { change, commandId }: Sent<ChartChange>,
  chart: AccountingChart,
): Fate {
  if (change.kind === "designate") {
    return designationFate(change.body, commandId, chart);
  }

  const { kind, body } = change;

  if (kind === "add") {
    const added = chart.accounts.find(
      ({ accountId }) => accountId === commandId,
    );

    if (!added) {
      return "unknown";
    }

    return isWritten(added, body) ? "stored" : "earlier";
  }

  const account = chart.accounts.find(
    ({ accountId }) => accountId === body.accountId,
  );

  if (!account || account.revision <= body.expectedRevision) {
    return "unknown";
  }

  const asAsked =
    account.revision === body.expectedRevision + 1 &&
    (kind === "retire" ? account.retiredAt !== null : isWritten(account, body));

  return asAsked ? "stored" : "overtaken";
}

const RULES: ChangeRules<ChartChange, AccountingChart> = {
  send: changeChart,
  latest: (queryClient) => {
    const latest =
      queryClient.getQueryData<AccountingChartAnswer>(CHART_QUERY_KEY);

    return latest?.state === "found" ? latest.chart : null;
  },
  fateOf,
  titlesOf: ({ kind }) => TITLES[kind],
  overtaken: CHART_CHANGED,
};

export const useChartChange = (
  chart: AccountingChart,
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) => useChange(RULES, chart, heading, close);
