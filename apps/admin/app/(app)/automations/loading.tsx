import { MetricGrid } from "@asym/ui/components/primitives/metric-card";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

export default function Loading() {
  return (
    <PageShell
      title="Automations"
      description="See the rules that run automatically and how they performed."
      density="compact"
      actions={<Skeleton className="h-8 w-36" />}
    >
      <span role="status" className="sr-only">
        Loading automations…
      </span>
      <div className="flex flex-col gap-6">
        <MetricGrid label="Loading automation summary" busy>
          {["active", "runs", "failed", "repair"].map((key) => (
            <Skeleton key={key} className="h-24 rounded-xl" />
          ))}
        </MetricGrid>
        <Skeleton className="h-20 sm:h-12 xl:h-10" />
        <div className="flex flex-col gap-3" aria-busy="true">
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold">Automation rules</h2>
            <Skeleton className="h-5 w-full max-w-xl" />
          </div>
          <Skeleton className="h-9 w-full sm:w-64" />
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      </div>
    </PageShell>
  );
}
