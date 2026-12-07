import { SyncSiteChrome } from "@asym/ui/components/public/navbar";
import { Empty, EmptyHeader } from "@asym/ui/components/shadcn/empty";
import { Suspense } from "react";

import { NotFoundPortalLink } from "../website-portal-link";

export default function PublicPageNotFound() {
  return (
    <div className="container-responsive flex min-h-96 pt-24">
      <SyncSiteChrome site={null} />
      <Empty>
        <EmptyHeader>
          <h1 className="text-3xl font-semibold tracking-tight">
            Page not found
          </h1>
          <p className="text-muted-foreground">
            This page may have moved or may no longer be available.
          </p>
        </EmptyHeader>
        <Suspense fallback={null}>
          <NotFoundPortalLink />
        </Suspense>
      </Empty>
    </div>
  );
}
