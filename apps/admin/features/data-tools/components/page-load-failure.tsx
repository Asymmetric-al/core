"use client";

import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { useEffect } from "react";

import { reportDataToolsPageFailure } from "../actions";
import { IMPORTS_ADDRESS } from "../tabs";
import { useShownImport } from "./import-identity";

import { runDetached } from "@/lib/detached";

export function PageLoadFailure({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  const shown = useShownImport();
  const importId = shown?.id;
  const failedOnServer = error instanceof Error && "digest" in error;

  useEffect(() => {
    if (!failedOnServer) {
      runDetached(reportDataToolsPageFailure(importId));
    }
  }, [failedOnServer, importId]);

  return (
    <Alert variant="warning">
      <AlertDescription>
        <h2 className="font-medium tracking-tight">
          {DATA_TOOLS_WORDS.pageLoadFailed}
        </h2>
        {shown === null ? null : (
          <p className="wrap-anywhere">{shown.name ?? PAGE_WORDS.hiddenName}</p>
        )}
        <div className="flex flex-wrap gap-2 pt-3">
          <Button variant="outline" size="sm" onClick={retry}>
            {DATA_TOOLS_WORDS.tryAgain}
          </Button>
          <ButtonLink
            variant="outline"
            size="sm"
            render={<Link href={IMPORTS_ADDRESS} />}
          >
            {DATA_TOOLS_WORDS.openImports}
          </ButtonLink>
        </div>
      </AlertDescription>
    </Alert>
  );
}
