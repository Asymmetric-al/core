import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

export default function Loading() {
  return (
    <PageShell title="Conversation from Support" density="compact">
      <span role="status" className="sr-only">
        Loading conversation…
      </span>
      <div className="flex flex-col gap-6" aria-busy="true">
        <Skeleton className="h-96 rounded-xl" />
      </div>
    </PageShell>
  );
}
