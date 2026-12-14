import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getAdminClient: vi.fn(),
  createRequestSessionClient: vi.fn(),
  requestCarriesSupabaseSession: vi.fn(),
  isE2EAuthBypassEnabled: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: routeMocks.getAuthContext,
}));

vi.mock("@asym/auth/e2e-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/e2e-auth")>()),
  isE2EAuthBypassEnabled: routeMocks.isE2EAuthBypassEnabled,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: routeMocks.getAdminClient,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: () => ({}),
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createRequestSessionClient: routeMocks.createRequestSessionClient,
    requestCarriesSupabaseSession: routeMocks.requestCarriesSupabaseSession,
  }),
);

import { GET as contributionsGET } from "../../../../../packages/api/src/admin/contributions";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  decodeContributionCursor,
  encodeContributionCursor,
  parseAdminContributionsParams,
} from "../../../../../packages/api/src/admin/contributions/query";

describe("api/admin/contributions/query", () => {
  it("uses stable defaults for the initial admin grid request", () => {
    const params = parseAdminContributionsParams(new URLSearchParams());

    expect(params.limit).toBe(50);
    expect(params.search).toBeNull();
    expect(params.sort.field).toBe("giftDate");
    expect(params.sort.direction).toBe("desc");
    expect(params.cursor).toBeNull();
    expect(params.filters).toEqual({
      statuses: [],
      contributionTypes: [],
      paymentMethods: [],
      sources: [],
      fundIds: [],
      missionaryIds: [],
      receiptStatuses: [],
      anonymousOnly: false,
      dateFrom: null,
      dateTo: null,
      amountMin: null,
      amountMax: null,
    });
  });

  it("clamps and normalizes query params into a safe server contract", () => {
    const searchParams = new URLSearchParams([
      ["limit", "500"],
      ["q", "  alice  "],
      ["sort", "amount"],
      ["dir", "asc"],
      ["status", "completed"],
      ["status", "failed"],
      ["type", "one_time,recurring"],
      ["paymentMethod", "Credit Card"],
      ["source", "Online"],
      ["fundId", "fund-1"],
      ["missionaryId", "missionary-1"],
      ["receiptStatus", "sent"],
      ["anonymousOnly", "true"],
      ["dateFrom", "2026-01-01"],
      ["dateTo", "2026-01-31"],
      ["amountMin", "50"],
      ["amountMax", "1000"],
    ]);

    const params = parseAdminContributionsParams(searchParams);

    expect(params.limit).toBe(100);
    expect(params.search).toBe("alice");
    expect(params.sort).toEqual({
      field: "amount",
      direction: "asc",
    });
    expect(params.filters).toEqual({
      statuses: ["completed", "failed"],
      contributionTypes: ["one_time", "recurring"],
      paymentMethods: ["Credit Card"],
      sources: ["Online"],
      fundIds: ["fund-1"],
      missionaryIds: ["missionary-1"],
      receiptStatuses: ["sent"],
      anonymousOnly: true,
      dateFrom: "2026-01-01",
      dateTo: "2026-01-31",
      amountMin: 50,
      amountMax: 1000,
    });
  });

  it("falls back to the default sort when an unsupported field is requested", () => {
    const params = parseAdminContributionsParams(
      new URLSearchParams([
        ["sort", "donorDisplayName"],
        ["dir", "asc"],
      ]),
    );

    expect(params.sort).toEqual({
      field: "giftDate",
      direction: "desc",
    });
  });

  it("round-trips a contribution cursor safely", () => {
    const encoded = encodeContributionCursor({
      id: "donation-123",
      direction: "desc",
      field: "giftDate",
      value: "2026-04-08",
    });

    expect(decodeContributionCursor(encoded)).toEqual({
      id: "donation-123",
      direction: "desc",
      field: "giftDate",
      value: "2026-04-08",
    });
  });

  it("rejects malformed cursors instead of throwing", () => {
    expect(decodeContributionCursor("not-a-real-cursor")).toBeNull();
  });
});

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "99999999-9999-4999-8999-999999999999";
const ASSIGNMENT = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";

function staffOf(tenantId: string, staffRole = "finance") {
  return {
    userId: USER,
    email: null,
    tenantId,
    role: "staff",
    memberships: [
      {
        tenantId,
        role: "staff",
        staffRole,
        isTenantAdmin: false,
        isActive: true,
      },
    ],
    assignment: {
      assignmentId: ASSIGNMENT,
      userId: USER,
      tenantId,
      membershipRole: "staff",
      staffRole,
      isTenantAdmin: false,
      revision: "2026-11-19T00:00:00Z",
    },
    assignmentDenial: null,
    profileId: USER,
    isAuthenticated: true,
  };
}

