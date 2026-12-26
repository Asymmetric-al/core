import { MetricGrid } from "@asym/ui/components/primitives/metric-card";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import type { ReactNode } from "react";

export function CareOverviewPlaceholders({ trend }: { trend?: ReactNode }) {
  return (
    <>
      <MetricGrid label="Loading Member Care summary" busy>
        {["staff", "follow-up", "check-ins", "urgent"].map((key) => (
          <Skeleton key={key} className="h-24 rounded-xl" />
        ))}
      </MetricGrid>
      <div className="grid items-start gap-6 xl:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 xl:col-span-2">
          <Skeleton className="h-96 rounded-xl" />
          {trend ?? <Skeleton className="h-96 rounded-xl" />}
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Skeleton className="h-48 rounded-xl" />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      </div>
    </>
  );
}
