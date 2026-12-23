// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { OPERATION_DEFINITIONS } from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { boneyardContributionsFixture } from "../../../../../apps/admin/app/(app)/contributions/data";
import { ContributionDetailSheet } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-sheet";
import { ContributionOperationShell } from "../../../../../apps/admin/app/(app)/contributions/operation-shell";
import { resolveGiftRowAction } from "../../../../../apps/admin/app/(app)/crm/gift-inline-action-controls";
import { getQueryClient, QueryProvider } from "@asym/database/providers";

import { fullContributionDetail } from "./contribution-detail-fixture";

import type { CrmGiftInlineActionEntry } from "@asym/database/types";

const DONATION_ID = "00000000-0000-4000-8000-000000000811";
const STAGED_GIFT_ID = "00000000-0000-4000-8000-000000000812";

function makeApproveDetail() {
  return {
    ...fullContributionDetail(DONATION_ID),
    id: DONATION_ID,
    tenantId: "tenant-1",
    revision: "rev-approve-1",
    shared: {
      donationId: DONATION_ID,
      amountCents: 10_000,
      currencyCode: "USD",
      giftDate: "2026-12-01",
      donorId: "donor-1",
      donorName: "Alice Donor",
      designationSummary: {
        fundId: "fund-1",
        fundName: "General Fund",
        missionaryId: null,
        missionaryName: null,
        lineCount: 1,
      },
      paymentStatus: "completed",
      receiptStatus: "pending",
      crmPostStatus: null,
      refundState: "none",
      refundedAmountCents: 0,
      correctionState: "none",
      recurringLinkState: "none",
    },
    donor: {
      id: "donor-1",
      profileId: null,
      name: "Alice Donor",
      email: "alice@example.test",
      phoneNumbers: [],
      location: null,
      organization: null,
    },
    gift: {
      date: "2026-12-01",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      source: "online",
      campaignId: null,
      pledgeId: null,
    },
    amount: {
      value: 10_000,
      gross: 10_000,
      net: null,
      fee: null,
      taxDeductible: 10_000,
      currency: "usd",
    },
    original: {
      amountCents: 10_000,
      fundId: "fund-1",
      missionaryId: null,
      paymentStatus: "completed",
    },
    payment: {
      type: "one_time",
      method: "card",
      status: "completed",
      lastFour: null,
      stripe: {
        paymentIntentId: "pi_1",
        chargeId: "ch_1",
        refundIds: [],
        replayContext: null,
      },
    },
    receipt: { status: "pending", statementStatus: null },
    refund: { status: "none", amount: 0, refundedAt: null },
    recurring: {
      isRecurring: false,
      interval: null,
      pledgeId: null,
      agreement: null,
      providerRecurrenceWithoutAgreement: false,
    },
    stagedGift: {
      id: STAGED_GIFT_ID,
      status: "needs_review",
      receiptStatus: "pending",
      crmPostStatus: null,
      reviewReason: "manual review",
      twentyRecordId: null,
    },
    crm: {
      postStatus: null,
      twentyRecordId: null,
      parent: { status: null, twentyRecordId: null, lastError: null },
      designationRecords: [],
      failedScopes: [],
      adapterLimitation: null,
    },
    actionAvailability: [
      {
        actionType: "approve_staged_gift",
        available: true,
        blockedReason: null,
        nextStep: null,
        riskLevel: "low",
      },
    ],
    auditEvents: [],
    corrections: [],
    correctionRequests: [],
    adjustments: [],
    receiptDelivery: null,
  };
}

