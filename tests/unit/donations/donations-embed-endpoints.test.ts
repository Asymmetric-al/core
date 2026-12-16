/**
 * #2269 (U): the donations reads through a real supabase-js client whose
 * fetch is a PostgREST-shaped stub. Covers what runs in every unit job: the
 * REST read's nested donor shape and its no-row path. AL-2681 part C-2a
 * retires the two writers whose read-backs this file also covered, and
 * AL-2677 WP4b PR 9 the GraphQL reads. The other injected error paths live in
 * the Acceptance (P) suite.
 */
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { isRecord } from "../../../packages/api/src/shared/json-coerce";

import { GET } from "../../../packages/api/src/donations";
import {
  expectedFieldPolicyRows,
  loadManifest,
} from "../../../scripts/verify/field-policy-census.mjs";
import { membershipsForRole } from "../../fixtures/auth-memberships";

import { isString } from "../helpers/workflow-values";
import { jsonObjectSchema } from "../../../packages/database/types/json";
import type { JsonObject } from "../../../packages/database/types/json";
import type * as AuthModule from "../../../packages/auth/context";
import type { AuthContext } from "../../../packages/auth/context";

const POLICY_ROWS = expectedFieldPolicyRows(loadManifest());

interface DonationState {
  auth: AuthContext | null;
  tables: Map<string, JsonObject[]>;
  requests: URL[];
  methods: string[];
  rpcBodies: { fn: string; body: JsonObject }[];
  failDonations: boolean;
  failLinks: boolean;
}

const s = vi.hoisted((): DonationState => ({
  auth: null,
  tables: new Map<string, JsonObject[]>(),
  requests: [],
  methods: [],
  rpcBodies: [],
  /** Makes every donations request fail with develop's real PGRST200 body. */
  failDonations: false,
  failLinks: false,
}));

vi.mock("@asym/auth/context", async (orig) => ({
  ...(await orig<typeof AuthModule>()),
  getAuthContext: async () => s.auth,
}));

vi.mock("@asym/database/supabase/admin", () => {
  /** Serves `s.tables` by path; an object Accept header means `.single()`. */
  const fetchStub = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);

    s.requests.push(url);
    s.methods.push(init?.method ?? "GET");

    if (s.failDonations && url.pathname.endsWith("/donations")) {
      const message =
        "Could not find a relationship between 'donations' and 'profiles' in the schema cache";

      return Response.json(
        { code: "PGRST200", message, details: null },
        { status: 400 },
      );
    }

    if (s.failLinks && url.pathname.endsWith("/account_links")) {
      return Response.json(
        {
          code: "57014",
          message: "canceling statement due to statement timeout",
          details: null,
        },
        { status: 500 },
      );
    }

    const table = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);

    if (url.pathname.endsWith("/rpc/donor_own_donations")) {
      const parsedBody = isString(init?.body)
        ? jsonObjectSchema.parse(JSON.parse(init.body))
        : {};

      s.rpcBodies.push({ fn: "donor_own_donations", body: parsedBody });
      const hasDonor = (s.tables.get("donors") ?? []).length > 0;

      return Response.json(hasDonor ? (s.tables.get("donations") ?? []) : []);
    }

    if (table === "field_policies") {
      const recordType = url.searchParams
        .get("record_type")
        ?.replace(/^eq\./, "");

      const surface = url.searchParams.get("surface")?.replace(/^eq\./, "");

      const matched = POLICY_ROWS.filter(
        (r: { record_type: string; surface: string }) =>
          (!recordType || r.record_type === recordType) &&
          (!surface || r.surface === surface),
      );

      return Response.json(matched);
    }

    let rows = s.tables.get(table) ?? [];

    for (const [param, rawVal] of url.searchParams.entries()) {
      if (rawVal.startsWith("in.(") && rawVal.endsWith(")")) {
        const values = new Set(
          rawVal
            .slice(4, -1)
            .split(",")
            .map((v) => v.replaceAll(/^"|"$/g, "")),
        );

        rows = rows.filter((row) => values.has(String(row[param] ?? "")));
      } else if (
        (table === "account_links" || table === "donors") &&
        rawVal.startsWith("eq.")
      ) {
        const expected = rawVal.slice(3);
        rows = rows.filter(
          (row) => !(param in row) || String(row[param] ?? "") === expected,
        );
      }
    }

    const accept = new Headers(init?.headers).get("accept") ?? "";
    const one = accept.includes("vnd.pgrst.object");

    if (one && rows.length !== 1) {
      return Response.json(
        { code: "PGRST116", message: "not one row", details: null },
        { status: 406 },
      );
    }

    return Response.json(one ? rows[0] : rows);
  };

  const client = createClient("http://postgrest.test", "service-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: fetchStub },
  });

  return { getAdminClient: () => ({ client, error: null }) };
});

vi.mock(
  "../../../packages/api/src/shared/request-session-client",
  async (orig) => {
    const actual =
      await orig<
        typeof import("../../../packages/api/src/shared/request-session-client")
      >();

    const { getAdminClient } = await import("@asym/database/supabase/admin");

    return {
      ...actual,
      createRequestSessionClient: async () => getAdminClient().client,
    };
  },
);

const T = "tenant-a";
const date = "2026-10-24T00:00:00.000Z";

const profile = (id: string, role: string) => ({
  id,
  tenant_id: T,
  user_id: id,
  role,
  first_name: "Ada",
  last_name: "Example",
  email: `${id}@example.invalid`,
  avatar_url: null,
  created_at: date,
  updated_at: date,
});

