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
import { buildStaffFilteredContributionsArgs } from "../../../../../packages/api/src/admin/contributions/service";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  decodeContributionCursor,
  encodeContributionCursor,
  parseAdminContributionsParams,
} from "../../../../../packages/api/src/admin/contributions/query";
import type { ContributionSortField } from "../../../../../packages/api/src/admin/contributions/query";

describe("api/admin/contributions/query", () => {
  it("omits unused optional filters from the staff contributions request", () => {
    const fund = "5cfb1247-3bc4-42e3-8a65-a32f36d6daf2";

    expect(
      buildStaffFilteredContributionsArgs({
        fundIds: [fund],
        missionaryIds: [],
        receiptStatuses: [],
      }),
    ).toStrictEqual({ p_fund_ids: [fund] });
    expect(
      buildStaffFilteredContributionsArgs({
        fundIds: [],
        missionaryIds: [],
        receiptStatuses: ["sent"],
      }),
    ).toStrictEqual({ p_receipt_statuses: ["sent"] });
  });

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

  it("round-trips a contribution cursor for its own sort (D-18: the id must now be a UUID and the cursor must belong to the request's sort, so the old non-UUID id is replaced)", () => {
    const encoded = encodeContributionCursor({
      id: GIFT_ID,
      direction: "desc",
      field: "giftDate",
      value: "2026-04-08",
    });

    expect(
      decodeContributionCursor(encoded, {
        field: "giftDate",
        direction: "desc",
      }),
    ).toEqual({
      id: GIFT_ID,
      direction: "desc",
      field: "giftDate",
      value: "2026-04-08",
    });
  });

  it("refuses a malformed cursor without throwing (D-18: decoding now takes the request's sort; a refusal is still null, and the list answers it 400 INVALID_CURSOR instead of ignoring it)", () => {
    expect(
      decodeContributionCursor("not-a-real-cursor", {
        field: "giftDate",
        direction: "desc",
      }),
    ).toBeNull();
  });

  it.each(VALID_CURSORS)(
    "accepts what encodeContributionCursor produces for %s %s with value %j",
    (field, direction, value) => {
      const cursor = { id: GIFT_ID, field, direction, value };

      expect(
        decodeContributionCursor(encodeContributionCursor(cursor), {
          field,
          direction,
        }),
      ).toEqual(cursor);
    },
  );

  it("accepts a UUID id in upper case", () => {
    const cursor = {
      id: GIFT_ID.toUpperCase(),
      field: "amount" as const,
      direction: "asc" as const,
      value: 2500,
    };

    expect(
      decodeContributionCursor(encodeContributionCursor(cursor), {
        field: "amount",
        direction: "asc",
      }),
    ).toEqual(cursor);
  });

  it.each(Object.entries(REFUSED_AFTER))("refuses %s", (_title, after) => {
    expect(
      decodeContributionCursor(after, { field: "giftDate", direction: "desc" }),
    ).toBeNull();
  });

  it.each(REFUSED_FOR_SORT)(
    "refuses %s for its own sort",
    (_title, overrides, query) => {
      const params = new URLSearchParams(query);

      expect(
        decodeContributionCursor(rawCursor({ id: GIFT_ID, ...overrides }), {
          field: params.get("sort") as ContributionSortField,
          direction: params.get("dir") === "asc" ? "asc" : "desc",
        }),
      ).toBeNull();
    },
  );

  it("refuses an amount that JSON reads as an infinite number", () => {
    const after = Buffer.from(
      `{"id":"${GIFT_ID}","field":"amount","direction":"desc","value":1e999}`,
    ).toString("base64url");

    expect(
      decodeContributionCursor(after, { field: "amount", direction: "desc" }),
    ).toBeNull();
  });

  it("refuses a raw JSON amount that parses to Infinity", () => {
    const after = Buffer.from(
      `{"id":"${GIFT_ID}","field":"amount","direction":"desc","value":1e400}`,
    ).toString("base64url");

    expect(
      decodeContributionCursor(after, { field: "amount", direction: "desc" }),
    ).toBeNull();
  });

  it("refuses a raw JSON amount of -0, which neither BIGINT nor encodeContributionCursor emits", () => {
    const after = Buffer.from(
      `{"id":"${GIFT_ID}","field":"amount","direction":"desc","value":-0}`,
    ).toString("base64url");

    expect(
      decodeContributionCursor(after, { field: "amount", direction: "desc" }),
    ).toBeNull();
  });

  it("refuses a cursor whose field or direction is not the request's sort", () => {
    const after = rawCursor({
      id: GIFT_ID,
      field: "giftDate",
      direction: "desc",
      value: "2026-10-02",
    });

    expect(
      decodeContributionCursor(after, { field: "giftDate", direction: "asc" }),
    ).toBeNull();
    expect(
      decodeContributionCursor(after, {
        field: "createdAt",
        direction: "desc",
      }),
    ).toBeNull();
  });

  it("reads an absent or empty after as page one", () => {
    expect(parseAdminContributionsParams(new URLSearchParams()).cursor).toBe(
      null,
    );
    expect(
      parseAdminContributionsParams(new URLSearchParams("after=")).cursor,
    ).toBe(null);
  });
});

