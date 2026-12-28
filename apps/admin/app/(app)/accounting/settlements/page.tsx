import { Suspense } from "react";

import PageClient, { PayoutsLoading } from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Payouts" };

export default function Page() {
  return (
    <Suspense fallback={<PayoutsLoading />}>
      <PageClient />
    </Suspense>
  );
}
