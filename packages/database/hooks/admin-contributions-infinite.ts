"use client";

import { useLiveQuery } from "@tanstack/react-db";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";
import * as React from "react";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { SHARED_CONTRIBUTION_PAYMENT_STATUSES } from "../types/contribution-shared";
import { runDetached } from "../detached";
import { readErrorBody } from "../http/parse-json-response";

import { readListFilter, readTextFilter } from "./column-filters";
import { useGridStaging } from "./use-grid-staging";

import type { Json } from "../types/supabase.generated";
import type { SharedContributionPaymentStatus } from "../types/contribution-shared";
import type { ColumnFiltersState, SortingState } from "@tanstack/react-table";

export const adminContributionStatusSchema = z.enum([
  ...SHARED_CONTRIBUTION_PAYMENT_STATUSES,
  "processing",
]);

export type ContributionGridStatus =
  | SharedContributionPaymentStatus
  | "processing";

export interface ContributionGridRow {
  id: string;
  donorId: string | null;
  donorName: string;
  donorEmail: string;
  donorAvatar: string | null;
  donorType: string | null;
  donorPhone: string | null;
  donorLocation: string | null;
  organizationName: string | null;
  amount: number;
  amountGross: number;
  amountNet: number | null;
  amountFee: number | null;
  amountTaxDeductible: number | null;
  currency: string;
  date: string;
  contributionDate: string;
  createdAt: string | null;
  updatedAt: string | null;
  settlementDate: string | null;
  depositDate: string | null;
  status: ContributionGridStatus;
  subStatus: string | null;
  type: "One-time" | "Recurring" | "Pledge" | "In-kind";
  paymentMethod:
    | "Credit Card"
    | "Bank Transfer"
    | "Check"
    | "Cash"
    | "PayPal"
    | "Other";
  source: "Online" | "Mobile" | "In-person" | "Mail" | "Phone" | "Import";
  fundId: string | null;
  fundCode: string | null;
  fundName: string;
  missionaryId: string | null;
  missionaryName: string | null;
  campaignId: string | null;
  receiptStatus: "sent" | "pending" | "failed" | "not_sent";
  receiptSent: boolean;
  receiptSentAt: string | null;
  annualStatementEligible: boolean;
  entryMethod: "api" | "manual" | "import";
  reconciliationStatus: "unreconciled" | "review" | "reconciled";
  transactionId: string | null;
  externalTransactionId: string | null;
  processorTransactionId: string | null;
  notes: string | null;
  notesPreview: string | null;
  isAnonymous: boolean;
}

interface AdminContributionsListResponse {
  rows: ContributionGridRow[];
  nextCursor: string | null;
  hasMore: boolean;
}

export const adminContributionRowSchema = z.object({
  id: z.string().min(1),
  donorId: z.string().nullable(),
  donorName: z.string(),
  donorEmail: z.string(),
  donorAvatar: z.string().nullable(),
  donorType: z.string().nullable(),
  donorPhone: z.string().nullable(),
  donorLocation: z.string().nullable(),
  organizationName: z.string().nullable(),
  amount: z.number(),
  amountGross: z.number(),
  amountNet: z.number().nullable(),
  amountFee: z.number().nullable(),
  amountTaxDeductible: z.number().nullable(),
  currency: z.string(),
  date: z.string(),
  contributionDate: z.string(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
  settlementDate: z.string().nullable(),
  depositDate: z.string().nullable(),
  status: adminContributionStatusSchema,
  subStatus: z.string().nullable(),
  type: z.enum(["One-time", "Recurring", "Pledge", "In-kind"]),
  paymentMethod: z.enum([
    "Credit Card",
    "Bank Transfer",
    "Check",
    "Cash",
    "PayPal",
    "Other",
  ]),
  source: z.enum(["Online", "Mobile", "In-person", "Mail", "Phone", "Import"]),
  fundId: z.string().nullable(),
  fundCode: z.string().nullable(),
  fundName: z.string(),
  missionaryId: z.string().nullable(),
  missionaryName: z.string().nullable(),
  campaignId: z.string().nullable(),
  receiptStatus: z.enum(["sent", "pending", "failed", "not_sent"]),
  receiptSent: z.boolean(),
  receiptSentAt: z.string().nullable(),
  annualStatementEligible: z.boolean(),
  entryMethod: z.enum(["api", "manual", "import"]),
  reconciliationStatus: z.enum(["unreconciled", "review", "reconciled"]),
  transactionId: z.string().nullable(),
  externalTransactionId: z.string().nullable(),
  processorTransactionId: z.string().nullable(),
  notes: z.string().nullable(),
  notesPreview: z.string().nullable(),
  isAnonymous: z.boolean(),
}) satisfies z.ZodType<ContributionGridRow>;

const adminContributionsListResponseSchema = z.object({
  rows: z.array(adminContributionRowSchema),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
}) satisfies z.ZodType<AdminContributionsListResponse>;

export function parseAdminContributionsListResponse(
  payload: Json,
): AdminContributionsListResponse {
  return adminContributionsListResponseSchema.parse(payload);
}

interface AdminContributionsSummary {
  totalReceived: number;
  successfulCount: number;
  pendingAmount: number;
  pendingCount: number;
  averageGift: number;
  recurringCount: number;
}

const adminContributionsSummarySchema = z.object({
  totalReceived: z.number(),
  successfulCount: z.number(),
  pendingAmount: z.number(),
  pendingCount: z.number(),
  averageGift: z.number(),
  recurringCount: z.number(),
}) satisfies z.ZodType<AdminContributionsSummary>;

const CONTRIBUTIONS_QUERY_KEY = ["admin", "contributions", "infinite"] as const;

const CONTRIBUTIONS_SUMMARY_QUERY_KEY = [
  "admin",
  "contributions",
  "summary",
] as const;

type ContributionLoadedRow = ContributionGridRow & { sortPosition: number };

function useDebouncedValue<T>(value: T, delayMs: number) {
  const [debouncedValue, setDebouncedValue] = React.useState(value);

  React.useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setDebouncedValue(value);
    }, delayMs);

    return () => window.clearTimeout(timeoutId);
  }, [delayMs, value]);

  return debouncedValue;
}

