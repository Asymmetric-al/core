import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Suspense } from "react";
import type { Metadata } from "next";
import { CRM_RELATIONSHIPS_PAGE_META } from "@/components/table-page-meta";
import { RelationshipLoading as Loading } from "./relationship-loading";
import CrmRelationshipsPageClient from "./page-client";

export const metadata: Metadata = { title: CRM_RELATIONSHIPS_PAGE_META.title };

export default function CrmRelationshipsPage() {
  return (
    <PageShell
      {...CRM_RELATIONSHIPS_PAGE_META}
      className="max-sm:gap-2"
      headerClassName="max-sm:pb-2 max-sm:[&_p]:hidden"
    >
      <Suspense fallback={<Loading />}>
        <CrmRelationshipsPageClient />
      </Suspense>
    </PageShell>
  );
}
