import { Suspense } from "react";

import PageClient, { ReconciliationLoading } from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Bank reconciliation" };

export default function Page() {
  return (
    <Suspense fallback={<ReconciliationLoading />}>
      <PageClient />
    </Suspense>
  );
}
