import { Suspense } from "react";

import PageClient, { ConnectLoading } from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Connect a program" };

export default function Page() {
  return (
    <Suspense fallback={<ConnectLoading />}>
      <PageClient />
    </Suspense>
  );
}
