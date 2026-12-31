import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { CRM_RELATIONSHIPS_PAGE_META } from "@/components/table-page-meta";
import { RelationshipsSkeleton } from "./relationship-loading";

export default function Loading() {
  return (
    <PageShell
      {...CRM_RELATIONSHIPS_PAGE_META}
      headerClassName="max-sm:sr-only"
    >
      <RelationshipsSkeleton />
    </PageShell>
  );
}