describe("WP8b PR 2b Contradiction 3: approve_staged_gift is active in admin UI while external CRM retry stays retired", () => {
  let fetchDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  });

  afterEach(() => {
    cleanup();
    getQueryClient().clear();
    vi.restoreAllMocks();

    if (fetchDescriptor) {
      Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "fetch");
    }
  });

  function reviewSheet(
    onApprove: (stagedGiftId: string, contributionId: string) => void,
    {
      id = DONATION_ID,
      stagedGiftId = STAGED_GIFT_ID,
      revision = "rev-1",
      available = true,
    } = {},
  ) {
    const [first] = boneyardContributionsFixture;
    assert.isDefined(first);

    const contribution = {
      ...first,
      id,
      donorName: "Alice Donor",
      isAnonymous: false,
      shared: { ...first.shared, amountCents: 10_025, currencyCode: "USD" },
      stagedGiftId,
      stagedGiftStatus: "needs_review" as const,
      receiptSent: false,
    };

    return (
      <QueryProvider>
        <ContributionDetailSheet
          contribution={contribution}
          detailRevision={revision}
          onClose={vi.fn<() => void>()}
          onApproveStagedGift={onApprove}
          actionAvailability={[
            {
              actionType: "approve_staged_gift",
              available,
              blockedReason: null,
              nextStep: null,
              riskLevel: "low",
            },
          ]}
        />
      </QueryProvider>
    );
  }

  it("posts the reviewed gift only after explicit confirmation in the detail sheet", async () => {
    const onApprove =
      vi.fn<(stagedGiftId: string, contributionId: string) => void>();

    const view = render(reviewSheet(onApprove));

    const openReview = async () => {
      fireEvent.click(view.getByRole("button", { name: "Approve and post" }));
      expect(onApprove).not.toHaveBeenCalled();

      return within(
        await view.findByRole("alertdialog", { name: /approve and post/i }),
      );
    };

    const review = await openReview();
    expect(review.getByText(/Alice Donor/)).toBeTruthy();
    expect(review.getByText(/\$100\.25/)).toBeTruthy();
    expect(review.getByText(/ledger/i)).toBeTruthy();
    expect(review.getByText(/receipt number/i)).toBeTruthy();
    fireEvent.click(review.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    expect(onApprove).not.toHaveBeenCalled();

    const reopened = await openReview();
    fireEvent.click(reopened.getByRole("button", { name: "Approve and post" }));
    expect(onApprove).toHaveBeenCalledExactlyOnceWith(
      STAGED_GIFT_ID,
      DONATION_ID,
    );
  });

  it.each([
    ["contribution", { id: "00000000-0000-4000-8000-000000000813" }],
    ["staged gift", { stagedGiftId: "00000000-0000-4000-8000-000000000814" }],
    ["revision", { revision: "rev-2" }],
    ["availability", { available: false }],
  ] as const)(
    "discards an open confirmation when the %s changes",
    async (_field, change) => {
      const onApprove = vi.fn<() => void>();
      const view = render(reviewSheet(onApprove));
      fireEvent.click(view.getByRole("button", { name: "Approve and post" }));
      await view.findByRole("alertdialog");

      view.rerender(reviewSheet(onApprove, change));
      expect(view.queryByRole("alertdialog")).toBeNull();
      view.rerender(reviewSheet(onApprove));
      expect(view.queryByRole("alertdialog")).toBeNull();
      expect(onApprove).not.toHaveBeenCalled();
    },
  );

  it("submits approve_staged_gift from ContributionOperationShell instead of blocking it as retired CRM posting", async () => {
    const detail = makeApproveDetail();

    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/actions")) {
        return {
          ok: true,
          json: async () => ({
            result: {
              canonicalContribution: detail,
              auditEventId: "audit-1",
              taskIds: [],
            },
            requestId: "req-approve",
          }),
        };
      }

      return {
        ok: true,
        json: async () => ({ contribution: detail, requestId: "req-approve" }),
      };
    });

    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = render(
      <QueryProvider>
        <ContributionOperationShell
          open
          onClose={vi.fn<() => void>()}
          operation={OPERATION_DEFINITIONS.approve_staged_gift}
          donationId={DONATION_ID}
          sourceSurface="donor_crm_record"
        />
      </QueryProvider>,
    );

    const submit = await view.findByRole(
      "button",
      { name: "Approve and post gift" },
      { timeout: 10_000 },
    );

    fireEvent.click(submit);

    await waitFor(() => {
      expect(fetchMock.mock.calls.map(([url]) => url)).toContainEqual(
        expect.stringContaining("/actions"),
      );
    });
  });

  it("keeps approve_staged_gift selectable in GiftInlineActionControls", () => {
    const entries: CrmGiftInlineActionEntry[] = [
      {
        actionType: "approve_staged_gift",
        available: true,
        blockedReason: null,
        nextStep: null,
        riskLevel: "low",
      },
      {
        actionType: "resend_receipt",
        available: true,
        blockedReason: null,
        nextStep: null,
        riskLevel: "low",
      },
    ];

    const { resolved } = resolveGiftRowAction(
      { nextBestActionType: "approve_staged_gift", entries },
      undefined,
    );

    expect(resolved.actionType).toBe("approve_staged_gift");
  });
});
