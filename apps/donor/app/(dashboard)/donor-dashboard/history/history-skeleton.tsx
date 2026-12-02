import { PageHeader } from "@asym/ui/components/page-header";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import type { ReactNode } from "react";

export const historyLayoutClassName =
  "mx-auto flex w-full max-w-6xl flex-col gap-4 pb-20 sm:gap-6";

export function HistoryHeader({
  children,
  description = "Your gifts, receipts and yearly activity downloads.",
}: {
  children: ReactNode;
  description?: string;
}) {
  return (
    <PageHeader title="Giving history" description={description}>
      <div className="w-20">{children}</div>
    </PageHeader>
  );
}

export function HistoryFilterBar({
  search,
  type,
  status,
  clear,
}: {
  search: ReactNode;
  type: ReactNode;
  status: ReactNode;
  clear?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row">
      <div className="min-w-0 flex-1">{search}</div>
      <div className="flex gap-2">
        <div className="w-28 shrink-0">{type}</div>
        <div className="w-54 min-w-0">{status}</div>
      </div>
      <div className="flex min-h-9 items-center sm:w-28 sm:shrink-0 pointer-coarse:min-h-11">
        {clear}
      </div>
    </div>
  );
}

export function HistorySummaryFrame({
  year,
  label,
  amount,
  details,
  action,
  chartHeader,
  chart,
  chartFooter,
}: {
  year?: string;
  label?: string;
  amount?: ReactNode;
  details?: ReactNode;
  action?: ReactNode;
  chartHeader?: ReactNode;
  chart?: ReactNode;
  chartFooter?: ReactNode;
}) {
  const loading = amount === undefined;
  const heading = label ?? (year ? `Paid in ${year}` : undefined);

  return (
    <Card aria-busy={loading}>
      <CardContent className="grid gap-4 sm:gap-6 lg:grid-cols-5 lg:items-center">
        <div className="flex flex-col gap-2 wrap-anywhere sm:gap-3 lg:col-span-2">
          <div className="text-sm text-muted-foreground">
            {heading ?? <Skeleton className="h-lh w-24" />}
          </div>
          <div className="text-3xl font-semibold tracking-tight tabular-nums text-foreground sm:text-4xl">
            {amount ?? <Skeleton className="h-lh w-28" />}
          </div>
          <div className="min-h-20 text-sm">
            {loading ? <Skeleton className="h-lh w-4/5" /> : details}
          </div>
          <div className="flex min-h-9 items-start pointer-coarse:min-h-11">
            {loading ? (
              <Skeleton className="h-9 w-52 max-w-full pointer-coarse:h-11" />
            ) : (
              action
            )}
          </div>
        </div>
        <div className="min-w-0 space-y-2 lg:col-span-3">
          {chartHeader}
          <div className="h-28 sm:h-40">
            {loading ? <Skeleton className="size-full" /> : chart}
          </div>
          <div className="min-h-8 pointer-coarse:min-h-11">
            {loading ? (
              <Skeleton className="h-8 w-36 pointer-coarse:h-11" />
            ) : (
              chartFooter
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Shared by `loading.tsx` and by the `next/dynamic` fallback in
 * `page-client.tsx`. The page content is `ssr: false` (see that file for why),
 * so without this as the dynamic `loading` the route would paint nothing at all
 * while the client chunk downloads.
 */
export function HistorySkeleton() {
  return (
    <div className={historyLayoutClassName}>
      <HistoryHeader>
        <Skeleton className="h-9 w-full pointer-coarse:h-11" />
      </HistoryHeader>
      <HistorySummaryFrame />
      <HistoryFilterBar
        search={<Skeleton className="h-9 w-full" />}
        type={<Skeleton className="h-9 w-full pointer-coarse:h-11" />}
        status={<Skeleton className="h-9 w-full pointer-coarse:h-11" />}
      />
    </div>
  );
}
