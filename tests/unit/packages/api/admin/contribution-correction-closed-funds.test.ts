import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendEmailMock, readTenantEmailSettingsMock } = vi.hoisted(() => ({
  sendEmailMock: vi.fn(),
  readTenantEmailSettingsMock: vi.fn(),
}));

vi.mock("@asym/email", () => ({ sendEmail: sendEmailMock }));
vi.mock("../../../../../packages/api/src/email/settings-store", () => ({
  readTenantEmailSettings: readTenantEmailSettingsMock,
}));
vi.mock("../../../../../packages/api/src/email/crypto", () => ({
  decryptResendApiKey: vi.fn(() => "re_decrypted"),
}));
vi.mock("@asym/lib/audit/logger", () => ({
  logSystemAuditEvent: vi.fn().mockResolvedValue(undefined),
}));

import {
  DONATION_ID,
  FUND_W,
  freshState,
  stub,
  TENANT_ID,
} from "./contribution-receipt-stub";
import { applyContributionCorrection } from "../../../../../packages/api/src/admin/contribution-operations/operations";

import type { State } from "./contribution-receipt-stub";

const FUND_CLOSED = "0d8f6a52-4f0e-4a77-9a55-1f3f2b6c0f11";
const FUND_HIDDEN = "0d8f6a52-4f0e-4a77-9a55-1f3f2b6c0f12";

function organizationFund(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    tenant_id: TENANT_ID,
    name: `Fund ${id.slice(-2)}`,
    missionary_id: null,
    fund_kind: "organization",
    system_purpose: null,
    is_active: true,
    public_visibility: "listed",
    goal_amount: null,
    start_date: null,
    end_date: null,
    ...overrides,
  };
}

function closedFundsState(donationFundId: string | null = null): State {
  return {
    ...freshState(false),
    donationMissionaryId: null,
    donationFundId,
    funds: [
      organizationFund(FUND_W),
      organizationFund(FUND_CLOSED, { is_active: false }),
      organizationFund(FUND_HIDDEN, { public_visibility: "hidden" }),
    ],
  };
}

function correctTo(
  state: State,
  actionType: "fund_correction" | "allocation_correction",
  payload: Record<string, unknown>,
) {
  return applyContributionCorrection({
    supabaseAdmin: stub(state),
    tenantId: TENANT_ID,
    contributionId: DONATION_ID,
    actionType,
    payload: { ...payload, receiptDelivery: { choice: "pdf" } },
    reason: "the gift went to the wrong fund",
    actorProfileId: "profile-1",
    sourceSurface: "contribution_hub",
    actorCapabilities: ["contributions.manage_receipts"],
  });
}

beforeEach(() => {
  sendEmailMock.mockReset();
  readTenantEmailSettingsMock.mockReset();
  readTenantEmailSettingsMock.mockResolvedValue({
    is_connected: false,
    resend_api_key_encrypted: null,
    default_from_email: null,
    default_from_name: null,
    reply_to_email: null,
  });
});

describe("AL-2681 WP8d PR 2: a legacy correction never chooses a closed or hidden fund as a new destination (R2)", () => {
  it.each([
    ["a closed fund", FUND_CLOSED],
    ["a hidden fund", FUND_HIDDEN],
  ])(
    "refuses moving a gift to %s with 400, before any write",
    async (_label, fundId) => {
      const state = closedFundsState(FUND_W);
      await expect(
        correctTo(state, "fund_correction", { fundId }),
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringMatching(/closed or hidden/),
      });
      expect(state.adjustments).toEqual([]);
    },
  );

  it("refuses a split that adds a hidden fund", async () => {
    const state = closedFundsState(FUND_W);
    await expect(
      correctTo(state, "allocation_correction", {
        designationLines: [
          { amountCents: 15_000, fundId: FUND_W },
          { amountCents: 10_000, fundId: FUND_HIDDEN },
        ],
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(state.adjustments).toEqual([]);
  });

  it("lets a gift move out of a closed fund into an open one", async () => {
    const state = closedFundsState(FUND_CLOSED);
    await correctTo(state, "fund_correction", { fundId: FUND_W });
    expect(state.adjustments).toHaveLength(1);
  });

  it("lets a split keep the gift's own closed fund", async () => {
    const state = closedFundsState(FUND_CLOSED);
    await correctTo(state, "allocation_correction", {
      designationLines: [
        { amountCents: 15_000, fundId: FUND_CLOSED },
        { amountCents: 10_000, fundId: FUND_W },
      ],
    });
    expect(state.adjustments).toHaveLength(1);
  });
});
