"use client";

import { supportReportsAnswer } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import { useReportScope } from "./use-report-scope";
import { useSupportBusinessHours } from "./use-support-inbox-settings";
import { supportApiGet, supportApiQueryDefaults } from "../lib/api-client";
import type { SupportReadOutcome } from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";
import { buildReportSeries } from "../lib/report-aggregations";

import type { SupportReportRequest, SupportReportSeries } from "../types";

interface UseSupportReportsReturn {
  data: SupportReportSeries;
  isLoading: boolean;
  isReady: boolean;
  isError: boolean;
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
    ...supportApiQueryDefaults,
  });

  const businessHours = useSupportBusinessHours();

  const data = React.useMemo<SupportReportSeries>(() => {
    const defaultBiz =
      (businessHours.data ?? []).find((row) => row.isDefault) ??
      (businessHours.data ?? [])[0] ??
      null;

    return buildReportSeries(request, {
      conversations: query.data?.conversations ?? [],
      messages: query.data?.messages ?? [],
      labels: labels.data ?? [],
      businessHours: defaultBiz,
      now: options.now,
    });
  }, [
    businessHours.data,
    labels.data,
    options.now,
    query.data?.conversations,
    query.data?.messages,
    request,
  ]);

  const dependencies =
    source && source !== labels
      ? [labels, businessHours, source]
      : [labels, businessHours];

  const isLoading =
    query.isLoading ||
    !selected ||
    dependencies.some((dependency) => dependency.isLoading);

  const isReady =
    query.isSuccess &&
    selected &&
    dependencies.every((dependency) => dependency.isReady);

  const isError =
    query.isError ||
    unavailable ||
    dependencies.some((dependency) => dependency.isError);

  const refetch = async () =>
    await Promise.all([
      ...(query.isError ? [query.refetch()] : []),
      ...dependencies.flatMap((dependency) =>
        dependency.isError || (unavailable && dependency === source)
          ? [dependency.refetch()]
          : [],
      ),
    ]);

  return { data, isLoading, isReady, isError, refetch };
}
