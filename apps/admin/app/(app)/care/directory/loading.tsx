import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

export default function Loading() {
  return (
    <PageShell
      title="Care directory"
      description="Loading care status and last contact…"
      density="compact"
    >
      <div role="status" className="flex flex-col gap-3">
        <span className="sr-only">Loading care directory…</span>
        <Skeleton className="h-9 w-full sm:w-64" />
        <Skeleton className="h-96 rounded-xl" />
      </div>
    </PageShell>
  );
}
