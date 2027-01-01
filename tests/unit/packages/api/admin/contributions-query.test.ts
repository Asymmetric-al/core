import { createCheckedFetch } from "../checked-fetch";
import { AuthClient } from "@supabase/supabase-js";
import { createAuthRequests } from "../../../auth/next-auth-request";
import type { JsonObject } from "@asym/database/types";
import {
  administrator,
  callerFetch,
  contributionListRows,
} from "./organization-funds-fixture";
import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "../../../../../packages/auth/e2e-auth";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import { NextRequest } from "next/server";
import { afterEach, aroundEach, describe, expect, it, vi } from "vitest";
import { GET as contributionsGET } from "../../../../../packages/api/src/admin/contributions";
import { buildStaffFilteredContributionsArgs } from "../../../../../packages/api/src/admin/contributions/service";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  standardWorker,
  workerNamesResponse,
} from "../../../../../packages/api/tests/fixtures/worker-names";
import { z } from "zod";
import {
  SUPPORTED_SORT_FIELDS,
  decodeContributionCursor,
  encodeContributionCursor,
  parseAdminContributionsParams,
} from "../../../../../packages/api/src/admin/contributions/query";
import type { ContributionSortField } from "../../../../../packages/api/src/admin/contributions/query";

function rawCursor(value: unknown) {
  return Buffer.from(JSON.stringify(value), "utf-8").toString("base64url");
}

const listAnswer = z.looseObject({
  rows: z.array(
    z.looseObject({
      id: z.string(),
      receiptStatus: z.string(),
      receiptState: z.unknown(),
      shared: z.looseObject({
        postingState: z.string().optional(),
        giftDatePending: z.boolean().optional(),
      }),
    }),
  ),
});

const routeMocks = vi.hoisted(() => ({
  getAdminClient: vi.fn(() => {
    throw new Error("Forbidden service client");
  }),
  sessionRequest: vi.fn(),
}));

const { checkedFetch, transportFailures } = createCheckedFetch();

function installCaller(
  tenantId: string,
  session?: Pick<ReturnType<typeof sessionOf>, "readRequest">,
  role: "staff" | "donor" = "staff",
) {
  vi.stubGlobal(
    "fetch",
    checkedFetch(
      callerFetch(
        {
          ...administrator,
          assignmentId: ASSIGNMENT,
          userId: USER,
          tenantId,
          profileId: USER,
          email: null,
          role,
          staffRole: role === "staff" ? "finance" : null,
          isTenantAdmin: false,
          revision: "2026-11-19T00:00:00Z",
        },
        async (url, request) => {
          routeMocks.sessionRequest(request, {
            tenantId: request.headers.get("x-asym-tenant"),
            assignmentId: request.headers.get("x-asym-assignment"),
          });

          if (!session) {
            throw new Error(`Unexpected caller request ${url.pathname}`);
          }

          return await session.readRequest(url, request);
        },
        "contributions-fixture",
      ),
    ),
  );
}

async function refuseBeforeSession(request: NextRequest) {
  const requests = createAuthRequests();
  const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");

  try {
    const response = await requests.inRequest(request, () =>
      contributionsGET(request),
    );

    await requests.settle();
    const authClients = new Set(registrations.mock.contexts);
    expect(authClients.size, "Only the unscoped authentication client").toBe(1);

    for (const client of authClients) {
      expect(client).not.toHaveProperty(["headers", "x-asym-tenant"]);
      expect(client).not.toHaveProperty(["headers", "x-asym-assignment"]);
    }

    return response;
  } finally {
    registrations.mockRestore();
  }
}

