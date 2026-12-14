import { describe, expect, it, vi } from "vitest";

import { executeContributionActionFromBag as executeContributionAction } from "./contribution-operations-test-helpers";
import { resolveCorrectionApprovalPolicy } from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import { isStaleContributionErrorMessage } from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import * as contributionOperationsIndex from "../../../../../packages/api/src/admin/contribution-operations/index";
import * as contributionOperations from "../../../../../packages/api/src/admin/contribution-operations/operations";

const LEGACY_CORRECTION_ACTIONS = [
  { actionType: "amount_correction", payload: { amount: 20_000 } },
  {
    actionType: "designation_correction",
    payload: { fundId: "11111111-1111-4111-8111-111111111111" },
  },
  {
    actionType: "fund_correction",
    payload: { fundId: "11111111-1111-4111-8111-111111111111" },
  },
  {
    actionType: "allocation_correction",
    payload: { fundId: "11111111-1111-4111-8111-111111111111" },
  },
  { actionType: "receipt_correction", payload: {} },
  { actionType: "statement_correction", payload: {} },
  { actionType: "payment_state_correction", payload: { status: "completed" } },
] as const;

describe("retired legacy contribution corrections", () => {
  it("removes applyContributionCorrection from operations and barrel exports", () => {
    expect(
      Object.hasOwn(contributionOperations, "applyContributionCorrection"),
    ).toBe(false);
    expect(
      Object.hasOwn(contributionOperationsIndex, "applyContributionCorrection"),
    ).toBe(false);
  });

  it("refuses all seven legacy correction action types with HTTP 410 across approval policies without writing", async () => {
    const policies = [
      resolveCorrectionApprovalPolicy(null),
      resolveCorrectionApprovalPolicy({
        ownership_mode: "no_approval_required",
        suppressed_gates: [],
        stronger_approval_categories: [],
      }),
    ];

    for (const approvalPolicy of policies) {
      for (const { actionType, payload } of LEGACY_CORRECTION_ACTIONS) {
        const appendAuditEvent = vi.fn();
        const createCorrectionRecord = vi.fn();
        const loadContributionDetail = vi.fn();

        await expect(
          executeContributionAction({
            tenantId: "tenant-1",
            actorProfileId: "profile-1",
            actorPermissions: [],
            actorCapabilities: [
              "contributions.apply_corrections",
              "contributions.request_corrections",
            ],
            approvalPolicy,
            sourceSurface: "contribution_hub",
            contributionId: "donation-1",
            actionType,
            reason: "Legacy adjustment attempt",
            confirmationToken: "confirm-legacy",
            idempotencyKey: `legacy-${actionType}`,
            payload,
            dependencies: {
              appendAuditEvent,
              createCorrectionRecord,
              loadContributionDetail,
            },
          }),
        ).rejects.toMatchObject({
          status: 410,
          message: expect.stringMatching(/retired/i),
        });

        expect(appendAuditEvent).not.toHaveBeenCalled();
        expect(createCorrectionRecord).not.toHaveBeenCalled();
        expect(loadContributionDetail).not.toHaveBeenCalled();
      }
    }
  });

  it("preserves stale-save error detection helpers for active contribution operations", () => {
    expect(
      isStaleContributionErrorMessage(
        "This gift changed since you loaded it. Reload the latest detail, review the changes, and submit the action again.",
      ),
    ).toBe(true);
    expect(isStaleContributionErrorMessage("Unknown fund.")).toBe(false);
  });
});
