import { describe, expect, it } from "vitest";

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
    ).toThrow(/manage_receipts/);
  });
});
