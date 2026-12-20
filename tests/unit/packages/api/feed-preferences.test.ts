import { AuthClient } from "@supabase/supabase-js";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../../../../packages/api/src/feed-preferences";

interface QueryResult<T> {
  data: T | null;
  error: { message: string } | null;
}

interface FeedPreferenceRow {
  show_org_posts: boolean;
  show_missionary_posts: boolean;
  follow_org: boolean;
  email_org_posts: boolean;
  email_missionary_posts: boolean;
}

const USER_ID = "22222222-2222-4222-8222-222222222222";
const TENANT_ID = "3f6c1d2e-8a4b-4c5d-9e6f-7a8b9c0d1e2f";
const DONOR_ASSIGNMENT_ID = "3f6c1d2e-8a4b-4c5d-9e6f-7a8b9c0d1e30";
const SECOND_TENANT_ID = "7a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";
const SECOND_DONOR_ASSIGNMENT_ID = "7a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5e";

const authHeaders = {
  authorization: "Bearer feed-get",
  "x-asym-role-class": "donor",
};

const postHeaders = {
  ...authHeaders,
  authorization: "Bearer feed-post",
  "content-type": "application/json",
};

function createGetRequest() {
  return new Request("http://localhost/api/donor/feed-preferences", {
    headers: authHeaders,
  });
}

function createJsonRequest(body: unknown) {
  return new Request("http://localhost/api/donor/feed-preferences", {
    method: "POST",
    headers: postHeaders,
    body: JSON.stringify(body),
  });
}

const transport = vi.fn<typeof fetch>();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected feed preferences request", {
        cause: result.value,
      });
    }
  }
});

