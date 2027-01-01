import { contributionActionResultSchema } from "../../../../../packages/api/src/admin/contribution-operations/answers";
import { assert, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { projectContributionActionResultForViewer } from "../../../../../packages/api/src/admin/contribution-operations/viewer-projection";

import type { ContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import type { ContributionActionResult } from "../../../../../packages/api/src/admin/contribution-operations/types";

const DONOR_CARE_CAPABILITIES = [
  "contributions.view_detail",
  "contributions.request_corrections",
  "contributions.manage_table_preferences",
];

const PROVIDER_CAPABILITIES = ["contributions.use_provider_actions"];

const projectedStripe = z.object({
  payment: z.object({
    stripe: z.object({
      paymentIntentId: z.string().nullable(),
      chargeId: z.string().nullable(),
    }),
  }),
});

const projectedAvailability = z.object({
  actionAvailability: z.array(z.object({ actionType: z.string() })),
});

function makeResult(): ContributionActionResult<ContributionDetail> {
  return {
    canonicalContribution: buildContributionDetail({
      donation: {
        id: "donation_1",
        tenantId: "tenant_1",
        donorId: "donor_1",
        missionaryId: null,
        fundId: "fund_1",
        amount: 25_000,
        currency: "usd",
        status: "completed",
        donationType: "one_time",
        paymentMethod: "card",
        isRecurring: false,
        recurringInterval: null,
        notes: null,
        stripePaymentIntentId: "pi_proof",
        stripeChargeId: "ch_proof",
        giftDate: "2026-05-10",
        campaignId: null,
        pledgeId: null,
        processedAt: null,
        completedAt: "2026-05-10T00:00:00.000Z",
        failedAt: null,
        errorCode: null,
        errorMessage: null,
        refundedAt: null,
        refundAmount: 0,
        source: "online",
        createdAt: "2026-05-10T00:00:00.000Z",
        updatedAt: "2026-05-10T00:00:00.000Z",
      },
      donor: {
        id: "donor_1",
        profileId: null,
        name: "Proof Donor",
        email: "proof@example.com",
        phone: null,
        location: null,
        organization: null,
      },
      fund: { id: "fund_1", name: "General Fund" },
    }),
    auditEventId: "audit_1",
    taskIds: [],
    providerOutcome: {
      provider: "stripe",
      status: "succeeded",
      referenceId: "re_live_refund_id",
      raw: { amount: 25_000, currency: "usd", status: "succeeded" },
    },
  };
}

describe("admin/contribution-operations route action-result projection", () => {
  it("redacts Stripe identifiers in the action result for non-provider viewers", () => {
    const projected = projectContributionActionResultForViewer(
      makeResult(),
      DONOR_CARE_CAPABILITIES,
    );

    assert.exists(projected.canonicalContribution);

    const canonical = projectedStripe.parse(projected.canonicalContribution);

    expect(canonical.payment.stripe.paymentIntentId).toBeNull();
    expect(canonical.payment.stripe.chargeId).toBeNull();
    // The provider outcome's raw identifiers (e.g. the live Stripe refund id)
    // are also stripped, while workflow status stays visible.
    expect(projected.providerOutcome?.referenceId).toBeNull();
    expect(projected.providerOutcome?.raw).toBeUndefined();
    expect(projected.providerOutcome?.status).toBe("succeeded");
    // Non-canonical result fields are preserved.
    expect(projected.auditEventId).toBe("audit_1");
  });

  it("preserves Stripe identifiers for provider-authorized viewers", () => {
    const projected = projectContributionActionResultForViewer(
      makeResult(),
      PROVIDER_CAPABILITIES,
    );

    assert.exists(projected.canonicalContribution);

    const canonical = projectedStripe.parse(projected.canonicalContribution);

    expect(canonical.payment.stripe.paymentIntentId).toBe("pi_proof");
    expect(canonical.payment.stripe.chargeId).toBe("ch_proof");
    // Provider-authorized viewers keep the raw provider outcome.
    expect(projected.providerOutcome?.referenceId).toBe("re_live_refund_id");
    expect(projected.providerOutcome?.raw).toEqual({
      amount: 25_000,
      currency: "usd",
      status: "succeeded",
    });
  });

  it("passes through a result whose canonicalContribution is not a detail object", () => {
    const result: ContributionActionResult<null> = {
      canonicalContribution: null,
      auditEventId: "audit_2",
      taskIds: [],
    };

    expect(
      projectContributionActionResultForViewer(result, DONOR_CARE_CAPABILITIES),
    ).toBe(result);
  });

  it("shapes canonical availability under the tenant policy, matching the GET contract", () => {
    const projected = projectContributionActionResultForViewer(
      makeResult(),
      DONOR_CARE_CAPABILITIES,
      {
        approvalPolicy: {
          ownershipMode: "no_approval_required",
          suppressedGates: [],
          strongerApprovalCategories: [],
          reminderHours: 24,
          escalationHours: null,
        },
      },
    );

    assert.exists(projected.canonicalContribution);

    const canonical = projectedAvailability.parse(
      projected.canonicalContribution,
    );

    const actionTypes = canonical.actionAvailability.map(
      (entry) => entry.actionType,
    );

    expect(actionTypes).not.toContain("amount_correction");
    expect(actionTypes).not.toContain("fund_correction");

    const defaulted = projectContributionActionResultForViewer(
      makeResult(),
      DONOR_CARE_CAPABILITIES,
    );

    assert.exists(defaulted.canonicalContribution);

    const defaultedCanonical = projectedAvailability.parse(
      defaulted.canonicalContribution,
    );

    expect(
      defaultedCanonical.actionAvailability.map((entry) => entry.actionType),
    ).toContain("amount_correction");
  });
});

test.each([
  [
    { kind: "correction", id: "corr-1" },
    { kind: "correction", id: "corr-1" },
  ],
  [{ kind: "a_later_kind", id: "corr-1" }, undefined],
  [undefined, undefined],
])("reads the reference %j of a finished action as %j", (reference, read) => {
  const answer = contributionActionResultSchema.parse({
    canonicalContribution: {},
    reference,
    auditEventId: "corr-1",
    taskIds: [],
  });

  expect(answer.reference).toEqual(read);
  expect(answer.auditEventId).toBe("corr-1");
});
