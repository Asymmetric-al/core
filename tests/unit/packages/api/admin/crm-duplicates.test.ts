import { hasContextCapability, hasContextRoleClass } from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { createDuplicatePairsGet } from "../../../../../packages/api/src/admin/crm/duplicates/index";
import { createDuplicatePairGet } from "../../../../../packages/api/src/admin/crm/duplicates/pair";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { translateDuplicateSignals } from "../../../../../packages/api/src/admin/crm/duplicates/signals";
import {
  encodeDuplicateCursor,
  parseDuplicatePairsQuery,
} from "../../../../../packages/api/src/admin/crm/duplicates/query";
import {
  getDuplicatePair,
  listDuplicatePairs,
} from "../../../../../packages/api/src/admin/crm/duplicates/service";
import { GET as listRoute } from "../../../../../apps/admin/app/api/admin/crm/duplicates/route";
import { GET as pairRoute } from "../../../../../apps/admin/app/api/admin/crm/duplicates/[pairId]/route";
import { z } from "zod";
import { administrator } from "./organization-funds-fixture";
import type { Caller } from "./organization-funds-fixture";
import { staffRequests } from "./staff-requests";

const donorCaller: Caller = {
  ...administrator,
  userId: "30000000-0000-4000-8000-000000000099",
  profileId: "40000000-0000-4000-8000-000000000099",
  assignmentId: "20000000-0000-4000-8000-000000000099",
  email: "donor@example.test",
  role: "donor",
  staffRole: null,
  isTenantAdmin: false,
};

const PAIR_A = "51400000-0000-4000-8000-000000000001";
const PAIR_B = "51400000-0000-4000-8000-000000000002";
const LEFT_DONOR = "51400000-0000-4000-8000-000000000011";
const LEFT_PARTY = "51400000-0000-4000-8000-000000000012";
const RIGHT_DONOR = "51400000-0000-4000-8000-000000000021";
const RIGHT_PARTY = "51400000-0000-4000-8000-000000000022";
const HOME_PARTY = "51400000-0000-4000-8000-000000000031";

const listRow = {
  pair_id: PAIR_A,
  confidence: "high",
  confidence_rank: 1,
  signals: ["people_search", "same_mailbox", "same_name"],
  found_at: "2026-12-20T12:00:00.000Z",
  left_donor_id: LEFT_DONOR,
  left_party_id: LEFT_PARTY,
  left_display_name: "Jordan Hale",
  left_party_kind: "person",
  left_org_type: null,
  right_donor_id: RIGHT_DONOR,
  right_party_id: RIGHT_PARTY,
  right_display_name: "J. Hale",
  right_party_kind: null,
  right_org_type: null,
};

const detailPayload = {
  pair_id: PAIR_A,
  confidence: "possible",
  confidence_rank: 2,
  signals: ["people_import", "first_name_differs", "likely_spouses"],
  found_at: "2026-12-20T12:00:00.000Z",
  can_read_giving: true,
  left: {
    donor_id: LEFT_DONOR,
    party_id: LEFT_PARTY,
    display_name: "Jordan Hale",
    party_kind: "person",
    kind_unknown: false,
    org_type: null,
    lifecycle_status: "active",
    email: "jordan@example.test",
    phone: "+1-555-0101",
    mobile: "+1-555-0102",
    work_phone: null,
    address: {
      street: "10 Oak St",
      city: "Austin",
      state: "TX",
      zip: "78701",
      extra_legacy_field: "ignored",
    },
    website: "https://hale.example.test",
    household: { party_id: HOME_PARTY, name: "Hale Household" },
    current_relationships_count: 3,
    current_relationships_more: false,
    has_login: true,
    origin: "staff",
    created_at: "2026-01-10T00:00:00.000Z",
    updated_at: "2026-12-18T00:00:00.000Z",
    giving: {
      totals_by_currency: [
        { currency: "cad", lifetime_cents: 2500 },
        { currency: "usd", lifetime_cents: 5000 },
      ],
      last_gift_on: "2026-11-20",
    },
  },
  right: {
    donor_id: RIGHT_DONOR,
    party_id: RIGHT_PARTY,
    display_name: "J. Hale",
    party_kind: null,
    kind_unknown: true,
    org_type: null,
    lifecycle_status: "active",
    email: "j.hale@example.test",
    phone: "+1-555-0101",
    mobile: null,
    work_phone: null,
    address: null,
    website: null,
    household: null,
    current_relationships_count: 100,
    current_relationships_more: true,
    has_login: false,
    origin: "import",
    created_at: "2026-06-15T00:00:00.000Z",
    updated_at: "2026-12-19T00:00:00.000Z",
    giving: {
      totals_by_currency: [],
      last_gift_on: null,
    },
  },
};

