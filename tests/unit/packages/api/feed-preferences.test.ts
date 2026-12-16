import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { GET, POST } from "../../../../packages/api/src/feed-preferences";

/**
 * AL-2675 (WP2a sweep; plan 5.4 NX-03, WP2 exit "no route reads the token
 * claim"): the route takes its tenant from the request's resolved donor
 * assignment, not from the token's tenant claim. The old claim cases (no
 * claim, no tenant key, a malformed or retired tenant) are one case now: no
 * assignment resolved for a signed-in person, which still refuses with 403
 * before any preferences query.
 */
const { createClientMock, getAuthContextMock } = vi.hoisted(() => ({
  createClientMock: vi.fn(),
  getAuthContextMock: vi.fn(),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: createClientMock,
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: getAuthContextMock,
}));

interface QueryResult<T> {
  data: T | null;
  error: { message: string } | null;
}

interface SupabaseQueryMock {
  eq: ReturnType<typeof vi.fn>;
  in: ReturnType<typeof vi.fn>;
  limit: ReturnType<typeof vi.fn>;
  maybeSingle: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
  single: ReturnType<typeof vi.fn>;
  upsert: Mock<(values: unknown, options: unknown) => SupabaseQueryMock>;
}

interface FeedPreferenceRow {
  show_org_posts: boolean;
  show_missionary_posts: boolean;
  follow_org: boolean;
  email_org_posts: boolean;
  email_missionary_posts: boolean;
}

/** A chainable query; `terminal` is the method the route awaits. */
function createQuery<T>(
  result: QueryResult<T>,
  terminal?: "eq" | "limit",
): SupabaseQueryMock {
  const query: SupabaseQueryMock = {
    eq:
      terminal === "eq"
        ? vi.fn().mockResolvedValue(result)
        : vi.fn(() => query),
    in: vi.fn(() => query),
    limit:
      terminal === "limit"
        ? vi.fn().mockResolvedValue(result)
        : vi.fn(() => query),
    maybeSingle: vi.fn().mockResolvedValue(result),
    select: vi.fn(() => query),
    single: vi.fn().mockResolvedValue(result),
    upsert: vi.fn<(values: unknown, options: unknown) => SupabaseQueryMock>(
      () => query,
    ),
  };

  return query;
}

const TENANT_ID = "3f6c1d2e-8a4b-4c5d-9e6f-7a8b9c0d1e2f";
const DONOR_ASSIGNMENT_ID = "3f6c1d2e-8a4b-4c5d-9e6f-7a8b9c0d1e30";
const SECOND_TENANT_ID = "7a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";
const SECOND_DONOR_ASSIGNMENT_ID = "7a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5e";

function createGetRequest() {
  return new Request("http://localhost/api/donor/feed-preferences");
}

