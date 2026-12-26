import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

export default function CareProfileLoading() {
  return (
    <PageShell
      title="Care profile"
      description="Loading profile…"
      density="compact"
      actions={
        <>
          <Skeleton className="h-8 w-42" />
          <Skeleton className="h-8 w-32" />
          <Skeleton className="size-8" />
        </>
      }
    >
      <span role="status" className="sr-only">
        Loading care profile…
      </span>
      <div className="grid items-start gap-6 xl:grid-cols-3" aria-busy="true">
        <div className="flex min-w-0 flex-col gap-6 xl:col-start-3 xl:row-start-1">
          <Skeleton className="h-72 rounded-xl" />
          <div className="hidden xl:block">
            <Skeleton className="h-44 rounded-xl" />
          </div>
        </div>
        <Skeleton className="h-96 rounded-xl xl:col-span-2 xl:col-start-1 xl:row-start-1" />
        <Skeleton className="h-44 rounded-xl xl:hidden" />
      </div>
    </PageShell>
  );
}
