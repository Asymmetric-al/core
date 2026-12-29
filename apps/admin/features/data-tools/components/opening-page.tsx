import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";

export function OpeningPage() {
  return (
    <div role="status" aria-label={PAGE_WORDS.loading}>
      <Skeleton className="h-40 w-full" />
    </div>
  );
}
