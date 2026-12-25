import { describe, expect, it } from "vitest";

import { deriveGiftHistoryRows } from "@asym/api/admin/crm/gift-history-row-model";

import type {
  CrmGiftHistoryFiltersSortSettings,
  CrmGiftHistoryRow,
  SharedContributionRowFields,
} from "@asym/database/types";

const defaultFiltersSort: CrmGiftHistoryFiltersSortSettings = {
  sortField: "giftDate",
  sortDirection: "desc",
  paymentStatus: "all",
  issue: "all",
};

function giftRow({
  amountCents = 2500,
  correctionState = "none",
  crmPostStatus = "posted",
  giftDate = "2026-01-15",
  id,
  paymentStatus = "completed",
}: {
  amountCents?: number;
  correctionState?: SharedContributionRowFields["correctionState"];
  crmPostStatus?: SharedContributionRowFields["crmPostStatus"];
  giftDate?: string;
  id: string;
  paymentStatus?: SharedContributionRowFields["paymentStatus"];
}): CrmGiftHistoryRow {
  const shared = {
    donationId: id,
    amountCents,
    currencyCode: "USD",
    giftDate,
    donorId: "donor-1",
    donorName: "Alice Johnson",
    designationSummary: {
      fundId: "fund-1",
      fundName: "Clean Water Initiative",
      missionaryId: null,
      missionaryName: null,
      lineCount: 1,
    },
    paymentStatus,
    receiptStatus: "sent",
    crmPostStatus,
    refundState: "none",
    refundedAmountCents: 0,
    correctionState,
    recurringLinkState: "none",
  } satisfies SharedContributionRowFields;

  return {
    shared,
    id,
    donationId: id,
    stagedGiftId: null,
    amountCents,
    currencyCode: "USD",
    giftDate,
    paymentStatus,
    receiptStatus: shared.receiptStatus,
    crmPostStatus,
    refundState: shared.refundState,
    correctionState,
    twentyRecordId: null,
    fundId: shared.designationSummary.fundId,
    fundName: shared.designationSummary.fundName,
    missionaryId: shared.designationSummary.missionaryId,
    missionaryName: shared.designationSummary.missionaryName,
  };
}

describe("admin/crm/gift-history-row-model", () => {
  it("filters by payment status and sorts the remaining gifts", () => {
    const rows = [
      giftRow({
        id: "older-completed",
        amountCents: 3000,
        giftDate: "2026-01-01",
      }),
      giftRow({
        id: "newer-completed",
        amountCents: 1000,
        giftDate: "2026-03-01",
      }),
      giftRow({
        id: "refunded",
        amountCents: 2000,
        giftDate: "2026-02-01",
        paymentStatus: "refunded",
      }),
    ];

    const result = deriveGiftHistoryRows({
      gifts: rows,
      filtersSort: {
        ...defaultFiltersSort,
        sortField: "amountCents",
        sortDirection: "asc",
        paymentStatus: "completed",
      },
    });

    expect(result.map((row) => row.id)).toEqual([
      "newer-completed",
      "older-completed",
    ]);
  });

  it("finds a gift under its own payment status and no other", () => {
    const statuses = [
      "completed",
      "pending",
      "failed",
      "refunded",
      "reversed",
    ] as const;

    const gifts = statuses.map((paymentStatus) =>
      giftRow({ id: paymentStatus, paymentStatus }),
    );

    expect(
      statuses.map((paymentStatus) =>
        deriveGiftHistoryRows({
          gifts,
          filtersSort: { ...defaultFiltersSort, paymentStatus },
        }).map((gift) => gift.id),
      ),
    ).toEqual(statuses.map((paymentStatus) => [paymentStatus]));
  });

  it("reuses shared issue filters for the CRM gift history issue views", () => {
    const cleanGift = giftRow({ id: "clean" });

    const pendingCorrection = giftRow({
      id: "pending-correction",
      correctionState: "pending",
      crmPostStatus: "blocked",
    });

    const failedCrmPost = giftRow({
      id: "failed-crm-post",
      crmPostStatus: "failed",
    });

    const failedPayment = giftRow({
      id: "failed-payment",
      paymentStatus: "failed",
      crmPostStatus: "failed",
    });

    const gifts = [cleanGift, pendingCorrection, failedCrmPost, failedPayment];

    const pendingResult = deriveGiftHistoryRows({
      gifts,
      filtersSort: {
        ...defaultFiltersSort,
        issue: "pending_correction",
      },
    });

    const needsAttentionResult = deriveGiftHistoryRows({
      gifts,
      filtersSort: {
        ...defaultFiltersSort,
        issue: "needs_attention",
      },
    });

    expect(pendingResult.map((row) => row.id)).toEqual(["pending-correction"]);
    expect(needsAttentionResult.map((row) => row.id)).toEqual([
      "pending-correction",
      "failed-payment",
    ]);
    expect(
      deriveGiftHistoryRows({ gifts, filtersSort: defaultFiltersSort }),
    ).toContainEqual(failedCrmPost);
  });
});
