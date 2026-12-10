/**
 * #2269 (U): the donations reads through a real supabase-js client whose
 * fetch is a PostgREST-shaped stub. Covers what runs in every unit job: the
 * select each site sends, the OQ1 donor mapping (profiled and guest) and the
 * no-row paths. AL-2681 part C-2a retires the two writers whose read-backs
 * this file also covered. The other injected error paths live in the
 * Acceptance (P) suite.
 */
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "../../../packages/api/src/donations";
import {
  DONATION_WITH_PARTIES_SELECT,
  SUPPORTER_DONATION_SELECT,
} from "../../../packages/api/src/donations/select";
import { createGraphQLHandler } from "../../../packages/graphql/handler";
import {
  expectedFieldPolicyRows,
  loadManifest,
} from "../../../scripts/verify/field-policy-census.mjs";
import { membershipsForRole } from "../../fixtures/auth-memberships";

import type * as AuthModule from "../../../packages/auth/context";
import type { AuthContext } from "../../../packages/auth/context";

const POLICY_ROWS = expectedFieldPolicyRows(loadManifest());

type Row = Record<string, unknown>;
const s = vi.hoisted(() => ({
  auth: null as unknown,
  tables: new Map<string, Row[]>(),
  requests: [] as URL[],
  methods: [] as string[],
  rpcBodies: [] as Array<{ fn: string; body: Record<string, unknown> }>,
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
    const url = new URL(String(input));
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
    const table = url.pathname.split("/").pop()!;
    if (url.pathname.endsWith("/rpc/donor_own_donations")) {
      const parsedBody =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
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
        (r: Record<string, unknown>) =>
          (!recordType || r.record_type === recordType) &&
          (!surface || r.surface === surface),
      );
      return Response.json(matched);
    }
    let rows = s.tables.get(table) ?? [];
    for (const [param, rawVal] of url.searchParams.entries()) {
      if (rawVal.startsWith("in.(") && rawVal.endsWith(")")) {
        const values = rawVal
          .slice(4, -1)
          .split(",")
          .map((v) => v.replace(/^"|"$/g, ""));
        rows = rows.filter((row) => values.includes(String(row[param] ?? "")));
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
    const actual = await orig<Record<string, unknown>>();
    const { getAdminClient } = await import("@asym/database/supabase/admin");
    return {
      ...actual,
      createRequestSessionClient: async () => getAdminClient().client,
    };
  },
);
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));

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
const donation = (id: string, donor: Row) => ({
  id,
  tenant_id: T,
  donor_id: donor.id,
  missionary_id: missionary.id,
  amount: 2500,
  currency: "usd",
  status: "completed",
  created_at: date,
  donor,
  missionary,
});
const profiled = { id: "donor-1", profile: profile("profile-d", "donor") };
const guest = { id: "donor-2", profile: null };

