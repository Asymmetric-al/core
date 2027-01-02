"use client";

import { DocumentScopeProvider } from "@asym/database/document-scope";
import type { DocumentScope } from "@asym/database/document-scope";
import { CloseAccount } from "@asym/ui/components/auth/close-account";

import { MonthlyGifts } from "../../(dashboard)/donor-dashboard/pledges/recurring-controls";

const SUSPENDED_MONTHLY_GIFTS_PATH = "/auth/monthly-gifts";

export function SuspendedMonthlyGifts({ scope }: { scope: DocumentScope }) {
  return (
    <DocumentScopeProvider scope={scope} segment={SUSPENDED_MONTHLY_GIFTS_PATH}>
      <MonthlyGifts
        donorId={scope.assignmentId}
        source="suspended"
        hasLegacy={false}
      >
        <p className="text-sm text-muted-foreground">
          You have no live monthly gifts with this organization.
        </p>
      </MonthlyGifts>
      <CloseAccount />
    </DocumentScopeProvider>
  );
}
