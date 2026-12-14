import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { createContributionActionDependencies } from "../../../../../packages/api/src/admin/contribution-operations/dependencies";
import * as contributionOperationsStore from "../../../../../packages/api/src/admin/contribution-operations/store";

describe("contribution action dependency factory", () => {
  it("does not wire retired CRM posting or legacy human refund operations", () => {
    const client = createClient("https://example.test", "unit-test", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async () => {
          throw new Error("Unexpected database request");
        },
      },
    });

    const deps = createContributionActionDependencies(client);

    expect(deps.approveStagedGift).toBeUndefined();
    expect(Object.hasOwn(deps, "refundContribution")).toBe(false);
    expect(Object.hasOwn(deps, "linkAndReconcilePendingRefundAttempt")).toBe(
      false,
    );
  });

  it("drops dead human refund store helpers while preserving webhook and recovery helpers", () => {
    expect(
      Object.hasOwn(
        contributionOperationsStore,
        "claimContributionRefundAttempt",
      ),
    ).toBe(false);
    expect(
      Object.hasOwn(
        contributionOperationsStore,
        "linkPendingContributionRefundAttemptToCorrection",
      ),
    ).toBe(false);
    expect(
      Object.hasOwn(
        contributionOperationsStore,
        "loadLineBasedRefundApprovalBlock",
      ),
    ).toBe(false);

    for (const helper of [
      "advanceContributionRefundAttempt",
      "finalizeContributionRefundAttempt",
      "releaseContributionRefundClaim",
      "noteContributionRefundRecovery",
      "isContributionRefundReplayCurrent",
      "loadContributionRefundAttemptByProviderReference",
      "convergePendingContributionRefundWorkflow",
      "listLegacyRefundsForReview",
      "adoptLegacyRefundForReview",
    ] as const) {
      expect(typeof contributionOperationsStore[helper]).toBe("function");
    }
  });
});
