import { describe, expect, it } from "vitest";

import {
  assertCanDecideCorrectionRequest,
  canDecideCorrectionRequest,
  resolveCorrectionApprovalPolicy,
} from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import {
  assertReceiptSnapshotPdfCapability,
  computeReceiptAffectedFields,
  holdsReceiptSnapshotPdfCapability,
  resolveTenantReceiptDeliveryPolicy,
} from "../../../../../packages/api/src/admin/contribution-operations/receipt-delivery";

const MANAGE_RECEIPTS = "contributions.manage_receipts";

describe("admin/contribution-operations/receipt-delivery", () => {
  it("resolves conservative tenant policy defaults", () => {
    const policy = resolveTenantReceiptDeliveryPolicy(null);

    expect(policy).toEqual({
      defaultChoice: "email",
      allowDefer: true,
      deferReasonRequired: true,
      requireDeliveryAction: false,
      emailCapability: MANAGE_RECEIPTS,
      pdfCapability: MANAGE_RECEIPTS,
    });
  });

  it("computes which receipt fields a correction changes", () => {
    expect(computeReceiptAffectedFields({ amountCents: 20_000 })).toEqual([
      "amount",
    ]);
    expect(
      computeReceiptAffectedFields({ fundId: "fund-2" }).includes(
        "designation",
      ),
    ).toBe(true);
    expect(
      computeReceiptAffectedFields({
        designationLines: [
          {
            id: "l1",
            amountCents: 1,
            fundId: "f",
            missionaryId: null,
            memo: null,
          },
        ],
      }),
    ).toEqual(["designation"]);
    expect(computeReceiptAffectedFields({})).toEqual([]);
  });

  it("gates receipt PDF visibility by the tenant-configured capability", () => {
    const policy = resolveTenantReceiptDeliveryPolicy(null);

    expect(
      holdsReceiptSnapshotPdfCapability({
        policy,
        viewerCapabilities: [MANAGE_RECEIPTS],
      }),
    ).toBe(true);
    expect(
      holdsReceiptSnapshotPdfCapability({
        policy,
        viewerCapabilities: ["contributions.view_detail"],
      }),
    ).toBe(false);
    expect(() =>
      assertReceiptSnapshotPdfCapability({
        policy,
        viewerCapabilities: ["contributions.view_detail"],
      }),
    ).toThrowError(/manage_receipts/);
  });
});

describe("canDecideCorrectionRequest", () => {
  const APPROVE = "contributions.approve_corrections";

  it("stays in parity with assertCanDecideCorrectionRequest", () => {
    const separationPolicy = resolveCorrectionApprovalPolicy(null);

    const oneApproverPolicy = resolveCorrectionApprovalPolicy({
      ownership_mode: "one_approver",
    });

    const cases = [
      {
        policy: separationPolicy,
        request: { requestedByProfileId: "profile-1" },
        deciderProfileId: "profile-2",
        deciderCapabilities: [APPROVE],
      },
      {
        policy: separationPolicy,
        request: { requestedByProfileId: "profile-1" },
        deciderProfileId: "profile-1",
        deciderCapabilities: [APPROVE],
      },
      {
        policy: separationPolicy,
        request: { requestedByProfileId: "profile-1" },
        deciderProfileId: "profile-2",
        deciderCapabilities: [],
      },
      {
        policy: separationPolicy,
        request: { requestedByProfileId: null },
        deciderProfileId: "profile-1",
        deciderCapabilities: [APPROVE],
      },
      {
        policy: separationPolicy,
        request: { requestedByProfileId: "profile-1" },
        deciderProfileId: null,
        deciderCapabilities: [APPROVE],
      },
      {
        policy: oneApproverPolicy,
        request: { requestedByProfileId: "profile-1" },
        deciderProfileId: "profile-1",
        deciderCapabilities: [APPROVE],
      },
    ];

    for (const input of cases) {
      let assertionAllows = true;

      try {
        assertCanDecideCorrectionRequest(input);
      } catch {
        assertionAllows = false;
      }

      expect(canDecideCorrectionRequest(input)).toBe(assertionAllows);
    }
  });

  it("blocks self-approval only under separation of duties", () => {
    const selfDecision = {
      request: { requestedByProfileId: "profile-1" },
      deciderProfileId: "profile-1",
      deciderCapabilities: [APPROVE],
    };

    expect(
      canDecideCorrectionRequest({
        ...selfDecision,
        policy: resolveCorrectionApprovalPolicy(null),
      }),
    ).toBe(false);
    expect(
      canDecideCorrectionRequest({
        ...selfDecision,
        policy: resolveCorrectionApprovalPolicy({
          ownership_mode: "one_approver",
        }),
      }),
    ).toBe(true);
  });
});