const GIFT_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

const VALID_CURSORS: [
  ContributionSortField,
  "asc" | "desc",
  string | number | null,
][] = [
  ["giftDate", "desc", "2026-10-02"],
  ["giftDate", "asc", "2026-02-28"],
  ["createdAt", "desc", "2026-10-02T10:00:00+00:00"],
  ["createdAt", "asc", "2026-10-02T10:00:00.123456+00:00"],
  ["createdAt", "desc", "2026-10-02T10:00:00.5-05:30"],
  ["createdAt", "asc", "2026-10-02T10:00:00+15:59"],
  ["createdAt", "asc", null],
  ["amount", "desc", 2500],
  ["amount", "desc", 0],
  ["status", "desc", "completed"],
  ["status", "asc", null],
  ["paymentMethod", "desc", "card"],
  ["paymentMethod", "asc", null],
  ["source", "desc", "stripe.web-v2_import"],
  ["source", "asc", null],
  ["paymentMethod", "asc", "Credit Card"],
  ["status", "desc", 'held "manual" \\ review'],
  ["source", "asc", '"),or(tenant_id.neq.x'],
  ["paymentMethod", "desc", "x".repeat(255)],
];

function rawCursor(value: unknown) {
  return Buffer.from(JSON.stringify(value), "utf-8").toString("base64url");
}

const giftDateCursor = (overrides: Record<string, unknown>) =>
  rawCursor({
    id: GIFT_ID,
    field: "giftDate",
    direction: "desc",
    value: "2026-10-02",
    ...overrides,
  });

const REFUSED_AFTER: Record<string, string> = {
  "a non-UUID id": giftDateCursor({ id: "donation-123" }),
  "an id carrying a closing parenthesis": giftDateCursor({
    id: `${GIFT_ID})`,
  }),
  "an id carrying a comma": giftDateCursor({ id: `${GIFT_ID},x` }),
  "an id carrying or(": giftDateCursor({
    id: `${GIFT_ID}),or(tenant_id.neq.${GIFT_ID}`,
  }),
  "a UUID without its dashes": giftDateCursor({
    id: GIFT_ID.replaceAll("-", ""),
  }),
  "a numeric id": giftDateCursor({ id: 7 }),
  "a giftDate value that is a number": giftDateCursor({ value: 1 }),
  "a giftDate value that is null (the column is never null)": giftDateCursor({
    value: null,
  }),
  "a giftDate value in another form": giftDateCursor({ value: "02/10/2026" }),
  "a giftDate value that is no calendar day": giftDateCursor({
    value: "2026-02-30",
  }),
  "a giftDate value carrying a comma and a parenthesis": giftDateCursor({
    value: "2026-10-02),or(id.neq.x",
  }),
  "a field that is not a sort field": giftDateCursor({ field: "donorName" }),
  "a direction that is not asc or desc": giftDateCursor({
    direction: "sideways",
  }),
  "a JSON array": rawCursor([GIFT_ID]),
  "a JSON null": rawCursor(null),
  "a text that is not JSON":
    Buffer.from("not json at all").toString("base64url"),
  "a text that is not base64": "!!!not*base64",
  "a text carrying base64 padding": `${giftDateCursor({})}=`,
};

