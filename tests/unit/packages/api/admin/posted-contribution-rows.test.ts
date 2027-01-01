import { scopedClient, serviceClient } from "./staff-clients";
import { staffRequests } from "./staff-requests";
import { strictReadFetch } from "./organization-funds-fixture";
import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "@asym/auth/e2e-auth";
import { COUNTED_INTAKE_FILTER } from "../../../../../packages/api/src/shared/line-based-gifts";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { onTestFinished, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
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
  const tables = {
    contribution_corrections: [],
    contribution_correction_requests: [],
    contribution_adjustments: [],
    staged_gift_allocations: [],
    gift_disputes: [],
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
  };

  type PageRow = (typeof tables)[keyof typeof tables][number];

  const reads = strictTableClient<PageRow>(tables);

  const dispatch = vi.fn<typeof fetch>(async (input, init) => {
    if (init?.method !== "GET") {
      throw new Error("Unexpected mutation in a contribution read");
    }

    const { pathname, searchParams } = postgrestRequestUrl(input);
    const query = reads.from(pathname.slice("/rest/v1/".length));

    for (const [column, filter] of searchParams) {
      if (column === "select") {
        query.select(filter);
      } else if (column === "order") {
        for (const rule of filter.split(",")) {
          const [key, direction] = rule.split(".");
          query.order(z.string().parse(key), {
            ascending: direction === "asc",
          });
        }
      } else if (filter.startsWith("eq.")) {
        query.eq(column, filter.slice(3));
      } else if (filter.startsWith("in.(")) {
        query.in(column, filter.slice(4, -1).split(","));
      } else {
        throw new Error(`Unexpected query ${column} ${filter}`);
      }
    }

    const result = await query;

    return result.error
      ? Response.json(result.error, { status: 400 })
      : Response.json(result.data);
  });

  onTestFinished(() => {
    for (const result of dispatch.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected offline request", { cause: result.value });
      }
    }
  });
  const client = createFakeSupabaseClient(dispatch);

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
    load: () => loadSharedContributionRowInputs(client, input),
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

  it("FR-144: adds up known corrections and uses zero if the older reply rules out corrections", async () => {
    const { load } = page([
      second,
      {
        ...projection,
        line_count: 2,
        lines: [
          { ...line, correction_cents: -2500 },
          { ...line, line_number: 2, correction_cents: 300 },
        ],
      },
    ]);

    const { correctionCentsByDonationId } = await load();
    expect([...correctionCentsByDonationId]).toEqual([
      ["second", 0],
      ["gift", -2200],
    ]);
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
    [
      "null correction",
      [second, { ...projection, lines: [{ ...line, correction_cents: null }] }],
    ],
    [
      "partial correction data",
      [
        second,
        {
          ...projection,
          line_count: 2,
          lines: [line, { ...line, line_number: 2, correction_cents: 0 }],
        },
      ],
    ],
    [
      "unsafe correction sum",
      [
        second,
        {
          ...projection,
          line_count: 2,
          lines: [
            { ...line, correction_cents: Number.MAX_SAFE_INTEGER },
            { ...line, line_number: 2, correction_cents: 1 },
          ],
        },
      ],
    ],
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
    [
      "invalid correction",
      [second, { ...projection, lines: [{ ...line, correction_cents: "x" }] }],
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

  let read: typeof fetch;

  const staff = staffRequests("contribution-session", async (url, request) => {
    if (url.pathname === "/rest/v1/rpc/staff_gift_list") {
      if (url.searchParams.get("or") !== `(${COUNTED_INTAKE_FILTER})`) {
        throw new Error("Unexpected intake filter");
      }

      url.searchParams.delete("or");
    }

    return await read(url, {
      method: request.method,
      headers: request.headers,
      body: request.method === "POST" ? await request.text() : undefined,
    });
  });

  const NET_LINE: JsonObject = { amount: 6500 };

  function makeSessionClient(
    money = NET_LINE,
    state = "applied",
    refund = 3500,
  ) {
    const tables = {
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
          refund_amount: refund,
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
      gift_disputes: [],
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
    };

    const sessionRpc = vi.fn(async (fn: string, _args: unknown) => {
      if (fn === "staff_posted_contribution_rows") {
        return {
          data: [
            {
              donation_id: donationId,
              correction_state: state,
              line_count: 1,
              lines: [
                {
                  line_number: 1,
                  fund_id: fundId,
                  fund_name: "Clean Water",
                  missionary_id: null,
                  worker_public_name: null,
                  is_fee_cover: false,
                  ...money,
                },
              ],
            },
          ],
          error: null,
        };
      }

      if (fn === "staff_receipt_delivery_states") {
        return { data: [], error: null };
      }

      throw new Error(`Unexpected contribution RPC ${fn}`);
    });

    read = strictReadFetch(tables, undefined, async (name, args) => {
      const answer = await sessionRpc(name, args);

      return Response.json(answer.data);
    });

    return { sessionRpc };
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function selectFinance() {
    staff.select({
      tenantId,
      userId,
      profileId: userId,
      assignmentId,
      email: null,
      role: "staff",
      staffRole: "finance",
      isTenantAdmin: false,
      revision: "2026-11-19T00:00:00Z",
    });
    vi.stubEnv("E2E_AUTH_BYPASS", "false");
  }

  function listRequest() {
    return new NextRequest("http://localhost:3030/api/admin/contributions", {
      headers: staff.headers(),
    });
  }

  it("keeps a full refund readable when an older sender proves there were no corrections", async () => {
    makeSessionClient({ amount: 0 }, "none", 10_000);
    selectFinance();

    const response = await contributionsGET(listRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      rows: [
        { shared: { refundState: "refunded", paymentStatus: "refunded" } },
      ],
    });
  });

  it.each(["applied", "pending"])(
    "does not guess the size of a refunded gift with %s corrections",
    async (state) => {
      makeSessionClient({ amount: 0 }, state, 6000);
      selectFinance();

      expect((await contributionsGET(listRequest())).status).toBe(500);
    },
  );

  it("FR-144: lists a gift that was lowered and then refunded in full as refunded", async () => {
    makeSessionClient({ amount: 0, correction_cents: -6500 });
    selectFinance();

    const response = await contributionsGET(listRequest());

    await expect(response.json()).resolves.toMatchObject({
      rows: [
        {
          shared: {
            amountCents: 0,
            refundedAmountCents: 3500,
            refundState: "refunded",
            paymentStatus: "refunded",
          },
        },
      ],
    });
  });

  it("uses the caller-scoped staff_posted_contribution_rows RPC on the same session client that reads the list (AL-2681 P1-7)", async () => {
    const { sessionRpc } = makeSessionClient();
    selectFinance();

    const response = await contributionsGET(listRequest());

    expect(scopedClient).toHaveBeenCalledOnce();
    expect(response.status).toBe(200);

    const body = z
      .object({ rows: z.array(z.object({ shared: z.looseObject({}) })) })
      .parse(await response.json());

    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]?.shared).toMatchObject({
      amountCents: 6500,
      refundState: "partial_refund",
      correctionState: "applied",
    });
    expect(
      sessionRpc.mock.calls.filter(
        ([fn]) => fn === "staff_posted_contribution_rows",
      ),
    ).toHaveLength(1);
    expect(sessionRpc).toHaveBeenCalledWith("staff_posted_contribution_rows", {
      p_tenant_id: tenantId,
      p_donation_ids: [donationId],
    });
    expect(
      sessionRpc.mock.calls.filter(
        ([name]) => name === "staff_receipt_delivery_states",
      ),
    ).toEqual([
      [
        "staff_receipt_delivery_states",
        {
          p_contribution_ids: [donationId],
          p_include_attempts: true,
        },
      ],
    ]);
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("refuses an admitted local synthetic E2E staff request without a Supabase session with 401 SESSION_REQUIRED: the tenant-scoped service-role fallback is gone (AL-2681 Q5)", async () => {
    vi.stubEnv("E2E_AUTH_BYPASS", "true");
    vi.stubEnv("ASYM_E2E_AUTH_SURFACE", "admin");

    const cookie = await createE2EAuthCookieValue({
      userId,
      profileId: userId,
      tenantId,
      role: "staff",
      memberships: [
        {
          id: assignmentId,
          tenantId,
          role: "staff",
          staffRole: "finance",
          isTenantAdmin: false,
        },
      ],
    });

    const response = await contributionsGET(
      new NextRequest("http://localhost:3030/api/admin/contributions", {
        headers: {
          "x-asym-role-class": "staff",
          cookie: `${E2E_AUTH_COOKIE_NAMES.admin}=${cookie}`,
        },
      }),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: "SESSION_REQUIRED",
    });
    expect(scopedClient).not.toHaveBeenCalled();
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("fails closed with 401 when there is no Supabase session and E2E bypass is not enabled", async () => {
    vi.stubEnv("E2E_AUTH_BYPASS", "false");

    const response = await contributionsGET(
      new NextRequest("http://localhost:3030/api/admin/contributions"),
    );

    expect(response.status).toBe(401);
    expect(scopedClient).not.toHaveBeenCalled();
    expect(serviceClient).not.toHaveBeenCalled();
  });
});
