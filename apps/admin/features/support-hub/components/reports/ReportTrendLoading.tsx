import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import type { ReactNode } from "react";

export function ReportTrendLoading({
  children,
  report,
}: {
  children: ReactNode;
  report: "overview" | "inbox";
}) {
  return (
    <div
      role="status"
      aria-label="Loading report"
      className="flex flex-col gap-6"
    >
      <span className="sr-only">Loading report…</span>
      {children}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Skeleton className="h-76" />
        <Skeleton className="h-76" />
      </div>
      {report === "inbox" && <Skeleton className="h-76" />}
    </div>
  );
}
