import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getAdminClient: vi.fn(),
  createRequestSessionClient: vi.fn(),
  requestCarriesSupabaseSession: vi.fn(),
  isE2EAuthBypassEnabled: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@asym/auth/context")>();

  return {
    ...actual,
    getAuthContext: routeMocks.getAuthContext,
  };
});

vi.mock("@asym/auth/e2e-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@asym/auth/e2e-auth")>();

  return {
    ...actual,
    isE2EAuthBypassEnabled: routeMocks.isE2EAuthBypassEnabled,
  };
});

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: routeMocks.getAdminClient,
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  () => ({
    createRequestSessionClient: routeMocks.createRequestSessionClient,
    requestCarriesSupabaseSession: routeMocks.requestCarriesSupabaseSession,
  }),
);

import { loadSharedContributionRowInputs } from "../../../../../packages/api/src/admin/contribution-shared/row-inputs";
import { GET as contributionsGET } from "../../../../../packages/api/src/admin/contributions";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

const donation = {
  id: "gift",
  donor_id: "donor",
  currency: "usd",
  status: "completed",
  intake_format: "line_based",
  amount: 10_000,
  fund_id: null,
  missionary_id: null,
};

const line = {
  line_number: 1,
  fund_id: "fund",
  fund_name: "Current designation",
  missionary_id: "worker",
  worker_public_name: null,
  amount: "6500",
  is_fee_cover: false,
};

const projection = {
  donation_id: "gift",
  correction_state: "applied",
  line_count: 1,
  lines: [line],
};

function page(
  data: unknown,
  error: { message: string } | null = null,
  header = true,
) {
  const client = strictTableClient({
    contribution_corrections: [],
    contribution_correction_requests: [],
    contribution_adjustments: [],
    staged_gift_allocations: [],
    posted_gifts: [
      { tenant_id: header ? "a" : "b", donation_id: "gift", id: "posted" },
      { tenant_id: "a", donation_id: "second", id: "posted2" },
      { tenant_id: "a", donation_id: "off-page", id: "posted3" },
      { tenant_id: "b", donation_id: "foreign", id: "posted4" },
    ],
    funds: [
      { tenant_id: "a", id: "fund", name: "Old name", missionary_id: "worker" },
      { tenant_id: "b", id: "fund", name: "Foreign name" },
    ],
  });

  const rpc = vi.fn(async () => ({ data, error }));

  const input = {
    tenantId: "a",
    donations: [
      donation,
      { ...donation, id: "second" },
      { ...donation, id: "legacy", intake_format: "legacy_header" },
      { ...donation, id: "staged" },
    ],
    stagedGifts: [
      { id: "one", donation_id: "gift", status: "posted" },
      { id: "two", donation_id: "second", status: "refunded" },
      { id: "three", donation_id: "staged", status: "received" },
    ],
    readMissionaryLabels: async () => new Map([["worker", "Private name"]]),
    postedClient: { rpc },
  };

  return {
    rpc,
    load: () => loadSharedContributionRowInputs(client as never, input),
  };
}

const second = {
  ...projection,
  donation_id: "second",
  correction_state: "none",
  lines: [{ ...line, amount: 0 }],
};

