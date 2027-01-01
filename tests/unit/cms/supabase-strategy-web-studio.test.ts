import {
  BasePayload,
  createPayloadRequest,
  getPayload,
  handleEndpoints,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  createClient,
} from "@supabase/supabase-js";
import type { AuthError } from "@supabase/supabase-js";
import type { Database } from "@asym/database/types";
import { createE2EAuthCookieValue } from "@asym/auth/e2e-auth";
import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "@asym/auth/web-studio";
import {
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/**
 * Payload's strategy under the Web Studio cookie (plan 5.2 and 6.5; AL-2675,
 * WP2b slice C). The cookie's tenant and row are proposals to the principal
 * resolver, over the caller's live staff rows on every request; nothing falls
 * back to a profile, a first membership or another surface's address. A REST
 * write must come from a document rendered for the same tenant and row.
 */

const SECRET = "unit-test-payload-secret";
const USER = "00000000-0000-4000-8000-0000000000c1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";

let nextId = 0x3_00;

function row(
  tenant: string,
  role: "donor" | "missionary" | "staff" = "staff",
  isTenantAdmin = false,
) {
  nextId += 1;

  return {
    id: `00000000-0000-4000-8000-${nextId.toString(16).padStart(12, "0")}`,
    user_id: USER,
    tenant_id: tenant,
    role,
    staff_role: role === "staff" ? "development" : null,
    is_tenant_admin: isTenantAdmin,
    updated_at: "2026-11-18T09:00:00.000000+00:00",
  };
}

let createSupabaseAuthStrategy: typeof import("../../../apps/admin/src/cms/auth/supabase-strategy").createSupabaseAuthStrategy;

let readWebStudioRefusal: typeof import("../../../apps/admin/src/cms/auth/web-studio-refusal").readWebStudioRefusal;

let webStudioRefusalAfterError: typeof import("../../../apps/admin/src/cms/auth/web-studio-refusal").webStudioRefusalAfterError;

beforeAll(async () => {
  ({ createSupabaseAuthStrategy } =
    await import("../../../apps/admin/src/cms/auth/supabase-strategy"));
  ({ readWebStudioRefusal, webStudioRefusalAfterError } =
    await import("../../../apps/admin/src/cms/auth/web-studio-refusal"));
});

function fakes({
  rows,
  signedIn = true,
  readFails = false,
  signInError = new AuthSessionMissingError(),
}: {
  rows: ReturnType<typeof row>[];
  signedIn?: boolean;
  readFails?: boolean;
  signInError?: AuthError;
}) {
  const reads = { assignments: 0 };

  const client = createClient<Database>(
    "https://example.supabase.co",
    "anon-key",
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        fetch: async (input) => {
          const url = new URL(input instanceof Request ? input.url : input);

          if (url.pathname !== "/rest/v1/rpc/current_user_assignments") {
            throw new Error(url.pathname);
          }

          reads.assignments += 1;

          if (readFails) {
            return Response.json(
              { message: "connection reset" },
              { status: 503 },
            );
          }

          return Response.json(rows);
        },
      },
    },
  );

  const getUser = vi.spyOn(client.auth, "getUser").mockResolvedValue(
    signedIn
      ? {
          data: {
            user: {
              id: USER,
              email: "s@example.org",
              aud: "authenticated",
              created_at: "2026-11-18T00:00:00Z",
              app_metadata: {},
              user_metadata: {},
            },
          },
          error: null,
        }
      : { data: { user: null }, error: signInError },
  );

  const payload = new BasePayload();
  vi.spyOn(payload, "find").mockResolvedValue({
    docs: [],
    hasNextPage: false,
    hasPrevPage: false,
    limit: 0,
    pagingCounter: 1,
    totalDocs: 0,
    totalPages: 1,
  });
  vi.spyOn(payload, "create").mockImplementation(async ({ data }) => ({
    id: 5,
    ...data,
  }));
  vi.spyOn(payload, "update").mockImplementation(async ({ id, data }) => ({
    id,
    ...data,
  }));

  const readWebsites = vi
    .fn<() => Promise<{ id: string; label: string }[] | null>>()
    .mockResolvedValue([]);

  const strategy = createSupabaseAuthStrategy({
    readWebsites,
    createSupabaseClient: vi.fn(() => client),
  });

  return { strategy, payload, reads, getUser, readWebsites };
}

