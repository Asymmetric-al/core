"use client";

import { RECONCILIATION_CHANGED } from "@asym/api/admin/accounting/reconciliation-answer";
import type {
  ListName,
  Reconciliation,
  Reconciliations,
} from "@asym/api/admin/accounting/reconciliation-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { CircleCheck, Users } from "lucide-react";
import { useRef, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../../_lib/route-guards";
import { isStale } from "../accounting-api";
import { counted } from "../bank-words";
import { Moment, useDayName } from "../moment";
import { useChange } from "../use-change";
import {
  RECONCILIATION_QUERY_KEY,
  changeReconciliation,
  loadFinished,
  loadList,
  loadReconciliation,
  loadReconciliations,
} from "./reconciliation-api";
import {
  CHANGE_TITLES,
  LINK_OVERTAKEN,
  changesBetween,
  overtakenSince,
} from "./reconciliation-words";
import { useActs } from "./unanswered";

import type {
  ListFilters,
  ReconciliationAsked,
  ReconciliationDone,
} from "./reconciliation-api";

import {
  RefusedWriteError,
  isUnknownOutcome,
} from "@/features/mission-control/route-answer";

const ALL_KEY = [...RECONCILIATION_QUERY_KEY, "all"] as const;

const oneKey = (reconciliationId: string) =>
  [...RECONCILIATION_QUERY_KEY, "one", reconciliationId] as const;

export const useReconciliations = () =>
  useQuery({
    queryKey: ALL_KEY,
    queryFn: ({ signal }) => loadReconciliations(signal),
    retry: false,
  });

export const useReconciliation = (reconciliationId: string) =>
  useQuery({
    queryKey: oneKey(reconciliationId),
    queryFn: ({ signal }) => loadReconciliation(reconciliationId, signal),
    retry: false,
  });

export function useSideList(
  reconciliationId: string,
  list: ListName,
  filters: ListFilters,
  offset: number,
) {
  const query = useQuery({
    queryKey: [
      ...RECONCILIATION_QUERY_KEY,
      "list",
      reconciliationId,
      list,
      filters,
      offset,
    ],
    queryFn: async ({ signal }) => ({
      offset,
      found: await loadList(reconciliationId, list, filters, offset, signal),
    }),
    placeholderData: keepPreviousData,
    retry: false,
  });

  return {
    page: query.data?.found ?? null,
    pageOffset: query.data?.offset ?? 0,
    failed: query.isError,
    changing: query.isPlaceholderData,
    retry: () => runDetached(query.refetch()),
  };
}

export const useFinished = (
  reconciliationId: string,
  sequence: number,
  offset: number,
) =>
  useQuery({
    queryKey: [
      ...RECONCILIATION_QUERY_KEY,
      "finished",
      reconciliationId,
      sequence,
      offset,
    ],
    queryFn: async ({ signal }) => ({
      offset,
      found: await loadFinished(reconciliationId, sequence, offset, signal),
    }),
    placeholderData: keepPreviousData,
    retry: false,
  });

function WhatChanged({
  before,
  now,
}: {
  before: Reconciliation;
  now: Reconciliation;
}) {
  const changes = changesBetween(before, now, useDayName());

  if (before.revision === now.revision) {
    return null;
  }

  return (
    <Alert variant="warning" role="note">
      <Users aria-hidden="true" />
      <AlertTitle>What changed</AlertTitle>
      <AlertDescription>
        <p>
          Changed since you opened it, <Moment at={now.changedAt} />
          {now.changedByName ? ` by ${now.changedByName}` : null}.
        </p>
        {changes.length > 0 ? (
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {changes.map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
        ) : (
          <p>The totals are the same. Some matches may be different.</p>
        )}
      </AlertDescription>
    </Alert>
  );
}

interface Settled extends ReconciliationDone {
  wasUnsure: boolean;
}

interface Announced extends Settled {
  movedOn: boolean;
}

const REFUSED_FOR_GOOD = new Set([404, 409, 422]);

export const refusedForGood = (error: unknown): error is RefusedWriteError =>
  error instanceof RefusedWriteError && REFUSED_FOR_GOOD.has(error.status);

function revisionNow(
  queryClient: QueryClient,
  { bankAccountId, reconciliationId }: ReconciliationDone,
) {
  return reconciliationId === null
    ? queryClient
        .getQueryData<Reconciliations>(ALL_KEY)
        ?.bankAccounts.find((one) => one.bankAccountId === bankAccountId)
        ?.linkRevision
    : queryClient.getQueryData<Reconciliation>(oneKey(reconciliationId))
        ?.revision;
}

function undoneWords({ kind, matchesUndone, wasUnsure }: Settled) {
  if (matchesUndone > 0) {
    return `${counted(matchesUndone, "match", "matches")} no longer fit and ${matchesUndone === 1 ? "was" : "were"} taken apart.`;
  }

  return kind === "statement" && wasUnsure
    ? "Any match that no longer fit was taken apart."
    : null;
}

function DoneAlert({ done }: { done: Announced }) {
  const what = done.kind === "link" ? "account" : "reconciliation";

  const words = done.movedOn
    ? `The ${what} has changed since then. Check what it says now.`
    : undoneWords(done);

  return (
    <Alert role="status">
      <CircleCheck aria-hidden="true" />
      <AlertTitle>
        {done.movedOn
          ? "Your first try went through"
          : CHANGE_TITLES[done.kind].saved}
      </AlertTitle>
      {words ? <AlertDescription>{words}</AlertDescription> : null}
    </Alert>
  );
}

export function useReconciliationChange(
  shown: Reconciliation | null,
  heading: RefObject<HTMLHeadingElement | null>,
  onDone: (done: ReconciliationDone) => void,
  opened: Reconciliation | null = null,
  checked = true,
) {
  const queryClient = useQueryClient();
  const acts = useActs();
  const isRetry = useRef(false);
  const [before, setBefore] = useState<Reconciliation | null>(null);
  const [overtaken, setOvertaken] = useState(false);
  const [done, setDone] = useState<Announced | null>(null);

  const [unanswered, setUnanswered] = useState<{
    asked: ReconciliationAsked;
    again: boolean;
  } | null>(null);

  const basis = overtaken ? shown : (opened ?? shown);

  const clear = () => {
    setBefore(null);
    setOvertaken(false);
    setUnanswered(null);
    setDone(null);
  };

  const change = useChange<ReconciliationAsked, null, Settled>(
    {
      send: async (given, commandId) => {
        const { asked, seen, unsure } = acts.firstOf(given, basis);
        const again = isRetry.current;
        isRetry.current = false;

        try {
          const answer = await changeReconciliation(asked, commandId);

          return { ...answer, wasUnsure: unsure };
        } catch (error) {
          if (isUnknownOutcome(error)) {
            setUnanswered({ asked: given, again });
          }

          if (!refusedForGood(error)) {
            throw error;
          }

          acts.attempts.forget(given);

          if (!isStale(error)) {
            throw error;
          }

          setBefore(seen);
          setOvertaken(true);

          if (unsure || given.kind === "link") {
            throw new RefusedWriteError(
              unsure ? overtakenSince(given.kind) : LINK_OVERTAKEN,
              error.status,
              error.payload,
            );
          }

          throw error;
        }
      },
      latest: () => null,
      fateOf: () => "unknown",
      titlesOf: ({ kind }) => CHANGE_TITLES[kind],
      overtaken: RECONCILIATION_CHANGED,
      repeatable: true,
    },
    null,
    heading,
    (settled) => {
      if (settled) {
        const now = revisionNow(queryClient, settled) ?? settled.revision;

        setDone({
          ...settled,
          movedOn: settled.wasUnsure && now > settled.revision,
        });
        onDone(settled);
      }
    },
    acts.attempts,
  );

  const waitsForTick =
    !checked && unanswered?.asked.body.expectedRevision === shown?.revision;

  const send = (asked: ReconciliationAsked) => {
    clear();
    change.sending.send(asked);
  };

  return {
    basis,
    overtaken,
    sending: { ...change.sending, send },
    reset: () => {
      clear();
      change.reset();
    },
    done: done ? <DoneAlert done={done} /> : null,
    problem: change.problem ? (
      <>
        {change.problem}
        {unanswered ? (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={waitsForTick}
            focusableWhenDisabled
            autoFocus={unanswered.again}
            onClick={() => {
              isRetry.current = true;
              send(unanswered.asked);
            }}
          >
            Try again
          </Button>
        ) : null}
        {before && shown ? <WhatChanged before={before} now={shown} /> : null}
      </>
    ) : null,
  };
}
