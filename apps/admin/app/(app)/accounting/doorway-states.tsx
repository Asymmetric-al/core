"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { ButtonLink } from "@asym/ui/components/shadcn/button";

import type { AccountingBlock } from "@asym/api/admin/accounting/answer";

export const ACCOUNTING_BLOCKS: Record<
  AccountingBlock,
  { title: string; description: string }
> = {
  legal_entity_missing: {
    title: "No legal entity yet",
    description:
      "Accounting is kept for a legal entity, and your organization has none yet. Contact support to add yours.",
  },
  multi_entity_not_ready: {
    title: "One legal entity only for now",
    description:
      "Your organization has more than one legal entity. Accounting can’t keep them apart yet, so setup isn’t available.",
  },
};

export function NoAccess() {
  return (
    <PageShell
      title="Accounting"
      description="See what’s ready for your accounting books."
      density="compact"
    >
      <Alert role="note">
        <AlertTitle>No access to Accounting</AlertTitle>
        <AlertDescription>
          <p>
            Your active assignment can’t open Accounting. Ask an administrator
            of this organization.
          </p>
          <div className="pt-2">
            <ButtonLink variant="outline" render={<Link href="/" />}>
              Go to home
            </ButtonLink>
          </div>
        </AlertDescription>
      </Alert>
    </PageShell>
  );
}
