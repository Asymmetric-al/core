import {
  fieldRecordListSchema,
  fieldRecordsSchema,
  holdPlacedSchema,
  holdReleasedSchema,
  periodSavedSchema,
  resultsRecordedSchema,
} from "@asym/api/field-accounts/records/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

import { FIELD_ACCOUNTS_QUERY_KEY } from "../../field-accounts/field-accounts-api";
import { useSavingOnce } from "../../field-accounts/saving";

import type { Command } from "../../field-accounts/saving";
import type { ListedCause } from "./records-words";
import type {
  HeldFamily,
  HoldBasis,
  HoldReleaseReason,
} from "@asym/api/field-accounts/records/answer";
import type { z } from "zod";

const ROUTE = "/api/admin/field-accounts/records";

const PAGE = 50;

const ASSIGNMENT_PAGES = 20;

export const HOLD_LIST_LIMIT = PAGE * ASSIGNMENT_PAGES;

export const RECORDS_QUERY_KEY = [
  ...FIELD_ACCOUNTS_QUERY_KEY,
  "records",
] as const;

const FRESH = { gcTime: 0, retry: false, staleTime: 0 } as const;

const UNREAD = {
  refused: "The records couldn’t be read.",
  unread: "The records couldn’t be read.",
};

export function useRecords() {
  return useQuery({
    queryKey: [...RECORDS_QUERY_KEY, "overview"],
    queryFn: ({ signal }) =>
      readRoute(
        () => ownApiFetch(ROUTE, { signal }),
        fieldRecordsSchema,
        UNREAD,
      ),
    ...FRESH,
  });
}

export type RecordScope = {
  legalEntityId: string;
  purpose: string;
  cause: ListedCause | null;
};

const readList = async (
  { legalEntityId, purpose, cause }: RecordScope,
  before: string | null,
  signal: AbortSignal,
) => {
  const query = new URLSearchParams({ legalEntityId, purpose });

  if (cause) {
    query.set("cause", cause);
  }

  if (before) {
    query.set("before", before);
  }

  return await readRoute(
    () => ownApiFetch(`${ROUTE}/list?${query}`, { signal }),
    fieldRecordListSchema,
    UNREAD,
  );
};

const FIRST_PAGE: string | null = null;

type PageContext = QueryFunctionContext<QueryKey, string | null>;

export function useRecordList(scope: RecordScope) {
  return useInfiniteQuery({
    queryKey: [...RECORDS_QUERY_KEY, "list", scope],
    initialPageParam: FIRST_PAGE,
    queryFn: ({ pageParam, signal }: PageContext) =>
      readList(scope, pageParam, signal),
    getNextPageParam: (page) =>
      page.hasMore ? page.records.at(-1)?.key : undefined,
    ...FRESH,
  });
}

async function readAssignments(legalEntityId: string, signal: AbortSignal) {
  const scope = { legalEntityId, purpose: "support_assignment", cause: null };
  const names: { id: string; name: string }[] = [];
  let before: string | null = null;
  let withheld = false;

  for (let page = 0; page < ASSIGNMENT_PAGES; page += 1) {
    const { records, hasMore } = await readList(scope, before, signal);

    for (const { key, labels } of records) {
      if (labels[0] === undefined) {
        withheld = true;
      } else {
        names.push({ id: key, name: labels[0] });
      }
    }

    before = hasMore ? (records.at(-1)?.key ?? null) : null;

    if (before === null) {
      break;
    }
  }

  return {
    assignments: names.sort((one, other) =>
      one.name.localeCompare(other.name, "en-US"),
    ),
    withheld,
    cut: before !== null,
  };
}

export function useAssignmentsToHold(legalEntityId: string) {
  return useQuery({
    queryKey: [
      ...FIELD_ACCOUNTS_QUERY_KEY,
      "assignments-to-hold",
      legalEntityId,
    ],
    queryFn: ({ signal }) => readAssignments(legalEntityId, signal),
    ...FRESH,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
}

export type PeriodChange = {
  legalEntityId: string;
  schedule: string;
  scheduleVersion: number;
  expectedVersion: number;
  length: number;
  reason: string;
};

export type HoldChange = {
  legalEntityId: string;
  supportAssignmentId: string | null;
  family: HeldFamily | null;
  basis: HoldBasis;
  reference: string;
  reviewOn: string;
};

export type ReleaseChange = {
  legalEntityId: string;
  holdId: string;
  reason: HoldReleaseReason;
};

export type ResultsChange = {
  legalEntityId: string;
  purpose: string;
  reviewedSha256: string;
};

const WORDS = {
  refused: "Nothing was saved.",
  unknown: "You can try again: it won’t be saved twice.",
};

type Changes = {
  period: PeriodChange;
  results: ResultsChange;
  holds: HoldChange;
  "holds/release": ReleaseChange;
};

const useSavingRecords = <Path extends keyof Changes, Saved extends z.ZodType>(
  path: Path,
  saved: Saved,
) =>
  useSavingOnce<Changes[Path], z.infer<Saved>>(
    (command: Changes[Path] & Command) =>
      writeRoute(
        () =>
          ownApiFetch(`${ROUTE}/${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(command),
          }),
        saved,
        WORDS,
      ),
    RECORDS_QUERY_KEY,
  );

export const useSavingPeriod = () =>
  useSavingRecords("period", periodSavedSchema);

export const useSavingResults = () =>
  useSavingRecords("results", resultsRecordedSchema);

export const usePlacingHold = () => useSavingRecords("holds", holdPlacedSchema);

export const useReleasingHold = () =>
  useSavingRecords("holds/release", holdReleasedSchema);
