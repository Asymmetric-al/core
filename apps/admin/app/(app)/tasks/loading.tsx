import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import { TasksPageShell } from "./tasks-page-shell";

export default function Loading() {
  return (
    <TasksPageShell>
      <div role="status" aria-label="Loading follow-ups">
        <span className="sr-only">Loading follow-ups…</span>
        <Skeleton className="h-32 w-full" />
      </div>
    </TasksPageShell>
  );
}
