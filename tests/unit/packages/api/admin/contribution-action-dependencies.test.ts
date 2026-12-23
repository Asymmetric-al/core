import { existsSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { batchRequestSchema } from "../../../../../packages/api/src/admin/contribution-batches/route";
import * as contributionOperations from "../../../../../packages/api/src/admin/contribution-operations/operations";
import * as contributionOperationsRoute from "../../../../../packages/api/src/admin/contribution-operations/route";
import * as contributionOperationsStore from "../../../../../packages/api/src/admin/contribution-operations/store";

describe("retired contribution operations", () => {
  it("retires legacy correction executors, decision route, and batch allocation/payment_state actions", async () => {
    expect(
      Object.hasOwn(contributionOperations, "applyContributionCorrection"),
    ).toBe(false);
    expect(
      Object.hasOwn(
        contributionOperationsRoute,
        "POST_CORRECTION_REQUEST_DECISION",
      ),
    ).toBe(false);
    expect(
      Object.hasOwn(contributionOperationsRoute, "decisionRequestSchema"),
    ).toBe(false);
    expect(
      existsSync(
        path.resolve(
          import.meta.dirname,
          "../../../../../apps/admin/app/api/admin/contribution-operations/correction-requests/[requestId]/decision/route.ts",
        ),
      ),
    ).toBe(false);

    for (const retiredBatchAction of [
      "allocation_correction",
      "payment_state_correction",
    ] as const) {
      const parsed = batchRequestSchema.safeParse({
        actionType: retiredBatchAction,
        confirmationToken: "confirm-retired-batch",
        reason: "Retired batch correction",
        records: [
          {
            id: "00000000-0000-4000-8000-000000000001",
            payload: { status: "completed" },
          },
        ],
      });

      expect(parsed.success, retiredBatchAction).toBe(false);
    }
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
      expect(contributionOperationsStore).toHaveProperty(
        helper,
        expect.any(Function),
      );
    }
  });
});
