import { describe, expect, it } from "vitest";

import { buildContributionActionAvailability } from "../../../../../packages/api/src/admin/contribution-operations/action-availability";
import { providerIdempotencyKey } from "../../../../../packages/api/src/admin/contribution-operations/action-runtime";
import { executeContributionAction } from "../../../../../packages/api/src/admin/contribution-operations/actions";
import { resolveCorrectionApprovalPolicy } from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import {
  parseContributionCommand,
  serializeContributionCommand,
} from "../../../../../packages/api/src/admin/contribution-operations/command";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { INLINE_ACTION_CAPABILITY } from "../../../../../packages/api/src/admin/contribution-operations/inline-actions";
import { actionRequestSchema } from "../../../../../packages/api/src/admin/contribution-operations/route";
import {
  buildCorrectionRequestAvailability,
  CONTRIBUTION_OPERATION_CAPABILITY,
} from "../../../../../packages/api/src/admin/contribution-operations/viewer-action-availability";
import { projectContributionActionResultForViewer } from "../../../../../packages/api/src/admin/contribution-operations/viewer-projection";

const gift = {
  tenantId: "org",
  contributionId: "gift",
  actorProfileId: "staff",
  sourceSurface: "api",
} as const;

describe("contribution operation boundaries", () => {
  it("preserves the tenant and confirmation fingerprint across key permutations without reordering lines", () => {
    for (const payload of [
      {
        tag: " note ",
        amount: -1051,
        lines: [0, undefined, null, { z: 1, a: 2 }],
        missing: undefined,
      },
      {
        missing: undefined,
        lines: [0, undefined, null, { a: 2, z: 1 }],
        amount: -1051,
        tag: " note ",
      },
    ]) {
      const command = parseContributionCommand("refund", payload);

      const input = {
        ...gift,
        actorPermissions: [],
        confirmationToken: " ok ",
        command,
      };

      expect(providerIdempotencyKey(input)).toBe(
        "contribution-action/org/gift/refund/confirmation-43346eb68259e6064c4f812ebabb18dc",
      );
      expect(providerIdempotencyKey({ ...input, tenantId: "other" })).toBe(
        "contribution-action/other/gift/refund/confirmation-43346eb68259e6064c4f812ebabb18dc",
      );
      expect(
        Object.hasOwn(serializeContributionCommand(command), "missing"),
      ).toBe(true);
    }
  });

  it("refuses an unauthorized relink before validating a malformed donor id", async () => {
    const input = {
      ...gift,
      actorPermissions: [],
      command: parseContributionCommand("donor_relink", { donorId: 42 }),
    };

    await expect(executeContributionAction(input)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      executeContributionAction({
        ...input,
        actorCapabilities: ["contributions.apply_corrections"],
      }),
    ).rejects.toMatchObject({ status: 400, message: "donorId is required." });
  });

  it("requires the source and request key for every resend and the staged gift for evidence", () => {
    const ordinary = {
      contributionId: "10000000-0000-0000-0000-000000000001",
      actionType: "resend_receipt",
      sourceSurface: "contribution_hub",
      idempotencyKey: "receipt-send-001",
      payload: {
        resendOf: " 10000000-0000-0000-0000-00000000ABCD ",
        note: false,
      },
    };

    for (const field of ["sourceSurface", "idempotencyKey"]) {
      const result = actionRequestSchema.safeParse({
        ...ordinary,
        [field]: undefined,
      });

      expect(result.error?.issues.map((issue) => issue.path)).toEqual([
        [field],
      ]);
    }

    const parsed = actionRequestSchema.parse(ordinary);
    expect(parsed.payload).toEqual({
      resendOf: "10000000-0000-0000-0000-00000000abcd",
      note: false,
    });
    expect(Object.keys(parsed)).toEqual([
      "contributionId",
      "actionType",
      "sourceSurface",
      "idempotencyKey",
      "payload",
    ]);

    const evidence = {
      ...ordinary,
      stagedGiftId: "10000000-0000-0000-0000-000000000002",
      idempotencyKey: "10000000-0000-0000-0000-00000000FF03",
      receiptEvidence: {
        kind: "provider_case",
        identifier: " case ",
        reference: "ref1",
      },
    };

    expect(actionRequestSchema.safeParse(evidence).success).toBe(false);

    const linked = {
      ...evidence,
      payload: { resendOf: ordinary.payload.resendOf.trim() },
    };

    expect(actionRequestSchema.parse(linked)).toMatchObject({
      idempotencyKey: evidence.idempotencyKey,
      payload: { resendOf: "10000000-0000-0000-0000-00000000abcd" },
      receiptEvidence: { identifier: "case" },
    });

    for (const missing of [
      { stagedGiftId: null },
      { idempotencyKey: ordinary.idempotencyKey },
      { idempotencyKey: undefined },
      { payload: { resendOf: 3 } },
    ]) {
      expect(
        actionRequestSchema.safeParse({ ...linked, ...missing }).success,
      ).toBe(false);
    }
  });

  it("keeps both menus in policy order and preserves specific refund recovery reasons", () => {
    const capabilities = {
      amount_correction: "contributions.apply_corrections",
      fund_correction: "contributions.apply_corrections",
      resend_receipt: "contributions.manage_receipts",
      approve_staged_gift: "contributions.apply_corrections",
      refund: "contributions.run_refunds",
    };

    for (const menu of [
      INLINE_ACTION_CAPABILITY,
      CONTRIBUTION_OPERATION_CAPABILITY,
    ]) {
      expect(menu).toEqual(capabilities);
      expect(Object.keys(menu)).toEqual(Object.keys(capabilities));
    }

    const policy = resolveCorrectionApprovalPolicy({
      ownership_mode: "one_approver ",
      suppressed_gates: ["fund_correction"],
    });

    expect(policy.ownershipMode).toBe("separation_of_duties");
    const approver = ["contributions.approve_corrections"];

    expect(
      buildCorrectionRequestAvailability(policy, approver).map(
        (entry) => entry.actionType,
      ),
    ).toEqual(["amount_correction"]);

    const nothingSaved = resolveCorrectionApprovalPolicy(null);

    expect(buildCorrectionRequestAvailability(nothingSaved, approver)).toEqual(
      [],
    );
    expect(
      buildCorrectionRequestAvailability(nothingSaved, []).map(
        (entry) => entry.actionType,
      ),
    ).toEqual(["amount_correction", "fund_correction"]);

    const input = {
      stagedGift: { id: "s", status: "received", receiptStatus: null },
      paymentStatus: "paid",
    };

    expect(buildContributionActionAvailability(input)[0]?.available).toBe(true);
    expect(
      buildContributionActionAvailability({
        ...input,
        lineBasedRefundApprovalBlock: { recoveryReason: "Review transfer" },
      })[0],
    ).toMatchObject({
      actionType: "approve_staged_gift",
      available: false,
      blockedReason: "Review transfer",
    });
  });

  it("keeps revision bytes and limits provider proof to the provider role", () => {
    const instant = "2026-05-20T00:00:00Z";

    const donation = {
      id: "gift",
      tenantId: "org",
      donorId: null,
      missionaryId: null,
      fundId: null,
      amount: 1051,
      currency: "usd",
      status: "completed",
      donationType: "one_time",
      paymentMethod: "card",
      isRecurring: false,
      recurringInterval: null,
      notes: null,
      stripePaymentIntentId: "pi_proof",
      stripeChargeId: "ch_proof",
      providerAccountRef: "acct_org",
      livemode: false,
      giftDate: "2026-05-20",
      campaignId: null,
      pledgeId: null,
      processedAt: null,
      completedAt: instant,
      failedAt: null,
      errorCode: null,
      errorMessage: null,
      refundedAt: null,
      refundAmount: 0,
      source: "online",
      createdAt: instant,
      updatedAt: instant,
    };

    for (const event of [
      {
        id: "event",
        reason: "review",
        actionType: "refund",
        sourceSurface: "api",
        createdAt: instant,
        extra: 1,
      },
      {
        createdAt: instant,
        extra: 2,
        actionType: "refund",
        id: "event",
        sourceSurface: "api",
        reason: "review",
      },
    ]) {
      const canonicalContribution = buildContributionDetail({
        donation,
        auditEvents: [event],
      });

      const result = {
        canonicalContribution,
        auditEventId: "audit",
        taskIds: [],
      };

      const staff = projectContributionActionResultForViewer(result, [
        "contributions.manage_receipts",
      ]);

      expect(staff.canonicalContribution).toMatchObject({
        revision: "2026-05-20T00:00:00Z#0#5d2b7c0d5581e90d",
        payment: { stripe: { chargeId: null } },
      });
      expect(staff).not.toHaveProperty("providerOutcome");

      const operator = projectContributionActionResultForViewer(result, [
        "contributions.use_provider_actions",
      ]);

      expect(operator.canonicalContribution).toMatchObject({
        original: { amountCents: 1051 },
        providerProof: {
          dashboardUrls: {
            charge:
              "https://dashboard.stripe.com/acct_org/test/charges/ch_proof",
          },
        },
      });
    }
  });
});