const missionary = {
  id: "missionary-1",
  tenant_id: T,
  profile: profile("profile-m", "missionary"),
  created_at: date,
  updated_at: date,
};

const donation = (id: string, donor: typeof profiled) => ({
  id,
  tenant_id: T,
  donor_id: donor.id,
  missionary_id: missionary.id,
  amount: 2500,
  refund_amount: 0,
  currency: "usd",
  status: "completed",
  created_at: date,
  donor,
  missionary,
});

const profiled = { id: "donor-1", profile: profile("profile-d", "donor") };

const as = (profileId: string, role: AuthContext["role"]): AuthContext => {
  const memberships = membershipsForRole(role, T);
  const first = memberships[0];
  assert.isDefined(first);
  assert.isDefined(first.isTenantAdmin);

  return {
    userId: profileId,
    email: null,
    tenantId: T,
    role,
    memberships,
    assignment: {
      assignmentId: `assignment-${profileId}`,
      userId: profileId,
      tenantId: T,
      membershipRole: first.role,
      staffRole: first.staffRole,
      isTenantAdmin: first.isTenantAdmin,
      revision: "rev-1",
    },
    profileId,
    isAuthenticated: true,
  };
};

const rest = (method: "GET") =>
  new NextRequest("http://localhost/api/donations", {
    method,
    headers: { authorization: "Bearer test-token" },
  });

beforeEach(() => {
  s.tables.clear();
  s.requests.length = 0;
  s.methods.length = 0;
  s.failDonations = false;
  s.failLinks = false;
});

describe("#2269 REST /api/donations (U)", () => {
  it("GET returns the nested donor shape via caller-token donor_own_donations and projects donations.status through field_policies (C7; A10)", async () => {
    s.auth = as("profile-d", "donor");
    s.tables.set("account_links", [{ party_id: "party-d" }]);
    s.tables.set("donors", [{ id: profiled.id }]);
    s.tables.set("donations", [donation("g1", profiled)]);
    const res = await GET(rest("GET"));
    expect(res.status).toBe(200);

    const body: unknown = await res.json();

    expect(body).toEqual({
      donations: [
        expect.objectContaining({
          id: "g1",
          tenant_id: T,
          donor_id: profiled.id,
          missionary_id: missionary.id,
          amount: 2500,
          currency: "usd",
          donor: profiled,
          missionary: expect.objectContaining({
            id: missionary.id,
            tenant_id: T,
            bio: null,
            profile: { id: missionary.profile.id, avatar_url: null },
          }),
        }),
      ],
    });

    if (!isRecord(body) || !Array.isArray(body.donations)) {
      throw new TypeError("Expected donations");
    }

    const first: unknown = body.donations[0];

    if (!isRecord(first)) {
      throw new TypeError("Expected a donation");
    }

    expect("status" in first).toBe(false);
    expect(
      s.requests.some((u) => u.pathname.endsWith("/rpc/donor_own_donations")),
    ).toBe(true);
  });

  it("GET preserves limit=0, caps limit at SQL INT max, and rejects out-of-range offset with 400 (B2)", async () => {
    s.auth = as("profile-d", "donor");
    s.tables.set("donors", [{ id: profiled.id }]);
    s.tables.set("donations", []);
    s.rpcBodies.length = 0;

    const zeroRes = await GET(
      new NextRequest("http://localhost/api/donations?limit=0&offset=0", {
        method: "GET",
        headers: { authorization: "Bearer test-token" },
      }),
    );

    expect(zeroRes.status).toBe(200);
    expect(s.rpcBodies.at(-1)?.body).toEqual({ p_limit: 0, p_offset: 0 });

    const cappedRes = await GET(
      new NextRequest(
        "http://localhost/api/donations?limit=999999999999&offset=5",
        { method: "GET", headers: { authorization: "Bearer test-token" } },
      ),
    );

    expect(cappedRes.status).toBe(200);
    expect(s.rpcBodies.at(-1)?.body).toEqual({
      p_limit: 2_147_483_647,
      p_offset: 5,
    });

    for (const badOffset of ["-1", "2147483648", "abc"]) {
      const badRes = await GET(
        new NextRequest(
          `http://localhost/api/donations?limit=10&offset=${badOffset}`,
          { method: "GET", headers: { authorization: "Bearer test-token" } },
        ),
      );

      expect(badRes.status, `offset=${badOffset}`).toBe(400);
    }
  });

  it("GET returns { donations: [] } when the profile has no donor row", async () => {
    s.auth = as("profile-d", "donor");
    const res = await GET(rest("GET"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ donations: [] });
  });

  it.each([
    { name: "a gift whose amount is text", change: { amount: "2500" } },
    {
      name: "a gift without its refunded amount",
      change: { refund_amount: undefined },
    },
    { name: "a gift without its currency", change: { currency: null } },
    {
      name: "a gift that belongs to another organization",
      change: { tenant_id: "tenant-b" },
    },
  ])(
    "GET answers 500 and returns no gift when the database answers $name",
    async ({ change }) => {
      s.auth = as("profile-d", "donor");
      s.tables.set("donors", [{ id: profiled.id }]);
      s.tables.set("donations", [
        donation("g1", profiled),
        { ...donation("g2", profiled), ...change },
      ]);

      const res = await GET(rest("GET"));

      const body: unknown = await res.json();

      expect(res.status).toBe(500);
      expect(body).toMatchObject({ error: "Failed to load donations" });
      expect(body).not.toHaveProperty("donations");
    },
  );
});