let pairResponse: Response;
let listResponse: Response;

beforeEach(() => {
  pairResponse = Response.json(detailPayload);
  listResponse = Response.json([listRow]);
});

const staff = staffRequests("duplicates-routes", async (url) => {
  if (url.pathname === "/rest/v1/rpc/crm_duplicate_pair") {
    return pairResponse.clone();
  }

  if (url.pathname === "/rest/v1/rpc/crm_duplicate_pairs") {
    return listResponse.clone();
  }

  return Response.json([], { status: 404 });
});

describe("duplicate signal translation", () => {
  it("translates search signals and omits the people_search source marker", () => {
    const reasons = translateDuplicateSignals([
      "people_search",
      "same_mailbox",
      "same_name",
      "same_phone",
      "same_address",
      "similar_name",
    ]);

    expect(reasons).toEqual([
      "Same email",
      "Same name",
      "Same phone",
      "Same address",
      "Similar name",
    ]);
    expect(reasons.join(" ")).not.toContain("people_search");
    expect(reasons.join(" ")).not.toContain("same_");
  });

  it("translates claim, import, likely_spouses, and demo name_phone signals without exposing raw keys", () => {
    expect(translateDuplicateSignals(["account_claim_other_party"])).toEqual([
      "Login claimed for another person",
    ]);

    expect(
      translateDuplicateSignals([
        "people_import",
        "first_name_differs",
        "likely_spouses",
      ]),
    ).toEqual(["Import: different first name", "Likely spouses"]);

    expect(
      translateDuplicateSignals([
        "people_import",
        "shared_mailbox",
        "email_in_use",
        "uncertain_match",
        "address_from_service",
      ]),
    ).toEqual([
      "Import: shared email address",
      "Import: email already in use",
      "Import: uncertain match",
      "Import: address from change-of-address service",
    ]);

    expect(translateDuplicateSignals(["people_import"])).toEqual([
      "Matched during import",
    ]);

    expect(translateDuplicateSignals([{ signal: "name_phone" }])).toEqual([
      "Same name and phone",
    ]);

    const combined = JSON.stringify(
      translateDuplicateSignals([
        "people_import",
        "people_search",
        "account_claim_other_party",
        { signal: "name_phone" },
      ]),
    );

    expect(combined).not.toContain("people_import");
    expect(combined).not.toContain("people_search");
    expect(combined).not.toContain("account_claim_other_party");
    expect(combined).not.toContain("name_phone");
  });

  it("maps unknown signal keys or shapes to Other reason without leaking the raw key", () => {
    expect(
      translateDuplicateSignals(["mystery_signal", { signal: "other_raw" }]),
    ).toEqual(["Other reason"]);

    expect(translateDuplicateSignals({ raw: "unexpected" })).toEqual([
      "Other reason",
    ]);

    expect(translateDuplicateSignals([])).toEqual([]);
    expect(translateDuplicateSignals(null)).toEqual([]);
  });
});

