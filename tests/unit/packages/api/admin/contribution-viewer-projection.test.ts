import { describe, expect, it } from "vitest";

import {
  buildContributionActionAvailability,
  LEGACY_CORRECTION_RETIRED_REASON,
} from "../../../../../packages/api/src/admin/contribution-operations/action-availability";
import { resolveCorrectionApprovalPolicy } from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { isContributionOperationActionType } from "../../../../../packages/api/src/admin/contribution-operations/viewer-action-availability";
import { projectContributionDetailForViewer } from "../../../../../packages/api/src/admin/contribution-operations/viewer-projection";

import type { ContributionDetailDonationInput } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";

const REQUEST_CAPABLE_STAFF = [
  "contributions.view_detail",
  "contributions.request_corrections",
];

const NO_APPROVAL_POLICY = resolveCorrectionApprovalPolicy({
  ownership_mode: "no_approval_required",
  suppressed_gates: [],
  stronger_approval_categories: [],
});

function makeDetail(
  donationOverrides: Partial<ContributionDetailDonationInput> = {},
) {
  const detail = buildContributionDetail({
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
      providerAccountRef: "acct_Finance",
      livemode: true,
      stripePaymentIntentId: "pi_proof",
      stripeChargeId: "ch_proof",
      stripeRefundIds: ["re_proof_1", "re_proof_2"],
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
      ...donationOverrides,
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
    stagedGift: {
      id: "staged-1",
      status: "posted",
      receiptStatus: "sent",
      crmPostStatus: "failed",
      reviewReason: null,
      twentyRecordId: "twenty-staged",
    },
  });

  return detail;
}

