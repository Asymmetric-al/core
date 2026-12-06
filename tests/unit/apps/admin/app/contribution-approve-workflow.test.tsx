// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OPERATION_DEFINITIONS } from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { isContributionCrmPostingSupported } from "../../../../../packages/api/src/admin/contribution-operations/crm-retry-support";
import { boneyardContributionsFixture } from "../../../../../apps/admin/app/(app)/contributions/data";
import { ContributionDetailSheet } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-sheet";
import { ContributionOperationShell } from "../../../../../apps/admin/app/(app)/contributions/operation-shell";
import {
  pinnableGiftRowActionEntries,
  resolveGiftRowAction,
} from "../../../../../apps/admin/app/(app)/crm/gift-inline-action-controls";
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
      {
        actionType: "retry_staged_gift",
        available: false,
        blockedReason: "CRM posting is retired.",
        nextStep: "Historical only.",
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

  it("renders the Approve button in ContributionDetailSheet when approve_staged_gift is available", () => {
    expect(isContributionCrmPostingSupported()).toBe(false);
    const onApprove = vi.fn();
    const contribution = {
      ...boneyardContributionsFixture[0]!,
      stagedGiftId: STAGED_GIFT_ID,
      stagedGiftStatus: "needs_review" as const,
      receiptSent: false,
    };

    const view = render(
      <QueryProvider>
        <ContributionDetailSheet
          contribution={contribution}
          onClose={vi.fn()}
          onApproveStagedGift={onApprove}
          actionAvailability={[
            {
              actionType: "approve_staged_gift",
              available: true,
              blockedReason: null,
              nextStep: null,
              riskLevel: "low",
            },
            {
              actionType: "retry_staged_gift",
              available: true,
              blockedReason: null,
              nextStep: null,
              riskLevel: "low",
            },
          ]}
        />
      </QueryProvider>,
    );

    const approveButton = view.getByRole("button", { name: /approve/i });
    expect(approveButton).toBeTruthy();
    expect(view.queryByRole("button", { name: /retry posting/i })).toBeNull();
    fireEvent.click(approveButton);
    expect(onApprove).toHaveBeenCalledOnce();
  });

  it("submits approve_staged_gift from ContributionOperationShell instead of blocking it as retired CRM posting", async () => {
    const detail = makeApproveDetail();
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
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
          onClose={vi.fn()}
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
      expect(
        fetchMock.mock.calls.some(
          ([url]) => typeof url === "string" && url.includes("/actions"),
        ),
      ).toBe(true);
    });
  });

  it("keeps approve_staged_gift pinnable and selectable in GiftInlineActionControls while keeping retry_staged_gift retired", () => {
    const entries: CrmGiftInlineActionEntry[] = [
      {
        actionType: "approve_staged_gift",
        available: true,
        blockedReason: null,
        nextStep: null,
        riskLevel: "low",
      },
      {
        actionType: "retry_staged_gift",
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

    expect(
      pinnableGiftRowActionEntries(entries, false).map(
        (entry) => entry.actionType,
      ),
    ).toEqual(["approve_staged_gift", "resend_receipt"]);

    const { resolved } = resolveGiftRowAction(
      { nextBestActionType: "approve_staged_gift", entries },
      undefined,
    );
    expect(resolved.actionType).toBe("approve_staged_gift");
  });
});