function mapSortField(sorting: SortingState) {
  const primary = sorting[0];

  if (!primary) {
    return { dir: "desc" as const, sort: "giftDate" };
  }

  switch (primary.id) {
    case "amountGross": {
      return { dir: primary.desc ? "desc" : "asc", sort: "amount" };
    }

    case "status": {
      return { dir: primary.desc ? "desc" : "asc", sort: "status" };
    }

    case "paymentMethod": {
      return { dir: primary.desc ? "desc" : "asc", sort: "paymentMethod" };
    }

    case "source": {
      return { dir: primary.desc ? "desc" : "asc", sort: "source" };
    }

    default: {
      return { dir: primary.desc ? "desc" : "asc", sort: "giftDate" };
    }
  }
}

function normalizeTypeFilterValue(value: string) {
  switch (value) {
    case "Recurring": {
      return "recurring";
    }

    case "Pledge": {
      return "pledge";
    }

    case "In-kind": {
      return "in_kind";
    }

    default: {
      return "one_time";
    }
  }
}

function normalizePaymentMethodValue(value: string) {
  switch (value) {
    case "Credit Card": {
      return "card";
    }

    case "Bank Transfer": {
      return "bank_transfer";
    }

    case "Check": {
      return "check";
    }

    case "Cash": {
      return "cash";
    }

    case "PayPal": {
      return "paypal";
    }

    default: {
      return "other";
    }
  }
}

function normalizeSourceValue(value: string) {
  switch (value) {
    case "Mobile": {
      return "mobile";
    }

    case "In-person": {
      return "in_person";
    }

    case "Mail": {
      return "mail";
    }

    case "Phone": {
      return "phone";
    }

    case "Import": {
      return "import";
    }

    default: {
      return "direct";
    }
  }
}

function buildContributionSearchParams({
  columnFilters,
  sorting,
  after,
}: {
  columnFilters: ColumnFiltersState;
  sorting: SortingState;
  after?: string | null;
}) {
  const searchParams = new URLSearchParams();
  const donorSearch = readTextFilter(columnFilters, "donorName")?.trim();
  const sort = mapSortField(sorting);

  searchParams.set("limit", "50");
  searchParams.set("sort", sort.sort);
  searchParams.set("dir", sort.dir);

  if (donorSearch !== undefined && donorSearch !== "") {
    searchParams.set("q", donorSearch);
  }

  for (const status of readListFilter(columnFilters, "status")) {
    searchParams.append("status", status);
  }

  for (const type of readListFilter(columnFilters, "type")) {
    searchParams.append("type", normalizeTypeFilterValue(type));
  }

  for (const paymentMethod of readListFilter(columnFilters, "paymentMethod")) {
    searchParams.append(
      "paymentMethod",
      normalizePaymentMethodValue(paymentMethod),
    );
  }

  for (const source of readListFilter(columnFilters, "source")) {
    searchParams.append("source", normalizeSourceValue(source));
  }

  if (after) {
    searchParams.set("after", after);
  }

  return searchParams;
}

async function fetchContributionPage({
  after,
  columnFilters,
  signal,
  sorting,
}: {
  after?: string | null;
  columnFilters: ColumnFiltersState;
  signal: AbortSignal;
  sorting: SortingState;
}) {
  const searchParams = buildContributionSearchParams({
    columnFilters,
    sorting,
    after,
  });

  const response = await ownApiFetch(
    `/api/admin/contributions?${searchParams}`,
    {
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
      },
      signal,
    },
  );

  if (!response.ok) {
    const { error } = await readErrorBody(response);

    throw new Error(
      error === undefined || error === ""
        ? `Failed to load contributions (${response.status})`
        : error,
    );
  }

  return adminContributionsListResponseSchema.parse(await response.json());
}

