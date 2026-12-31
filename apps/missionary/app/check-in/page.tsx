import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Suspense } from "react";

import PageClient from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Check-in",
  description: "A private place to write down how things are going.",
};

export default function Page() {
  return (
    <Suspense
      fallback={
        <Skeleton
          aria-busy="true"
          className="mx-auto h-64 max-w-3xl rounded-lg"
        />
      }
    >
      <PageClient />
    </Suspense>
  );
}
