"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CircleCheck } from "lucide-react";
import { useRef } from "react";
import type { RefObject } from "react";

import {
  ACCOUNTING_QUERY_KEY,
  CHART_QUERY_KEY,
  changeChart,
  isNotAllowed,
} from "./accounting-api";
import { NOT_ALLOWED } from "./books-words";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import { CHART_CHANGED } from "@asym/api/admin/accounting/chart-answer";
import type {
  AccountingChart,
  AccountingChartAnswer,
} from "@asym/api/admin/accounting/chart-answer";
import type { ChartChange } from "./accounting-api";

interface Sent {
  change: ChartChange;
  commandId: string;
}

type Fate = "stored" | "overtaken" | "unknown";

const TITLES: Record<
  ChartChange["kind"],
  { refused: string; lost: string; saved: string }
> = {
  add: {
    refused: "Your new account wasn’t saved",
    lost: "We don’t know if the account was added",
    saved: "The account was added",
  },
  change: {
    refused: "Your change to the account wasn’t saved",
    lost: "We don’t know if the account was changed",
    saved: "The account was changed",
  },
  retire: {
    refused: "Your request to retire the account wasn’t used",
    lost: "We don’t know if the account was retired",
    saved: "The account was retired",
  },
  designate: {
    refused: "Your designation wasn’t saved",
    lost: "We don’t know if the designation was saved",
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

  return next.name === body.name &&
    next.amountCents === body.amountCents &&
    next.decidedBy === body.decidedBy &&
    next.decidedOn === body.decidedOn &&
    next.reason === body.reason
    ? "stored"
    : "overtaken";
}

function fateOf({ change, commandId }: Sent, chart: AccountingChart): Fate {
  if (change.kind === "designate") {
    return designationFate(change.body, commandId, chart);
  }

  const { kind, body } = change;

  if (kind === "add") {
    return chart.accounts.some(({ accountId }) => accountId === commandId)
      ? "stored"
      : "unknown";
  }

  const account = chart.accounts.find(
    ({ accountId }) => accountId === body.accountId,
  );

  if (!account || account.revision <= body.expectedRevision) {
    return "unknown";
  }

  const asAsked =
    account.revision === body.expectedRevision + 1 &&
    (kind === "retire"
      ? account.retiredAt !== null
      : account.number === body.number &&
        account.name === body.name &&
        account.accountRole === body.accountRole);

  return asAsked ? "stored" : "overtaken";
}

function ChangeProblem({
  error,
  sent,
  chart,
}: {
  error: Error;
  sent: Sent;
  chart: AccountingChart;
}) {
  const lost = isUnknownOutcome(error);
  const fate = fateOf(sent, chart);

  if (lost && fate === "stored") {
    return null;
  }

  const { refused, lost: unknown } = TITLES[sent.change.kind];
  const said = isNotAllowed(error) ? NOT_ALLOWED : error.message;

  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle className="line-clamp-none">
        {lost && fate === "unknown" ? unknown : refused}
      </AlertTitle>
      <AlertDescription>
        {fate === "overtaken" ? CHART_CHANGED : said}
      </AlertDescription>
    </Alert>
  );
}

function SavedUnseen({ kind }: { kind: ChartChange["kind"] }) {
  return (
    <Alert role="status">
      <CircleCheck aria-hidden="true" />
      <AlertTitle className="line-clamp-none">{TITLES[kind].saved}</AlertTitle>
      <AlertDescription>
        This page couldn’t load the change, so what you see below is older.
      </AlertDescription>
    </Alert>
  );
}

export function useChartChange(
  chart: AccountingChart,
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) {
  const queryClient = useQueryClient();
  const attempt = useRef({ id: "", content: "" });

  const fateNow = async (sent: Sent) => {
    await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });

    const latest =
      queryClient.getQueryData<AccountingChartAnswer>(CHART_QUERY_KEY);

    return latest?.state === "found" ? fateOf(sent, latest.chart) : "unknown";
  };

  const finish = () => {
    close();
    heading.current?.focus();
  };

  const forget = () => {
    attempt.current = { id: "", content: "" };
  };

  const mutation = useMutation({
    mutationFn: ({ change, commandId }: Sent) => changeChart(change, commandId),
    onSuccess: async (_, sent) => {
      if ((await fateNow(sent)) !== "unknown") {
        forget();
      }

      finish();
    },
    onError: async (error, sent) => {
      if (!isUnknownOutcome(error)) {
        forget();
      }

      if ((await fateNow(sent)) !== "unknown") {
        forget();
        finish();
      }
    },
  });

  const send = (change: ChartChange) => {
    const content = JSON.stringify(change);

    if (attempt.current.content !== content) {
      attempt.current = { id: crypto.randomUUID(), content };
    }

    mutation.mutate({ change, commandId: attempt.current.id });
  };

  const problem =
    mutation.status === "error" ? (
      <ChangeProblem
        error={mutation.error}
        sent={mutation.variables}
        chart={chart}
      />
    ) : null;

  const savedUnseen =
    mutation.status === "success" &&
    fateOf(mutation.variables, chart) === "unknown" ? (
      <SavedUnseen kind={mutation.variables.change.kind} />
    ) : null;

  return {
    send,
    pending: mutation.isPending,
    reset: mutation.reset,
    problem,
    savedUnseen,
  };
}
