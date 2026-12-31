import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Suspense } from "react";
import type { Metadata } from "next";
import { CRM_RELATIONSHIPS_PAGE_META } from "@/components/table-page-meta";
import { RelationshipsSkeleton as Loading } from "./relationship-loading";
import CrmRelationshipsPageClient from "./page-client";

export const metadata: Metadata = { title: CRM_RELATIONSHIPS_PAGE_META.title };

export default function CrmRelationshipsPage() {
  return (
    <PageShell
      {...CRM_RELATIONSHIPS_PAGE_META}
      headerClassName="max-sm:sr-only"
    >
      <Suspense fallback={<Loading />}>
        <CrmRelationshipsPageClient />
      </Suspense>
    </PageShell>
  );
}
