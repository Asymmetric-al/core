import { Suspense } from "react";

import { AuditorExportLoading, AuditorExportPage } from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "For your auditor" };

export default function Page() {
  return (
    <Suspense fallback={<AuditorExportLoading />}>
      <AuditorExportPage />
    </Suspense>
  );
}
