"use client";

import { supportReportsAnswer } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import { useReportScope } from "./use-report-scope";
import { useSupportBusinessHours } from "./use-support-inbox-settings";
import {
  readSupportLoad,
  readTruncatedAt,
  useSupportReadOptions,
} from "./use-support-read";
import { supportApiGet } from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";
import { buildReportSeries } from "../lib/report-aggregations";

import type { SupportReportRequest, SupportReportSeries } from "../types";

interface UseSupportReportsReturn {
  data: SupportReportSeries;
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
  isStale: boolean;
  truncatedAt: number | null;
  refetch: () => Promise<SupportReadOutcome[]>;
}

interface UseSupportReportOptions {
  now?: Date | string;
  lockScopeKind?: "inbox";
}

export function useSupportReport(
  request: SupportReportRequest,
  options: UseSupportReportOptions = {},
): UseSupportReportsReturn {
  const kind = options.lockScopeKind ?? request.scope.kind;
  const { labels, source } = useReportScope(kind);

  const selected =
    !source ||
    (request.scope.kind === kind &&
      source.data.some((row) => row.id === request.scope.id)) ||
    (options.lockScopeKind === "inbox" &&
      request.scope.kind === "all" &&
      source.isReady &&
      source.data.length === 0);

  const unavailable =
    source?.isReady &&
    request.scope.kind === kind &&
    !selected &&
    (Boolean(request.scope.id) || source.data.length === 0);

  const query = useQuery({
    enabled: selected,
    queryKey: supportHubQueryKeys.reports(
      request.slice,
      request.scope.kind === "inbox" ? (request.scope.id ?? null) : null,
    ),
    queryFn: async () =>
      await supportApiGet("/api/admin/support/reports", supportReportsAnswer),
    ...useSupportReadOptions(supportHubQueryKeys.reportsAll),
  });

  const report = readSupportLoad(query);

  const businessHours = useSupportBusinessHours();

  const data = React.useMemo<SupportReportSeries>(() => {
    const defaultBiz =
      (businessHours.data ?? []).find((row) => row.isDefault) ??
      (businessHours.data ?? [])[0] ??
      null;

    return buildReportSeries(request, {
      conversations: report.data?.conversations ?? [],
      messages: report.data?.messages ?? [],
      labels: labels.data ?? [],
      businessHours: defaultBiz,
      now: options.now,
    });
  }, [
    businessHours.data,
    labels.data,
    options.now,
    report.data?.conversations,
    report.data?.messages,
    request,
  ]);

  const dependencies =
    source && source !== labels
      ? [labels, businessHours, source]
      : [labels, businessHours];

  const reads = [report, ...dependencies];

  const isLoading = !selected || reads.some((read) => read.isLoading);
  const isReady = selected && reads.every((read) => read.isReady);
  const isError = unavailable || reads.some((read) => read.isError);

  const isStale =
    isError &&
    !unavailable &&
    reads.every((read) => !read.isError || read.isStale);

  const refetch = async () =>
    await Promise.all([
      ...(report.isError ? [report.refetch()] : []),
      ...dependencies.flatMap((dependency) =>
        dependency.isError || (unavailable && dependency === source)
          ? [dependency.refetch()]
          : [],
      ),
    ]);

  return {
    data,
    isLoading,
    isReady,
    isError,
    isStale,
    truncatedAt: readTruncatedAt(report.data),
    refetch,
  };
}
