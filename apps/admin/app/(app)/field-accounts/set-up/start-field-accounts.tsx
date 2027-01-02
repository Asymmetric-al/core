"use client";

import {
  startFoundSchema,
  startRecordedSchema,
} from "@asym/api/field-accounts/start/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useMC } from "@asym/lib/mission-control/context";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useId } from "react";
import { z } from "zod";

import {
  isUnknownOutcome,
  UnknownOutcomeError,
  readRouteAnswer,
  readRouteBody,
  routeRefusal,
  writeRoute,
} from "@/features/mission-control/route-answer";

import { Day } from "../../_lib/moment";
import { runDetached } from "../../_lib/route-guards";
import { useSingleFlight } from "../../contributions/single-flight";
import {
  DOORWAY_QUERY_KEY,
  FIELD_ACCOUNTS_QUERY_KEY,
} from "../field-accounts-api";
import type { Readiness } from "@asym/api/field-accounts/readiness/answer";
import type { OpeningScope } from "./set-up-api";

type Review = OpeningScope & {
  readinessId: string;
  readinessSha256: string;
  throughDate: string;
};

type Request = { review: Review; commandId: string };

type Props = {
  review: Review | null;
  busy: boolean;
  current?: Readiness | null;
};

const PATH = "/api/admin/field-accounts/start";

const missingReceipt = z.object({
  code: z.literal("not_permitted_or_not_found"),
});

const UNCERTAIN =
  "We couldn’t confirm the start. Check the original request before trying again.";

function matches(
  { review, commandId }: Request,
  receipt: {
    legalEntityId: string;
    currency: string;
    commandId: string;
    readinessId: string;
    throughDate: string;
  },
) {
  return (
    receipt.legalEntityId === review.legalEntityId &&
    receipt.currency === review.currency &&
    receipt.commandId === commandId &&
    receipt.readinessId === review.readinessId &&
    receipt.throughDate === review.throughDate
  );
}

async function start(request: Request) {
  const { legalEntityId, currency, readinessId, readinessSha256 } =
    request.review;

  const answer = await writeRoute(
    () =>
      ownApiFetch(PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          legalEntityId,
          currency,
          commandId: request.commandId,
          readinessId,
          readinessSha256,
        }),
      }),
    startRecordedSchema,
    { refused: "The request was refused. Refresh to check the review." },
  );

  if (!matches(request, answer.receipt)) {
    throw new UnknownOutcomeError(UNCERTAIN);
  }

  return answer.receipt;
}

async function inspect(request: Request, signal: AbortSignal) {
  const { legalEntityId, currency } = request.review;

  const query = new URLSearchParams({
    legalEntityId,
    currency,
    commandId: request.commandId,
  });

  const response = await ownApiFetch(`${PATH}?${query}`, { signal });

  if (response.status === 404) {
    const body = await readRouteBody(response);

    if (
      routeRefusal(response, body) &&
      missingReceipt.safeParse(body).success
    ) {
      return null;
    }

    throw new Error(UNCERTAIN);
  }

  const answer = await readRouteAnswer(
    response,
    startFoundSchema,
    { refused: UNCERTAIN, unread: UNCERTAIN },
    () => UNCERTAIN,
  );

  if (!matches(request, answer.receipt)) {
    throw new Error(UNCERTAIN);
  }

  return answer.receipt;
}

function focusReceipt(node: HTMLParagraphElement | null) {
  node?.focus();
}

