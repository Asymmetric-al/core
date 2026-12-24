import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Suspense } from "react";

import PageClient from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Resource library" };

export default function Page() {
  return (
    <Suspense
      fallback={<Skeleton aria-busy="true" className="m-6 h-64 rounded-lg" />}
    >
      <PageClient />
    </Suspense>
  );
}
