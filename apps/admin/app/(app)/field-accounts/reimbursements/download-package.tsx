"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useOwnApiDownload } from "@asym/ui/hooks";

import { runDetached } from "../../_lib/route-guards";
import { packageFilePath } from "./reimbursements-api";

import type { ReimbursementPackage } from "@asym/api/field-accounts/reimbursements/answer";

const DOWNLOAD_FAILURES = {
  404: "This package wasn’t found. Refresh the page and try again.",
  409: "This package can’t be downloaded now. Refresh the page and try again.",
};

export function DownloadPackage({
  of,
  describedBy,
}: {
  of: Pick<ReimbursementPackage, "packageId" | "number">;
  describedBy: string;
}) {
  const { download, buttonProps } = useOwnApiDownload();

  return (
    <Button
      variant="outline"
      size="sm"
      aria-describedby={describedBy}
      onClick={() =>
        runDetached(
          download(packageFilePath(of.packageId), {
            fileName: `reimbursement-package-${of.number}.csv`,
            failures: DOWNLOAD_FAILURES,
          }),
        )
      }
      {...buttonProps}
    >
      Download payment package
    </Button>
  );
}