const as = (profileId: string, role: string): AuthContext => {
  const memberships = membershipsForRole(role, T);
  const first = memberships[0]!;
  return {
    userId: profileId,
    email: null,
    tenantId: T,
    role: role as AuthContext["role"],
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
type Gql = {
  data?: Record<string, unknown> | null;
  errors?: Array<{ message: string; extensions?: Row }>;
};
async function gql(query: string): Promise<Gql> {
  const res = await createGraphQLHandler().POST(
    new Request("http://localhost/api/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query }),
    }),
  );
  return (await res.json()) as Gql;
}
const rest = (method: "GET") =>
  new NextRequest("http://localhost/api/donations", {
    method,
    headers: { authorization: "Bearer test-token" },
  });
/** The donations request: its select must be the shared constant, tenant-scoped. */
function donationsRequest(expected = DONATION_WITH_PARTIES_SELECT) {
  const req = s.requests.find((u) => u.pathname.endsWith("/donations"));
  // supabase-js strips whitespace from the select before sending it.
  expect(req?.searchParams.get("select")).toBe(expected.replace(/\s+/g, ""));
  return req!;
}
const FIELDS = "id amount donor { id email } missionary { id profile { id } }";
const mappedMissionary = { id: missionary.id, profile: null };

beforeEach(() => {
  s.tables.clear();
  s.requests.length = 0;
  s.methods.length = 0;
  s.failDonations = false;
  s.failLinks = false;
});

describe("#2269 GraphQL donations reads (U)", () => {
  it("myDonations maps a profiled donor and returns null donor for a guest (C2; D-18, AL-2678 WP5 rest: the donor is found through the caller's account link and its Party)", async () => {
    s.auth = as("profile-d", "donor");
    s.tables.set("account_links", [{ party_id: "party-d" }]);
    s.tables.set("donors", [{ id: profiled.id }]);
    s.tables.set("missionaries", [{ id: missionary.id }]);
    s.tables.set("donations", [
      donation("g1", profiled),
      donation("g2", guest),
    ]);
    const r = await gql(`{ myDonations { ${FIELDS} } }`);
    expect(r.errors).toBeUndefined();
    expect(r.data?.myDonations).toEqual([
      {
        id: "g1",
        amount: 2500,
        donor: { id: "profile-d", email: "profile-d@example.invalid" },
        missionary: mappedMissionary,
      },
      { id: "g2", amount: 2500, donor: null, missionary: mappedMissionary },
    ]);
    const req = donationsRequest();
    expect(req.searchParams.get("donor_id")).toBe(`eq.${profiled.id}`);
    expect(req.searchParams.get("tenant_id")).toBe(`eq.${T}`);
  });

  it("mySupporters returns the missionary's donations, tenant-scoped (C4; D-18, AL-2678 WP5 part 2-r2s: it sends SUPPORTER_DONATION_SELECT, which adds the donor's preferences and restriction fact)", async () => {
    s.auth = as("profile-m", "missionary");
    s.tables.set("missionaries", [{ id: missionary.id }]);
    s.tables.set("donations", [donation("g2", guest)]);
    const r = await gql(`{ mySupporters { ${FIELDS} } }`);
    expect(r.errors).toBeUndefined();
    expect(r.data?.mySupporters).toEqual([
      { id: "g2", amount: 2500, donor: null, missionary: mappedMissionary },
    ]);
    const req = donationsRequest(SUPPORTER_DONATION_SELECT);
    expect(req.searchParams.get("missionary_id")).toBe(`eq.${missionary.id}`);
    expect(req.searchParams.get("tenant_id")).toBe(`eq.${T}`);
  });

  it.each([
    ["missionary", "profile-m"],
    ["staff", "profile-m"],
  ] as const)(
    "AL-2678 WP5 part 2-r2s: mySupporters for a %s caller names only a donor whose fact is false and who chose to be named",
    async (role, who) => {
      s.auth = as(who, role);
      s.tables.set("missionaries", [{ id: missionary.id }]);
      const shown = { defaultAnonymousToRecipient: false };
      s.tables.set("donations", [
        donation("g-named", {
          id: "donor-n",
          giving_preferences: shown,
          donor_is_restricted_party: false,
          profile: profile("profile-n", "donor"),
        }),
        donation("g-anonymous", {
          id: "donor-a",
          giving_preferences: { defaultAnonymousToRecipient: true },
          donor_is_restricted_party: false,
          profile: profile("profile-a", "donor"),
        }),
        donation("g-restricted", {
          id: "donor-r",
          giving_preferences: shown,
          donor_is_restricted_party: true,
          profile: profile("profile-r", "donor"),
        }),
        donation("g-unread", {
          id: "donor-u",
          giving_preferences: shown,
          profile: profile("profile-u", "donor"),
        }),
        donation("g-null", {
          id: "donor-z",
          giving_preferences: shown,
          donor_is_restricted_party: null,
          profile: profile("profile-z", "donor"),
        }),
      ]);
      const r = await gql(`{ mySupporters { ${FIELDS} } }`);
      expect(r.errors).toBeUndefined();
      expect(r.data?.mySupporters).toEqual([
        {
          id: "g-named",
          amount: 2500,
          donor: { id: "profile-n", email: "profile-n@example.invalid" },
          missionary: mappedMissionary,
        },
        ...["g-anonymous", "g-restricted", "g-unread", "g-null"].map((id) => ({
          id,
          amount: 2500,
          donor: null,
          missionary: mappedMissionary,
        })),
      ]);
      const body = JSON.stringify(r).toLowerCase();
      for (const hidden of ["profile-a", "profile-r", "profile-u", "profile-z"])
        expect(body).not.toContain(hidden);
      donationsRequest(SUPPORTER_DONATION_SELECT);
    },
  );

  it("AL-2678 WP5 part 2-r2s: mySupporters reads a donor embed that arrives as a one-element array as that donor, as requesterOf and normalizeJoinedOne do", async () => {
    s.auth = as("profile-m", "missionary");
    s.tables.set("missionaries", [{ id: missionary.id }]);
    const named = {
      id: "donor-n",
      giving_preferences: { defaultAnonymousToRecipient: false },
      donor_is_restricted_party: false,
      profile: profile("profile-n", "donor"),
    };
    const restricted = {
      ...named,
      id: "donor-r",
      donor_is_restricted_party: true,
      profile: profile("profile-r", "donor"),
    };
    s.tables.set("donations", [
      { ...donation("g-named", named), donor: [named] },
      { ...donation("g-restricted", restricted), donor: [restricted] },
      { ...donation("g-empty", named), donor: [] },
    ]);
    const r = await gql(`{ mySupporters { ${FIELDS} } }`);
    expect(r.errors).toBeUndefined();
    expect(r.data?.mySupporters).toEqual([
      {
        id: "g-named",
        amount: 2500,
        donor: { id: "profile-n", email: "profile-n@example.invalid" },
        missionary: mappedMissionary,
      },
      {
        id: "g-restricted",
        amount: 2500,
        donor: null,
        missionary: mappedMissionary,
      },
      {
        id: "g-empty",
        amount: 2500,
        donor: null,
        missionary: mappedMissionary,
      },
    ]);
    expect(JSON.stringify(r).toLowerCase()).not.toContain("profile-r");
    donationsRequest(SUPPORTER_DONATION_SELECT);
  });

  it.each([
    ["myDonations", "profile-d", "donor"],
    ["mySupporters", "profile-m", "missionary"],
  ] as const)(
    "%s with no lookup row returns [] without querying donations (C4)",
    async (field, who, role) => {
      s.auth = as(who, role);
      const r = await gql(`{ ${field} { id } }`);
      expect(r).toEqual({ data: { [field]: [] } });
      expect(s.requests.some((u) => u.pathname.endsWith("/donations"))).toBe(
        false,
      );
    },
  );

  it("mySupporters errors when the profile has several missionary rows (OQ6)", async () => {
    s.auth = as("profile-m", "missionary");
    s.tables.set("missionaries", [{ id: "m-1" }, { id: "m-2" }]);
    const r = await gql(`{ mySupporters { id } }`);
    expect(r.data).toBeNull();
    expect(r.errors?.[0]?.extensions?.code).toBe("DONATIONS_QUERY_FAILED");
  });

  it("myDonations hydrates donor profile and reviewed missionary photo through account_links when rows are not pre-hydrated (A7)", async () => {
    const photoUrl = "/api/media/608d64c0-6203-4d4f-8e51-3e26c6410603";
    s.auth = as("profile-d", "donor");
    s.tables.set("account_links", [
      { party_id: "party-d", user_id: "profile-d", created_at: date },
      { party_id: "party-m", user_id: "profile-m", created_at: date },
    ]);
    s.tables.set("donors", [
      { id: "donor-1", party_id: "party-d" },
      { id: "donor-guest", party_id: null },
    ]);
    s.tables.set("missionaries", [
      {
        id: "missionary-1",
        tenant_id: T,
        party_id: "party-m",
        worker_is_publishable: true,
        worker_public_profile: { story: "Reviewed story", photo_url: photoUrl },
        worker_public_name: "Cedar",
        created_at: date,
        updated_at: date,
      },
    ]);
    s.tables.set("profiles", [
      profile("profile-d", "donor"),
      profile("profile-m", "missionary"),
    ]);
    s.tables.set("donations", [
      {
        id: "g-hydrated",
        tenant_id: T,
        donor_id: "donor-1",
        missionary_id: "missionary-1",
        amount: 4200,
        currency: "usd",
        status: "completed",
        created_at: date,
        donor: { id: "donor-1" },
        missionary: {
          id: "missionary-1",
          tenant_id: T,
          worker_public_profile: {
            story: "Reviewed story",
            photo_url: photoUrl,
          },
          worker_public_name: "Cedar",
          created_at: date,
          updated_at: date,
        },
      },
      {
        id: "g-guest",
        tenant_id: T,
        donor_id: "donor-guest",
        missionary_id: "missionary-1",
        amount: 1000,
        currency: "usd",
        status: "completed",
        created_at: date,
        donor: { id: "donor-guest" },
        missionary: {
          id: "missionary-1",
          tenant_id: T,
          worker_public_profile: {
            story: "Reviewed story",
            photo_url: photoUrl,
          },
          worker_public_name: "Cedar",
          created_at: date,
          updated_at: date,
        },
      },
    ]);

    const r = await gql(
      `{ myDonations { id donor { id email firstName } missionary { id publicName bio profile { id avatarUrl } } } }`,
    );
    expect(r.errors).toBeUndefined();
    expect(r.data.myDonations).toEqual([
      {
        id: "g-hydrated",
        donor: {
          id: "profile-d",
          email: "profile-d@example.invalid",
          firstName: "Ada",
        },
        missionary: {
          id: "missionary-1",
          publicName: "Cedar",
          bio: "Reviewed story",
          profile: { id: "missionary-1", avatarUrl: photoUrl },
        },
      },
      {
        id: "g-guest",
        donor: null,
        missionary: {
          id: "missionary-1",
          publicName: "Cedar",
          bio: "Reviewed story",
          profile: { id: "missionary-1", avatarUrl: photoUrl },
        },
      },
    ]);
  });

  it("myDonations reads a donor's Party through its first account link with a person, keeps the first Party answered for the donor, and prefers the profile found by user id", async () => {
    s.auth = as("profile-d", "donor");
    s.tables.set("account_links", [
      { party_id: "party-d", user_id: null, created_at: date },
      { party_id: "party-d", user_id: "profile-d", created_at: date },
      { party_id: "party-d", user_id: "profile-later", created_at: date },
    ]);
    s.tables.set("donors", [
      { id: "donor-1", party_id: "party-d" },
      { id: "donor-1", party_id: null },
    ]);
    s.tables.set("profiles", [
      {
        ...profile("profile-d", "donor"),
        user_id: "someone-else",
        email: "found-by-id@example.invalid",
      },
      {
        ...profile("profile-by-user", "donor"),
        user_id: "profile-d",
        email: "found-by-user@example.invalid",
      },
      profile("profile-later", "donor"),
    ]);
    s.tables.set("donations", [
      {
        id: "g-linked",
        tenant_id: T,
        donor_id: "donor-1",
        missionary_id: null,
        amount: 4200,
        currency: "usd",
        status: "completed",
        created_at: date,
        donor: { id: "donor-1" },
        missionary: null,
      },
    ]);

    const r = await gql(`{ myDonations { id donor { id email } } }`);

    expect(r.errors).toBeUndefined();
    expect(r.data).toEqual({
      myDonations: [
        {
          id: "g-linked",
          donor: {
            id: "profile-by-user",
            email: "found-by-user@example.invalid",
          },
        },
      ],
    });
  });

  it("myDonations leaves out a line-based gift held for attribution review and keeps the other gifts", async () => {
    s.auth = as("profile-d", "donor");
    s.tables.set("account_links", [{ party_id: "party-d" }]);
    s.tables.set("donors", [{ id: profiled.id }]);
    s.tables.set("missionaries", [{ id: missionary.id }]);
    s.tables.set("donations", [
      { ...donation("g-held", guest), intake_format: "line_based" },
      { ...donation("g-line", guest), intake_format: "line_based" },
      donation("g-card", guest),
    ]);
    s.tables.set("staged_gift_holds", [
      {
        donation_id: "g-held",
        tenant_id: T,
        reason: "name_mismatch",
        resolved_at: null,
      },
    ]);

    const r = await gql(`{ myDonations { id } }`);

    expect(r.errors).toBeUndefined();
    expect(r.data).toEqual({
      myDonations: [{ id: "g-line" }, { id: "g-card" }],
    });
  });

  it("mySupporters hydrates named unrestricted donor profiles and strips custody donor avatars while keeping anonymous/restricted donors null (A7)", async () => {
    const workerPhoto = "/api/media/708d64c0-6203-4d4f-8e51-3e26c6410604";
    const donorCustodyAvatar =
      "/api/media/808d64c0-6203-4d4f-8e51-3e26c6410605";
    s.auth = as("profile-m", "missionary");
    s.tables.set("missionaries", [{ id: "missionary-1", party_id: "party-m" }]);
    s.tables.set("donors", [
      { id: "donor-named", party_id: "party-named" },
      { id: "donor-anon", party_id: "party-anon" },
      { id: "donor-restricted", party_id: "party-restricted" },
    ]);
    s.tables.set("account_links", [
      { party_id: "party-m", user_id: "profile-m", created_at: date },
      { party_id: "party-named", user_id: "profile-named", created_at: date },
      { party_id: "party-anon", user_id: "profile-anon", created_at: date },
      {
        party_id: "party-restricted",
        user_id: "profile-restricted",
        created_at: date,
      },
    ]);
    s.tables.set("profiles", [
      profile("profile-m", "missionary"),
      { ...profile("profile-named", "donor"), avatar_url: donorCustodyAvatar },
      profile("profile-anon", "donor"),
      profile("profile-restricted", "donor"),
    ]);
    const unhydratedWorker = {
      id: "missionary-1",
      tenant_id: T,
      worker_public_profile: { photo_url: workerPhoto },
      worker_public_name: "Cedar",
      created_at: date,
      updated_at: date,
    };
    s.tables.set("donations", [
      {
        id: "sup-named",
        tenant_id: T,
        donor_id: "donor-named",
        missionary_id: "missionary-1",
        amount: 2500,
        currency: "usd",
        status: "completed",
        created_at: date,
        donor: {
          id: "donor-named",
          giving_preferences: { defaultAnonymousToRecipient: false },
          donor_is_restricted_party: false,
        },
        missionary: unhydratedWorker,
      },
      {
        id: "sup-anon",
        tenant_id: T,
        donor_id: "donor-anon",
        missionary_id: "missionary-1",
        amount: 2500,
        currency: "usd",
        status: "completed",
        created_at: date,
        donor: {
          id: "donor-anon",
          giving_preferences: {},
          donor_is_restricted_party: false,
        },
        missionary: unhydratedWorker,
      },
      {
        id: "sup-restricted",
        tenant_id: T,
        donor_id: "donor-restricted",
        missionary_id: "missionary-1",
        amount: 2500,
        currency: "usd",
        status: "completed",
        created_at: date,
        donor: {
          id: "donor-restricted",
          giving_preferences: { defaultAnonymousToRecipient: false },
          donor_is_restricted_party: true,
        },
        missionary: unhydratedWorker,
      },
    ]);

    const r = await gql(
      `{ mySupporters { id donor { id email avatarUrl } missionary { id profile { id avatarUrl } } } }`,
    );
    expect(r.errors).toBeUndefined();
    expect(r.data.mySupporters).toEqual([
      {
        id: "sup-named",
        donor: {
          id: "profile-named",
          email: "profile-named@example.invalid",
          avatarUrl: null,
        },
        missionary: {
          id: "missionary-1",
          profile: { id: "missionary-1", avatarUrl: workerPhoto },
        },
      },
      {
        id: "sup-anon",
        donor: null,
        missionary: {
          id: "missionary-1",
          profile: { id: "missionary-1", avatarUrl: workerPhoto },
        },
      },
      {
        id: "sup-restricted",
        donor: null,
        missionary: {
          id: "missionary-1",
          profile: { id: "missionary-1", avatarUrl: workerPhoto },
        },
      },
    ]);
    expect(JSON.stringify(r)).not.toContain("profile-anon");
    expect(JSON.stringify(r)).not.toContain("profile-restricted");
  });
});

describe("#2269 REST /api/donations (U)", () => {
  it("GET returns the nested donor shape via caller-token donor_own_donations and projects donations.status through field_policies (C7; A10)", async () => {
    s.auth = as("profile-d", "donor");
    s.tables.set("account_links", [{ party_id: "party-d" }]);
    s.tables.set("donors", [{ id: profiled.id }]);
    s.tables.set("donations", [donation("g1", profiled)]);
    const res = await GET(rest("GET"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      donations: Array<Record<string, unknown>>;
    };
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
    expect("status" in body.donations[0]!).toBe(false);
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
      p_limit: 2147483647,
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
    expect(await res.json()).toEqual({ donations: [] });
  });
});