describe("duplicate list query parser and cursor envelope", () => {
  it("parses valid filters, donorId, limit, and matching scoped cursor", () => {
    const base = parseDuplicatePairsQuery(
      new URLSearchParams(
        "confidence=high,possible&kind=person,unknown&limit=25",
      ),
    );

    expect(base).toEqual({
      confidence: ["high", "possible"],
      kinds: ["person", "unknown"],
      donorId: null,
      limit: 25,
      cursor: null,
    });

    const token = encodeDuplicateCursor(
      {
        confidence: base.confidence,
        kinds: base.kinds,
        donorId: base.donorId,
      },
      {
        pairId: PAIR_A,
        confidenceRank: 1,
        foundAt: "2026-12-20T12:00:00.000Z",
      },
    );

    const next = parseDuplicatePairsQuery(
      new URLSearchParams(
        `confidence=possible,high&kind=unknown,person&after=${token}`,
      ),
    );

    expect(next.cursor).toEqual({
      pairId: PAIR_A,
      confidenceRank: 1,
      foundAt: "2026-12-20T12:00:00.000Z",
    });

    expect(() =>
      parseDuplicatePairsQuery(
        new URLSearchParams(
          `confidence=low&kind=person,unknown&after=${token}`,
        ),
      ),
    ).toThrow(Error);
  });

  it.each([
    "unknownParam=1",
    "confidence=high&confidence=low",
    "confidence=bogus",
    "kind=household",
    "donorId=not-a-uuid",
    "limit=0",
    "limit=101",
    "limit=abc",
    "after=not-valid-cursor",
  ])("rejects invalid query %s with 400", (query) => {
    expect(() => parseDuplicatePairsQuery(new URLSearchParams(query))).toThrow(
      Error,
    );
  });
});