const REFUSED_FOR_SORT: [string, Record<string, unknown>, string][] = [
  [
    "an amount value that is a string",
    { field: "amount", direction: "desc", value: "2500" },
    "sort=amount&dir=desc",
  ],
  [
    "an amount value that is null (the column is never null)",
    { field: "amount", direction: "asc", value: null },
    "sort=amount&dir=asc",
  ],
  [
    "an amount value of 12.5 (D-18: moved from accepted fixtures because public.donations.amount is BIGINT cents, so Postgres rejects fractional amounts with 22P02)",
    { field: "amount", direction: "asc", value: 12.5 },
    "sort=amount&dir=asc",
  ],
  [
    "an amount value of 1e100, outside safe integers and BIGINT range",
    { field: "amount", direction: "desc", value: 1e100 },
    "sort=amount&dir=desc",
  ],
  [
    "an amount value above Number.MAX_SAFE_INTEGER",
    {
      field: "amount",
      direction: "desc",
      value: Number.MAX_SAFE_INTEGER + 1,
    },
    "sort=amount&dir=desc",
  ],
  [
    "a negative amount value (public.donations.amount carries CHECK (amount >= 0))",
    { field: "amount", direction: "desc", value: -1 },
    "sort=amount&dir=desc",
  ],
  [
    "a createdAt timestamp with Z instead of the offset the list emits",
    { field: "createdAt", direction: "desc", value: "2026-10-02T10:00:00Z" },
    "sort=createdAt&dir=desc",
  ],
  [
    "a createdAt timestamp with a space instead of T",
    {
      field: "createdAt",
      direction: "desc",
      value: "2026-10-02 10:00:00+00:00",
    },
    "sort=createdAt&dir=desc",
  ],
  [
    "a createdAt offset of +16:00, past the largest offset Postgres reads",
    {
      field: "createdAt",
      direction: "asc",
      value: "2026-10-02T10:00:00+16:00",
    },
    "sort=createdAt&dir=asc",
  ],
  [
    "a createdAt offset of +00:60, minutes out of range",
    {
      field: "createdAt",
      direction: "asc",
      value: "2026-10-02T10:00:00+00:60",
    },
    "sort=createdAt&dir=asc",
  ],
  [
    "a status value that is not a string",
    { field: "status", direction: "asc", value: 7 },
    "sort=status&dir=asc",
  ],
  [
    "a source value of 256 characters, longer than any value the list pages past",
    { field: "source", direction: "asc", value: "a".repeat(256) },
    "sort=source&dir=asc",
  ],
  [
    "a paymentMethod value holding NUL, which no Postgres text row can hold",
    { field: "paymentMethod", direction: "asc", value: "card\u0000x" },
    "sort=paymentMethod&dir=asc",
  ],
];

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