describe("staff posted contribution rows", () => {
  it("loads the visible posted keys in one call, keeps zero, and respects an intentionally absent public worker name", async () => {
    const { load, rpc } = page([second, projection]);
    const result = await load();
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "staff_posted_contribution_rows",
      {
        p_tenant_id: "a",
        p_donation_ids: ["gift", "second"],
      },
    );
    expect(
      result.effectiveByDonationId.get("second")?.effective.amountCents,
    ).toBe(0);
    expect(result.designationSetByDonationId.get("gift")?.lines).toMatchObject([
      {
        fundId: "fund",
        fundName: "Current designation",
        missionaryId: "worker",
        missionaryName: null,
        amountCents: 6500,
      },
    ]);
    expect(
      result.effectiveByDonationId.get("legacy")?.effective.amountCents,
    ).toBe(10_000);
    expect(
      result.effectiveByDonationId.get("staged")?.effective.amountCents,
    ).toBe(10_000);
    expect(result.correctionsByDonationId.get("gift")).toEqual([
      { status: "applied" },
    ]);
    expect(result.correctionsByDonationId.get("second")).toBeUndefined();
    expect([...result.postedDonationIds]).toEqual(["gift", "second"]);
  });

  it("propagates pending posted correction status and split lines with a single fee line", async () => {
    const splitProjection = {
      donation_id: "gift",
      correction_state: "pending",
      line_count: 3,
      lines: [
        { ...line, line_number: 1, amount: 4800, fund_name: "General support" },
        {
          ...line,
          line_number: 2,
          amount: 3200,
          fund_id: "fund-2",
          fund_name: "Worker fund",
          worker_public_name: "Public Worker",
        },
        {
          ...line,
          line_number: 3,
          amount: 300,
          fund_id: "fee-fund",
          fund_name: "Fee cover",
          missionary_id: null,
          worker_public_name: null,
          is_fee_cover: true,
        },
      ],
    };

    const { load } = page([second, splitProjection]);
    const result = await load();
    expect(
      result.effectiveByDonationId.get("gift")?.effective.amountCents,
    ).toBe(8300);
    expect(result.correctionsByDonationId.get("gift")).toEqual([
      { status: "pending" },
    ]);
    expect(result.designationSetByDonationId.get("gift")?.lines).toMatchObject([
      { amountCents: 4800, fundName: "General support", missionaryName: null },
      {
        amountCents: 3200,
        fundName: "Worker fund",
        missionaryName: "Public Worker",
      },
      { amountCents: 300, fundName: "Fee cover", missionaryName: null },
    ]);
  });

  it.each([
    ["missing gift", [second]],
    ["empty lines", [second, { ...projection, lines: [] }]],
    ["incomplete split", [second, { ...projection, line_count: 2 }]],
    [
      "repeated line",
      [second, { ...projection, line_count: 2, lines: [line, line] }],
    ],
    [
      "repeated fee",
      [
        second,
        {
          ...projection,
          line_count: 3,
          lines: [
            line,
            { ...line, line_number: 2, is_fee_cover: true },
            { ...line, line_number: 3, is_fee_cover: true },
          ],
        },
      ],
    ],
    ["repeated gift", [second, second]],
    ["unexpected gift", [second, { ...projection, donation_id: "foreign" }]],
    [
      "unknown status",
      [second, { ...projection, correction_state: "unknown" }],
    ],
    [
      "invalid amount",
      [second, { ...projection, lines: [{ ...line, amount: null }] }],
    ],
  ])("refuses stale intake on %s", async (_, data) => {
    await expect(page(data).load()).rejects.toMatchObject({ status: 500 });
  });

  it("propagates a failed posted read", async () => {
    await expect(
      page(null, { message: "unavailable" }).load(),
    ).rejects.toMatchObject({ status: 500 });
  });

  it("does not substitute intake when the stage is posted and the tenant has no matching header", async () => {
    await expect(page([second], null, false).load()).rejects.toMatchObject({
      status: 500,
    });
  });
});

