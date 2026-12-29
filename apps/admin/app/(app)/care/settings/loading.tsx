import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

export default function Loading() {
  return (
    <PageShell
      title="Care rules"
      description="How contact schedules and care status decide who needs follow-up, and who receives conversations from Support."
      density="compact"
      actions={<Skeleton className="h-9 w-44" />}
    >
      <div role="status" className="flex flex-col gap-4">
        <span className="sr-only">Loading care rules…</span>
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
      </div>
    </PageShell>
  );
}
