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
  FUND_OTHER,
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

  it.each([
    ["moved back into it", "fund_correction"],
    ["split back into it", "allocation_correction"],
  ] as const)(
    "takes the gift's own fund as where it sits now: split out of a fund that is then closed, it cannot be %s",
    async (_label, actionType) => {
      const state = closedFundsState(FUND_CLOSED);
      state.funds = [
        ...state.funds.map((fund) =>
          fund.id === FUND_CLOSED ? { ...fund, is_active: true } : fund,
        ),
        organizationFund(FUND_OTHER),
      ];
      await correctTo(state, "allocation_correction", {
        designationLines: [
          { amountCents: 15_000, fundId: FUND_W },
          { amountCents: 10_000, fundId: FUND_OTHER },
        ],
      });
      expect(state.adjustments).toHaveLength(1);

      state.funds = state.funds.map((fund) =>
        fund.id === FUND_CLOSED ? { ...fund, is_active: false } : fund,
      );
      await expect(
        correctTo(
          state,
          actionType,
          actionType === "fund_correction"
            ? { fundId: FUND_CLOSED }
            : {
                designationLines: [
                  { amountCents: 15_000, fundId: FUND_CLOSED },
                  { amountCents: 10_000, fundId: FUND_W },
                ],
              },
        ),
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringMatching(/closed or hidden/),
      });
      expect(state.adjustments).toHaveLength(1);
    },
  );

  async function splitOutOfFund(fundUnavailable: Record<string, unknown>) {
    const state = closedFundsState(FUND_CLOSED);
    state.funds = [
      ...state.funds.map((fund) =>
        fund.id === FUND_CLOSED
          ? { ...fund, is_active: true, public_visibility: "listed" }
          : fund,
      ),
      organizationFund(FUND_OTHER),
    ];
    await correctTo(state, "allocation_correction", {
      designationLines: [
        { amountCents: 15_000, fundId: FUND_W },
        { amountCents: 10_000, fundId: FUND_OTHER },
      ],
    });
    expect(state.adjustments).toHaveLength(1);
    state.funds = state.funds.map((fund) =>
      fund.id === FUND_CLOSED ? { ...fund, ...fundUnavailable } : fund,
    );

    return state;
  }

  it.each([
    ["closed", { is_active: false }],
    ["hidden", { public_visibility: "hidden" }],
  ] as const)(
    "names the gift's effective fund as the destination when a correction leaves it no lines: split out of a fund then %s, clearing the lines is refused",
    async (_label, fundUnavailable) => {
      const state = await splitOutOfFund(fundUnavailable);
      await expect(
        correctTo(state, "allocation_correction", { designationLines: [] }),
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringMatching(/closed or hidden/),
      });
      expect(state.adjustments).toHaveLength(1);
    },
  );

  it("lets a gift split out of a fund that is still open have its lines cleared", async () => {
    const state = await splitOutOfFund({});
    await correctTo(state, "allocation_correction", { designationLines: [] });
    expect(state.adjustments).toHaveLength(2);
  });

  it("lets a gift with no lines, sitting in a closed fund, have its lines cleared: nothing changes for it", async () => {
    const state = closedFundsState(FUND_CLOSED);
    await correctTo(state, "allocation_correction", { designationLines: [] });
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
