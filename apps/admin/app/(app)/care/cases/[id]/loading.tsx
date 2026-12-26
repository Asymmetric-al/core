import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

export default function Loading() {
  return (
    <PageShell title="Sealed case" density="compact">
      <span role="status" className="sr-only">
        Loading sealed case…
      </span>
      <div className="flex flex-col gap-6" aria-busy="true">
        <Skeleton className="h-96 rounded-xl" />
      </div>
    </PageShell>
  );
}
