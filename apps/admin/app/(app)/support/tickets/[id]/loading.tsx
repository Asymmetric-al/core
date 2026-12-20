import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import { SupportSubNav } from "../../../../../features/support-hub/components/workspace/SupportSubNav";

export default function SupportTicketLoading() {
  return (
    <PageShell title="Support ticket">
      <SupportSubNav section="tickets" />
      <div
        role="status"
        aria-label="Loading ticket"
        className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,30%)]"
      >
        <span className="sr-only">Loading ticket…</span>
        <Skeleton className="h-72 rounded-3xl" />
        <Skeleton className="h-48 rounded-3xl" />
      </div>
    </PageShell>
  );
}
