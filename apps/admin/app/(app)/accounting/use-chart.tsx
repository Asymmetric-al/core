"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";

import { runDetached } from "../_lib/route-guards";
import { CHART_QUERY_KEY, loadChart } from "./accounting-api";

export function useChart() {
  const { data, isError, refetch } = useQuery({
    queryKey: CHART_QUERY_KEY,
    queryFn: ({ signal }) => loadChart(signal),
    retry: false,
  });

  return {
    chart: data?.state === "found" ? data.chart : null,
    failed: isError || data?.state === "blocked",
    retry: () => runDetached(refetch()),
  };
}

export function ChartStatus({
  chart,
  failed,
  retry,
}: ReturnType<typeof useChart>) {
  if (failed) {
    return (
      <Alert variant={chart ? "warning" : "destructive"}>
        <AlertCircle aria-hidden="true" />
        <AlertTitle className="line-clamp-none">
          {chart
            ? "These accounts may be out of date"
            : "Your chart of accounts couldn’t load"}
        </AlertTitle>
        <AlertDescription>
          <Button type="button" variant="outline" size="sm" onClick={retry}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return chart ? null : (
    <div role="status" aria-label="Loading your chart of accounts">
      <Skeleton className="h-40 rounded-lg" />
    </div>
  );
}