describe("admin/contribution-operations/viewer-projection", () => {
  it("redacts provider identifiers for request-only staff while keeping correction requests", () => {
    const projected = projectContributionDetailForViewer(
      makeDetail(),
      REQUEST_CAPABLE_STAFF,
    );

    expect(projected.payment.stripe.paymentIntentId).toBeNull();
    expect(projected.payment.stripe.chargeId).toBeNull();
    expect(projected.payment.stripe.refundIds).toEqual([]);
    expect(projected.payment.stripe.replayContext).toBeNull();
    expect(projected.providerProof).toBeNull();
    expect(projected.stagedGift?.twentyRecordId).toBeNull();
    expect(projected).not.toHaveProperty("crm");

    // Request-capable staff keep correction request entries so the shared
    // operation shell can open them (#270). The default policy routes these
    // through approval, and the shared inline derivation is reused, so no raw
    // provider identifiers leak through the entries themselves.
    for (const actionType of ["amount_correction", "fund_correction"]) {
      expect(
        projected.actionAvailability.find(
          (entry) => entry.actionType === actionType,
        ),
      ).toMatchObject({
        actionType,
        available: false,
        blockedReason: LEGACY_CORRECTION_RETIRED_REASON,
        riskLevel: "high",
      });
    }

    // Provider-touching approval requests retain their direct capability
    // requirement, so request-only staff cannot see refund.
    expect(
      projected.actionAvailability.find(
        (entry) => entry.actionType === "refund",
      ),
    ).toBeUndefined();

    // Payment summary stays available for routine workflows.
    expect(projected.payment.status).toBe("completed");
    expect(projected.amount.value).toBe(25_000);
    expect(projected.shared.refundState).toBe("none");
  });

  it.each([
    ["a mobilizer", REQUEST_CAPABLE_STAFF, ["manual_review"]],
    [
      "a mobilizer who may use provider actions",
      [...REQUEST_CAPABLE_STAFF, "contributions.use_provider_actions"],
      ["manual_review"],
    ],
    [
      "finance staff",
      [...REQUEST_CAPABLE_STAFF, "contributions.apply_corrections"],
      ["dispute_review", "manual_review"],
    ],
  ])(
    "shows %s a dispute review hold only when they may read disputes (FR-116)",
    (_viewer, capabilities, reasons) => {
      const detail = makeDetail();

      const hold = (id: string, reason: string) => ({
        id,
        reason,
        label: null,
        createdAt: "2026-05-11T00:00:00.000Z",
        resolvedAt: null,
        resolutionReason: null,
      });

      const projected = projectContributionDetailForViewer(
        {
          ...detail,
          stagedGift: detail.stagedGift && {
            ...detail.stagedGift,
            holds: [
              hold("hold-1", "dispute_review"),
              hold("hold-2", "manual_review"),
            ],
          },
        },
        capabilities,
      );

      expect(projected.stagedGift?.holds?.map(({ reason }) => reason)).toEqual(
        reasons,
      );
    },
  );

  it("hides every entry from viewers without any operation capability", () => {
    const detail = makeDetail();

    const projected = projectContributionDetailForViewer(detail, [
      "contributions.view_detail",
    ]);

    // ADR-CD-018 mixed visibility: unauthorized → hidden. A read-only viewer
    // gets no availability entries at all — the base workflow entries pass
    // the same capability gate the inline builder applies.
    expect(projected.actionAvailability).toEqual([]);
  });

  it("keeps base workflow entries for viewers holding their capabilities", () => {
    const detail = makeDetail();

    const projected = projectContributionDetailForViewer(detail, [
      "contributions.view_detail",
      "contributions.request_corrections",
      "contributions.apply_corrections",
      "contributions.manage_receipts",
      "contributions.run_refunds",
    ]);

    const baseEntries = detail.actionAvailability.filter(
      (entry) =>
        isContributionOperationActionType(entry.actionType) &&
        entry.actionType !== "amount_correction" &&
        entry.actionType !== "fund_correction",
    );

    for (const entry of baseEntries) {
      expect(projected.actionAvailability).toContainEqual(entry);
    }
  });

  it("omits request affordances when tenant policy applies corrections directly", () => {
    const staffProjected = projectContributionDetailForViewer(
      makeDetail(),
      REQUEST_CAPABLE_STAFF,
      { approvalPolicy: NO_APPROVAL_POLICY },
    );

    // A request-only viewer would be rejected by the operations route under
    // no_approval_required, so no request entries are offered (#270 gap 2).
    expect(
      staffProjected.actionAvailability.some(
        (entry) =>
          entry.actionType === "amount_correction" ||
          entry.actionType === "fund_correction",
      ),
    ).toBe(false);

    const operatorProjected = projectContributionDetailForViewer(
      makeDetail(),
      ["contributions.use_provider_actions"],
      { approvalPolicy: NO_APPROVAL_POLICY },
    );

    expect(
      operatorProjected.actionAvailability.some(
        (entry) =>
          entry.actionType === "amount_correction" ||
          entry.actionType === "fund_correction",
      ),
    ).toBe(false);
  });

  it("keeps the revision fingerprint identical across viewer and policy projections", () => {
    const detail = makeDetail();

    const staffProjected = projectContributionDetailForViewer(
      detail,
      REQUEST_CAPABLE_STAFF,
    );

    const operatorProjected = projectContributionDetailForViewer(
      detail,
      ["contributions.use_provider_actions"],
      { approvalPolicy: NO_APPROVAL_POLICY },
    );

    // The viewer/policy-scoped entries are appended after the revision is
    // computed; they must never feed the optimistic-concurrency fingerprint.
    expect(staffProjected.revision).toBe(detail.revision);
    expect(operatorProjected.revision).toBe(detail.revision);
  });

  it("exposes provider proof, the stored record id and dashboard links to authorized operators (AL-2681 part C-3: the live links come from the organization's stored live key)", () => {
    const projected = projectContributionDetailForViewer(makeDetail(), [
      "contributions.use_provider_actions",
      "contributions.request_corrections",
    ]);

    expect(projected.providerProof).toMatchObject({
      paymentIntentId: "pi_proof",
      chargeId: "ch_proof",
      refundIds: ["re_proof_1", "re_proof_2"],
      dashboardUrls: {
        paymentIntent:
          "https://dashboard.stripe.com/acct_Finance/payments/pi_proof",
        charge: "https://dashboard.stripe.com/acct_Finance/charges/ch_proof",
      },
    });
    expect(projected.stagedGift?.twentyRecordId).toBe("twenty-staged");
    expect(projected).not.toHaveProperty("crm");
    expect(projected.payment.stripe.refundIds).toEqual([
      "re_proof_1",
      "re_proof_2",
    ]);
  });

  it.each([true, false])(
    "uses the frozen account and gift mode (live %s)",
    (livemode) => {
      const detail = makeDetail({ livemode });

      const projected = projectContributionDetailForViewer(detail, [
        "contributions.use_provider_actions",
      ]);

      const base = `https://dashboard.stripe.com/acct_Finance${livemode ? "" : "/test"}`;

      expect(projected.providerProof?.dashboardUrls).toEqual({
        paymentIntent: `${base}/payments/pi_proof`,
        charge: `${base}/charges/ch_proof`,
      });
    },
  );

  it.each([{ livemode: null }, { providerAccountRef: null }])(
    "keeps proof without generating an unscoped link",
    (change) => {
      const projected = projectContributionDetailForViewer(makeDetail(change), [
        "contributions.use_provider_actions",
      ]);

      expect(projected.providerProof?.paymentIntentId).toBe("pi_proof");
      expect(projected.providerProof?.dashboardUrls).toEqual({
        paymentIntent: null,
        charge: null,
      });
    },
  );

  it("links the charge-only dashboard (AL-2681 part C-3: the live link comes from the stored live key)", () => {
    const detail = makeDetail();
    detail.payment.stripe.paymentIntentId = null;
    detail.payment.stripe.chargeId = "ch_only";

    const projected = projectContributionDetailForViewer(detail, [
      "contributions.use_provider_actions",
      "contributions.request_corrections",
    ]);

    expect(projected.providerProof?.dashboardUrls).toMatchObject({
      paymentIntent: null,
      charge: "https://dashboard.stripe.com/acct_Finance/charges/ch_only",
    });
  });

  it("keeps provider proof visible without request capability", () => {
    const projected = projectContributionDetailForViewer(makeDetail(), [
      "contributions.use_provider_actions",
    ]);

    expect(projected.providerProof?.paymentIntentId).toBe("pi_proof");
  });

  describe("donor relink on an unlinked unposted line-based gift (ISM-20)", () => {
    function unlinkedReceivedDetail() {
      const detail = makeDetail({ donorId: null });

      detail.actionAvailability = buildContributionActionAvailability({
        stagedGift: {
          id: "staged-1",
          status: "received",
          receiptStatus: null,
          giftDate: "2026-12-01",
          paidAt: "2026-12-01T07:00:00+00:00",
        },
        donorId: null,
        paymentStatus: "completed",
        isLineBasedGift: true,
      });

      return detail;
    }

    function relinkEntry(viewerCapabilities: string[]) {
      return projectContributionDetailForViewer(
        unlinkedReceivedDetail(),
        viewerCapabilities,
      ).actionAvailability.find((entry) => entry.actionType === "donor_relink");
    }

    it("keeps donor relink for staff who can apply contribution corrections", () => {
      expect(
        relinkEntry([
          "contributions.view_detail",
          "contributions.apply_corrections",
        ]),
      ).toMatchObject({ actionType: "donor_relink", available: true });
    });

    it("hides donor relink from staff who can only request corrections", () => {
      expect(relinkEntry(REQUEST_CAPABLE_STAFF)).toBeUndefined();
    });

    it("hides donor relink from read-only viewers", () => {
      expect(relinkEntry(["contributions.view_detail"])).toBeUndefined();
    });
  });
});
