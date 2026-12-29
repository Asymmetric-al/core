import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";

export function OpeningPage() {
  return (
    <div role="status" aria-label={DATA_TOOLS_WORDS.loading}>
      <Skeleton className="h-40 w-full" />
    </div>
  );
}
