"use client";

import { useQuery } from "@tanstack/react-query";

import { ownApiFetch } from "@asym/database/own-api";

import type { CrmReportPeriod } from "./admin-crm-report";
import type { OrganizationFundsSummaryResponse } from "@asym/database/types";

const SUMMARY_QUERY_KEY = ["admin", "organization-funds", "summary"] as const;

class OrganizationFundsSummaryError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "OrganizationFundsSummaryError";
    this.status = status;
  }
}

async function fetchSummary(
  period: CrmReportPeriod,
  signal: AbortSignal,
): Promise<OrganizationFundsSummaryResponse> {
  const searchParams = new URLSearchParams();
  if (period.dateFrom) searchParams.set("dateFrom", period.dateFrom);
  if (period.dateTo) searchParams.set("dateTo", period.dateTo);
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
    const payload = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new OrganizationFundsSummaryError(
      payload?.error ??
        `Failed to load organization funds (${response.status})`,
      response.status,
    );
  }
  return (await response.json()) as OrganizationFundsSummaryResponse;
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