const RECEIPT_STATES: Record<string, Record<string, unknown>> = {
  "gift-a1": {
    contribution_id: "gift-a1",
    state: "held",
    receipt_status: "pending",
    facts_version: 2,
    receipt_number: 41,
    reason: null,
    attempted_at: null,
    next_attempt_at: null,
  },
  "gift-a2": {
    contribution_id: "gift-a2",
    state: null,
    receipt_status: "pending",
    facts_version: null,
    receipt_number: null,
    reason: null,
    attempted_at: null,
    next_attempt_at: null,
  },
  "gift-b1": {
    contribution_id: "gift-b1",
    state: "sent",
    receipt_status: "sent",
    facts_version: 1,
    receipt_number: 7,
    reason: null,
    attempted_at: "2026-10-03T11:00:00Z",
    next_attempt_at: null,
  },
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

function sessionOf(
  tenantId: string,
  directory: typeof DIRECTORY = DIRECTORY,
  donorMatches: string[] = [],
) {
  const tables = Object.fromEntries(
    Object.entries(ROWS).map(([table, rows]) => [
      table,
      rows.filter((row) => row.tenant_id === tenantId),
    ]),
  );

  const strict = strictTableClient(tables);
  const read: string[] = [];
  const donationSearches: string[] = [];
  const donorSearches: string[] = [];

  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "staff_receipt_delivery_states") {
      const own = new Set(
        (tables.donations ?? []).map((row) => String(row.id)),
      );

      return {
        data: (args.p_contribution_ids as string[])
          .filter((id) => own.has(id) && RECEIPT_STATES[id])
          .map((id) => RECEIPT_STATES[id]),
        error: null,
      };
    }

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
    donorSearches,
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
          or(filter: string) {
            donorSearches.push(filter);

            return strictTableClient({
              donors: (tables.donors ?? []).filter((row) =>
                donorMatches.includes(String(row.id)),
              ),
            }).from("donors");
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
      "staff_receipt_delivery_states",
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

  it("shows each gift's current receipt state and version from the caller's own read, over the staged status, and a second organization sees only its own", async () => {
    const sessionA = sessionOf(TENANT_A);
    routeMocks.getAuthContext.mockResolvedValue(staffOf(TENANT_A));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
    routeMocks.createRequestSessionClient.mockResolvedValue(sessionA);

    const answerA = await contributionsGET(listRequest());
    expect(answerA.status).toBe(200);

    const bodyA = (await answerA.json()) as {
      rows: {
        id: string;
        receiptStatus: string;
        receiptSent: boolean;
        shared: { receiptStatus: string };
        receiptState?: unknown;
      }[];
    };

    expect(bodyA.rows.map((row) => [row.id, row.receiptStatus])).toEqual([
      ["gift-a1", "pending"],
      ["gift-a2", "pending"],
    ]);
    expect(bodyA.rows[0]).toMatchObject({
      receiptSent: false,
      shared: { receiptStatus: "pending" },
      receiptState: {
        state: "held",
        factsVersion: 2,
        receiptNumber: 41,
        reason: null,
        attemptedAt: null,
        nextAttemptAt: null,
      },
    });
    expect(bodyA.rows[1]!.receiptState).toBeNull();
    expect(
      sessionA.rpc.mock.calls.find(
        ([fn]) => fn === "staff_receipt_delivery_states",
      )?.[1],
    ).toEqual({
      p_contribution_ids: ["gift-a1", "gift-a2"],
      p_include_attempts: true,
    });

    const sessionB = sessionOf(TENANT_B);
    routeMocks.getAuthContext.mockResolvedValue(staffOf(TENANT_B));
    routeMocks.createRequestSessionClient.mockResolvedValue(sessionB);

    const answerB = await contributionsGET(listRequest());
    const text = await answerB.text();

    expect(answerB.status).toBe(200);
    expect(JSON.parse(text).rows).toEqual([
      expect.objectContaining({
        id: "gift-b1",
        receiptStatus: "sent",
        receiptState: expect.objectContaining({
          state: "sent",
          factsVersion: 1,
        }),
      }),
    ]);
    expect(text).not.toContain("held");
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

const SEARCH_PATTERN_BY_CHARACTER: [string, string][] = [
  ["_", String.raw`"%x\\_y%"`],
  ["%", String.raw`"%x\\%y%"`],
  ["\\", String.raw`"%x\\\\y%"`],
  ['"', String.raw`"%x\"y%"`],
  [",", String.raw`"%x,y%"`],
  ["(", String.raw`"%x(y%"`],
  [")", String.raw`"%x)y%"`],
  [".", String.raw`"%x.y%"`],
  [":", String.raw`"%x:y%"`],
  ["*", String.raw`"%x*y%"`],
];

async function listAs(session: ReturnType<typeof sessionOf>, query: string) {
  routeMocks.getAuthContext.mockResolvedValue(staffOf(TENANT_A));
  routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
  routeMocks.createRequestSessionClient.mockResolvedValue(session);

  return await contributionsGET(
    new NextRequest(`http://localhost:3030/api/admin/contributions?${query}`),
  );
}

describe("GET /api/admin/contributions takes the search term and the cursor as data, never as filter text (AL-2681)", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each(SEARCH_PATTERN_BY_CHARACTER)(
    "a term holding %s is sent as one quoted, LIKE-escaped value in all three or(...) filters",
    async (character, quoted) => {
      const session = sessionOf(TENANT_A, DIRECTORY, ["donor-a2"]);

      const response = await listAs(
        session,
        `q=${encodeURIComponent(`x${character}y`)}`,
      );

      expect(response.status).toBe(200);
      expect(session.donorSearches).toEqual([
        `name.ilike.${quoted},email.ilike.${quoted},organization.ilike.${quoted}`,
      ]);
      expect(session.donationSearches).toContain(
        `donor_id.in.(donor-a2),stripe_payment_intent_id.ilike.${quoted},stripe_charge_id.ilike.${quoted}`,
      );
    },
  );

  it("a transaction search with no matching donor sends the two transaction filters only, quoted", async () => {
    const session = sessionOf(TENANT_A);

    const response = await listAs(session, "q=pi_3x");

    expect(response.status).toBe(200);
    expect(session.donationSearches).toContain(
      String.raw`stripe_payment_intent_id.ilike."%pi\\_3x%",stripe_charge_id.ilike."%pi\\_3x%"`,
    );
  });

  it.each([
    [
      "giftDate desc",
      "sort=giftDate&dir=desc",
      "2026-10-02",
      `gift_date.lt."2026-10-02",and(gift_date.eq."2026-10-02",id.lt.${GIFT_ID})`,
    ],
    [
      "amount asc",
      "sort=amount&dir=asc",
      2500,
      `amount.gt.2500,and(amount.eq.2500,id.gt.${GIFT_ID})`,
    ],
    [
      "createdAt desc",
      "sort=createdAt&dir=desc",
      "2026-10-02T10:00:00.5+00:00",
      `created_at.lt."2026-10-02T10:00:00.5+00:00",and(created_at.eq."2026-10-02T10:00:00.5+00:00",id.lt.${GIFT_ID}),created_at.is.null`,
    ],
    [
      "status desc, a nullable column, so the rows with no status follow",
      "sort=status&dir=desc",
      "completed",
      `status.lt."completed",and(status.eq."completed",id.lt.${GIFT_ID}),status.is.null`,
    ],
    [
      "paymentMethod asc from a stored value holding a space",
      "sort=paymentMethod&dir=asc",
      "Credit Card",
      `payment_method.gt."Credit Card",and(payment_method.eq."Credit Card",id.gt.${GIFT_ID}),payment_method.is.null`,
    ],
    [
      "status desc from a stored value holding a double quote and a backslash",
      "sort=status&dir=desc",
      'held "manual" \\ review',
      String.raw`status.lt."held \"manual\" \\ review",and(status.eq."held \"manual\" \\ review",id.lt.${GIFT_ID}),status.is.null`,
    ],
    [
      "source asc from a forged value carrying a quote and ),or(, which stays one quoted value",
      "sort=source&dir=asc",
      '"),or(tenant_id.neq.x',
      String.raw`source.gt."\"),or(tenant_id.neq.x",and(source.eq."\"),or(tenant_id.neq.x",id.gt.${GIFT_ID}),source.is.null`,
    ],
    [
      "source asc from a row with no source, so only later rows with no source follow",
      "sort=source&dir=asc",
      null,
      `and(source.is.null,id.gt.${GIFT_ID})`,
    ],
  ])(
    "a valid cursor for %s becomes an or(...) of validated values, strings quoted",
    async (_title, sort, value, filter) => {
      const params = new URLSearchParams(sort);
      const session = sessionOf(TENANT_A);

      const after = encodeContributionCursor({
        id: GIFT_ID,
        field: params.get("sort") as ContributionSortField,
        direction: params.get("dir") === "asc" ? "asc" : "desc",
        value,
      });

      const response = await listAs(session, `${sort}&after=${after}`);

      expect(response.status).toBe(200);
      expect(session.donationSearches).toContain(filter);
    },
  );

  it.each([
    ...Object.entries(REFUSED_AFTER).map(
      ([title, after]) => [title, "sort=giftDate&dir=desc", after] as const,
    ),
    ...REFUSED_FOR_SORT.map(
      ([title, overrides, sort]) =>
        [title, sort, rawCursor({ id: GIFT_ID, ...overrides })] as const,
    ),
    [
      "a cursor of another sort direction",
      "sort=giftDate&dir=asc",
      giftDateCursor({}),
    ] as const,
    [
      "a cursor of another sort field",
      "sort=createdAt&dir=desc",
      giftDateCursor({}),
    ] as const,
    [
      "a raw JSON amount that parses to Infinity",
      "sort=amount&dir=desc",
      Buffer.from(
        `{"id":"${GIFT_ID}","field":"amount","direction":"desc","value":1e400}`,
      ).toString("base64url"),
    ] as const,
    [
      "a raw JSON amount of -0, which neither BIGINT nor encodeContributionCursor emits",
      "sort=amount&dir=desc",
      Buffer.from(
        `{"id":"${GIFT_ID}","field":"amount","direction":"desc","value":-0}`,
      ).toString("base64url"),
    ] as const,
  ])(
    "answers %s with 400 INVALID_CURSOR and calls no client method",
    async (_title, sort, after) => {
      const session = sessionOf(TENANT_A);

      const response = await listAs(
        session,
        `${sort}&after=${encodeURIComponent(after)}`,
      );

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "INVALID_CURSOR" });
      expect(session.read).toEqual([]);
      expect(session.rpc).not.toHaveBeenCalled();
    },
  );

  it("applies zero amountMax filter rather than dropping it as falsy and encodes nextCursor from the last visible row", async () => {
    const sessionZero = sessionOf(TENANT_A);
    const zeroResponse = await listAs(sessionZero, "amountMin=0&amountMax=0");

    expect(zeroResponse.status).toBe(200);
    await expect(zeroResponse.json()).resolves.toMatchObject({
      rows: [],
      hasMore: false,
      nextCursor: null,
    });

    const sessionPaged = sessionOf(TENANT_A);

    const pagedResponse = await listAs(
      sessionPaged,
      "limit=1&sort=amount&dir=desc",
    );

    expect(pagedResponse.status).toBe(200);
    await expect(pagedResponse.json()).resolves.toMatchObject({
      rows: [{ id: "gift-a2" }],
      hasMore: true,
      nextCursor: rawCursor({
        id: "gift-a2",
        field: "amount",
        direction: "desc",
        value: 2500,
      }),
    });

    const sessionSecondPage = sessionOf(TENANT_A);

    const cursor = encodeContributionCursor({
      id: GIFT_ID,
      field: "amount",
      direction: "desc",
      value: 0,
    });

    const cursorResponse = await listAs(
      sessionSecondPage,
      `sort=amount&dir=desc&after=${encodeURIComponent(cursor)}`,
    );

    expect(cursorResponse.status).toBe(200);
    expect(sessionSecondPage.donationSearches).toContain(
      `amount.lt.0,and(amount.eq.0,id.lt.${GIFT_ID})`,
    );
  });
});

const FILTER_FUND_A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const FILTER_FUND_A2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const FILTER_FUND_B1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const FILTER_WORKER_A1 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const FILTER_WORKER_A2 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";
const FILTER_WORKER_B1 = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";
const FILTER_LINE_GIFT_A = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
const FILTER_ADJUSTED_GIFT_A = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2";
const FILTER_SUPPRESSED_GIFT_A = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3";
const FILTER_FOREIGN_GIFT_B = "ffffffff-ffff-4fff-8fff-fffffffffff1";

const FILTER_ROWS: Record<string, Record<string, unknown>[]> = {
  donations: [
    {
      ...giftOf(TENANT_A, FILTER_LINE_GIFT_A, "donor-a2", "2026-10-05"),
      intake_format: "line_based",
      fund_id: null,
      missionary_id: null,
      amount: 5150,
    },
    {
      ...giftOf(TENANT_A, FILTER_ADJUSTED_GIFT_A, "donor-a2", "2026-10-04"),
      intake_format: "line_based",
      fund_id: null,
      missionary_id: null,
      amount: 4200,
    },
    {
      ...giftOf(TENANT_A, FILTER_SUPPRESSED_GIFT_A, "donor-a2", "2026-10-03"),
      intake_format: "legacy_header",
      fund_id: FILTER_FUND_A1,
      missionary_id: null,
      amount: 1900,
    },
    {
      ...giftOf(TENANT_B, FILTER_FOREIGN_GIFT_B, "donor-b1", "2026-10-06"),
      intake_format: "line_based",
      fund_id: null,
      missionary_id: null,
      amount: 7700,
    },
  ],
  donors: ROWS.donors!,
  account_links: ROWS.account_links!,
  staged_gifts: [
    {
      id: "staged-line-a",
      tenant_id: TENANT_A,
      donation_id: FILTER_LINE_GIFT_A,
      fund_id: null,
      missionary_id: null,
      status: "posted",
      review_reason: null,
      receipt_status: "sent",
      crm_post_status: "posted",
    },
    {
      id: "staged-adjusted-a",
      tenant_id: TENANT_A,
      donation_id: FILTER_ADJUSTED_GIFT_A,
      fund_id: null,
      missionary_id: null,
      status: "posted",
      review_reason: null,
      receipt_status: "failed",
      crm_post_status: "posted",
    },
    {
      id: "staged-suppressed-a",
      tenant_id: TENANT_A,
      donation_id: FILTER_SUPPRESSED_GIFT_A,
      fund_id: FILTER_FUND_A1,
      missionary_id: null,
      status: "posted",
      review_reason: null,
      receipt_status: "suppressed",
      crm_post_status: "posted",
    },
    {
      id: "staged-foreign-b",
      tenant_id: TENANT_B,
      donation_id: FILTER_FOREIGN_GIFT_B,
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
      id: "posted-line-a",
      tenant_id: TENANT_A,
      donation_id: FILTER_LINE_GIFT_A,
    },
    {
      id: "posted-adjusted-a",
      tenant_id: TENANT_A,
      donation_id: FILTER_ADJUSTED_GIFT_A,
    },
    {
      id: "posted-foreign-b",
      tenant_id: TENANT_B,
      donation_id: FILTER_FOREIGN_GIFT_B,
    },
  ],
  contribution_corrections: [],
  contribution_correction_requests: [],
  contribution_adjustments: [],
  staged_gift_allocations: [],
  funds: [
    { id: FILTER_FUND_A1, tenant_id: TENANT_A, name: "General A1" },
    { id: FILTER_FUND_A2, tenant_id: TENANT_A, name: "Adjusted A2" },
    { id: FILTER_FUND_B1, tenant_id: TENANT_B, name: "Foreign B1" },
  ],
};

const FILTER_EFFECTIVE_TARGETS: Record<
  string,
  { fundIds: string[]; missionaryIds: string[]; receiptStatus: string }
> = {
  [FILTER_LINE_GIFT_A]: {
    fundIds: [FILTER_FUND_A1],
    missionaryIds: [FILTER_WORKER_A1],
    receiptStatus: "sent",
  },
  [FILTER_ADJUSTED_GIFT_A]: {
    fundIds: [FILTER_FUND_A2],
    missionaryIds: [FILTER_WORKER_A2],
    receiptStatus: "failed",
  },
  [FILTER_SUPPRESSED_GIFT_A]: {
    fundIds: [FILTER_FUND_A1],
    missionaryIds: [],
    receiptStatus: "not_sent",
  },
  [FILTER_FOREIGN_GIFT_B]: {
    fundIds: [FILTER_FUND_B1],
    missionaryIds: [FILTER_WORKER_B1],
    receiptStatus: "sent",
  },
};

function filteredSessionOf(tenantId: string) {
  const tables = Object.fromEntries(
    Object.entries(FILTER_ROWS).map(([table, rows]) => [
      table,
      rows.filter((row) => row.tenant_id === tenantId),
    ]),
  );

  const strict = strictTableClient(tables);
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];

  const wrapDonations = (rows: Record<string, unknown>[]) => {
    const query = strictTableClient({ donations: rows }).from("donations");

    const wrapped = Object.assign(query, {
      or() {
        return wrapped;
      },
    });

    return wrapped;
  };

  return {
    rpcCalls,
    rpc(fn: string, args: Record<string, unknown> = {}) {
      rpcCalls.push({ fn, args });

      if (fn === "staff_filtered_contributions") {
        const fundIds = (args.p_fund_ids as string[] | null) ?? null;

        const missionaryIds =
          (args.p_missionary_ids as string[] | null) ?? null;

        const receiptStatuses =
          (args.p_receipt_statuses as string[] | null) ?? null;

        const matching = (tables.donations ?? []).filter((row) => {
          const target = FILTER_EFFECTIVE_TARGETS[String(row.id)];

          if (!target) {
            return false;
          }

          if (
            fundIds &&
            fundIds.length > 0 &&
            !target.fundIds.some((id) => fundIds.includes(id))
          ) {
            return false;
          }

          if (
            missionaryIds &&
            missionaryIds.length > 0 &&
            !target.missionaryIds.some((id) => missionaryIds.includes(id))
          ) {
            return false;
          }

          if (
            receiptStatuses &&
            receiptStatuses.length > 0 &&
            !receiptStatuses.includes(target.receiptStatus)
          ) {
            return false;
          }

          return true;
        });

        return wrapDonations(matching);
      }

      if (fn === "staff_posted_contribution_rows") {
        const donationIds = (args.p_donation_ids as string[]) ?? [];

        return Promise.resolve({
          data: donationIds.map((donationId) => {
            const target = FILTER_EFFECTIVE_TARGETS[donationId];

            return {
              donation_id: donationId,
              correction_state:
                donationId === FILTER_ADJUSTED_GIFT_A ? "applied" : "none",
              line_count: 1,
              lines: [
                {
                  line_number: 1,
                  fund_id: target?.fundIds[0] ?? null,
                  fund_name:
                    target?.fundIds[0] === FILTER_FUND_A2
                      ? "Adjusted A2"
                      : "General A1",
                  missionary_id: target?.missionaryIds[0] ?? null,
                  worker_public_name:
                    target?.missionaryIds[0] === FILTER_WORKER_A2
                      ? "Worker A2"
                      : "Worker A1",
                  is_fee_cover: false,
                  amount: 5000,
                },
              ],
            };
          }),
          error: null,
        });
      }

      if (fn === "tenant_member_directory") {
        return Promise.resolve({ data: [], error: null });
      }

      if (fn === "staff_receipt_delivery_states") {
        const own = new Set(
          (tables.donations ?? []).map((row) => String(row.id)),
        );

        return Promise.resolve({
          data: ((args.p_contribution_ids as string[]) ?? [])
            .filter((id) => own.has(id) && FILTER_EFFECTIVE_TARGETS[id])
            .map((id) => {
              const current = FILTER_EFFECTIVE_TARGETS[id]!.receiptStatus;

              return {
                contribution_id: id,
                state: current === "not_sent" ? "withheld" : current,
                receipt_status: current,
                facts_version: 1,
                receipt_number: 3,
                reason: current === "not_sent" ? "contact_blocked" : null,
                attempted_at: null,
                next_attempt_at: null,
              };
            }),
          error: null,
        });
      }

      if (fn === "crm_missionary_labels") {
        return Promise.resolve({
          data: ((args.p_ids as string[]) ?? []).map((id) => ({
            id,
            profile_id: `${id}-login`,
            member_profile_id: `${id}-login`,
            display_name: id === FILTER_WORKER_A2 ? "Worker A2" : "Worker A1",
            email: null,
          })),
          error: null,
        });
      }

      return Promise.resolve({
        data: null,
        error: { message: `unexpected rpc ${fn}` },
      });
    },
    from(table: string) {
      if (table === "donations") {
        return wrapDonations(tables.donations ?? []);
      }

      return strict.from(table);
    },
  };
}

