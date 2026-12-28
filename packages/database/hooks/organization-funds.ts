"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { runDetached } from "../detached";
import { readErrorText } from "../http/parse-json-response";
import {
  readKeptLoad,
  readRefusalKind,
  useListLoadOptions,
} from "../load-failure";

import type { CrmReportPeriod } from "./admin-crm-report";
import type {
  OrganizationFundGiftsResponse,
  OrganizationFundsSummaryResponse,
} from "@asym/database/types";
import type { QueryFunctionContext } from "@tanstack/react-query";

const SUMMARY_QUERY_KEY = ["admin", "organization-funds", "summary"] as const;
const GIFTS_QUERY_KEY = ["admin", "organization-funds", "gifts"] as const;

const completenessSchema = z.looseObject({
  complete: z.boolean(),
  withinLimit: z.boolean().optional(),
  includedGiftCount: z.number(),
  donationLimit: z.number().nullable(),
});

const restrictionClassSchema = z.enum(["unrestricted", "purpose_restricted"]);

const fundIdentity = {
  id: z.string(),
  name: z.string(),
  restrictionClass: restrictionClassSchema,
};

const givingTotals = {
  netGivingCents: z.number().nullable(),
  currencies: z.array(z.string()),
  giftCount: z.number(),
};

const summarySchema = z.looseObject({
  filters: z.looseObject({
    dateFrom: z.string().nullable(),
    dateTo: z.string().nullable(),
  }),
  completeness: completenessSchema,
  funds: z.array(
    z.looseObject({
      ...fundIdentity,
      ...givingTotals,
      publicVisibility: z.enum(["listed", "direct_link_only", "hidden"]),
      shortcutRank: z.number().nullable(),
      donorCount: z.number(),
      awaitingReview: z
        .looseObject({
          giftCount: z.number(),
          amountCents: z.number().nullable(),
          currencies: z.array(z.string()),
        })
        .nullable(),
    }),
  ),
  requestId: z.string().optional(),
});

const giftsSchema = z.looseObject({
  fund: z.looseObject({ ...fundIdentity, isActive: z.boolean() }).nullable(),
  donationIds: z.array(z.string()),
  ...givingTotals,
  completeness: completenessSchema,
  requestId: z.string().optional(),
});

class OrganizationFundsRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "OrganizationFundsRequestError";
    this.status = status;
  }
}

async function fetchSummary(
  period: CrmReportPeriod,
  signal: AbortSignal,
): Promise<OrganizationFundsSummaryResponse> {
  const searchParams = new URLSearchParams();

  if (period.dateFrom) {
    searchParams.set("dateFrom", period.dateFrom);
  }

  if (period.dateTo) {
    searchParams.set("dateTo", period.dateTo);
  }

  const query = searchParams.toString();

  const response = await ownApiFetch(
    `/api/admin/organization-funds/summary${query ? `?${query}` : ""}`,
    {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      signal,
    },
  );

  if (!response.ok) {
    const failure = new OrganizationFundsRequestError(
      `Failed to load organization funds (${response.status})`,
      response.status,
    );

    if (readRefusalKind(failure) === null) {
      failure.message = await readErrorText(response, failure.message);
    }

    throw failure;
  }

  return summarySchema.parse(await response.json().catch(() => null));
}

export interface OrganizationFundGiftsSelection {
  fundId: string | null;
}

function withdrawOtherGiftSelections(
  { client, queryKey }: QueryFunctionContext,
  error: OrganizationFundsRequestError,
) {
  const cache = client.getQueryCache();
  const failed = cache.find({ queryKey });

  for (const entry of cache.findAll({ queryKey: GIFTS_QUERY_KEY })) {
    const currentScope = client.defaultQueryOptions({
      queryKey: entry.queryKey,
    });

    if (entry === failed || entry.queryHash !== currentScope.queryHash) {
      continue;
    }

    runDetached(entry.cancel({ silent: true }));
    entry.setState({
      data: undefined,
      dataUpdatedAt: 0,
      error,
      errorUpdatedAt: Date.now(),
      status: "error",
      fetchStatus: "idle",
    });
  }
}

async function fetchGifts(
  fundId: string | null,
  context: QueryFunctionContext,
): Promise<OrganizationFundGiftsResponse> {
  const { signal } = context;
  const query = fundId ? `?${new URLSearchParams({ fundId })}` : "";

  const response = await ownApiFetch(
    `/api/admin/organization-funds/gifts${query}`,
    {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      signal,
    },
  );

  if (!response.ok) {
    const error = new OrganizationFundsRequestError(
      `Failed to load the fund's gifts (${response.status})`,
      response.status,
    );

    if (!signal.aborted && readRefusalKind(error) === "forbidden") {
      withdrawOtherGiftSelections(context, error);
    }

    throw error;
  }

  return giftsSchema.parse(await response.json().catch(() => null));
}

function retryServerFailures(failureCount: number, error: Error) {
  if (error instanceof OrganizationFundsRequestError && error.status < 500) {
    return false;
  }

  return failureCount < 3;
}

export function useOrganizationFundGifts(
  selection: OrganizationFundGiftsSelection | null,
) {
  const enabled = selection !== null;
  const fundId = selection?.fundId?.toLowerCase() ?? null;

  const queryKey =
    fundId === null
      ? [...GIFTS_QUERY_KEY, "all"]
      : [...GIFTS_QUERY_KEY, "fund", fundId];

  const { meta } = useListLoadOptions(queryKey);

  const query = useQuery({
    queryKey,
    meta,
    queryFn: (context) => fetchGifts(fundId, context),
    enabled,
    gcTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: retryServerFailures,
    staleTime: 30_000,
  });

  const { data, loadError, refreshError } = readKeptLoad(query);
  const error = enabled ? loadError : null;

  return {
    error,
    errorStatus:
      error instanceof OrganizationFundsRequestError ? error.status : null,
    gifts: enabled ? (data ?? null) : null,
    refreshError: enabled ? refreshError : null,
    isError: error !== null,
    isLoading: enabled && query.isPending && query.fetchStatus !== "idle",
    onRefresh: () => query.refetch({ cancelRefetch: false }),
  };
}

export function useOrganizationFundsSummary(
  period: CrmReportPeriod,
  options: { enabled?: boolean } = {},
) {
  const { dateFrom, dateTo } = period;

  const query = useQuery({
    queryKey: [...SUMMARY_QUERY_KEY, { dateFrom, dateTo }],
    queryFn: ({ signal }) => fetchSummary({ dateFrom, dateTo }, signal),
    ...useListLoadOptions(SUMMARY_QUERY_KEY),
    enabled: options.enabled ?? true,
    gcTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  });

  const { data } = readKeptLoad(query);

  return {
    error: query.error instanceof Error ? query.error : null,
    isError: query.isError,
    isLoading: query.isPending && query.fetchStatus !== "idle",
    onRefresh: query.refetch,
    summary: data ?? null,
  };
}
