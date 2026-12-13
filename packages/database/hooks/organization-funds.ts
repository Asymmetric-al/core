"use client";

import { useQuery } from "@tanstack/react-query";

import { ownApiFetch } from "@asym/database/own-api";

import type { CrmReportPeriod } from "./admin-crm-report";
import type {
  OrganizationFundGiftsResponse,
  OrganizationFundsSummaryResponse,
} from "@asym/database/types";

const SUMMARY_QUERY_KEY = ["admin", "organization-funds", "summary"] as const;
const GIFTS_QUERY_KEY = ["admin", "organization-funds", "gifts"] as const;

class OrganizationFundsRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "OrganizationFundsRequestError";
    this.status = status;
  }
}

async function readFailure(response: Response, fallback: string) {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;

  return new OrganizationFundsRequestError(
    payload?.error ?? `${fallback} (${response.status})`,
    response.status,
  );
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
    throw await readFailure(response, "Failed to load organization funds");
  }

  return (await response.json()) as OrganizationFundsSummaryResponse;
}

export interface OrganizationFundGiftsSelection {
  fundId: string | null;
}

async function fetchGifts(
  fundId: string | null,
  signal: AbortSignal,
): Promise<OrganizationFundGiftsResponse> {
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
    throw await readFailure(response, "Failed to load the fund's gifts");
  }

  return (await response.json()) as OrganizationFundGiftsResponse;
}

function retryServerFailures(failureCount: number, error: unknown) {
  if (error instanceof OrganizationFundsRequestError && error.status < 500) {
    return false;
  }

  return failureCount < 3;
}

export function useOrganizationFundGifts(
  selection: OrganizationFundGiftsSelection | null,
) {
  const enabled = selection !== null;
  const fundId = selection?.fundId ?? null;

  const query = useQuery({
    queryKey: [...GIFTS_QUERY_KEY, fundId ?? "all"],
    queryFn: ({ signal }) => fetchGifts(fundId, signal),
    enabled,
    gcTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: retryServerFailures,
    staleTime: 30_000,
  });

  const error = enabled && query.error instanceof Error ? query.error : null;

  return {
    error,
    errorStatus:
      error instanceof OrganizationFundsRequestError ? error.status : null,
    gifts: enabled ? (query.data ?? null) : null,
    isError: enabled && query.isError,
    isLoading: enabled && query.isPending && query.fetchStatus !== "idle",
    onRefresh: query.refetch,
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
    enabled: options.enabled ?? true,
    gcTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  });

  return {
    error: query.error instanceof Error ? query.error : null,
    isError: query.isError,
    isLoading: query.isPending && query.fetchStatus !== "idle",
    onRefresh: query.refetch,
    summary: query.data ?? null,
  };
}
