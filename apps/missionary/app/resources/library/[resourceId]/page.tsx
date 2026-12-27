import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Suspense } from "react";

import PageClient from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Resource",
  description: "A resource your organization offers you.",
};

export default function Page() {
  return (
    <Suspense
      fallback={
        <Skeleton
          aria-busy="true"
          className="mx-auto h-64 max-w-6xl rounded-lg"
        />
      }
    >
      <PageClient />
    </Suspense>
  );
}
