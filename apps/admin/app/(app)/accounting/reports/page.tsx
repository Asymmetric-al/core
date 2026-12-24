import { Suspense } from "react";

import PageClient, { ReportsLoading } from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Accounting reports" };

export default function Page() {
  return (
    <Suspense fallback={<ReportsLoading />}>
      <PageClient />
    </Suspense>
  );
}
