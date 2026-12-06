import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { Empty, EmptyHeader } from "@asym/ui/components/shadcn/empty";
import Link from "next/link";
import { Suspense } from "react";

import { SiteChromeSync } from "../../../site-chrome";

export default function SiteNotFound() {
  return (
    <div className="container-responsive flex min-h-96 pt-24">
      <Suspense fallback={null}>
        <SiteChromeSync />
      </Suspense>
      <Empty>
        <EmptyHeader>
          <h1 className="text-3xl font-semibold tracking-tight">
            Page not found
          </h1>
          <p className="text-muted-foreground">
            This page may have moved or may no longer be available.
          </p>
        </EmptyHeader>
        <div className="flex flex-wrap justify-center gap-2">
          <Link href="/" className={buttonVariants()}>
            Go to the home page
          </Link>
        </div>
      </Empty>
    </div>
  );
}
