import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import { CareOverviewPlaceholders } from "./overview-skeleton";

export default function Loading() {
  return (
    <PageShell
      title="Member Care"
      description="Loading care needs, follow-ups and recent activity…"
      density="compact"
      actions={<Skeleton className="h-8 w-36" />}
    >
      <span role="status" className="sr-only">
        Loading Member Care…
      </span>
      <div className="flex flex-col gap-6">
        <CareOverviewPlaceholders />
      </div>
    </PageShell>
  );
}
