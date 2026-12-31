import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { CRM_DUPLICATES_PAGE_META } from "@/components/table-page-meta";
import { DuplicateComparisonSkeleton } from "../duplicates-shared";

export default function Loading() {
  return (
    <PageShell
      title="Compare possible duplicates"
      description="Review both records side by side."
      density={CRM_DUPLICATES_PAGE_META.density}
    >
      <DuplicateComparisonSkeleton />
    </PageShell>
  );
}