async function webStudioCookie(
  tenantId: string,
  assignmentId: string,
  siteId?: string,
) {
  return `${WEB_STUDIO_TENANT_COOKIE}=${await signWebStudioSelection({ tenantId, assignmentId, ...(siteId === undefined ? undefined : { siteId }) }, SECRET)}`;
}

async function req(payload: BasePayload, method: string) {
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  return await createPayloadRequest({ payload, req: { method } });
}

async function writeHeaders({ id }: ReturnType<typeof row>) {
  return new Headers({
    cookie: `sb=1; ${await webStudioCookie(TA, id)}`,
    "x-asym-tenant": TA,
    "x-asym-assignment": id,
  });
}

async function expectTryAgain(request: Awaited<ReturnType<typeof req>>) {
  const message = "Web Studio couldn't verify your access just now. Try again.";

  const answer = await webStudioRefusalAfterError({
    context: request.context,
    error: Object.assign(new Error("not allowed"), { name: "Forbidden" }),
    req: request,
  });

  expect(answer).toEqual({
    response: { docs: [], errors: [{ message }], message },
    status: 503,
  });
  expect(readWebStudioRefusal(request)).toBeNull();
  expect(
    request.responseHeaders?.has("x-asym-web-studio-refusal") ?? false,
  ).toBe(false);
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  process.env.PAYLOAD_SECRET = SECRET;
  delete process.env.E2E_AUTH_BYPASS;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
});