function donorOf(tenantId: string) {
  const context = staffOf(tenantId);

  return {
    ...context,
    role: "donor",
    memberships: [
      {
        tenantId,
        role: "donor",
        staffRole: null,
        isTenantAdmin: false,
        isActive: true,
      },
    ],
    assignment: {
      ...context.assignment,
      membershipRole: "donor",
      staffRole: null,
    },
  };
}

function giftOf(tenantId: string, id: string, donorId: string, day: string) {
  return {
    id,
    tenant_id: tenantId,
    donor_id: donorId,
    missionary_id: `${tenantId}-worker`,
    fund_id: `${tenantId}-fund`,
    amount: 2500,
    currency: "usd",
    status: "completed",
    donation_type: "one_time",
    payment_method: "card",
    is_recurring: false,
    recurring_interval: null,
    notes: null,
    stripe_payment_intent_id: null,
    gift_date: day,
    campaign_id: null,
    pledge_id: null,
    processed_at: null,
    completed_at: `${day}T10:00:00Z`,
    failed_at: null,
    error_code: null,
    error_message: null,
    stripe_charge_id: null,
    refunded_at: null,
    refund_amount: 0,
    source: "online",
    intake_format: null,
    created_at: `${day}T10:00:00Z`,
    updated_at: `${day}T10:00:00Z`,
  };
}

const ROWS: Record<string, Record<string, unknown>[]> = {
  donations: [
    giftOf(TENANT_A, "gift-a1", "donor-a1", "2026-10-02"),
    giftOf(TENANT_A, "gift-a2", "donor-a2", "2026-10-01"),
    giftOf(TENANT_B, "gift-b1", "donor-b1", "2026-10-03"),
  ],
  donors: [
    {
      id: "donor-a1",
      tenant_id: TENANT_A,
      party_id: "party-a1",
      name: null,
      email: null,
      phone: null,
      type: "individual",
      location: null,
      organization: null,
      notes: null,
    },
    {
      id: "donor-a2",
      tenant_id: TENANT_A,
      party_id: null,
      name: "Record Name",
      email: "record@example.test",
      phone: null,
      type: "individual",
      location: null,
      organization: null,
      notes: null,
    },
    {
      id: "donor-b1",
      tenant_id: TENANT_B,
      party_id: "party-b1",
      name: "Foreign Donor",
      email: "foreign@example.test",
      phone: null,
      type: "individual",
      location: null,
      organization: null,
      notes: null,
    },
  ],
  account_links: [
    { tenant_id: TENANT_A, party_id: "party-a1", user_id: "login-a1" },
    { tenant_id: TENANT_B, party_id: "party-b1", user_id: "login-b1" },
  ],
  staged_gifts: [
    {
      id: "staged-a1",
      tenant_id: TENANT_A,
      donation_id: "gift-a1",
      fund_id: null,
      missionary_id: null,
      status: "received",
      review_reason: null,
      receipt_status: "sent",
      crm_post_status: null,
    },
  ],
  contribution_corrections: [],
  contribution_correction_requests: [],
  contribution_adjustments: [],
  staged_gift_allocations: [],
  posted_gifts: [],
  funds: [
    { id: `${TENANT_A}-fund`, tenant_id: TENANT_A, name: "Water A" },
    { id: `${TENANT_B}-fund`, tenant_id: TENANT_B, name: "Water B" },
  ],
};

const DIRECTORY: Record<
  string,
  { profile_id: string; display_name: string; email: string }[]
> = {
  [TENANT_A]: [
    {
      profile_id: "login-a1",
      display_name: "Directory Name A1",
      email: "login-a1@example.test",
    },
  ],
  [TENANT_B]: [
    {
      profile_id: "login-b1",
      display_name: "Directory Name B1",
      email: "login-b1@example.test",
    },
  ],
};

function sessionOf(tenantId: string, directory: typeof DIRECTORY = DIRECTORY) {
  const tables = Object.fromEntries(
    Object.entries(ROWS).map(([table, rows]) => [
      table,
      rows.filter((row) => row.tenant_id === tenantId),
    ]),
  );

  const strict = strictTableClient(tables);
  const read: string[] = [];
  const donationSearches: string[] = [];

  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    if (args.p_tenant_id !== tenantId) {
      return { data: null, error: { code: "42501", message: "refused" } };
    }

    if (fn === "tenant_member_directory") {
      const ids = args.p_profile_ids as string[];

      return {
        data: (directory[tenantId] ?? []).filter((row) =>
          ids.includes(row.profile_id),
        ),
        error: null,
      };
    }

    if (fn === "crm_missionary_labels") {
      return {
        data: (args.p_ids as string[]).map((id) => ({
          id,
          profile_id: `${id}-login`,
          member_profile_id: `${id}-login`,
          display_name: `Worker of ${tenantId === TENANT_A ? "A" : "B"}`,
          email: null,
        })),
        error: null,
      };
    }

    return { data: null, error: { message: `unexpected rpc ${fn}` } };
  });

  return {
    read,
    rpc,
    donationSearches,
    from(table: string) {
      read.push(table);
      const query = strict.from(table);

      if (table === "account_links") {
        return Object.assign(query, {
          gt(column: string, after: string) {
            return strictTableClient({
              account_links: (tables.account_links ?? []).filter(
                (row) => String(row[column]) > after,
              ),
            })
              .from("account_links")
              .select("party_id, user_id");
          },
        });
      }

      if (table === "donors") {
        return Object.assign(query, {
          or() {
            return strictTableClient({ donors: [] }).from("donors");
          },
        });
      }

      if (table !== "donations") {
        return query;
      }

      const wrapped = Object.assign(query, {
        or(filter: string) {
          donationSearches.push(filter);

          return wrapped;
        },
      });

      return wrapped;
    },
  };
}