function mockFeedPreferencesRoute(options?: {
  assignmentId?: string;
  donors?: QueryResult<{ id: string }[]>;
  memberships?: { tenantId: string; assignmentId: string }[];
  preferences?: QueryResult<FeedPreferenceRow>;
  link?: QueryResult<{ party_id: string }>;
  session?: "signed-out" | "no-assignment" | "donor";
  tenantId?: string;
  onAssignmentRead?: (authorization: string) => void;
}) {
  const session = options?.session ?? "donor";
  const tenantId = options?.tenantId ?? TENANT_ID;
  const assignmentId = options?.assignmentId ?? DONOR_ASSIGNMENT_ID;
  const memberships = options?.memberships ?? [{ tenantId, assignmentId }];
  const authentications: string[] = [];
  const assignmentReads: string[] = [];

  const next = new Map<
    string,
    "profile" | "assignments" | "context" | "preferences"
  >();

  const scopes: { tenantId: string | null; assignmentId: string | null }[] = [];
  const from = vi.fn<(table: string) => void>();
  const rpc = vi.fn<(name: string) => void>();

  const preferencesQuery = {
    eq: vi.fn<(column: string, value: string) => void>(),
    upsert:
      vi.fn<
        (values: unknown, options: { onConflict: string | null }) => void
      >(),
  };

  const preferences = options?.preferences ?? {
    data: {
      show_org_posts: false,
      show_missionary_posts: true,
      follow_org: true,
      email_org_posts: false,
      email_missionary_posts: true,
    },
    error: null,
  };

  function donorContext() {
    const error = options?.link?.error ?? options?.donors?.error;

    if (error) {
      return Response.json(error, { status: 400 });
    }

    const donors = options?.donors?.data ?? [{ id: "donor-1" }];

    if (options?.link?.data === null || donors.length === 0) {
      return Response.json([]);
    }

    if (donors.length > 1) {
      return Response.json(
        { code: "21000", message: "multiple donor records" },
        { status: 400 },
      );
    }

    const [donor] = donors;
    assert.isDefined(donor);

    return Response.json([{ donor_id: donor.id }]);
  }

  transport.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const { origin, pathname, searchParams } = new URL(request.url);
    const authorization = request.headers.get("authorization");

    if (
      origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
      (authorization !== authHeaders.authorization &&
        authorization !== postHeaders.authorization)
    ) {
      throw new Error("Unexpected feed caller or destination");
    }

    const endpoint = `${request.method} ${pathname}`;

    if (endpoint === "GET /auth/v1/user") {
      authentications.push(authorization);
      next.set(authorization, "profile");

      return session === "signed-out"
        ? Response.json({ message: "Unauthorized" }, { status: 401 })
        : Response.json({ id: USER_ID, email: null });
    }

    if (session === "signed-out") {
      throw new Error("Signed-out caller reached the database");
    }

    if (
      endpoint === "GET /rest/v1/profiles" &&
      searchParams.get("select") === "id" &&
      searchParams.get("user_id") === `eq.${USER_ID}` &&
      !request.headers.has("x-asym-assignment") &&
      next.get(authorization) === "profile"
    ) {
      next.set(authorization, "assignments");

      return Response.json({ id: "profile-1" });
    }

    if (
      endpoint === "POST /rest/v1/rpc/current_user_assignments" &&
      next.get(authorization) === "assignments"
    ) {
      next.set(authorization, "context");
      assignmentReads.push(authorization);
      options?.onAssignmentRead?.(authorization);

      return Response.json(
        session === "no-assignment"
          ? []
          : memberships.map((entry) => ({
              id: entry.assignmentId,
              user_id: USER_ID,
              tenant_id: entry.tenantId,
              role: "donor",
              staff_role: null,
              is_tenant_admin: false,
              updated_at: "1",
            })),
      );
    }

    const scope = {
      assignmentId: request.headers.get("x-asym-assignment"),
      tenantId: request.headers.get("x-asym-tenant"),
    };

    if (
      session !== "donor" ||
      scope.tenantId !== tenantId ||
      scope.assignmentId !== assignmentId
    ) {
      throw new Error("Unexpected donor session scope");
    }

    if (
      endpoint === "POST /rest/v1/rpc/donor_own_feed_context" &&
      next.get(authorization) === "context"
    ) {
      next.delete(authorization);
      scopes.push(scope);
      rpc(pathname.slice("/rest/v1/rpc/".length));

      const answer = donorContext();

      if (
        answer.ok &&
        options?.link?.data !== null &&
        options?.donors?.data?.length !== 0
      ) {
        next.set(authorization, "preferences");
      }

      return answer;
    }

    from(pathname.slice("/rest/v1/".length));

    if (
      pathname !== "/rest/v1/donor_feed_preferences" ||
      searchParams.get("select") !== "*" ||
      next.get(authorization) !== "preferences"
    ) {
      throw new Error(`Unexpected preferences request: ${endpoint}`);
    }

    next.delete(authorization);

    if (
      request.method === "GET" &&
      authorization === authHeaders.authorization
    ) {
      if (
        searchParams.get("tenant_id") !== `eq.${tenantId}` ||
        searchParams.get("donor_id") !==
          `eq.${options?.donors?.data?.[0]?.id ?? "donor-1"}`
      ) {
        throw new Error("Missing or incorrect donor preference filters");
      }

      for (const [column, filter] of searchParams) {
        if (column === "select") {
          continue;
        }

        if (
          !["donor_id", "tenant_id"].includes(column) ||
          !filter.startsWith("eq.")
        ) {
          throw new Error("Unexpected preferences filter");
        }

        preferencesQuery.eq(column, filter.slice(3));
      }
    } else if (
      request.method === "POST" &&
      authorization === postHeaders.authorization
    ) {
      preferencesQuery.upsert(await request.json(), {
        onConflict: searchParams.get("on_conflict"),
      });
    } else {
      throw new Error("Unexpected preferences method");
    }

    if (preferences.error) {
      return Response.json(preferences.error, { status: 400 });
    }

    if (request.method === "POST") {
      return Response.json(preferences.data);
    }

    return Response.json(preferences.data === null ? [] : [preferences.data]);
  });
  vi.stubGlobal("fetch", transport);

  return {
    assignmentReads,
    authentications,
    from,
    preferencesQuery,
    rpc,
    scopes,
  };
}

const DEFAULT_RESPONSE = {
  showOrgPosts: true,
  showMissionaryPosts: true,
  followOrg: false,
  emailOrgPosts: false,
  emailMissionaryPosts: false,
};

