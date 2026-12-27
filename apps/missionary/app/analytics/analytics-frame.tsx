import { PageHeader } from "@asym/ui/components/page-header";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { cn } from "@asym/ui/lib/utils";

import type { ReactNode } from "react";

export function AnalyticsFrame({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("mx-auto flex max-w-6xl flex-col gap-6 pb-20", className)}
    >
      <PageHeader
        title="Analytics"
        description="How your support has changed over the last year."
      />
      {children}
    </div>
  );
}

export function AnalyticsStatsGrid({ children }: { children: ReactNode }) {
  return <div className="grid gap-4 md:@2xl/stats:grid-cols-3">{children}</div>;
}

export function AnalyticsSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading analytics"
      className="@container/stats flex flex-col gap-6"
    >
      <AnalyticsStatsGrid>
        {[0, 1, 2].map((key) => (
          <Skeleton key={key} className="h-36 rounded-xl" />
        ))}
      </AnalyticsStatsGrid>
      <Skeleton className="h-120 rounded-xl sm:h-112 lg:h-108" />
      <Skeleton className="h-52 rounded-xl" />
    </div>
  );
}