describe("the organization a Web Studio request acts in", () => {
  it("is the one the cookie selects, for a person with staff rows in two organizations", async () => {
    const a = row(TA);
    const b = row(TB, "staff", true);
    const { strategy, payload } = fakes({ rows: [a, b] });

    for (const [tenant, assignment, isTenantAdmin] of [
      [TA, a.id, false],
      [TB, b.id, true],
    ] as const) {
      const { user } = await strategy.authenticate({
        headers: new Headers({
          cookie: `sb=1; ${await webStudioCookie(tenant, assignment)}`,
        }),
        payload,
      });

      expect(user).toMatchObject({
        tenantId: tenant,
        assignmentId: assignment,
        isTenantAdmin,
      });
    }
  });

  it("is nothing for that person without a cookie: the resolver never guesses", async () => {
    const { strategy, payload } = fakes({ rows: [row(TA), row(TB)] });
    const request = await req(payload, "GET");

    const { user } = await strategy.authenticate({
      headers: new Headers({ cookie: "sb=1" }),
      payload,
      req: request,
    });

    expect(user).toBeNull();
    expect(readWebStudioRefusal(request)).toBe("no_selection");
  });

  it("is never what a client's tenant or assignment headers name, so a path the proxy skips selects nothing either", async () => {
    const b = row(TB);
    const { strategy, payload } = fakes({ rows: [row(TA), b] });

    for (const method of ["GET", "PATCH"]) {
      const request = await req(payload, method);

      const { user } = await strategy.authenticate({
        headers: new Headers({
          cookie: "sb=1",
          "x-asym-tenant": TB,
          "x-asym-assignment": b.id,
          "x-asym-role-class": "staff",
        }),
        payload,
        req: request,
      });

      expect(user, method).toBeNull();
      expect(readWebStudioRefusal(request)).toBe("no_selection");
    }
  });

  it("is the one staff row of a person who needs no choice", async () => {
    const { strategy, payload } = fakes({ rows: [row(TA), row(TB, "donor")] });

    const { user } = await strategy.authenticate({
      headers: new Headers({ cookie: "sb=1" }),
      payload,
    });

    expect(user).toMatchObject({ tenantId: TA });
  });

  it("is nothing when the cookie is forged, names a row the person does not hold, or a row since revoked", async () => {
    const a = row(TA);
    const revoked = row(TB);
    const { strategy, payload } = fakes({ rows: [a] });

    for (const cookie of [
      await webStudioCookie(TB, revoked.id),
      await webStudioCookie(TB, a.id),
      `${WEB_STUDIO_TENANT_COOKIE}=v1.${TA}.${a.id}.forged`,
    ]) {
      const request = await req(payload, "GET");

      const { user } = await strategy.authenticate({
        headers: new Headers({ cookie: `sb=1; ${cookie}` }),
        payload,
        req: request,
      });

      // One staff row left is no licence to fall back to it.
      expect(user).toBeNull();
      expect(readWebStudioRefusal(request)).toBe("no_selection");
    }
  });

  // Last read of the first release, L3 (JR2's rule in Web Studio): rows
  // that could not be read are an ordinary failure, unmarked, never "choose
  // an organization", which would ask a valid editor to choose again.
  it("is nothing, unmarked, when the person's rows cannot be read", async () => {
    const a = row(TA);
    const { strategy, payload } = fakes({ rows: [a], readFails: true });
    const request = await req(payload, "GET");

    const { user } = await strategy.authenticate({
      headers: new Headers({
        cookie: `sb=1; ${await webStudioCookie(TA, a.id)}`,
      }),
      payload,
      req: request,
    });

    expect(user).toBeNull();
    expect(readWebStudioRefusal(request)).toBeNull();
  });

  it.each<[string, Omit<Parameters<typeof fakes>[0], "rows">]>([
    ["the person's rows cannot be read", { readFails: true }],
    [
      "the sign-in service cannot be reached",
      {
        signedIn: false,
        signInError: new AuthRetryableFetchError("fetch failed", 0),
      },
    ],
    [
      "the sign-in service is down",
      {
        signedIn: false,
        signInError: new AuthRetryableFetchError("down", 503),
      },
    ],
    [
      "the sign-in service turns calls away",
      {
        signedIn: false,
        signInError: new AuthApiError(
          "slow down",
          429,
          "over_request_rate_limit",
        ),
      },
    ],
  ])(
    "is not known while %s: nobody is signed in, and the answer is a 503 to try again, never the end of a session or of access (AL-1351)",
    async (_outage, state) => {
      const a = row(TA);
      const { strategy, payload } = fakes({ rows: [a], ...state });
      const request = await req(payload, "PATCH");

      const { user } = await strategy.authenticate({
        headers: await writeHeaders(a),
        payload,
        req: request,
      });

      expect(user).toBeNull();
      await expectTryAgain(request);
    },
  );

  it("is not known while the content database cannot be read: the error is passed on to be logged, and the answer is a 503 to try again (AL-1351)", async () => {
    const a = row(TA);
    const { strategy, payload } = fakes({ rows: [a] });
    vi.spyOn(payload, "find").mockRejectedValue(new Error("no connection"));
    const request = await req(payload, "PATCH");

    await expect(
      strategy.authenticate({
        headers: await writeHeaders(a),
        payload,
        req: request,
      }),
    ).rejects.toThrow("no connection");
    await expectTryAgain(request);
  });

  it.each([
    [
      "a token the sign-in service refuses",
      new AuthApiError("bad jwt", 403, "bad_jwt"),
    ],
    [
      "a session that was ended elsewhere",
      new AuthApiError("not found", 400, "refresh_token_not_found"),
    ],
  ])("ends with %s: 401, sign in again", async (_case, signInError) => {
    const { strategy, payload } = fakes({
      rows: [row(TA)],
      signedIn: false,
      signInError,
    });

    const request = await req(payload, "PATCH");

    const { user } = await strategy.authenticate({
      headers: new Headers({ cookie: "sb=expired" }),
      payload,
      req: request,
    });

    expect(user).toBeNull();
    expect(readWebStudioRefusal(request)).toBe("no_session");
  });

  it("is read from live rows on every request, so a revoked row stops working at the next one", async () => {
    const a = row(TA);
    const rows = [a, row(TB)];
    const { strategy, payload, reads } = fakes({ rows });

    const headers = new Headers({
      cookie: `sb=1; ${await webStudioCookie(TA, a.id)}`,
    });

    expect(
      (await strategy.authenticate({ headers, payload })).user,
    ).not.toBeNull();
    rows.splice(0, 1);
    expect((await strategy.authenticate({ headers, payload })).user).toBeNull();
    expect(reads.assignments).toBe(2);
  });

  it("marks a request with no session, so Payload answers it 401 and never redirects", async () => {
    const { strategy, payload } = fakes({ rows: [row(TA)], signedIn: false });
    const request = await req(payload, "PATCH");

    const { user } = await strategy.authenticate({
      headers: new Headers({ cookie: "sb=expired" }),
      payload,
      req: request,
    });

    expect(user).toBeNull();
    expect(readWebStudioRefusal(request)).toBe("no_session");
  });

  it("keeps a failed /me check apart from sign-out and a later scope mismatch", async () => {
    const key = "studio-me";
    const config = (await import("../../../apps/admin/payload.config")).default;

    const rest = await getPayload({
      config,
      key,
      disableDBConnect: true,
      disableOnInit: true,
    });

    const a = row(TA);
    const { strategy, getUser } = fakes({ rows: [a] });
    rest.authStrategies = [strategy];

    const dispatch = (path: string, init?: RequestInit) =>
      handleEndpoints({
        config,
        payloadInstanceCacheKey: key,
        request: new Request(`https://admin.test/web-studio/api/${path}`, init),
      });

    try {
      getUser.mockRejectedValueOnce(new Error("offline"));
      const unavailable = await dispatch("principal-links/me");

      expect(unavailable.status).toBe(503);
      expect(unavailable.headers.has("x-asym-web-studio-refusal")).toBe(false);
      await expect(unavailable.json()).resolves.toMatchObject({
        message: "Web Studio couldn't verify your access just now. Try again.",
      });

      getUser.mockResolvedValueOnce({
        data: { user: null },
        error: new AuthSessionMissingError(),
      });
      const ended = await dispatch("principal-links/me");

      expect(ended.status).toBe(200);
      await expect(ended.json()).resolves.toMatchObject({ user: null });

      const headers = await writeHeaders(a);
      headers.set("x-asym-tenant", TB);

      const mismatch = await dispatch("web-studio/media/remove", {
        method: "POST",
        headers,
      });

      expect(mismatch.status).toBe(409);
      expect(mismatch.headers.get("x-asym-web-studio-refusal")).toBe(
        "scope_mismatch",
      );
    } finally {
      await rest.destroy();
    }
  });

  it("takes an E2E bypass identity's organization from the cookie too, never from its signed default", async () => {
    process.env.E2E_AUTH_BYPASS = "true";
    process.env.E2E_AUTH_SECRET = "cms-strategy-test-secret";
    process.env.E2E_AUTH_ALLOWED_SUPABASE_REFS = "example";

    const memberships = [
      {
        id: "00000000-0000-4000-8000-0000000e2e31",
        tenantId: TA,
        role: "staff" as const,
        staffRole: "development" as const,
        isTenantAdmin: false,
      },
      {
        id: "00000000-0000-4000-8000-0000000e2e32",
        tenantId: TB,
        role: "staff" as const,
        staffRole: "development" as const,
        isTenantAdmin: false,
      },
    ];

    const e2e = `asym_e2e_auth_admin=${await createE2EAuthCookieValue({
      userId: "00000000-0000-4000-8000-0000000e2e30",
      role: "staff",
      tenantId: TA,
      memberships,
    })}`;

    const { strategy, payload, getUser } = fakes({ rows: [], signedIn: false });
    const host = "localhost:3030";

    const none = await strategy.authenticate({
      headers: new Headers({ cookie: e2e, host }),
      payload,
    });

    expect(none.user).toBeNull();

    const membership = memberships[1];
    assert.isDefined(membership);

    const headers = new Headers({
      cookie: `${e2e}; ${await webStudioCookie(TB, membership.id)}`,
      host,
    });

    const chosen = await strategy.authenticate({ headers, payload });

    expect(chosen.user).toMatchObject({ tenantId: TB });

    getUser.mockRejectedValueOnce(new Error("offline"));
    const unansweredRequest = await req(payload, "GET");

    const unanswered = await strategy.authenticate({
      headers,
      payload,
      req: unansweredRequest,
    });

    expect(unanswered.user).toBeNull();
    await expectTryAgain(unansweredRequest);

    const request = await req(payload, "PATCH");

    const stale = await strategy.authenticate({
      headers: new Headers({
        cookie: `${e2e}; ${await webStudioCookie(TB, membership.id, TA)}`,
        host,
        "x-asym-tenant": TB,
        "x-asym-assignment": membership.id,
        "x-asym-web-studio-site": TB,
      }),
      payload,
      req: request,
    });

    expect(stale.user).toBeNull();
    expect(readWebStudioRefusal(request)).toBe("site_mismatch");
  });
});