describe("feed preferences route", () => {
  it("returns 401 on GET and POST when the caller is not authenticated", async () => {
    const { authentications, from } = mockFeedPreferencesRoute({
      session: "signed-out",
    });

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
    expect(authentications).toEqual([
      authHeaders.authorization,
      postHeaders.authorization,
    ]);
    expect(from).not.toHaveBeenCalled();
  });

  // Check of the fix lists, JR8: a person with no resolved donor assignment
  // is refused as every route refuses them, 401 Unauthorized, before any
  // session is opened (it was a 403 "Tenant context required"); a refused
  // scope carries its mark (scope-refused-answers.test.ts).
  it("returns 401 on GET and POST when no assignment resolved, before any session or preferences query", async () => {
    const { assignmentReads, from, scopes, rpc } = mockFeedPreferencesRoute({
      session: "no-assignment",
    });

    const getRequest = createGetRequest();
    const postRequest = createJsonRequest({ followOrg: true });
    const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");

    const getResponse = await GET(getRequest);
    const postResponse = await POST(postRequest);

    for (const response of [getResponse, postResponse]) {
      assert.isDefined(response);
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    }

    expect(
      new Set(registrations.mock.contexts).size,
      "Only the two authentication clients may open",
    ).toBe(2);
    expect(assignmentReads).toEqual([
      authHeaders.authorization,
      postHeaders.authorization,
    ]);
    expect(scopes).toHaveLength(0);
    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalledWith("donor_feed_preferences");
  });

  it("reads and writes on a session client that sends the resolved donor assignment (WP2b, AL-2675)", async () => {
    const { scopes } = mockFeedPreferencesRoute();
    const getRequest = createGetRequest();
    const postRequest = createJsonRequest({ followOrg: true });
    const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");

    await GET(getRequest);
    await POST(postRequest);

    expect(
      new Set(registrations.mock.contexts).size,
      "GET and POST each open an authentication client and a scoped session",
    ).toBe(4);

    expect(scopes).toHaveLength(2);

    for (const scope of scopes) {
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
    const getRequest = createGetRequest();
    const postRequest = createJsonRequest({ followOrg: true });
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");

    for (const request of [getRequest, postRequest]) {
      request.headers.set("x-asym-name-tenant", SECOND_TENANT_ID);
      request.headers.set("x-asym-name-generation", "1");
      request.headers.set("x-asym-scope-generation", "1");
      request.headers.set("x-asym-assignment", SECOND_DONOR_ASSIGNMENT_ID);
    }

    const { assignmentReads, authentications, preferencesQuery, rpc, scopes } =
      mockFeedPreferencesRoute({
        tenantId: SECOND_TENANT_ID,
        assignmentId: SECOND_DONOR_ASSIGNMENT_ID,
        memberships: [
          { tenantId: TENANT_ID, assignmentId: DONOR_ASSIGNMENT_ID },
          {
            tenantId: SECOND_TENANT_ID,
            assignmentId: SECOND_DONOR_ASSIGNMENT_ID,
          },
        ],
        donors: { data: [{ id: "donor-second-tenant" }], error: null },
        onAssignmentRead(authorization) {
          const request =
            authorization === authHeaders.authorization
              ? getRequest
              : postRequest;

          request.headers.set("x-asym-tenant", TENANT_ID);
        },
      });

    const registrations = vi.spyOn(AuthClient.prototype, "onAuthStateChange");

    for (const request of [getRequest.clone(), postRequest.clone()]) {
      request.headers.set("x-asym-tenant", TENANT_ID);

      const refused = await (request.method === "GET"
        ? GET(request)
        : POST(request));

      assert.isDefined(refused);
      expect(refused.status).toBe(401);
      expect(refused.headers.get("x-asym-scope-refused")).toBe(
        "tenant_mismatch",
      );
    }

    expect(scopes).toHaveLength(0);
    expect(rpc).not.toHaveBeenCalled();
    expect(new Set(registrations.mock.contexts).size).toBe(2);
    expect(assignmentReads).toHaveLength(0);
    expect(getRequest.headers.has("x-asym-tenant")).toBe(false);
    expect(postRequest.headers.has("x-asym-tenant")).toBe(false);

    const getResponse = await GET(getRequest);
    const postResponse = await POST(postRequest);

    assert.isDefined(getResponse);
    expect(getResponse.status).toBe(200);
    assert.isDefined(postResponse);
    expect(postResponse.status).toBe(200);
    expect(
      authentications,
      "tenant scoping must come from each request's own resolved auth context",
    ).toEqual([
      authHeaders.authorization,
      postHeaders.authorization,
      authHeaders.authorization,
      postHeaders.authorization,
    ]);
    expect(new Set(registrations.mock.contexts).size).toBe(6);
    expect(assignmentReads).toEqual([
      authHeaders.authorization,
      postHeaders.authorization,
    ]);
    expect(getRequest.headers.get("x-asym-tenant")).toBe(TENANT_ID);
    expect(postRequest.headers.get("x-asym-tenant")).toBe(TENANT_ID);
    expect(scopes).toHaveLength(2);

    for (const scope of scopes) {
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
