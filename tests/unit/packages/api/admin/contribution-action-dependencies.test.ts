import { existsSync } from "node:fs";
import path from "node:path";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { executeContributionActionFromBag } from "./contribution-operations-test-helpers";
import { batchRequestSchema } from "../../../../../packages/api/src/admin/contribution-batches/route";
import { createContributionActionDependencies } from "../../../../../packages/api/src/admin/contribution-operations/dependencies";
import * as contributionOperations from "../../../../../packages/api/src/admin/contribution-operations/operations";
import * as contributionOperationsRoute from "../../../../../packages/api/src/admin/contribution-operations/route";
import * as contributionOperationsStore from "../../../../../packages/api/src/admin/contribution-operations/store";

describe("contribution action dependency factory", () => {
  it("does not wire retired CRM posting, legacy human refund, or legacy correction operations", () => {
    const client = createClient<Database>("https://example.test", "unit-test", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async () => {
          throw new Error("Unexpected database request");
        },
      },
    });

    const deps = createContributionActionDependencies(client);

    expect(Object.hasOwn(deps, "approveStagedGift")).toBe(false);
    expect(Object.hasOwn(deps, "refundContribution")).toBe(false);
    expect(Object.hasOwn(deps, "linkAndReconcilePendingRefundAttempt")).toBe(
      false,
    );
    expect(Object.hasOwn(deps, "applyCorrection")).toBe(false);
    expect(Object.hasOwn(deps, "createCorrectionRequest")).toBe(false);
    expect(Object.hasOwn(deps, "sendCorrectionNotification")).toBe(false);
  });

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

    const appendAuditEvent = vi.fn();
    const createCorrectionRecord = vi.fn();

    const fundPayload = { fundId: "00000000-0000-4000-8000-000000000099" };

    for (const { actionType, payload } of [
      { actionType: "amount_correction", payload: { amount: 5000 } },
      { actionType: "designation_correction", payload: fundPayload },
      { actionType: "fund_correction", payload: fundPayload },
      { actionType: "allocation_correction", payload: fundPayload },
      { actionType: "receipt_correction", payload: fundPayload },
      { actionType: "statement_correction", payload: fundPayload },
      {
        actionType: "payment_state_correction",
        payload: { status: "completed" },
      },
    ] as const) {
      const attempt = executeContributionActionFromBag({
        tenantId: "tenant-1",
        actorProfileId: "profile-1",
        actorPermissions: [],
        actorCapabilities: [
          "contributions.apply_corrections",
          "contributions.request_corrections",
        ],
        sourceSurface: "contribution_hub",
        contributionId: "00000000-0000-4000-8000-000000000001",
        actionType,
        reason: "Legacy correction test",
        confirmationToken: "confirm-legacy",
        payload,
        dependencies: {
          appendAuditEvent,
          createCorrectionRecord,
        },
      });

      await expect(attempt).rejects.toMatchObject({ status: 410 });
      await expect(attempt).rejects.toThrow(/retired/i);
    }

    expect(appendAuditEvent).not.toHaveBeenCalled();
    expect(createCorrectionRecord).not.toHaveBeenCalled();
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