function createJsonRequest(body: unknown) {
  return new Request("http://localhost/api/donor/feed-preferences", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function mockFeedPreferencesRoute(options?: {
  assignmentId?: string;
  donors?: QueryResult<{ id: string }[]>;
  memberships?: {
    tenantId: string;
    role: "donor";
    staffRole: null;
    isActive: true;
  }[];
  preferences?: QueryResult<FeedPreferenceRow>;
  link?: QueryResult<{ party_id: string }>;
  /** The resolved request: signed out, signed in with no assignment, or the donor's. */
  session?: "signed-out" | "no-assignment" | "donor";
  tenantId?: string;
}) {
  const session = options?.session ?? "donor";
  const resolvedTenantId = options?.tenantId ?? TENANT_ID;
  const resolvedAssignmentId = options?.assignmentId ?? DONOR_ASSIGNMENT_ID;
  getAuthContextMock.mockResolvedValue({
    userId: session === "signed-out" ? null : "user-1",
    email: null,
    tenantId: session === "donor" ? resolvedTenantId : null,
    role: session === "donor" ? "donor" : null,
    memberships:
      session === "donor"
        ? (options?.memberships ?? [
            {
              tenantId: resolvedTenantId,
              role: "donor",
              staffRole: null,
              isActive: true,
            },
          ])
        : [],
    // The donor row the resolver selected (WP2b, AL-2675).
    assignment:
      session === "donor"
        ? {
            assignmentId: resolvedAssignmentId,
            userId: "user-1",
            tenantId: resolvedTenantId,
            revision: "1",
            membershipRole: "donor",
            staffRole: null,
            isTenantAdmin: false,
          }
        : null,
    profileId: session === "signed-out" ? null : "profile-1",
    isAuthenticated: session === "donor",
  });
  const user = session === "signed-out" ? null : { id: "user-1" };

  const linkQuery = createQuery(
    options?.link ?? { data: { party_id: "party-1" }, error: null },
  );

  const donorQuery = createQuery(
    options?.donors ?? { data: [{ id: "donor-1" }], error: null },
    "limit",
  );

  const preferencesQuery = createQuery(
    options?.preferences ?? {
      data: {
        show_org_posts: false,
        show_missionary_posts: true,
        follow_org: true,
        email_org_posts: false,
        email_missionary_posts: true,
      },
      error: null,
    },
  );

  const getUser = vi.fn().mockResolvedValue({
    data: { user },
  });

  const from = vi.fn((table: string) => {
    if (table === "account_links") {
      return linkQuery;
    }

    if (table === "donors") {
      return donorQuery;
    }

    if (table === "donor_feed_preferences") {
      return preferencesQuery;
    }

    throw new Error(`Unexpected table: ${table}`);
  });

  const rpc = vi.fn(async (fn: string) => {
    if (fn !== "donor_own_feed_context") {
      throw new Error(`Unexpected rpc: ${fn}`);
    }

    if (options?.link?.error) {
      return { data: null, error: options.link.error };
    }

    if (options?.donors?.error) {
      return { data: null, error: options.donors.error };
    }

    if (options?.link && !options.link.data) {
      return { data: [], error: null };
    }

    const donorList = options?.donors?.data ?? [{ id: "donor-1" }];

    if (donorList.length === 0) {
      return { data: [], error: null };
    }

    if (donorList.length > 1) {
      return {
        data: null,
        error: { code: "21000", message: "multiple donor records" },
      };
    }

    const donorList1 = donorList[0];
    assert.isDefined(donorList1);

    return { data: [{ donor_id: donorList1.id }], error: null };
  });

  createClientMock.mockResolvedValue({
    auth: { getUser },
    from,
    rpc,
  });

  return { donorQuery, from, getUser, linkQuery, preferencesQuery, rpc };
}

const DEFAULT_RESPONSE = {
  showOrgPosts: true,
  showMissionaryPosts: true,
  followOrg: false,
  emailOrgPosts: false,
  emailMissionaryPosts: false,
};

describe("feed preferences route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 on GET and POST when the caller is not authenticated", async () => {
    const { from } = mockFeedPreferencesRoute({ session: "signed-out" });

    const getResponse = await GET(createGetRequest());
    const postResponse = await POST(createJsonRequest({ followOrg: true }));

    assert.isDefined(getResponse);
    expect(getResponse.status).toBe(401);
    await expect(getResponse.json()).resolves.toEqual({
      error: "Unauthorized",
    });
    assert.isDefined(postResponse);
    expect(postResponse.status).toBe(401);
    await expect(postResponse.json()).resolves.toEqual({
      error: "Unauthorized",
    });
    expect(from).not.toHaveBeenCalled();
  });

  // Check of the fix lists, JR8: a person with no resolved donor assignment
  // is refused as every route refuses them, 401 Unauthorized, before any
  // session is opened (it was a 403 "Tenant context required"); a refused
  // scope carries its mark (scope-refused-answers.test.ts).
  it("returns 401 on GET and POST when no assignment resolved, before any session or preferences query", async () => {
    const { from } = mockFeedPreferencesRoute({ session: "no-assignment" });

    const getResponse = await GET(createGetRequest());
    const postResponse = await POST(createJsonRequest({ followOrg: true }));

    for (const response of [getResponse, postResponse]) {
      assert.isDefined(response);
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    }

    expect(createClientMock).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalledWith("donor_feed_preferences");
  });

  it("reads and writes on a session client that sends the resolved donor assignment (WP2b, AL-2675)", async () => {
    mockFeedPreferencesRoute();

    await GET(createGetRequest());
    await POST(createJsonRequest({ followOrg: true }));

    expect(createClientMock).toHaveBeenCalledTimes(2);

    for (const [scope] of createClientMock.mock.calls) {
      expect(scope).toEqual({
        tenantId: TENANT_ID,
        assignmentId: DONOR_ASSIGNMENT_ID,
      });
    }
  });

  it("finds the donor through the caller's account link and its Party in the assignment's tenant, never by profile_id, email or claim (AL-2678 WP5 rest, ruling Q1 (b))", async () => {
    const { from, preferencesQuery, rpc } = mockFeedPreferencesRoute();

    const response = await GET(createGetRequest());

    assert.isDefined(response);
    expect(response.status).toBe(200);
    expect(from).not.toHaveBeenCalledWith("profiles");
    expect(from).not.toHaveBeenCalledWith("account_links");
    expect(from).not.toHaveBeenCalledWith("donors");
    expect(rpc).toHaveBeenCalledWith("donor_own_feed_context");
    expect(preferencesQuery.eq).toHaveBeenCalledWith("donor_id", "donor-1");
    expect(
      preferencesQuery.eq,
      "GET donor_feed_preferences must enforce tenant scoping",
    ).toHaveBeenCalledWith("tenant_id", TENANT_ID);
  });

  it("enforces tenant scoping to the resolved donor assignment's tenant, not the first membership or the caller's x-asym-tenant header, when the caller belongs to two tenants", async () => {
    const { preferencesQuery, rpc } = mockFeedPreferencesRoute({
      tenantId: SECOND_TENANT_ID,
      assignmentId: SECOND_DONOR_ASSIGNMENT_ID,
      memberships: [
        {
          tenantId: TENANT_ID,
          role: "donor",
          staffRole: null,
          isActive: true,
        },
        {
          tenantId: SECOND_TENANT_ID,
          role: "donor",
          staffRole: null,
          isActive: true,
        },
      ],
      donors: { data: [{ id: "donor-second-tenant" }], error: null },
    });

    const getRequest = new Request(
      "http://localhost/api/donor/feed-preferences",
      { headers: { "x-asym-tenant": TENANT_ID } },
    );

    const postRequest = new Request(
      "http://localhost/api/donor/feed-preferences",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-asym-tenant": TENANT_ID,
        },
        body: JSON.stringify({ followOrg: true }),
      },
    );

    const getResponse = await GET(getRequest);
    const postResponse = await POST(postRequest);

    assert.isDefined(getResponse);
    expect(getResponse.status).toBe(200);
    assert.isDefined(postResponse);
    expect(postResponse.status).toBe(200);
    expect(
      getAuthContextMock.mock.calls.map(([request]: unknown[]) => request),
      "tenant scoping must come from each request's own resolved auth context",
    ).toEqual([getRequest, postRequest]);
    expect(createClientMock).toHaveBeenCalledTimes(2);

    for (const [scope] of createClientMock.mock.calls) {
      expect(
        scope,
        "session client tenant scoping must match the second resolved assignment",
      ).toEqual({
        tenantId: SECOND_TENANT_ID,
        assignmentId: SECOND_DONOR_ASSIGNMENT_ID,
      });
    }

    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith("donor_own_feed_context");
    expect(
      preferencesQuery.eq,
      "GET donor_feed_preferences must enforce tenant scoping to the second resolved tenant",
    ).toHaveBeenCalledWith("tenant_id", SECOND_TENANT_ID);
    expect(
      preferencesQuery.eq,
      "GET donor_feed_preferences tenant scoping must not query the first membership tenant",
    ).not.toHaveBeenCalledWith("tenant_id", TENANT_ID);
    expect(
      preferencesQuery.upsert,
      "POST donor_feed_preferences must enforce tenant scoping to the second resolved tenant",
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        donor_id: "donor-second-tenant",
        tenant_id: SECOND_TENANT_ID,
        follow_org: true,
      }),
      { onConflict: "donor_id,tenant_id" },
    );
  });

  it.each([
    ["no account link in the tenant", { link: { data: null, error: null } }],
    ["no donor in the tenant", { donors: { data: [], error: null } }],
  ])(
    "returns the default GET response and a POST 404 when the caller has %s",
    async (_name, options) => {
      const { from, preferencesQuery, rpc } = mockFeedPreferencesRoute(options);

      const getResponse = await GET(createGetRequest());
      const postResponse = await POST(createJsonRequest({ followOrg: true }));

      assert.isDefined(getResponse);
      expect(getResponse.status).toBe(200);
      await expect(getResponse.json()).resolves.toEqual(DEFAULT_RESPONSE);
      assert.isDefined(postResponse);
      expect(postResponse.status).toBe(404);
      await expect(postResponse.json()).resolves.toEqual({
        error: "Donor not found",
      });
      expect(preferencesQuery.upsert).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledWith("donor_own_feed_context");
      expect(from).not.toHaveBeenCalledWith("donor_feed_preferences");
    },
  );

  it("returns 409 on GET and POST when the caller has two donors in the tenant, and writes nothing", async () => {
    const { from, preferencesQuery } = mockFeedPreferencesRoute({
      donors: { data: [{ id: "donor-1" }, { id: "donor-2" }], error: null },
    });

    const getResponse = await GET(createGetRequest());
    const postResponse = await POST(createJsonRequest({ followOrg: true }));

    for (const response of [getResponse, postResponse]) {
      assert.isDefined(response);
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({
        error: "Multiple donor records for this account",
      });
    }

    expect(from).not.toHaveBeenCalledWith("donor_feed_preferences");
    expect(preferencesQuery.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ["account link", { link: { data: null, error: { message: "denied" } } }],
    ["donors", { donors: { data: null, error: { message: "denied" } } }],
  ])(
    "returns 500 instead of defaults when the %s lookup fails",
    async (_name, options) => {
      const { preferencesQuery } = mockFeedPreferencesRoute(options);

      const getResponse = await GET(createGetRequest());
      const postResponse = await POST(createJsonRequest({ followOrg: true }));

      assert.isDefined(getResponse);
      expect(getResponse.status).toBe(500);
      await expect(getResponse.json()).resolves.toEqual({
        error: "Failed to fetch preferences",
      });
      assert.isDefined(postResponse);
      expect(postResponse.status).toBe(500);
      await expect(postResponse.json()).resolves.toEqual({
        error: "Failed to update preferences",
      });
      expect(preferencesQuery.upsert).not.toHaveBeenCalled();
    },
  );

  it("returns 500 when the preferences read fails instead of silently returning defaults", async () => {
    mockFeedPreferencesRoute({
      preferences: { data: null, error: { message: "permission denied" } },
    });

    const response = await GET(createGetRequest());

    assert.isDefined(response);
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Failed to fetch preferences",
    });
  });

  it("returns the default GET response when the donor has no saved row yet", async () => {
    mockFeedPreferencesRoute({ preferences: { data: null, error: null } });

    const response = await GET(createGetRequest());

    assert.isDefined(response);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(DEFAULT_RESPONSE);
  });

  it("maps stored preference rows to the public response shape", async () => {
    mockFeedPreferencesRoute();

    const response = await GET(createGetRequest());

    assert.isDefined(response);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      showOrgPosts: false,
      showMissionaryPosts: true,
      followOrg: true,
      emailOrgPosts: false,
      emailMissionaryPosts: true,
    });
  });

  it("rejects malformed POST payloads before writing preferences", async () => {
    const { preferencesQuery } = mockFeedPreferencesRoute();

    const response = await POST(
      createJsonRequest({ showOrgPosts: "not-a-boolean" }),
    );

    assert.isDefined(response);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid preferences payload",
    });
    expect(preferencesQuery.upsert).not.toHaveBeenCalled();
  });

  it("upserts valid POST payloads in the assignment's tenant using the database column names", async () => {
    const { preferencesQuery } = mockFeedPreferencesRoute({
      preferences: {
        data: {
          show_org_posts: true,
          show_missionary_posts: false,
          follow_org: true,
          email_org_posts: true,
          email_missionary_posts: false,
        },
        error: null,
      },
    });

    const response = await POST(
      createJsonRequest({
        showOrgPosts: true,
        showMissionaryPosts: false,
        followOrg: true,
        emailOrgPosts: true,
        emailMissionaryPosts: false,
      }),
    );

    assert.isDefined(response);
    expect(response.status).toBe(200);
    const updateTime: unknown = expect.any(String);

    expect(
      preferencesQuery.upsert,
      "POST donor_feed_preferences must enforce tenant scoping",
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        donor_id: "donor-1",
        tenant_id: TENANT_ID,
        show_org_posts: true,
        show_missionary_posts: false,
        follow_org: true,
        email_org_posts: true,
        email_missionary_posts: false,
        updated_at: updateTime,
      }),
      { onConflict: "donor_id,tenant_id" },
    );
    await expect(response.json()).resolves.toEqual({
      showOrgPosts: true,
      showMissionaryPosts: false,
      followOrg: true,
      emailOrgPosts: true,
      emailMissionaryPosts: false,
    });
  });

  it("omits preference columns that were not provided in partial POST payloads", async () => {
    const { preferencesQuery } = mockFeedPreferencesRoute();

    const response = await POST(createJsonRequest({ followOrg: true }));

    assert.isDefined(response);
    expect(response.status).toBe(200);
    const [payload, options] = preferencesQuery.upsert.mock.calls[0] ?? [];
    expect(options).toEqual({ onConflict: "donor_id,tenant_id" });
    expect(payload).toMatchObject({
      donor_id: "donor-1",
      tenant_id: TENANT_ID,
      follow_org: true,
    });
    expect(payload).toHaveProperty("updated_at", expect.any(String));
    expect(payload).not.toHaveProperty("show_org_posts");
    expect(payload).not.toHaveProperty("show_missionary_posts");
    expect(payload).not.toHaveProperty("email_org_posts");
    expect(payload).not.toHaveProperty("email_missionary_posts");
  });

  it("returns 500 when the upsert fails", async () => {
    mockFeedPreferencesRoute({
      preferences: { data: null, error: { message: "permission denied" } },
    });

    const response = await POST(createJsonRequest({ followOrg: true }));

    assert.isDefined(response);
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Failed to update preferences",
    });
  });
});