const listRequest = () =>
  new NextRequest("http://localhost:3030/api/admin/contributions");

describe("GET /api/admin/contributions on the caller's session (AL-2681 P1-7)", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("reads every table and reader through the session client and never builds a service-role client", async () => {
    const session = sessionOf(TENANT_A);
    routeMocks.getAuthContext.mockResolvedValue(staffOf(TENANT_A));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
    routeMocks.createRequestSessionClient.mockResolvedValue(session);

    const response = await contributionsGET(listRequest());

    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      rows: {
        id: string;
        donorName: string;
        donorEmail: string;
        donorAvatar: string | null;
        fundName: string;
        missionaryName: string | null;
      }[];
    };

    expect(body.rows.map((row) => row.id)).toEqual(["gift-a1", "gift-a2"]);
    expect(body.rows[0]).toMatchObject({
      donorName: "Directory Name A1",
      donorEmail: "login-a1@example.test",
      donorAvatar: null,
      fundName: "Water A",
      missionaryName: "Worker of A",
    });
    expect(body.rows[1]).toMatchObject({
      donorName: "Record Name",
      donorEmail: "record@example.test",
      donorAvatar: null,
    });
    expect(session.read).not.toContain("profiles");
    expect(session.read).not.toContain("missionaries");
    expect(session.rpc.mock.calls.map(([fn]) => fn).toSorted()).toEqual([
      "crm_missionary_labels",
      "tenant_member_directory",
    ]);
    expect(routeMocks.createRequestSessionClient).toHaveBeenCalledWith(
      expect.anything(),
      { tenantId: TENANT_A, assignmentId: ASSIGNMENT },
    );
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("answers a second organization's staff their own gifts only, and nothing of the first", async () => {
    const session = sessionOf(TENANT_B);
    routeMocks.getAuthContext.mockResolvedValue(staffOf(TENANT_B));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
    routeMocks.createRequestSessionClient.mockResolvedValue(session);

    const response = await contributionsGET(listRequest());
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(text).rows.map((row: { id: string }) => row.id)).toEqual([
      "gift-b1",
    ]);
    expect(text).not.toContain("gift-a");
    expect(text).not.toContain("Directory Name A1");
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("refuses a sessionless end-to-end bypass request with 401 SESSION_REQUIRED: the service-role fallback is gone (Q5)", async () => {
    routeMocks.getAuthContext.mockResolvedValue(staffOf(TENANT_A));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(false);
    routeMocks.isE2EAuthBypassEnabled.mockReturnValue(true);

    const response = await contributionsGET(listRequest());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: "SESSION_REQUIRED",
    });
    expect(routeMocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it.each(["(", ")", ",", "%"])(
    "finds a donor by a linked login whose directory name holds %s, matched literally by a search that holds that character",
    async (character) => {
      const session = sessionOf(TENANT_A, {
        ...DIRECTORY,
        [TENANT_A]: [
          {
            profile_id: "login-a1",
            display_name: "Ann (Finance), 100% giving",
            email: "login-a1@example.test",
          },
        ],
      });

      routeMocks.getAuthContext.mockResolvedValue(staffOf(TENANT_A));
      routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
      routeMocks.createRequestSessionClient.mockResolvedValue(session);

      const term = {
        "(": "ann (fin",
        ")": "finance)",
        ",": "finance), 1",
        "%": "100% giv",
      }[character]!;

      const response = await contributionsGET(
        new NextRequest(
          `http://localhost:3030/api/admin/contributions?q=${encodeURIComponent(term)}`,
        ),
      );

      expect(response.status).toBe(200);
      expect(
        session.donationSearches,
        "the linked login's donor narrows the donations read",
      ).toContainEqual(
        expect.stringMatching(
          /^donor_id\.in\.\(donor-a1\),stripe_payment_intent_id\.ilike\./,
        ),
      );
    },
  );

  it("refuses a donor assignment, which holds no admin.gifts.manage, before any read", async () => {
    routeMocks.getAuthContext.mockResolvedValue(donorOf(TENANT_A));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);

    const response = await contributionsGET(listRequest());

    expect(response.status).toBe(403);
    expect(routeMocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });
});
