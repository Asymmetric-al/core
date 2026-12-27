"use client";

import { useRoutePathname } from "@asym/auth/tenant-navigation";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import { SupportWorkspaceShell } from "@/features/support-hub/components/workspace";
import { supportPageLabel } from "@/features/support-hub/components/workspace/SupportSubNav";

export default function SupportReportsLoading() {
  const pathname = useRoutePathname();

  const title =
    pathname === "/support/reports/overview"
      ? "Reports overview"
      : (supportPageLabel(pathname) ?? "Support reports");

  return (
    <SupportWorkspaceShell section="reports" title={title}>
      <div
        role="status"
        aria-label="Loading report"
        className="flex flex-wrap items-end gap-2 rounded-2xl border border-border bg-card p-1.5 shadow-sm sm:gap-4 sm:p-4"
      >
        <span className="sr-only">Loading report…</span>
        <Skeleton className="h-14 w-40" />
        <Skeleton className="h-14 w-40" />
        <div className="ml-auto flex gap-2">
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-8 w-24" />
        </div>
      </div>
    </SupportWorkspaceShell>
  );
}
