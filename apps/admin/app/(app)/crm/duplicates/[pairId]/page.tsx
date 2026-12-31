import { Suspense } from "react";
import type { Metadata } from "next";
import Loading from "./loading";
import CrmDuplicatePairPageClient from "./page-client";

export const metadata: Metadata = { title: "Compare possible duplicates" };

export default function CrmDuplicatePairPage() {
  return (
    <Suspense fallback={<Loading />}>
      <CrmDuplicatePairPageClient />
    </Suspense>
  );
}