describe("duplicate comparison service and routes", () => {
  it("pages through crm_duplicate_pairs using limit + 1 and never leaks raw signal keys", async () => {
    const rpcBodySchema = z.looseObject({});
    const calls: z.infer<typeof rpcBodySchema>[] = [];

    const client = createFakeSupabaseClient(async (input, init) => {
      const { pathname } = postgrestRequestUrl(input);
      expect(pathname).toBe("/rest/v1/rpc/crm_duplicate_pairs");
      calls.push(await parsePostgrestJsonBody(init, rpcBodySchema));

      const next = {
        ...listRow,
        pair_id: PAIR_B,
        confidence: "possible",
        confidence_rank: 2,
      };

      return Response.json(
        calls.length === 1
          ? [{ ...listRow, found_at: "2026-12-20T12:00:00.123456Z" }, next]
          : [next],
      );
    });

    const query = new URLSearchParams({
      donorId: LEFT_DONOR,
      confidence: "high,possible",
      limit: "1",
    });

    const params = parseDuplicatePairsQuery(query);

    const page = await listDuplicatePairs(
      client,
      administrator.tenantId,
      params,
    );

    expect(calls).toEqual([
      {
        p_tenant_id: administrator.tenantId,
        p_donor_id: LEFT_DONOR,
        p_confidence: ["high", "possible"],
        p_kinds: null,
        p_after_rank: null,
        p_after_created_at: null,
        p_after_id: null,
        p_limit: 1,
      },
    ]);

    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBeTruthy();
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]?.reasons).toEqual(["Same email", "Same name"]);
    expect(JSON.stringify(page)).not.toContain("people_search");
    expect(JSON.stringify(page)).not.toContain("same_mailbox");

    query.set("after", z.string().parse(page.nextCursor));

    const next = await listDuplicatePairs(
      client,
      administrator.tenantId,
      parseDuplicatePairsQuery(query),
    );

    expect(calls[1]).toEqual({
      ...calls[0],
      p_after_rank: 1,
      p_after_created_at: "2026-12-20T12:00:00.123456Z",
      p_after_id: PAIR_A,
    });
    expect(next.rows.map((row) => row.pairId)).toEqual([PAIR_B]);
    expect(next.hasMore).toBe(false);
    expect(next.nextCursor).toBeNull();
  });

  it("maps single pair detail including kindUnknown, household, relationship count, and giving", async () => {
    const client = createFakeSupabaseClient(async (input) => {
      const { pathname } = postgrestRequestUrl(input);
      expect(pathname).toBe("/rest/v1/rpc/crm_duplicate_pair");

      return Response.json(detailPayload);
    });

    const pair = await getDuplicatePair(client, administrator.tenantId, PAIR_A);

    expect(pair.reasons).toEqual([
      "Import: different first name",
      "Likely spouses",
    ]);
    expect(pair.canReadGiving).toBe(true);
    expect(pair.left.origin).toBe("staff");
    expect(pair.right.origin).toBe("import");
    expect(pair.left.kindUnknown).toBe(false);
    expect(pair.left.household).toEqual({
      partyId: HOME_PARTY,
      name: "Hale Household",
    });
    expect(pair.left.address).toEqual({
      street: "10 Oak St",
      street2: null,
      city: "Austin",
      state: "TX",
      zip: "78701",
      country: null,
    });
    expect(pair.left.giving).toEqual({
      lastGiftOn: "2026-11-20",
      totalsByCurrency: [
        { currency: "cad", lifetimeCents: 2500 },
        { currency: "usd", lifetimeCents: 5000 },
      ],
    });
    expect(pair.right.kindUnknown).toBe(true);
    expect(pair.right.currentRelationshipsCount).toBe(100);
    expect(pair.right.currentRelationshipsMore).toBe(true);
    expect(JSON.stringify(pair)).not.toContain("people_import");
    expect(JSON.stringify(pair)).not.toContain("first_name_differs");
  });

  it("omits giving figures when can_read_giving is false", async () => {
    const client = createFakeSupabaseClient(async () =>
      Response.json({
        ...detailPayload,
        can_read_giving: false,
      }),
    );

    const pair = await getDuplicatePair(client, administrator.tenantId, PAIR_A);
    expect(pair.canReadGiving).toBe(false);
    expect(pair.left.giving).toBeNull();
    expect(pair.right.giving).toBeNull();
  });

  it("refuses staff without CRM management on both routes", async () => {
    const context: AuthContext = {
      userId: administrator.userId,
      tenantId: administrator.tenantId,
      profileId: administrator.profileId,
      email: administrator.email,
      role: "staff",
      isAuthenticated: true,
      memberships: [
        {
          tenantId: administrator.tenantId,
          role: "staff",
          staffRole: null,
          isActive: true,
          isTenantAdmin: false,
        },
      ],
    };

    expect(hasContextRoleClass(context, "staff")).toBe(true);
    expect(hasContextCapability(context, "admin.crm.manage")).toBe(false);

    const readAuth = () => Promise.resolve(context);
    const listGet = createDuplicatePairsGet(readAuth);
    const pairGet = createDuplicatePairGet(readAuth);
    const path = "https://admin.example.test/api/admin/crm/duplicates";
    const headers = staff.headers();
    const list = await listGet(new NextRequest(path, { headers }));

    const pair = await pairGet(
      new NextRequest(`${path}/${PAIR_A}`, { headers }),
      {
        params: Promise.resolve({ pairId: PAIR_A }),
      },
    );

    expect(list.status).toBe(403);
    expect(pair.status).toBe(403);

    const refusal = { error: "Forbidden: requires admin.crm.manage" };
    await expect(list.json()).resolves.toMatchObject(refusal);
    await expect(pair.json()).resolves.toMatchObject(refusal);
  });

  it.each([
    ["list", "missing name", [{ ...listRow, left_display_name: undefined }]],
    ["list", "malformed row", [null]],
    ["list", "malformed page", {}],
    ["list", "unknown confidence", [{ ...listRow, confidence: "new" }]],
    ["list", "unknown kind", [{ ...listRow, right_party_kind: "new" }]],
    ["list", "invalid rank", [{ ...listRow, confidence_rank: 7 }]],
    ["detail", "missing side", { ...detailPayload, left: null }],
    [
      "detail",
      "missing name",
      {
        ...detailPayload,
        left: { ...detailPayload.left, display_name: undefined },
      },
    ],
    ["detail", "unknown confidence", { ...detailPayload, confidence: "new" }],
    [
      "detail",
      "unknown kind",
      {
        ...detailPayload,
        right: { ...detailPayload.right, party_kind: "new" },
      },
    ],
    ["detail", "invalid rank", { ...detailPayload, confidence_rank: 7 }],
  ] as const)(
    "returns a generic 500 for the %s response with %s",
    async (route, _problem, payload) => {
      staff.select(administrator);
      const path = "https://admin.example.test/api/admin/crm/duplicates";
      const headers = staff.headers();
      listResponse = Response.json(payload);
      pairResponse = Response.json(payload);

      const response =
        route === "list"
          ? await listRoute(new NextRequest(path, { headers }))
          : await pairRoute(new NextRequest(`${path}/${PAIR_A}`, { headers }), {
              params: Promise.resolve({ pairId: PAIR_A }),
            });

      expect(response.status).toBe(500);

      const errorResponse = z.strictObject({
        error: z.literal("Internal error"),
        requestId: z.string().min(1),
      });

      expect(errorResponse.safeParse(await response.json()).success).toBe(true);
    },
  );

  it("keeps malformed duplicate filters a client error", async () => {
    staff.select(administrator);

    const response = await listRoute(
      new NextRequest(
        "https://admin.example.test/api/admin/crm/duplicates?confidence=new",
        { headers: staff.headers() },
      ),
    );

    expect(response.status).toBe(400);
  });

  it("returns byte-for-byte identical 404 responses for unknown, hidden, and malformed pair ids", async () => {
    pairResponse = Response.json(null);
    staff.select(administrator);

    const hiddenRes = await pairRoute(
      new NextRequest(
        `https://admin.example.test/api/admin/crm/duplicates/${PAIR_A}`,
        { headers: staff.headers() },
      ),
      { params: Promise.resolve({ pairId: PAIR_A }) },
    );

    const unknownRes = await pairRoute(
      new NextRequest(
        `https://admin.example.test/api/admin/crm/duplicates/${PAIR_B}`,
        { headers: staff.headers() },
      ),
      { params: Promise.resolve({ pairId: PAIR_B }) },
    );

    const malformedRes = await pairRoute(
      new NextRequest(
        "https://admin.example.test/api/admin/crm/duplicates/not-a-uuid",
        { headers: staff.headers() },
      ),
      { params: Promise.resolve({ pairId: "not-a-uuid" }) },
    );

    const hiddenBody = await hiddenRes.text();
    const unknownBody = await unknownRes.text();
    const malformedBody = await malformedRes.text();

    expect(hiddenRes.status).toBe(404);
    expect(unknownRes.status).toBe(404);
    expect(malformedRes.status).toBe(404);

    const stripRequestId = (body: string) => {
      const parsed = z
        .looseObject({ requestId: z.string().optional() })
        .parse(JSON.parse(body));

      const { requestId: _ignored, ...rest } = parsed;

      return JSON.stringify(rest);
    };

    expect(stripRequestId(hiddenBody)).toBe(stripRequestId(unknownBody));
    expect(stripRequestId(hiddenBody)).toBe(stripRequestId(malformedBody));
  });

  it("serves the list and detail routes to staff and refuses non-staff with 403", async () => {
    pairResponse = Response.json(detailPayload);
    staff.select(administrator);

    const okRes = await listRoute(
      new NextRequest(
        "https://admin.example.test/api/admin/crm/duplicates?confidence=high",
        { headers: staff.headers() },
      ),
    );

    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toContain("no-store");

    const okPairRes = await pairRoute(
      new NextRequest(
        `https://admin.example.test/api/admin/crm/duplicates/${PAIR_A}`,
        { headers: staff.headers() },
      ),
      { params: Promise.resolve({ pairId: PAIR_A }) },
    );

    expect(okPairRes.status).toBe(200);
    expect(okPairRes.headers.get("cache-control")).toContain("no-store");

    staff.select(donorCaller);

    const deniedRes = await listRoute(
      new NextRequest("https://admin.example.test/api/admin/crm/duplicates", {
        headers: staff.headers(),
      }),
    );

    expect(deniedRes.status).toBe(403);

    const deniedPairRes = await pairRoute(
      new NextRequest(
        `https://admin.example.test/api/admin/crm/duplicates/${PAIR_A}`,
        { headers: staff.headers() },
      ),
      { params: Promise.resolve({ pairId: PAIR_A }) },
    );

    expect(deniedPairRes.status).toBe(403);
  });
});
