// @vitest-environment jsdom
import { z } from "zod";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY } from "@asym/database/hooks";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { ContributionDetailOverlay } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-overlay";
import { ContributionOperationShell } from "../../../../../apps/admin/app/(app)/contributions/operation-shell";
import { ADMIN_CONTRIBUTIONS_QUERY_KEY } from "../../../../../apps/admin/app/(app)/contributions/use-admin-contributions";
import {
  OPERATION_DEFINITIONS,
  RETURNED_GIFT_MESSAGE,
} from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { readActionBody } from "./contribution-action-answer-fixture";
import { fullContributionDetail } from "./contribution-detail-fixture";

import { toast } from "sonner";

const postedAction = z.looseObject({
  expectedStagedGiftUpdatedAt: z.string(),
  expectedRevision: z.string().optional(),
});

const DONATION_ID = "00000000-0000-4000-8000-000000000901";
const STAGED_GIFT_ID = "00000000-0000-4000-8000-000000000902";
const PAGE_UPDATED_AT = "2026-12-01T08:00:00.000000+00:00";

function makeDetailPayload(
  overrides: {
    revision?: string;
    updatedAt?: string;
    donorName?: string;
    stagedStatus?: string;
  } = {},
) {
  return {
    ...fullContributionDetail(DONATION_ID),
    id: DONATION_ID,
    tenantId: "tenant-1",
    revision: overrides.revision ?? "rev-page-1",
    isPostedLineBasedGift: false,
    shared: {
      donationId: DONATION_ID,
      amountCents: 10_000,
      currencyCode: "USD",
      giftDate: "2026-12-01",
      donorId: "donor-1",
      donorName: overrides.donorName ?? "Alice Donor",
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
      name: overrides.donorName ?? "Alice Donor",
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
        paymentIntentId: "pi_r5_1",
        chargeId: "ch_r5_1",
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
      status: overrides.stagedStatus ?? "needs_review",
      receiptStatus: "pending",
      crmPostStatus: null,
      reviewReason: "manual review",
      twentyRecordId: null,
      updatedAt: overrides.updatedAt ?? PAGE_UPDATED_AT,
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
    providerProof: null,
  };
}

describe("WP8b PR 2b R2 & R5 UI: page sends expectedStagedGiftUpdatedAt and refreshes on stale posting refusals", () => {
  let fetchDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    vi.spyOn(toast, "error");
    vi.spyOn(toast, "success");
    fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  });

  afterEach(() => {
    cleanup();
    getQueryClient().clear();
    const requests = vi.mocked(fetch).mock;
    vi.restoreAllMocks();

    if (fetchDescriptor) {
      Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "fetch");
    }

    for (const [url, init] of requests.calls) {
      const method = init?.method ?? "GET";

      if (
        !(
          method === "GET" &&
          url === `/api/admin/contribution-operations/${DONATION_ID}`
        ) &&
        !(
          method === "POST" &&
          url === "/api/admin/contribution-operations/actions"
        )
      ) {
        throw new Error("Unexpected contribution request");
      }
    }

    for (const result of requests.settledResults) {
      if (result.type === "rejected") {
        throw result.value;
      }
    }
  });

  it("sends expectedStagedGiftUpdatedAt on overlay Approve and refetches detail when another person changed the gift", async () => {
    const firstDetail = makeDetailPayload({ donorName: "Alice Donor" });
    firstDetail.actionAvailability.push({
      actionType: "resend_receipt",
      available: true,
      blockedReason: null,
      nextStep: null,
      riskLevel: "low",
    });
    let finish: (() => void) | undefined;
    let detailReads = 0;
    const actionBodies: ReturnType<typeof readActionBody>[] = [];

    const fetchMock = vi
      .fn()
      .mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.includes("/actions")) {
          const body = readActionBody(init);
          postedAction.parse(body);
          actionBodies.push(body);
          await new Promise<void>((resolve) => {
            finish = resolve;
          });

          return {
            ok: false,
            status: 409,
            json: async () => ({
              error:
                "Another person changed this gift since you loaded it. Reload the latest detail, review the changes, and try again.",
            }),
          };
        }

        detailReads += 1;

        return {
          ok: true,
          status: 200,
          json: async () => ({
            requestId: "req-recovery",
            contribution:
              detailReads === 1
                ? firstDetail
                : makeDetailPayload({
                    revision: "rev-page-2",
                    updatedAt: "2026-12-01T08:05:00.000000+00:00",
                    donorName: "Bob Relinked Donor",
                  }),
          }),
        };
      });

    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = render(
      <QueryProvider>
        <ContributionDetailOverlay
          donationId={DONATION_ID}
          sourceSurface="contribution_hub"
          onClose={vi.fn<() => void>()}
        />
      </QueryProvider>,
    );

    const approveButton = await view.findByRole(
      "button",
      { name: /approve/i },
      { timeout: 10_000 },
    );

    const sendReceipt = view.getByRole("button", { name: /send receipt/i });
    fireEvent.click(approveButton);
    fireEvent.click(
      within(await view.findByRole("alertdialog")).getByRole("button", {
        name: "Approve and post",
      }),
    );
    await waitFor(() => {
      expect(view.queryByRole("alertdialog")).toBeNull();
      expect(approveButton.getAttribute("tabindex")).toBeNull();
      expect(sendReceipt.getAttribute("tabindex")).toBe("-1");
    });
    expect(approveButton.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(approveButton);
    expect(view.queryByRole("alertdialog")).toBeNull();
    expect(actionBodies).toHaveLength(1);
    assert.isDefined(finish);
    finish();

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/another person changed this gift/i),
      );
    });
    expect(actionBodies[0]).toMatchObject({
      actionType: "approve_staged_gift",
      sourceSurface: "contribution_hub",
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      expectedStagedGiftUpdatedAt: PAGE_UPDATED_AT,
      expectedRevision: "rev-page-1",
    });

    await waitFor(() => {
      expect(detailReads).toBeGreaterThanOrEqual(2);
    });
  });

  it("sends expectedStagedGiftUpdatedAt from ContributionOperationShell on approve_staged_gift", async () => {
    const detail = makeDetailPayload();
    const actionBodies: ReturnType<typeof readActionBody>[] = [];

    const fetchMock = vi
      .fn()
      .mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.includes("/actions")) {
          const body = readActionBody(init);
          postedAction.parse(body);
          actionBodies.push(body);

          return {
            ok: true,
            status: 200,
            json: async () => ({
              result: {
                canonicalContribution: detail,
                auditEventId: "audit-1",
                taskIds: [],
              },
              requestId: "req-recovery",
            }),
          };
        }

        return {
          ok: true,
          status: 200,
          json: async () => ({
            contribution: detail,
            requestId: "req-recovery",
          }),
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
      expect(actionBodies).toHaveLength(1);
    });
    expect(actionBodies[0]?.expectedStagedGiftUpdatedAt).toBe(PAGE_UPDATED_AT);
    const [body] = actionBodies;
    assert.isDefined(body);
    expect(Object.keys(body)).toEqual([
      "actionType",
      "contributionId",
      "stagedGiftId",
      "sourceSurface",
      "reason",
      "confirmationToken",
      "expectedRevision",
      "expectedStagedGiftUpdatedAt",
      "idempotencyKey",
      "payload",
    ]);
  });

  it("invalidates the contributions list and needs-attention queries on a stale 409 from ContributionDetailOverlay", async () => {
    const invalidateSpy = vi.spyOn(getQueryClient(), "invalidateQueries");

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/actions")) {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: RETURNED_GIFT_MESSAGE }),
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({
          requestId: "req-stale-list",
          contribution: makeDetailPayload(),
        }),
      };
    });

    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = render(
      <QueryProvider>
        <ContributionDetailOverlay
          donationId={DONATION_ID}
          sourceSurface="contribution_hub"
          onClose={vi.fn<() => void>()}
        />
      </QueryProvider>,
    );

    const approveButton = await view.findByRole(
      "button",
      { name: /approve/i },
      { timeout: 10_000 },
    );

    fireEvent.click(approveButton);
    fireEvent.click(
      within(await view.findByRole("alertdialog")).getByRole("button", {
        name: "Approve and post",
      }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(RETURNED_GIFT_MESSAGE);
    });

    const invalidatedKeys = invalidateSpy.mock.calls.map(
      ([filters]) => filters?.queryKey,
    );

    expect(invalidatedKeys).toContainEqual(ADMIN_CONTRIBUTIONS_QUERY_KEY);
    expect(invalidatedKeys).toContainEqual(
      MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
    );
  });

  it("invalidates the contributions list and needs-attention queries on a stale 409 from ContributionOperationShell", async () => {
    const invalidateSpy = vi.spyOn(getQueryClient(), "invalidateQueries");
    const detail = makeDetailPayload();

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/actions")) {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: RETURNED_GIFT_MESSAGE }),
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({
          requestId: "req-stale-shell",
          contribution: detail,
        }),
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
      expect(view.getByText(RETURNED_GIFT_MESSAGE)).toBeTruthy();
    });

    const invalidatedKeys = invalidateSpy.mock.calls.map(
      ([filters]) => filters?.queryKey,
    );

    expect(invalidatedKeys).toContainEqual(ADMIN_CONTRIBUTIONS_QUERY_KEY);
    expect(invalidatedKeys).toContainEqual(
      MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
    );
  });
});
