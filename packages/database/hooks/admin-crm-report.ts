"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { runDetached } from "../detached";
import { readErrorText } from "../http/parse-json-response";
import { readLoadFailure, useListLoadOptions } from "../load-failure";
import { jsonObjectSchema } from "../types/json";

import type {
  AdminCrmReportResponse,
  CrmReportFundKind,
  CrmReportSlice,
} from "@asym/database/types";

const reportAmountSchema = z.looseObject({
  currency: z.string().nullable(),
  amountCents: z.number(),
});

const reportSchema = z.looseObject({
  slice: z.enum(["funds", "missionaries", "donors"]),
  filters: z.looseObject({
    dateFrom: z.string().nullable(),
    dateTo: z.string().nullable(),
    search: z.string().nullable(),
    fundKind: z.literal("organization").nullish(),
  }),
  rows: z.array(
    z.looseObject({
      id: z.string(),
      label: z.string(),
      amountCents: z.number().nullable(),
      amounts: z
        .array(
          reportAmountSchema.extend({
            giftCount: z.number(),
            donorCount: z.number(),
            lastGiftAt: z.string().nullable(),
          }),
        )
        .optional(),
      giftCount: z.number(),
      donorCount: z.number(),
      lastGiftAt: z.string().nullable(),
      status: z.string().nullable(),
      metadata: jsonObjectSchema,
    }),
  ),
  rowsTruncated: z.boolean().optional(),
  completeness: z.looseObject({
    complete: z.boolean(),
    withinLimit: z.boolean().optional(),
    includedGiftCount: z.number(),
    donationLimit: z.number().nullable(),
  }),
  totals: z.looseObject({
    amountCents: z.number().nullable(),
    amounts: z.array(reportAmountSchema).optional(),
    giftCount: z.number(),
    donorCount: z.number(),
    rowCount: z.number(),
    currency: z.string().nullish(),
    currencies: z.array(z.string()).optional(),
    hasMixedCurrencies: z.boolean().optional(),
    hasUnknownCurrency: z.boolean().optional(),
  }),
  audit: z.looseObject({
    exportRequired: z.literal(true),
    loggedEvents: z.tuple([
      z.literal("actor"),
      z.literal("tenant"),
      z.literal("filters"),
      z.literal("rowCount"),
      z.literal("timestamp"),
    ]),
  }),
}) satisfies z.ZodType<AdminCrmReportResponse>;

const reportReadSchema = reportSchema.partial({
  audit: true,
  completeness: true,
  totals: true,
});

const CRM_REPORT_QUERY_KEY = ["admin", "crm", "report"] as const;

/** The giving groupings the Reports page offers. */
export type CrmReportGroup = Extract<
  CrmReportSlice,
  "funds" | "missionaries" | "donors"
>;

export type CrmReportPeriodKey = "all" | "year" | "12m" | "90d" | "30d";

/** API date bounds; null is open-ended (all time when both are null). */
export interface CrmReportPeriod {
  dateFrom: string | null;
  dateTo: string | null;
}

export type CrmReportSelection = CrmReportPeriod & {
  fundKind?: CrmReportFundKind | null;
};

const ALL_TIME: CrmReportPeriod = { dateFrom: null, dateTo: null };

/**
 * A period as API bounds: it starts at local midnight, so "Last 30 days"
 * means today and the 29 days before it, and the end stays open.
 */
function localCalendarDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${date.getFullYear()}-${month}-${day}`;
}

export function crmReportPeriodRange(
  key: CrmReportPeriodKey,
  now: Date = new Date(),
): CrmReportPeriod {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();

  const from = {
    all: null,
    year: new Date(year, 0, 1),
    "12m": new Date(year - 1, month, day),
    "90d": new Date(year, month, day - 89),
    "30d": new Date(year, month, day - 29),
  }[key];

  // A calendar date: the server compares it with each gift's own date.
  return { dateFrom: from ? localCalendarDate(from) : null, dateTo: null };
}

/**
 * The audited CSV export of a loaded report. Built from the slice and
 * filters the server echoed back, so the file matches the figures on screen
 * even while a newer selection is still loading.
 */
export function crmReportExportHref(
  report: Pick<AdminCrmReportResponse, "slice" | "filters">,
): string {
  const params = new URLSearchParams({ slice: report.slice });
  const { dateFrom, dateTo, search, fundKind } = report.filters;

  if (dateFrom) {
    params.set("dateFrom", dateFrom);
  }

  if (dateTo) {
    params.set("dateTo", dateTo);
  }

  if (search) {
    params.set("q", search);
  }

  if (fundKind) {
    params.set("fundKind", fundKind);
  }

  return `/api/admin/crm/reports/export?${params}`;
}

class ReportReadError extends Error {
  readonly status: number;
  readonly detail: Promise<string>;

  constructor(response: Response) {
    super(`Failed to load CRM report (${response.status})`);
    this.name = "ReportReadError";
    this.status = response.status;
    this.detail = readErrorText(response, this.message);
  }
}

function useReportError(error: Error | null) {
  const [detail, setDetail] = useState<{ source: Error; error: Error }>();

  useEffect(() => {
    let current = true;

    const readDetail = async (source: ReportReadError) => {
      const message = await source.detail;

      if (current) {
        setDetail({
          source,
          error: Object.assign(new Error(message), { status: source.status }),
        });
      }
    };

    if (error instanceof ReportReadError) {
      runDetached(readDetail(error));
    }

    return () => {
      current = false;
    };
  }, [error]);

  return detail?.source === error ? detail.error : error;
}

async function fetchCrmReport({
  signal,
  slice,
  period,
}: {
  signal: AbortSignal;
  slice: CrmReportSlice;
  period: CrmReportSelection;
}) {
  const searchParams = new URLSearchParams({ slice });

  if (period.dateFrom) {
    searchParams.set("dateFrom", period.dateFrom);
  }

  if (period.dateTo) {
    searchParams.set("dateTo", period.dateTo);
  }

  if (period.fundKind) {
    searchParams.set("fundKind", period.fundKind);
  }

  const response = await ownApiFetch(`/api/admin/crm/reports?${searchParams}`, {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
    },
    signal,
  });

  if (!response.ok) {
    throw new ReportReadError(response);
  }

  return reportReadSchema.parse(await response.json().catch(() => null));
}

export function useAdminCrmReport(
  slice: CrmReportSlice = "funds",
  period: CrmReportSelection = ALL_TIME,
) {
  const queryClient = useQueryClient();
  const { dateFrom, dateTo } = period;
  const fundKind = period.fundKind ?? null;

  const reportQuery = useQuery({
    queryKey: [...CRM_REPORT_QUERY_KEY, { slice, dateFrom, dateTo, fundKind }],
    queryFn: ({ signal }) =>
      fetchCrmReport({ signal, slice, period: { dateFrom, dateTo, fundKind } }),
    gcTime: 5 * 60 * 1000,
    placeholderData: (previousData, previousQuery) =>
      previousData !== undefined &&
      previousQuery !== undefined &&
      Object.is(
        queryClient.getQueryCache().get(previousQuery.queryHash),
        previousQuery,
      ) &&
      previousQuery.state.data === previousData
        ? previousData
        : undefined,
    refetchOnWindowFocus: false,
    ...useListLoadOptions(CRM_REPORT_QUERY_KEY),
    staleTime: 30_000,
  });

  const { blocking, retained } = readLoadFailure(reportQuery.error, {
    hasRows:
      !reportQuery.isPlaceholderData && reportQuery.data?.totals !== undefined,
  });

  return {
    error: useReportError(blocking),
    refreshError: retained,
    isError: blocking !== null,
    isLoading: reportQuery.isPending,
    /**
     * The report shown is the previous grouping or period while the new one
     * loads: label it from `report.slice`/`report.filters`, not the controls.
     */
    isUpdating: reportQuery.isPlaceholderData,
    isRefreshing:
      reportQuery.data !== undefined &&
      !reportQuery.isPlaceholderData &&
      reportQuery.fetchStatus !== "idle",
    onRefresh: () => reportQuery.refetch({ cancelRefetch: false }),
    report: blocking ? null : (reportQuery.data ?? null),
  };
}