describe("GET /api/admin/contributions filters line-based gifts, posted adjustments and receipt statuses (AL-2681)", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  async function requestFiltered(tenantId: string, query: string) {
    const session = filteredSessionOf(tenantId);
    routeMocks.getAuthContext.mockResolvedValue(staffOf(tenantId));
    routeMocks.requestCarriesSupabaseSession.mockReturnValue(true);
    routeMocks.createRequestSessionClient.mockResolvedValue(session);

    const response = await contributionsGET(
      new NextRequest(`http://localhost:3030/api/admin/contributions?${query}`),
    );

    const body = (await response.json()) as { rows: { id: string }[] };

    return { body, response, session };
  }

  it("returns line-based gifts when filtering by fundId and excludes gifts adjusted away to another fund", async () => {
    const { body, response } = await requestFiltered(
      TENANT_A,
      `fundId=${FILTER_FUND_A1}`,
    );

    expect(response.status).toBe(200);
    expect(body.rows.map((row) => row.id)).toEqual([
      FILTER_LINE_GIFT_A,
      FILTER_SUPPRESSED_GIFT_A,
    ]);
  });

  it("returns a gift with a posted fund adjustment when filtering by its adjusted fundId", async () => {
    const { body, response } = await requestFiltered(
      TENANT_A,
      `fundId=${FILTER_FUND_A2}`,
    );

    expect(response.status).toBe(200);
    expect(body.rows.map((row) => row.id)).toEqual([FILTER_ADJUSTED_GIFT_A]);
  });

  it("returns line-based gifts and adjusted gifts by effective missionaryId", async () => {
    const initial = await requestFiltered(
      TENANT_A,
      `missionaryId=${FILTER_WORKER_A1}`,
    );

    expect(initial.response.status).toBe(200);
    expect(initial.body.rows.map((row) => row.id)).toEqual([
      FILTER_LINE_GIFT_A,
    ]);

    const adjusted = await requestFiltered(
      TENANT_A,
      `missionaryId=${FILTER_WORKER_A2}`,
    );

    expect(adjusted.response.status).toBe(200);
    expect(adjusted.body.rows.map((row) => row.id)).toEqual([
      FILTER_ADJUSTED_GIFT_A,
    ]);
  });

  it.each([
    ["sent", [FILTER_LINE_GIFT_A]],
    ["failed", [FILTER_ADJUSTED_GIFT_A]],
    ["not_sent", [FILTER_SUPPRESSED_GIFT_A]],
  ])(
    "filters by the current receiptStatus=%s, shows that same status on every row it returns, and never leaks another organization's row",
    async (receiptStatus, expectedIds) => {
      const { body, response } = await requestFiltered(
        TENANT_A,
        `receiptStatus=${receiptStatus}`,
      );

      expect(response.status).toBe(200);
      expect(body.rows.map((row) => row.id)).toEqual(expectedIds);
      expect(
        body.rows.map(
          (row) => (row as { receiptStatus?: string }).receiptStatus,
        ),
      ).toEqual(expectedIds.map(() => receiptStatus));
      expect(body.rows.map((row) => row.id)).not.toContain(
        FILTER_FOREIGN_GIFT_B,
      );
    },
  );

  it("never returns another organization's gift when filtering by another organization's fundId or missionaryId", async () => {
    const foreignFund = await requestFiltered(
      TENANT_A,
      `fundId=${FILTER_FUND_B1}`,
    );

    expect(foreignFund.response.status).toBe(200);
    expect(foreignFund.body.rows).toEqual([]);

    const foreignWorker = await requestFiltered(
      TENANT_A,
      `missionaryId=${FILTER_WORKER_B1}`,
    );

    expect(foreignWorker.response.status).toBe(200);
    expect(foreignWorker.body.rows).toEqual([]);
  });
});