async function sessionlessRequest(path: string) {
  vi.stubEnv("E2E_AUTH_BYPASS", "1");

  const cookie = await createE2EAuthCookieValue({
    userId: USER,
    tenantId: TENANT_A,
    role: "staff",
    profileId: USER,
    memberships: [
      {
        id: ASSIGNMENT,
        tenantId: TENANT_A,
        role: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
      },
    ],
  });

  return new NextRequest(
    `http://localhost:3030/api/admin/contributions${path}`,
    {
      headers: {
        cookie: `${E2E_AUTH_COOKIE_NAMES.admin}=${cookie}`,
        "x-asym-role-class": "staff",
      },
    },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

aroundEach(async (run) => {
  await runWithOperationResources(
    { createAuditLogger, getAdminClient: routeMocks.getAdminClient },
    run,
  );
});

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

  it.each(["snet", "sent,snet", "SENT"])(
    "refuses the unknown receipt status %s instead of listing every gift",
    (receiptStatus) => {
      expect(() =>
        parseAdminContributionsParams(new URLSearchParams({ receiptStatus })),
      ).toThrow(
        expect.objectContaining({
          status: 400,
          code: "INVALID_RECEIPT_STATUS",
        }),
      );
    },
  );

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
          field: z.enum(SUPPORTED_SORT_FIELDS).parse(params.get("sort")),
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
    expect(
      parseAdminContributionsParams(new URLSearchParams()).cursor,
    ).toBeNull();
    expect(
      parseAdminContributionsParams(new URLSearchParams("after=")).cursor,
    ).toBeNull();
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

const giftDateCursor = (overrides: import("@asym/database/types").JsonObject) =>
  rawCursor({
    id: GIFT_ID,
    field: "giftDate",
    direction: "desc",
    value: "2026-10-02",
    ...overrides,
  });

const REFUSED_AFTER = {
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

const REFUSED_FOR_SORT: [
  string,
  import("@asym/database/types").JsonObject,
  string,
][] = [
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

const ROWS = {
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
  gift_disputes: [],
  posted_gifts: [],
  funds: [
    { id: `${TENANT_A}-fund`, tenant_id: TENANT_A, name: "Water A" },
    { id: `${TENANT_B}-fund`, tenant_id: TENANT_B, name: "Water B" },
  ],
};

const RECEIPT_STATES = new Map(
  Object.entries({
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
  }),
);

type Directory = Record<
  string,
  { profile_id: string; display_name: string; email: string }[]
>;

const DIRECTORY = {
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

const SESSION_WORKERS = [
  standardWorker(`${TENANT_A}-worker`, TENANT_A, "Worker of A"),
  standardWorker(`${TENANT_B}-worker`, TENANT_B, "Worker of B"),
];

function sessionOf(
  tenantId: string,
  directory: Directory = DIRECTORY,
  donorMatches: string[] = [],
  stored: Record<string, import("@asym/database/types").JsonObject[]> = ROWS,
  hasDonorSearch = true,
) {
  const tables: Record<string, import("@asym/database/types").JsonObject[]> =
    Object.fromEntries(
      Object.entries(stored).map(([table, rows]) => [
        table,
        rows.filter((row) => row.tenant_id === tenantId),
      ]),
    );

  const strict = strictTableClient(tables);
  const read: string[] = [];
  const listArgs: import("@asym/database/types").JsonObject[] = [];
  const donorSearches: string[] = [];
  const donorTerms: unknown[] = [];

  const rpc = vi.fn(
    async (fn: string, args: import("@asym/database/types").JsonObject) => {
      if (fn === "staff_receipt_delivery_states") {
        const own = new Set((tables.donations ?? []).map((row) => row.id));

        return {
          data: z
            .array(z.string())
            .parse(args.p_contribution_ids)
            .filter((id) => own.has(id) && RECEIPT_STATES.has(id))
            .map((id) => RECEIPT_STATES.get(id)),
          error: null,
        };
      }

      if (args.p_tenant_id !== tenantId) {
        return { data: null, error: { code: "42501", message: "refused" } };
      }

      if (fn === "search_donor_ids") {
        donorTerms.push(args.p_term);

        return hasDonorSearch
          ? { data: donorMatches.map((id) => ({ id })), error: null }
          : { data: null, error: { code: "PGRST202", message: "not found" } };
      }

      if (fn === "tenant_member_directory") {
        const ids = z.array(z.string()).parse(args.p_profile_ids);

        return {
          data: (directory[tenantId] ?? []).filter((row) =>
            ids.includes(row.profile_id),
          ),
          error: null,
        };
      }

      throw new Error(`Unexpected RPC ${fn}`);
    },
  );

  async function readRequest(
    { pathname, searchParams }: URL,
    request: Request,
  ) {
    const listed =
      pathname === "/rest/v1/rpc/staff_gift_list" && request.method === "POST";

    if (
      !listed &&
      pathname.startsWith("/rest/v1/rpc/") &&
      request.method === "POST"
    ) {
      const args = z.record(z.string(), z.json()).parse(await request.json());
      const { data, error } = await rpc(pathname.slice(13), args);

      return Response.json(error ?? data, { status: error ? 400 : 200 });
    }

    if (
      !listed &&
      (!pathname.startsWith("/rest/v1/") || request.method !== "GET")
    ) {
      throw new Error(`Unexpected contribution request ${pathname}`);
    }

    const table = listed ? "donations" : pathname.slice(9);
    read.push(listed ? "rpc/staff_gift_list" : table);

    if (table === "missionaries") {
      return workerNamesResponse(new URL(request.url), SESSION_WORKERS);
    }

    const donorSearch = table === "donors" && searchParams.has("or");

    const after =
      table === "account_links" ? searchParams.get("user_id") : null;

    let query = strict.from(table);

    if (listed) {
      const args = z.record(z.string(), z.json()).parse(await request.json());
      listArgs.push(args);

      query = strictTableClient({
        donations: contributionListRows(tables.donations ?? [], args),
      }).from(table);
    } else if (donorSearch) {
      query = strictTableClient({
        donors: (tables.donors ?? []).filter((row) =>
          donorMatches.includes(z.string().parse(row.id)),
        ),
      }).from(table);
    } else if (after?.startsWith("gt.")) {
      query = strictTableClient({
        account_links: (tables.account_links ?? []).filter(
          (row) => z.string().parse(row.user_id) > after.slice(3),
        ),
      }).from(table);
    }

    for (const [key, term] of searchParams) {
      if (key === "select") {
        query.select(term);
      } else if (key === "order") {
        for (const order of term.split(",")) {
          const [column, direction, nulls] = order.split(".");
          query.order(z.string().parse(column), {
            ascending: direction !== "desc",
            nullsFirst: nulls === "nullsfirst",
          });
        }
      } else if (key === "or" && table === "donations") {
        continue;
      } else if (key === "or" && donorSearch) {
        donorSearches.push(term.slice(1, -1));
      } else if (key === "limit") {
        query.limit(Number(term));
      } else if (term.startsWith("eq.")) {
        query.eq(key, term.slice(3));
      } else if (key === "amount" && term.startsWith("lte.")) {
        query.lte(key, z.coerce.number().parse(term.slice(4)));
      } else if (key === "amount" && term.startsWith("gte.")) {
        query.gte(key, z.coerce.number().parse(term.slice(4)));
      } else if (
        key === "user_id" &&
        term === after &&
        term.startsWith("gt.")
      ) {
        continue;
      } else if (term.startsWith("in.(")) {
        query.in(key, term.slice(4, -1).split(","));
      } else if (term === "not.is.null") {
        query.not(key, "is", null);
      } else {
        throw new Error(`Unexpected ${table} filter ${key}`);
      }
    }

    const { error, data } = await query;

    return Response.json(error ?? data, { status: error ? 400 : 200 });
  }

  return { read, rpc, listArgs, donorSearches, donorTerms, readRequest };
}

const sessionHeaders = {
  authorization: "Bearer contributions-fixture",
  "x-asym-role-class": "staff",
};

const listRequest = (role = "staff") =>
  new NextRequest("http://localhost:3030/api/admin/contributions", {
    headers: { ...sessionHeaders, "x-asym-role-class": role },
  });

describe("GET /api/admin/contributions on the caller's session (AL-2681 P1-7)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("reads every table and reader through the session client and never builds a service-role client", async () => {
    const session = sessionOf(TENANT_A);
    installCaller(TENANT_A, session);

    const response = await contributionsGET(listRequest());

    expect(response.status).toBe(200);

    const body = listAnswer.parse(await response.json());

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
    expect(
      session.read.filter((table) => table === "missionaries"),
    ).toHaveLength(1);
    const names = session.rpc.mock.calls.map(([fn]) => fn);
    expect(names).toHaveLength(2);
    expect(new Set(names)).toEqual(
      new Set(["staff_receipt_delivery_states", "tenant_member_directory"]),
    );
    expect(routeMocks.sessionRequest).toHaveBeenCalledWith(expect.anything(), {
      tenantId: TENANT_A,
      assignmentId: ASSIGNMENT,
    });
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("answers a second organization's staff their own gifts only, and nothing of the first", async () => {
    const session = sessionOf(TENANT_B);
    installCaller(TENANT_B, session);

    const response = await contributionsGET(listRequest());
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(
      listAnswer.parse(JSON.parse(text)).rows.map((row) => row.id),
    ).toEqual(["gift-b1"]);
    expect(text).not.toContain("gift-a");
    expect(text).not.toContain("Directory Name A1");
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("shows each gift's current receipt state and version from the caller's own read, over the staged status, and a second organization sees only its own", async () => {
    const sessionA = sessionOf(TENANT_A);
    installCaller(TENANT_A, sessionA);

    const answerA = await contributionsGET(listRequest());
    expect(answerA.status).toBe(200);

    const bodyA = listAnswer.parse(await answerA.json());

    expect(bodyA.rows.map((row) => [row.id, row.receiptStatus])).toEqual([
      ["gift-a1", "pending"],
      ["gift-a2", "unavailable"],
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
    expect(bodyA.rows[1]?.receiptState).toBeNull();
    expect(
      sessionA.rpc.mock.calls.find(
        ([fn]) => fn === "staff_receipt_delivery_states",
      )?.[1],
    ).toEqual({
      p_contribution_ids: ["gift-a1", "gift-a2"],
      p_include_attempts: true,
    });

    const sessionB = sessionOf(TENANT_B);
    installCaller(TENANT_B, sessionB);

    const answerB = await contributionsGET(listRequest());
    const text = await answerB.text();

    expect(answerB.status).toBe(200);
    expect(listAnswer.parse(JSON.parse(text)).rows).toMatchObject([
      {
        id: "gift-b1",
        receiptStatus: "sent",
        receiptState: {
          state: "sent",
          factsVersion: 1,
        },
      },
    ]);
    expect(text.replaceAll('"giverWithheld":', "")).not.toContain("held");
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it.each([
    ["with its own date", "2026-10-01", undefined],
    ["without one", null, true],
  ])(
    "reads the staged gift's date, so an unposted gift %s answers whether its date is still open (FR-77)",
    async (_name, stagedDate, giftDatePending) => {
      const session = sessionOf(TENANT_A, DIRECTORY, [], {
        ...ROWS,
        donations: ROWS.donations.map((gift) => ({
          ...gift,
          intake_format: "line_based",
        })),
        staged_gifts: ROWS.staged_gifts.map((gift) => ({
          ...gift,
          gift_date: stagedDate,
        })),
      });

      installCaller(TENANT_A, session);

      const response = await contributionsGET(listRequest());
      expect(response.status).toBe(200);

      const [row] = listAnswer.parse(await response.json()).rows;

      expect(row?.id).toBe("gift-a1");
      expect(row?.shared.postingState).toBe("needs_review");
      expect(row?.shared.giftDatePending).toBe(giftDatePending);
    },
  );

  it("refuses a sessionless end-to-end bypass request with 401 SESSION_REQUIRED: the service-role fallback is gone (Q5)", async () => {
    vi.stubGlobal("fetch", routeMocks.sessionRequest);
    const response = await refuseBeforeSession(await sessionlessRequest(""));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: "SESSION_REQUIRED",
    });
    expect(routeMocks.sessionRequest).not.toHaveBeenCalled();
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });

  it.each(
    Object.entries({
      "(": "ann (fin",
      ")": "finance)",
      ",": "finance), 1",
      "%": "100% giv",
    }),
  )(
    "finds a donor by a linked login whose directory name holds %s, matched literally by a search that holds that character",
    async (_character, term) => {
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

      installCaller(TENANT_A, session);

      const response = await contributionsGET(
        new NextRequest(
          `http://localhost:3030/api/admin/contributions?q=${encodeURIComponent(term)}`,
          { headers: sessionHeaders },
        ),
      );

      expect(response.status).toBe(200);
      expect(
        session.listArgs,
        "the linked login's donor narrows the donations read",
      ).toContainEqual(
        expect.objectContaining({ p_search_donor_ids: ["donor-a1"] }),
      );
    },
  );

  it("refuses a donor assignment, which holds no admin.gifts.manage, before any read", async () => {
    installCaller(TENANT_A, undefined, "donor");

    const response = await refuseBeforeSession(listRequest("donor"));

    expect(response.status).toBe(403);
    expect(routeMocks.sessionRequest).not.toHaveBeenCalled();
    expect(routeMocks.getAdminClient).not.toHaveBeenCalled();
  });
});

const SEARCH_PATTERN_BY_CHARACTER: [string, string, string][] = [
  ["_", String.raw`"%x\\_y%"`, String.raw`%x\_y%`],
  ["%", String.raw`"%x\\%y%"`, String.raw`%x\%y%`],
  ["\\", String.raw`"%x\\\\y%"`, String.raw`%x\\y%`],
  ['"', String.raw`"%x\"y%"`, '%x"y%'],
  [",", String.raw`"%x,y%"`, "%x,y%"],
  ["(", String.raw`"%x(y%"`, "%x(y%"],
  [")", String.raw`"%x)y%"`, "%x)y%"],
  [".", String.raw`"%x.y%"`, "%x.y%"],
  [":", String.raw`"%x:y%"`, "%x:y%"],
  ["*", String.raw`"%x*y%"`, "%x*y%"],
];

async function listAs(session: ReturnType<typeof sessionOf>, query: string) {
  installCaller(TENANT_A, session);

  return await contributionsGET(
    new NextRequest(`http://localhost:3030/api/admin/contributions?${query}`, {
      headers: sessionHeaders,
    }),
  );
}

describe("GET /api/admin/contributions takes the search term and the cursor as data, never as filter text (AL-2681)", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each(SEARCH_PATTERN_BY_CHARACTER)(
    "a term holding %s is sent to the donor search as it was typed, and to the reader as one LIKE-escaped argument with the donors it matched (FR-76)",
    async (character, _quoted, pattern) => {
      const session = sessionOf(TENANT_A, DIRECTORY, ["donor-a2"]);

      const response = await listAs(
        session,
        `q=${encodeURIComponent(`x${character}y`)}`,
      );

      expect(response.status).toBe(200);
      expect(session.donorTerms).toEqual([`x${character}y`]);
      expect(session.donorSearches).toEqual([]);
      expect(session.listArgs).toContainEqual(
        expect.objectContaining({
          p_search_pattern: pattern,
          p_search_donor_ids: ["donor-a2"],
        }),
      );
    },
  );

  it.each(SEARCH_PATTERN_BY_CHARACTER)(
    "a term holding %s is sent as one quoted, LIKE-escaped value to a database without the donor search function, and to the reader as one LIKE-escaped argument with the donors it matched",
    async (character, quoted, pattern) => {
      const session = sessionOf(TENANT_A, DIRECTORY, ["donor-a2"], ROWS, false);

      const response = await listAs(
        session,
        `q=${encodeURIComponent(`x${character}y`)}`,
      );

      expect(response.status).toBe(200);
      expect(session.donorSearches).toEqual([
        `name.ilike.${quoted},email.ilike.${quoted},organization.ilike.${quoted}`,
      ]);
      expect(session.listArgs).toContainEqual(
        expect.objectContaining({
          p_search_pattern: pattern,
          p_search_donor_ids: ["donor-a2"],
        }),
      );
    },
  );

  it("a transaction search with no matching donor sends the reader the LIKE-escaped term and no donors", async () => {
    const session = sessionOf(TENANT_A);

    const response = await listAs(session, "q=pi_3x");

    expect(response.status).toBe(200);
    expect(session.listArgs).toHaveLength(1);
    expect(session.listArgs[0]).toMatchObject({
      p_search_pattern: String.raw`%pi\_3x%`,
    });
    expect(session.listArgs[0]).not.toHaveProperty("p_search_donor_ids");
  });

  it.each([
    [
      "giftDate desc",
      "sort=giftDate&dir=desc",
      "2026-10-02",
      { p_sort: "gift_date", p_descending: true, p_after_value: "2026-10-02" },
    ],
    [
      "amount asc",
      "sort=amount&dir=asc",
      2500,
      { p_sort: "amount", p_descending: false, p_after_value: "2500" },
    ],
    [
      "createdAt desc",
      "sort=createdAt&dir=desc",
      "2026-10-02T10:00:00.5+00:00",
      {
        p_sort: "created_at",
        p_descending: true,
        p_after_value: "2026-10-02T10:00:00.5+00:00",
      },
    ],
    [
      "status desc, a nullable column, so the rows with no status follow",
      "sort=status&dir=desc",
      "completed",
      { p_sort: "status", p_descending: true, p_after_value: "completed" },
    ],
    [
      "paymentMethod asc from a stored value holding a space",
      "sort=paymentMethod&dir=asc",
      "Credit Card",
      {
        p_sort: "payment_method",
        p_descending: false,
        p_after_value: "Credit Card",
      },
    ],
    [
      "status desc from a stored value holding a double quote and a backslash",
      "sort=status&dir=desc",
      'held "manual" \\ review',
      {
        p_sort: "status",
        p_descending: true,
        p_after_value: 'held "manual" \\ review',
      },
    ],
    [
      "source asc from a forged value carrying a quote and ),or(, which stays one value",
      "sort=source&dir=asc",
      '"),or(tenant_id.neq.x',
      {
        p_sort: "source",
        p_descending: false,
        p_after_value: '"),or(tenant_id.neq.x',
      },
    ],
    [
      "source asc from a row with no source, so only later rows with no source follow",
      "sort=source&dir=asc",
      null,
      { p_sort: "source", p_descending: false, p_after_value: undefined },
    ],
  ])(
    "a valid cursor for %s reaches the reader as its sort, direction, value and id, never as filter text",
    async (_title, sort, value, expected) => {
      const params = new URLSearchParams(sort);
      const session = sessionOf(TENANT_A);

      const after = encodeContributionCursor({
        id: GIFT_ID,
        field: z.enum(SUPPORTED_SORT_FIELDS).parse(params.get("sort")),
        direction: params.get("dir") === "asc" ? "asc" : "desc",
        value,
      });

      const response = await listAs(session, `${sort}&after=${after}`);

      expect(response.status).toBe(200);
      expect(session.listArgs).toHaveLength(1);
      expect(session.listArgs[0]).toMatchObject({
        p_sort: expected.p_sort,
        p_descending: expected.p_descending,
        p_after_id: GIFT_ID,
      });
      expect(session.listArgs[0]?.p_after_value).toBe(expected.p_after_value);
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
      await expect(response.json()).resolves.toMatchObject({
        code: "INVALID_CURSOR",
      });
      expect(session.read).toEqual([]);
      expect(session.rpc).not.toHaveBeenCalled();
    },
  );

  it("applies zero amountMax filter rather than dropping it as falsy and encodes nextCursor from the last visible row", async () => {
    const sessionZero = sessionOf(TENANT_A);
    const zeroResponse = await listAs(sessionZero, "amountMin=0&amountMax=0");

    expect(zeroResponse.status).toBe(200);
    expect(sessionZero.listArgs).toContainEqual(
      expect.objectContaining({ p_amount_min: 0, p_amount_max: 0 }),
    );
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
    expect(sessionSecondPage.listArgs).toContainEqual(
      expect.objectContaining({
        p_sort: "amount",
        p_descending: true,
        p_after_value: "0",
        p_after_id: GIFT_ID,
      }),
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

const FILTER_ROWS = {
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
  donors: ROWS.donors,
  account_links: ROWS.account_links,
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
  gift_disputes: [],
  funds: [
    { id: FILTER_FUND_A1, tenant_id: TENANT_A, name: "General A1" },
    { id: FILTER_FUND_A2, tenant_id: TENANT_A, name: "Adjusted A2" },
    { id: FILTER_FUND_B1, tenant_id: TENANT_B, name: "Foreign B1" },
  ],
};

const FILTER_EFFECTIVE_TARGETS = new Map(
  Object.entries({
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
  }),
);

async function readFilteredRows(
  table: string,
  rows: JsonObject[] | undefined,
  searchParams: URLSearchParams,
) {
  if (!rows) {
    throw new Error(`Unexpected table ${table}`);
  }

  const query = strictTableClient({ [table]: rows }).from(table);

  for (const [key, term] of searchParams) {
    if (key === "select") {
      query.select(term);
    } else if (key === "order") {
      for (const order of term.split(",")) {
        const [column, direction, nulls] = order.split(".");
        query.order(z.string().parse(column), {
          ascending: direction !== "desc",
          nullsFirst: nulls === "nullsfirst",
        });
      }
    } else if (key === "or" && table === "donations") {
      expect(term).toContain(
        "status.in.(processing,completed,failed,refunded)",
      );
    } else if (key === "limit") {
      query.limit(Number(term));
    } else if (term.startsWith("eq.")) {
      query.eq(key, term.slice(3));
    } else if (term.startsWith("in.(")) {
      query.in(key, term.slice(4, -1).split(","));
    } else if (term === "not.is.null") {
      query.not(key, "is", null);
    } else {
      throw new Error(`Unexpected ${table} filter ${key}`);
    }
  }

  const { error, data } = await query;

  return Response.json(error ?? data, { status: error ? 400 : 200 });
}

function filteredSessionOf(tenantId: string) {
  const tables: Record<string, JsonObject[]> = Object.fromEntries(
    Object.entries(FILTER_ROWS).map(([table, rows]) => [
      table,
      rows.filter((row) => row.tenant_id === tenantId),
    ]),
  );

  const rpcCalls: { fn: string; args: JsonObject }[] = [];
  const ids = z.array(z.string());

  const readRequest = async (
    { pathname, searchParams }: URL,
    request: Request,
  ) => {
    const fn = pathname.slice("/rest/v1/rpc/".length);

    if (pathname.startsWith("/rest/v1/rpc/") && request.method === "POST") {
      const args = z.record(z.string(), z.json()).parse(await request.json());
      rpcCalls.push({ fn, args });

      if (fn === "staff_gift_list") {
        const fundIds = ids.nullish().parse(args.p_fund_ids);
        const missionaryIds = ids.nullish().parse(args.p_missionary_ids);
        const receiptStatuses = ids.nullish().parse(args.p_receipt_statuses);

        const filtering = [fundIds, missionaryIds, receiptStatuses].some(
          (values) => (values?.length ?? 0) > 0,
        );

        const matching = (tables.donations ?? []).filter((row) => {
          const target = FILTER_EFFECTIVE_TARGETS.get(z.string().parse(row.id));

          if (!target) {
            return !filtering;
          }

          if (
            fundIds !== undefined &&
            fundIds !== null &&
            fundIds.length > 0 &&
            !target.fundIds.some((id) => fundIds.includes(id))
          ) {
            return false;
          }

          if (
            missionaryIds !== undefined &&
            missionaryIds !== null &&
            missionaryIds.length > 0 &&
            !target.missionaryIds.some((id) => missionaryIds.includes(id))
          ) {
            return false;
          }

          if (
            receiptStatuses !== undefined &&
            receiptStatuses !== null &&
            receiptStatuses.length > 0 &&
            !receiptStatuses.includes(target.receiptStatus)
          ) {
            return false;
          }

          return true;
        });

        return await readFilteredRows(
          "donations",
          contributionListRows(matching, args),
          searchParams,
        );
      }

      if (fn === "staff_posted_contribution_rows") {
        const donationIds = ids.parse(args.p_donation_ids);

        return Response.json(
          donationIds.map((donationId) => {
            const target = FILTER_EFFECTIVE_TARGETS.get(donationId);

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
        );
      }

      if (fn === "tenant_member_directory") {
        return Response.json([]);
      }

      if (fn === "staff_receipt_delivery_states") {
        const own = new Set(
          (tables.donations ?? []).map((row) => z.string().parse(row.id)),
        );

        return Response.json(
          ids
            .parse(args.p_contribution_ids)
            .filter((id) => own.has(id) && FILTER_EFFECTIVE_TARGETS.has(id))
            .map((id) => {
              const current = z
                .string()
                .parse(FILTER_EFFECTIVE_TARGETS.get(id)?.receiptStatus);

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
        );
      }

      return Response.json(
        { message: `unexpected rpc ${fn}` },
        { status: 400 },
      );
    }

    if (request.method !== "GET" || !pathname.startsWith("/rest/v1/")) {
      throw new Error(`Unexpected filtered read ${pathname}`);
    }

    const table = pathname.slice("/rest/v1/".length);

    if (table === "missionaries") {
      return workerNamesResponse(new URL(request.url), [
        standardWorker(FILTER_WORKER_A1, TENANT_A, "Worker A1"),
        standardWorker(FILTER_WORKER_A2, TENANT_A, "Worker A2"),
      ]);
    }

    return await readFilteredRows(table, tables[table], searchParams);
  };

  return { readRequest, rpcCalls };
}

describe("GET /api/admin/contributions filters line-based gifts, posted adjustments and receipt statuses (AL-2681)", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  async function requestFiltered(tenantId: string, query: string) {
    const session = filteredSessionOf(tenantId);
    installCaller(tenantId, session);

    const response = await contributionsGET(
      new NextRequest(
        `http://localhost:3030/api/admin/contributions?${query}`,
        { headers: sessionHeaders },
      ),
    );

    const body = listAnswer.parse(await response.json());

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
      expect(body.rows.map((row) => row.receiptStatus)).toEqual(
        expectedIds.map(() => receiptStatus),
      );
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