function PracticeStart({ review, busy, current }: Props) {
  const id = useId();
  const flight = useSingleFlight();
  const queries = useQueryClient();

  const refreshDoorway = () => {
    runDetached(queries.invalidateQueries({ queryKey: DOORWAY_QUERY_KEY }));
  };

  const writing = useMutation({
    gcTime: 0,
    networkMode: "always",
    retry: false,
    mutationFn: start,
    onSettled: flight.settle,
    onSuccess: refreshDoorway,
  });

  const pending = isUnknownOutcome(writing.error) ? writing.variables : null;

  const checking = useQuery({
    queryKey: [...FIELD_ACCOUNTS_QUERY_KEY, "start", pending],
    queryFn: pending
      ? async ({ signal }) => {
          const receipt = await inspect(pending, signal);

          if (receipt) {
            refreshDoorway();
          }

          return receipt;
        }
      : skipToken,
    enabled: (query) => Boolean(pending) && !query.state.data,
    gcTime: 0,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });

  const missing =
    checking.isSuccess &&
    checking.data === null &&
    checking.fetchStatus === "idle";

  const obsolete =
    missing &&
    !busy &&
    pending &&
    current &&
    (current.changes.length > 0 ||
      current.faults.includes("already_started") ||
      current.review?.readinessId !== pending.review.readinessId);

  const { reset } = writing;

  useEffect(() => {
    if (obsolete) {
      reset();
    }
  }, [obsolete, reset]);

  const data = writing.data ?? checking.data;

  if (data) {
    return (
      <p
        role="status"
        tabIndex={-1}
        ref={focusReceipt}
        className="max-w-prose text-sm"
      >
        Practice only. {data.currency.toUpperCase()} Field Accounts started at
        zero on <Day on={data.throughDate} />. Gifts from that day will be
        checked. No cycle was closed or statement shared.
      </p>
    );
  }

  const submitted = writing.variables?.review;

  const sameReview =
    review &&
    submitted &&
    submitted.readinessId === review.readinessId &&
    submitted.readinessSha256 === review.readinessSha256 &&
    submitted.throughDate === review.throughDate;

  if (pending) {
    if (checking.isFetching || checking.isPaused) {
      return (
        <p role="status">
          {checking.isPaused
            ? "Waiting for a connection."
            : "Checking the original start request…"}
        </p>
      );
    }

    return (
      <div className="space-y-3">
        <p role="alert">{UNCERTAIN}</p>
        <Button
          type="button"
          disabled={busy}
          focusableWhenDisabled
          onClick={() => runDetached(checking.refetch())}
        >
          Check this start
        </Button>
        {missing && sameReview ? (
          <Button
            type="button"
            disabled={busy}
            focusableWhenDisabled
            onClick={() => flight.start(() => writing.mutate(pending))}
          >
            Retry the same start
          </Button>
        ) : null}
      </div>
    );
  }

  const shown = writing.isPending ? writing.variables.review : review;

  if (!shown) {
    return null;
  }

  const currency = shown.currency.toUpperCase();

  return (
    <div className="flex max-w-prose flex-col items-start gap-3 text-sm">
      <p id={id}>
        Practice only. This starts all {currency} Field Accounts for this legal
        entity at zero. Gifts from the first day will be checked. You can’t undo
        this start.
      </p>
      <Button
        type="button"
        size="multiline"
        aria-describedby={id}
        disabled={writing.isPending || busy}
        focusableWhenDisabled
        onClick={() =>
          flight.start(() =>
            writing.mutate({ review: shown, commandId: crypto.randomUUID() }),
          )
        }
      >
        Start {currency} Field Accounts on <Day on={shown.throughDate} />
      </Button>
      {writing.isPending ? (
        <p role="status">Checking the review and starting Field Accounts…</p>
      ) : null}
      {writing.error && sameReview ? (
        <p role="alert" className="text-destructive">
          {writing.error.message}
        </p>
      ) : null}
    </div>
  );
}

export function StartFieldAccounts(props: Props) {
  const { capabilities, user, tenant, role, currentMembershipId } = useMC();

  if (!user || !tenant || !capabilities.includes("field_accounts.start")) {
    return null;
  }

  return (
    <PracticeStart
      key={JSON.stringify([tenant.id, user.id, role, currentMembershipId])}
      {...props}
    />
  );
}
