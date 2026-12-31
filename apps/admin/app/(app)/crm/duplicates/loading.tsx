import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { CRM_DUPLICATES_PAGE_META } from "@/components/table-page-meta";
import { DuplicatesListSkeleton } from "./duplicates-shared";

export default function Loading() {
  return (
    <PageShell
      title={CRM_DUPLICATES_PAGE_META.title}
      description={CRM_DUPLICATES_PAGE_META.description}
      density={CRM_DUPLICATES_PAGE_META.density}
    >
      <DuplicatesListSkeleton />
    </PageShell>
  );
}
