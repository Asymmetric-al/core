import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

export default function Loading() {
  return (
    <PageShell
      title="Locations"
      description="Where missionaries serve and projects run."
      density="compact"
      actions={
        <>
          <Skeleton className="h-9 w-36" />
          <Skeleton className="h-9 w-32" />
        </>
      }
    >
      <div role="status" className="flex flex-col gap-5">
        <span className="sr-only">Loading locations…</span>
        <Skeleton className="h-9 w-40" />
        <div className="aspect-square max-h-locations-map w-full">
          <Skeleton className="h-full rounded-xl" />
        </div>
      </div>
    </PageShell>
  );
}