describe("GET /api/admin/contributions posted rows session routing", () => {
  const tenantId = "11111111-1111-4111-8111-111111111111";
  const assignmentId = "22222222-2222-4222-8222-222222222222";
  const userId = "33333333-3333-4333-8333-333333333333";
  const donationId = "44444444-4444-4444-8444-444444444444";
  const postedGiftId = "55555555-5555-4555-8555-555555555555";
  const stagedGiftId = "66666666-6666-4666-8666-666666666666";
  const fundId = "77777777-7777-4777-8777-777777777777";
  const donorId = "88888888-8888-4888-8888-888888888888";

  function staffContext() {
    return {
      userId,
      email: null,
      tenantId,
      role: "staff",
      memberships: [
        {
          tenantId,
          role: "staff",
          staffRole: "finance",
          isTenantAdmin: false,
          isActive: true,
        },
      ],
      assignment: {
        assignmentId,
        userId,
        tenantId,
        membershipRole: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
        revision: "2026-11-19T00:00:00Z",
      },
      assignmentDenial: null,
      profileId: userId,
      isAuthenticated: true,
    };
  }

  function makeAdminClient() {
    const base = strictTableClient({
      donations: [
        {
          id: donationId,
          tenant_id: tenantId,
          donor_id: donorId,
          missionary_id: null,
          fund_id: null,
          amount: 10_000,
          currency: "usd",
          status: "completed",
          donation_type: "one_time",
          payment_method: "card",
          is_recurring: false,
          recurring_interval: null,
          notes: null,
          stripe_payment_intent_id: "pi_posted_1",
          gift_date: "2026-10-01T12:00:00Z",
          campaign_id: null,
          pledge_id: null,
          processed_at: "2026-10-01T12:00:00Z",
          completed_at: "2026-10-01T12:00:00Z",
          failed_at: null,
          error_code: null,
          error_message: null,
          stripe_charge_id: "ch_posted_1",
          refunded_at: null,
          refund_amount: 3_500,
          source: "online",
          intake_format: "line_based",
          created_at: "2026-10-01T12:00:00Z",
          updated_at: "2026-10-01T12:00:00Z",
        },
      ],
      donors: [
        {
          id: donorId,
          tenant_id: tenantId,
          party_id: null,
          name: "Clara Barton",
          email: "clara@example.test",
          phone: null,
          type: "individual",
          location: null,
          organization: null,
          notes: null,
        },
      ],
      staged_gifts: [
        {
          id: stagedGiftId,
          tenant_id: tenantId,
          donation_id: donationId,
          fund_id: null,
          missionary_id: null,
          status: "posted",
          review_reason: null,
          receipt_status: "sent",
          receipt_send_log_id: null,
          crm_post_status: "posted",
        },
      ],
      posted_gifts: [
        {
          id: postedGiftId,
          tenant_id: tenantId,
          donation_id: donationId,
        },
      ],
      posted_gift_lines: [
        {
          id: "99999999-9999-4999-8999-999999999999",
          tenant_id: tenantId,
          posted_gift_id: postedGiftId,
        },
      ],
      posted_gift_entries: [
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          tenant_id: tenantId,
          posted_gift_id: postedGiftId,
          entry_kind: "correction_delta",
        },
      ],
      contribution_corrections: [],
      contribution_correction_requests: [],
      contribution_adjustments: [],
      staged_gift_allocations: [],
      funds: [
        {
          id: fundId,
          tenant_id: tenantId,
          name: "Clean Water",
          missionary_id: null,
          goal_amount: null,
          start_date: null,
          end_date: null,
          system_purpose: null,
          fund_kind: "general",
        },
      ],
    });

    const adminRpc = vi.fn((fn: string) => {
      if (fn === "line_based_gift_lines") {
        const page = {
          order: () => page,
          range: async () => ({
            data: [
              {
                donation_id: donationId,
                line_number: 1,
                fund_id: fundId,
                fund_name: "Clean Water",
                missionary_id: null,
                worker_public_name: null,
                is_fee_cover: false,
                amount: 6_500,
              },
            ],
            error: null,
          }),
        };

        return page;
      }

      return Promise.resolve({
        data: null,
        error: {
          message:
            "permission denied for function staff_posted_contribution_rows",
        },
      });
    });

    return {
      adminRpc,
      client: {
        from(table: string) {
          const query = base.from(table);

          if (table !== "donations") {
            return query;
          }

          const wrapped = Object.assign(query, {
            or() {
              return wrapped;
            },
          });

          return wrapped;
        },
        rpc: adminRpc,
      },
    };
  }

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("uses the caller-scoped staff_posted_contribution_rows RPC for real Supabase sessions", async () => {
    const { client, adminRpc } = makeAdminClient();

    const sessionRpc = vi.fn(async () => ({
      data: [
        {
          donation_id: donationId,
          correction_state: "applied",
          line_count: 1,
          lines: [
            {
              line_number: 1,
              fund_id: fundId,
              fund_name: "Clean Water",
              missionary_id: null,
              worker_public_name: null,
              is_fee_cover: false,
              amount: 6_500,
            },
          ],
        },
      ],
      error: null,
    }));

    routeMocks.getAdminClient.mockReturnValue({ client, error: null });
    routeMocks.getAuthContext.mockResolvedValue(staffContext());
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
    routeMocks.isE2EAuthBypassEnabled.mockReturnValue(false);
    routeMocks.createRequestSessionClient.mockResolvedValue({
      rpc: sessionRpc,
    });

    const response = await contributionsGET(
      new NextRequest("http://localhost:3030/api/admin/contributions"),
    );

    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      rows: Array<{
        id: string;
        shared: { amountCents: number; correctionState: string };
      }>;
    };

    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]?.shared).toMatchObject({
      amountCents: 6_500,
      correctionState: "applied",
    });
    expect(sessionRpc).toHaveBeenCalledExactlyOnceWith(
      "staff_posted_contribution_rows",
      {
        p_tenant_id: tenantId,
        p_donation_ids: [donationId],
      },
    );
    expect(adminRpc).not.toHaveBeenCalled();
  });

  it("reads posted line-based contribution rows through the tenant-scoped fallback for an admitted local synthetic E2E staff session", async () => {
    const { client, adminRpc } = makeAdminClient();
    routeMocks.getAdminClient.mockReturnValue({ client, error: null });
    routeMocks.getAuthContext.mockResolvedValue(staffContext());
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(false);
    routeMocks.isE2EAuthBypassEnabled.mockReturnValue(true);

    const response = await contributionsGET(
      new NextRequest("http://localhost:3030/api/admin/contributions"),
    );

    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      rows: Array<{
        id: string;
        shared: { amountCents: number; correctionState: string };
      }>;
    };

    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]?.shared).toMatchObject({
      amountCents: 6_500,
      correctionState: "applied",
    });
    expect(routeMocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(adminRpc).not.toHaveBeenCalledWith(
      "staff_posted_contribution_rows",
      expect.anything(),
    );
  });

  it("fails closed when there is no Supabase session and E2E bypass is not enabled", async () => {
    const { client, adminRpc } = makeAdminClient();
    routeMocks.getAdminClient.mockReturnValue({ client, error: null });
    routeMocks.getAuthContext.mockResolvedValue(staffContext());
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(false);
    routeMocks.isE2EAuthBypassEnabled.mockReturnValue(false);

    const response = await contributionsGET(
      new NextRequest("http://localhost:3030/api/admin/contributions"),
    );

    expect(response.status).toBe(500);
    expect(routeMocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(adminRpc).not.toHaveBeenCalledWith(
      "staff_posted_contribution_rows",
      expect.anything(),
    );
  });
});
