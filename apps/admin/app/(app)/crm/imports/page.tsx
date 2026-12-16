import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Suspense } from "react";

import PageClient from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = { title: "Import" };

function ImportsLoading() {
  return (
    <div className="flex flex-col gap-6 p-4 sm:p-6 lg:p-7">
      <Skeleton className="h-10 w-48" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<ImportsLoading />}>
      <PageClient />
    </Suspense>
  );
}
