import { Suspense } from "react";
import type { Metadata } from "next";
import { CRM_DUPLICATES_PAGE_META } from "@/components/table-page-meta";
import Loading from "./loading";
import CrmDuplicatesPageClient from "./page-client";

export const metadata: Metadata = { title: CRM_DUPLICATES_PAGE_META.title };

export default function CrmDuplicatesPage() {
  return (
    <Suspense fallback={<Loading />}>
      <CrmDuplicatesPageClient />
    </Suspense>
  );
}