async function fetchContributionSummary() {
  const response = await ownApiFetch("/api/admin/contributions/summary", {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    const { error } = await readErrorBody(response);

    throw new Error(
      error === undefined || error === ""
        ? `Failed to load contributions summary (${response.status})`
        : error,
    );
  }

  return adminContributionsSummarySchema.parse(await response.json());
}

export function useAdminContributionsInfiniteGrid() {
  const queryClient = useQueryClient();

  const [sorting, setSorting] = React.useState<SortingState>([
    { id: "date", desc: true },
  ]);

  const [columnFilters, setColumnFilters] = React.useState<ColumnFiltersState>(
    [],
  );

  const debouncedFilters = useDebouncedValue(columnFilters, 250);

  const collectionFingerprint = React.useMemo(
    () => JSON.stringify({ filters: debouncedFilters, sorting }),
    [debouncedFilters, sorting],
  );

  // While useLiveQuery stays mounted, one Collection ID may name only one
  // Collection, so returning to an earlier fingerprint needs a fresh ID.
  const loadedCollection = useGridStaging<ContributionLoadedRow>(
    collectionFingerprint,
  );

  const loadedRowsQuery = useLiveQuery((q) =>
    q
      .from({ row: loadedCollection })
      .select(({ row }) => row)
      .orderBy(({ row }) => row.sortPosition, "asc"),
  );

  const infiniteQuery = useInfiniteQuery({
    queryKey: [
      ...CONTRIBUTIONS_QUERY_KEY,
      { filters: debouncedFilters, sorting },
    ],
    initialPageParam: null,
    queryFn: ({
      pageParam,
      signal,
    }: QueryFunctionContext<QueryKey, string | null>) =>
      fetchContributionPage({
        after: pageParam,
        columnFilters: debouncedFilters,
        signal,
        sorting,
      }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 30_000,
    gcTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: (failureCount, error) =>
      !(error instanceof z.ZodError) && failureCount < 3,
    placeholderData: (previousData) => previousData,
    maxPages: 8,
  });

  const summaryQuery = useQuery({
    queryKey: [...CONTRIBUTIONS_SUMMARY_QUERY_KEY],
    queryFn: fetchContributionSummary,
    staleTime: 60_000,
    gcTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  const flattenedRows = React.useMemo(() => {
    let offset = 0;

    return (infiniteQuery.data?.pages ?? []).flatMap((page) => {
      const mappedRows = page.rows.map((row, index) => ({
        ...row,
        sortPosition: offset + index,
      }));

      offset += page.rows.length;

      return mappedRows;
    });
  }, [infiniteQuery.data?.pages]);

  React.useEffect(() => {
    // Reconcile against the Collection itself, not a rendered snapshot, so a
    // replayed effect (StrictMode, remount over cached pages) stays harmless.
    const nextIds = new Set(flattenedRows.map((row) => row.id));

    const removedIds = [...loadedCollection.keys()].filter(
      (id) => !nextIds.has(id),
    );

    if (removedIds.length > 0) {
      loadedCollection.delete(removedIds);
    }

    for (const nextRow of flattenedRows) {
      if (!loadedCollection.has(nextRow.id)) {
        loadedCollection.insert(nextRow);
        continue;
      }

      loadedCollection.update(nextRow.id, (draft) => {
        Object.assign(draft, nextRow);
      });
    }
  }, [flattenedRows, loadedCollection]);

  const rows = React.useMemo(
    () =>
      (loadedRowsQuery.data ?? []).map(
        ({ sortPosition: _sortPosition, ...row }) => row,
      ),
    [loadedRowsQuery.data],
  );

  const { refetch: refetchRows } = infiniteQuery;
  const { refetch: refetchSummary } = summaryQuery;

  const refresh = React.useCallback(async () => {
    await Promise.all([refetchRows(), refetchSummary()]);
  }, [refetchRows, refetchSummary]);

  return {
    columnFilters,
    hasMore: infiniteQuery.hasNextPage ?? false,
    isError: infiniteQuery.isError,
    isFetchingMore: infiniteQuery.isFetchingNextPage,
    isLoading: infiniteQuery.isPending && rows.length === 0,
    loadMore: () => {
      if (infiniteQuery.hasNextPage && !infiniteQuery.isFetchingNextPage) {
        runDetached(infiniteQuery.fetchNextPage());
      }
    },
    onFiltersChange: setColumnFilters,
    onRefresh: refresh,
    onSortingChange: setSorting,
    rows,
    sorting,
    summary: summaryQuery.data,
    summaryError:
      summaryQuery.error instanceof Error ? summaryQuery.error : null,
    tableError:
      infiniteQuery.error instanceof Error ? infiniteQuery.error : null,
    queryClient,
  };
}