describe("a REST call from a Web Studio document", () => {
  async function setup() {
    const a = row(TA);
    const b = row(TB);
    const harness = fakes({ rows: [a, b] });
    const cookie = `sb=1; ${await webStudioCookie(TB, b.id)}`;

    return { ...harness, a, b, cookie };
  }

  async function writeFromWebsite(
    claim?: string,
    available: string[] | null = [TA],
    selected: string | null = TA,
  ) {
    const { strategy, payload, b, readWebsites } = await setup();
    readWebsites.mockResolvedValue(
      available?.map((id) => ({ id, label: "Site 1" })) ?? null,
    );

    const request = await req(payload, "POST");

    const { user } = await strategy.authenticate({
      headers: new Headers({
        cookie: `sb=1; ${await webStudioCookie(TB, b.id, selected ?? undefined)}`,
        "x-asym-tenant": TB,
        "x-asym-assignment": b.id,
        ...(claim === undefined
          ? undefined
          : { "x-asym-web-studio-site": claim }),
      }),
      payload,
      req: request,
    });

    return { user, refusal: readWebStudioRefusal(request) };
  }

  it.each([undefined, TB])(
    "refuses website claim %s when the signed choice differs",
    async (claim) => {
      await expect(writeFromWebsite(claim)).resolves.toEqual({
        user: null,
        refusal: "site_mismatch",
      });
    },
  );

  it("allows the empty workspace after the last chosen website is withdrawn", async () => {
    await expect(writeFromWebsite(undefined, [])).resolves.toMatchObject({
      user: { tenantId: TB, siteId: null },
      refusal: null,
    });
  });

  it("refuses a website removed since the page opened, even when cookie and claim agree", async () => {
    for (const remaining of [[TB], []]) {
      await expect(writeFromWebsite(TA, remaining)).resolves.toEqual({
        user: null,
        refusal: "site_mismatch",
      });
    }
  });

  it("grants nothing on a failed website read without asking the editor to change organizations", async () => {
    await expect(writeFromWebsite(TA, null)).resolves.toEqual({
      user: null,
      refusal: null,
    });
  });

  it("permits only the sole website for a cookie without a website and checks its claim", async () => {
    await expect(writeFromWebsite(TA, [TA], null)).resolves.toMatchObject({
      user: { siteId: TA },
    });
    await expect(writeFromWebsite(undefined, [TA], null)).resolves.toEqual({
      user: null,
      refusal: "site_mismatch",
    });
    await expect(writeFromWebsite(undefined, [TA, TB], null)).resolves.toEqual({
      user: null,
      refusal: "site_mismatch",
    });
  });

  it("returns only this request's selected website to the picker without a second directory read", async () => {
    const { webStudioSitesEndpoint } =
      await import("../../../apps/admin/src/cms/sites-endpoint");

    const { strategy, payload, b, readWebsites } = await setup();
    readWebsites.mockResolvedValue([
      { id: TA, label: "First" },
      { id: TB, label: "Second" },
    ]);

    const request = await req(payload, "GET");

    const { user } = await strategy.authenticate({
      headers: new Headers({
        cookie: `sb=1; ${await webStudioCookie(TB, b.id, TB)}`,
      }),
      payload,
      req: request,
    });

    assert.isDefined(user);
    assert.isNotNull(user);
    request.user = user;

    const response = await webStudioSitesEndpoint.handler(request);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      sites: [{ id: TB, label: "Second" }],
    });
    expect(readWebsites).toHaveBeenCalledOnce();
  });

  it("returns a retryable error without a reload prompt when the directory is unavailable", async () => {
    const { strategy, payload, b, cookie, readWebsites } = await setup();
    readWebsites.mockResolvedValue(null);

    const request = await req(payload, "POST");

    const { user } = await strategy.authenticate({
      headers: new Headers({
        cookie,
        "x-asym-tenant": TB,
        "x-asym-assignment": b.id,
      }),
      payload,
      req: request,
    });

    expect(user).toBeNull();

    const response = await webStudioRefusalAfterError({
      error: Object.assign(new Error("not allowed"), { name: "Forbidden" }),
      req: request,
      context: request.context,
    });

    expect(response).toMatchObject({ status: 503 });
    expect(request.responseHeaders?.has("x-asym-web-studio-refusal")).not.toBe(
      true,
    );
  });

  it("answers /me with 503 when the website directory is unavailable", async () => {
    const key = "studio-me-websites";
    const config = (await import("../../../apps/admin/payload.config")).default;

    const rest = await getPayload({
      config,
      key,
      disableDBConnect: true,
      disableOnInit: true,
    });

    const { strategy, cookie, readWebsites } = await setup();
    readWebsites.mockResolvedValue(null);
    rest.authStrategies = [strategy];

    try {
      const response = await handleEndpoints({
        config,
        payloadInstanceCacheKey: key,
        request: new Request(
          "https://admin.test/web-studio/api/principal-links/me",
          {
            headers: { cookie },
          },
        ),
      });

      expect(response.status).toBe(503);
      expect(response.headers.has("x-asym-web-studio-refusal")).toBe(false);
      await expect(response.json()).resolves.toMatchObject({
        message: "Web Studio couldn't check your websites. Try again.",
      });
    } finally {
      await rest.destroy();
    }
  });

  it("keeps the signed website with the authenticated actor", async () => {
    await expect(writeFromWebsite(TA)).resolves.toMatchObject({
      user: { tenantId: TB, siteId: TA },
      refusal: null,
    });
  });

  it("may write when the document was rendered for the cookie's tenant and row", async () => {
    const { strategy, payload, b, cookie } = await setup();

    const { user } = await strategy.authenticate({
      headers: new Headers({
        cookie,
        "x-asym-tenant": TB,
        "x-asym-assignment": b.id,
      }),
      payload,
      req: await req(payload, "PATCH"),
    });

    expect(user).toMatchObject({ tenantId: TB });
  });

  it("is refused when the document was rendered for another tenant: the form in the other tab is not retargeted", async () => {
    const { strategy, payload, a, cookie } = await setup();

    for (const method of ["POST", "PATCH", "PUT", "DELETE", "GET"]) {
      const request = await req(payload, method);

      const { user } = await strategy.authenticate({
        headers: new Headers({
          cookie,
          "x-asym-tenant": TA,
          "x-asym-assignment": a.id,
        }),
        payload,
        req: request,
      });

      expect(user, method).toBeNull();
      expect(readWebStudioRefusal(request)).toBe("scope_mismatch");
    }
  });

  it("is refused when a write names no document at all, and when it names only half of one", async () => {
    const { strategy, payload, b, cookie } = await setup();

    for (const extra of Array.of<Record<string, string>>(
      {},
      { "x-asym-tenant": TB },
      { "x-asym-assignment": b.id },
    )) {
      const request = await req(payload, "POST");

      const { user } = await strategy.authenticate({
        headers: new Headers({ cookie, ...extra }),
        payload,
        req: request,
      });

      expect(user).toBeNull();
      expect(readWebStudioRefusal(request)).toBe("scope_mismatch");
    }
  });

  it("over GraphQL must name its document like a REST write, until WP6 removes the route (council C4)", async () => {
    const { strategy, payload, b, cookie } = await setup();

    const unnamed = await req(payload, "POST");

    const refused = await strategy.authenticate({
      headers: new Headers({ cookie }),
      payload,
      req: unnamed,
      isGraphQL: true,
    });

    expect(refused.user).toBeNull();
    expect(readWebStudioRefusal(unnamed)).toBe("scope_mismatch");

    const named = await strategy.authenticate({
      headers: new Headers({
        cookie,
        "x-asym-tenant": TB,
        "x-asym-assignment": b.id,
      }),
      payload,
      req: await req(payload, "POST"),
      isGraphQL: true,
    });

    expect(named.user).toMatchObject({ tenantId: TB });
  });

  it("may read without naming a document, as an image or a link does", async () => {
    const { strategy, payload, cookie } = await setup();

    const { user } = await strategy.authenticate({
      headers: new Headers({ cookie }),
      payload,
      req: await req(payload, "GET"),
    });

    expect(user).toMatchObject({ tenantId: TB });
  });
});
