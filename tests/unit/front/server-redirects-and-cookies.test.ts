import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { NextRequest } from "next/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { ResponseCookie } from "next/dist/compiled/@edge-runtime/cookies";

import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";

const USER = "00000000-0000-4000-8000-0000000000c1";
const TA = "00000000-0000-0000-0000-000000000001";
const ROW_A = "00000000-0000-4000-8000-0000000000a1";

type RedirectState = {
  requestHeaders: Headers;
  setCookies: ResponseCookie[];
  signedIn: Awaited<
    ReturnType<
      typeof import("../../../packages/auth/context").getSignedInAssignments
    >
  >;
};

const state = vi.hoisted((): RedirectState => ({
  requestHeaders: new Headers(),
  setCookies: [],
  signedIn: { kind: "signed_out" },
}));

function inRequest<T>(request: NextRequest, read: () => Promise<T>) {
  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  const work = createWorkStore({
    page: request.nextUrl.pathname,
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: { default: { stale: 0, revalidate: 0, expire: 60 } },
      cacheComponents: true,
      validationLevel: "warning",
      staticPageGenerationTimeout: 60,
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 60_000,
        durableUseCacheEntries: false,
      },
      waitUntil: undefined,
      onClose: vi.fn<(callback: () => void) => void>(),
      onAfterTaskError: undefined,
    },
  });

  return workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, async () => {
      try {
        return await read();
      } finally {
        state.setCookies.push(
          ...store.mutableCookies
            .getAll()
            .filter((cookie) => cookie.name !== "sb-example-auth-token"),
        );
      }
    }),
  );
}

const token = "fixture-access";

function cookieFor(userId: string) {
  const session = {
    access_token: token,
    refresh_token: "fixture-refresh",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: userId },
  };

  return `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
}

const unexpected: string[] = [];

async function provider(input: RequestInfo | URL, init?: RequestInit) {
  const req = new Request(input, init);
  const user = state.signedIn;

  if (
    req.headers.get("authorization") === `Bearer ${token}` &&
    req.headers.get("apikey") === "anon-key"
  ) {
    if (
      req.method === "GET" &&
      req.url === "https://example.supabase.co/auth/v1/user"
    ) {
      return Response.json({ id: USER });
    }

    if (
      req.method === "POST" &&
      req.url ===
        "https://example.supabase.co/rest/v1/rpc/current_user_assignments"
    ) {
      if (user?.kind === "unavailable") {
        return Response.json({ message: "unavailable" }, { status: 400 });
      }

      if (user?.kind === "signed_in") {
        return Response.json(
          user.assignments.map((row) => ({
            id: row.assignmentId,
            user_id: row.userId,
            tenant_id: row.tenantId,
            role: row.membershipRole,
            staff_role: row.staffRole,
            is_tenant_admin: row.isTenantAdmin,
            updated_at: row.revision,
          })),
        );
      }
    }

    if (
      req.method === "POST" &&
      req.url ===
        "https://example.supabase.co/rest/v1/rpc/current_user_organizations"
    ) {
      if (user?.kind === "unavailable") {
        return Response.json([]);
      }

      if (user?.kind === "signed_in") {
        return Response.json(
          Array.from(user.organizationNames, ([tenant_id, name]) => ({
            tenant_id,
            name,
          })),
        );
      }
    }
  }

  unexpected.push(`${req.method} ${req.url}`);
  throw new Error("Unexpected organization lookup");
}

const { redirectInTenant, permanentRedirectInTenant } =
  await import("../../../packages/auth/tenant-server");

const { chooseWebStudioOrganization } =
  await import("../../../apps/admin/app/(auth)/web-studio/organization/actions");

const { isSameOriginWrite, sameOriginWrites, CROSS_ORIGIN_WRITE_MESSAGE } =
  await import("../../../apps/admin/src/cms/web-studio-api-route");

const { POST: sharedSignOut } =
  await import("../../../packages/api/src/auth/signout");

const { POST: adminSignOut } = await import("../../../apps/admin/lib/sign-out");

const { webStudioCookie, clearedWebStudioCookie, WEB_STUDIO_TENANT_COOKIE } =
  await import("../../../packages/auth/web-studio");

const { requestOrigin, trustedMutationSource } =
  await import("../../../packages/auth/request-headers");

const ORIGINAL_FETCH = global.fetch;

beforeEach(() => {
  state.requestHeaders = new Headers();
  state.setCookies = [];
  state.signedIn = {
    kind: "signed_in",
    userId: USER,
    assignments: [
      {
        assignmentId: ROW_A,
        userId: USER,
        tenantId: TA,
        revision: "r",
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: false,
      },
    ],
    organizationNames: new Map(),
  };
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("E2E_AUTH_BYPASS", "false");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubGlobal("fetch", provider);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  global.fetch = ORIGINAL_FETCH;
  assert.deepEqual(unexpected.splice(0), []);
});

function form(fields: Record<string, string>) {
  const data = new FormData();

  for (const [k, v] of Object.entries(fields)) {
    data.set(k, v);
  }

  return data;
}

async function catchRedirect(fn: () => Promise<never>): Promise<string> {
  try {
    const headers = new Headers(state.requestHeaders);
    headers.set("host", "localhost");

    if (state.signedIn.kind === "signed_in") {
      headers.set("cookie", `sb-example-auth-token=${cookieFor(USER)}`);
    }

    await inRequest(
      new NextRequest("http://localhost/web-studio/organization", { headers }),
      fn,
    );
  } catch (error) {
    if (isRedirectError(error)) {
      return getURLFromRedirectError(error);
    }

    throw error;
  }

  throw new Error("expected redirect");
}

describe("Item 6b: server redirects (Server Component, JS action, no-JS MPA action)", () => {
  it("keeps Server Component redirectInTenant and permanentRedirectInTenant app-relative so Next never doubles basePath (D-18, N2 part 2b: on, the proxy's prefix is /~finance, without the ID)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    state.requestHeaders = new Headers({
      "x-asym-address-prefix": "/~finance",
    });

    await expect(catchRedirect(() => redirectInTenant("/crm"))).resolves.toBe(
      "/~finance/crm",
    );
    await expect(
      catchRedirect(() => permanentRedirectInTenant("/crm")),
    ).resolves.toBe("/~finance/crm");
  });

  it("prefixes Web Studio organization action redirects ONLY for no-JS MPA POSTs when on, never doubling JS fetch actions (D-18, N2 part 1: on, the proxy sets the verified name the action now reads)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

    state.requestHeaders = new Headers({
      "next-action": "action-hash-123",
      "x-asym-name-tenant": TA,
    });

    const jsTarget = await catchRedirect(() =>
      chooseWebStudioOrganization(
        form({
          tenant: TA,
          assignment: ROW_A,
          next: "/web-studio/collections/pages",
        }),
      ),
    );

    expect(jsTarget).toBe("/web-studio/collections/pages");
    expect(state.setCookies[0]?.path).toBe("/admin/web-studio");

    state.setCookies = [];
    state.requestHeaders = new Headers({ "x-asym-name-tenant": TA });

    const mpaTarget = await catchRedirect(() =>
      chooseWebStudioOrganization(
        form({
          tenant: TA,
          assignment: ROW_A,
          next: "/web-studio/collections/pages",
        }),
      ),
    );

    expect(mpaTarget).toBe("/admin/web-studio/collections/pages");
    expect(state.setCookies[0]?.path).toBe("/admin/web-studio");

    state.signedIn = { kind: "signed_out" };

    const mpaSignedOut = await catchRedirect(() =>
      chooseWebStudioOrganization(
        form({ tenant: TA, assignment: ROW_A, next: "/web-studio" }),
      ),
    );

    expect(mpaSignedOut).toBe(
      `/admin/login?next=${encodeURIComponent("/web-studio/organization?next=%2Fweb-studio")}`,
    );

    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    state.signedIn = {
      kind: "signed_in",
      userId: USER,
      assignments: [
        {
          assignmentId: ROW_A,
          userId: USER,
          tenantId: TA,
          revision: "r",
          membershipRole: "staff",
          staffRole: "development",
          isTenantAdmin: false,
        },
      ],
      organizationNames: new Map(),
    };
    state.setCookies = [];

    const offMpaTarget = await catchRedirect(() =>
      chooseWebStudioOrganization(
        form({
          tenant: TA,
          assignment: ROW_A,
          next: "/web-studio/collections/pages",
        }),
      ),
    );

    expect(offMpaTarget).toBe("/web-studio/collections/pages");
    expect(state.setCookies[0]?.path).toBe("/web-studio");
  });
});

describe("WP7 item zero (#2839, 27 November 09:54): the organization choice marks the browser when it completes", () => {
  const marks = () =>
    state.setCookies.filter((cookie) => cookie.name === "asym_clipboard_reset");

  it("sets the identifier-free mark beside the organization's cookie, on and off, scripted or not", async () => {
    for (const on of [true, false]) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", on ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", on ? "/admin" : "");

      const cases: Record<string, string>[] = [
        { "next-action": "action-hash-123", "x-asym-name-tenant": TA },
        { "x-asym-name-tenant": TA },
      ];

      for (const headers of cases) {
        state.requestHeaders = new Headers(headers);
        state.setCookies = [];
        await catchRedirect(() =>
          chooseWebStudioOrganization(
            form({ tenant: TA, assignment: ROW_A, next: "/web-studio" }),
          ),
        );
        expect(state.setCookies[0]?.name).toBe(WEB_STUDIO_TENANT_COOKIE);
        expect(marks()).toEqual([
          expect.objectContaining({ value: "1", path: "/" }),
        ]);
      }
    }
  });

  it("sets no mark when the choice is refused or the person is signed out", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    state.requestHeaders = new Headers({ "x-asym-name-tenant": TA });
    await catchRedirect(() =>
      chooseWebStudioOrganization(
        form({ tenant: TA, assignment: "not-a-row", next: "/web-studio" }),
      ),
    );
    state.signedIn = { kind: "signed_out" };
    await catchRedirect(() =>
      chooseWebStudioOrganization(
        form({ tenant: TA, assignment: ROW_A, next: "/web-studio" }),
      ),
    );
    expect(marks()).toEqual([]);
  });
});

describe("Item 6h: Web Studio API and sign-out origin checks use requestOrigin without request.url fallback", () => {
  it("judges Web Studio writes against the Host-derived origin and refuses foreign or invalid Host", async () => {
    const stampedSame = new Request(
      "https://admin-internal.example.test/admin/web-studio/api/pages",
      {
        method: "POST",
        headers: {
          host: "one.example.test",
          "x-asym-front-origin": "https://one.example.test",
          origin: "https://one.example.test",
        },
      },
    );

    expect(isSameOriginWrite(stampedSame)).toBe(true);

    const localHttpSame = new Request(
      "http://localhost:25051/admin/web-studio/api/pages",
      {
        method: "POST",
        headers: {
          host: "one.n3.test:25050",
          origin: "http://one.n3.test:25050",
        },
      },
    );

    expect(isSameOriginWrite(localHttpSame)).toBe(true);

    const stampedForeign = new Request(
      "https://admin-internal.example.test/admin/web-studio/api/pages",
      {
        method: "POST",
        headers: {
          host: "one.example.test",
          "x-asym-front-origin": "https://one.example.test",
          origin: "https://two.example.test",
        },
      },
    );

    expect(isSameOriginWrite(stampedForeign)).toBe(false);

    const handler = sameOriginWrites(async () => new Response("ok"));
    const refused = await handler(stampedForeign, {});
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toEqual({
      errors: [{ message: CROSS_ORIGIN_WRITE_MESSAGE }],
    });

    const invalidHost = new Request(
      "http://localhost:3030/web-studio/api/pages",
      {
        method: "POST",
        headers: {
          host: "bad host/evil",
          origin: "http://localhost:3030",
        },
      },
    );

    expect(isSameOriginWrite(invalidHost)).toBe(false);
  });

  it("judges sign-out against requestOrigin and refuses foreign or invalid Host", async () => {
    const stampedOk = await sharedSignOut(
      new Request(
        "https://admin-internal.example.test/admin/api/auth/signout",
        {
          method: "POST",
          headers: {
            host: "one.asymmetric.al",
            "x-asym-front-origin": "https://one.asymmetric.al",
            origin: "https://one.asymmetric.al",
          },
        },
      ),
    );

    expect(stampedOk.status).toBe(200);

    const stampedForeign = await sharedSignOut(
      new Request(
        "https://admin-internal.example.test/admin/api/auth/signout",
        {
          method: "POST",
          headers: {
            host: "one.asymmetric.al",
            "x-asym-front-origin": "https://one.asymmetric.al",
            origin: "https://two.asymmetric.al",
          },
        },
      ),
    );

    expect(stampedForeign.status).toBe(403);

    const invalidHost = await sharedSignOut(
      new Request("http://localhost:3030/api/auth/signout", {
        method: "POST",
        headers: {
          host: "bad host/evil",
          origin: "http://localhost:3030",
        },
      }),
    );

    expect(invalidHost.status).toBe(404);
  });

  it("ignores a forged x-asym-front-origin header when switch is OFF and derives origin from Host", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");

    const forged = new Request("https://admin.asymmetric.al/api/auth/signout", {
      method: "POST",
      headers: {
        host: "admin.asymmetric.al",
        origin: "https://evil.example",
        "x-asym-front-origin": "https://evil.example",
      },
    });

    expect(requestOrigin(forged)).toBe("https://admin.asymmetric.al");
    expect(trustedMutationSource(forged)).toBe(false);
    expect(isSameOriginWrite(forged)).toBe(false);
    expect((await sharedSignOut(forged)).status).toBe(403);
  });
});

describe("Item 7: Web Studio cookie path and clearing across all three sign-outs", () => {
  it("uses /admin/web-studio when on and clears it from all three apps' sign-out handlers", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    expect(webStudioCookie("v", { secure: false }).path).toBe(
      "/admin/web-studio",
    );
    expect(clearedWebStudioCookie({ secure: false }).path).toBe(
      "/admin/web-studio",
    );

    const donorOrMissionaryRes = await sharedSignOut(
      new Request("https://one.asymmetric.al/api/auth/signout", {
        method: "POST",
        headers: {
          host: "one.asymmetric.al",
          origin: "https://one.asymmetric.al",
        },
      }),
    );

    expect(donorOrMissionaryRes.status).toBe(200);

    const sharedCleared = donorOrMissionaryRes.headers
      .getSetCookie()
      .filter((c) => c.startsWith(`${WEB_STUDIO_TENANT_COOKIE}=`));

    expect(sharedCleared).toHaveLength(1);
    expect(sharedCleared[0]).toMatch(
      /^asym_web_studio_tenant=; Path=\/admin\/web-studio; Max-Age=0; HttpOnly; SameSite=[Ss]trict/,
    );

    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

    const adminRes = await adminSignOut(
      new Request(
        "https://admin-internal.example.test/admin/api/auth/signout",
        {
          method: "POST",
          headers: {
            host: "one.asymmetric.al",
            "x-asym-front-origin": "https://one.asymmetric.al",
            origin: "https://one.asymmetric.al",
          },
        },
      ),
    );

    expect(adminRes.status).toBe(200);

    const adminCleared = adminRes.headers
      .getSetCookie()
      .filter((c) => c.startsWith(`${WEB_STUDIO_TENANT_COOKIE}=`));

    expect(adminCleared).toHaveLength(1);
    expect(adminCleared[0]).toMatch(
      /^asym_web_studio_tenant=; Path=\/admin\/web-studio; Max-Age=0; HttpOnly; SameSite=[Ss]trict/,
    );
  });

  it("uses /web-studio when off and clears it ONLY from the admin app sign-out", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    expect(webStudioCookie("v", { secure: false }).path).toBe("/web-studio");
    expect(clearedWebStudioCookie({ secure: false }).path).toBe("/web-studio");

    const donorRes = await sharedSignOut(
      new Request("http://localhost:3000/api/auth/signout", {
        method: "POST",
        headers: { origin: "http://localhost:3000" },
      }),
    );

    expect(donorRes.status).toBe(200);
    expect(donorRes.headers.getSetCookie().join("\n")).not.toContain(
      WEB_STUDIO_TENANT_COOKIE,
    );

    const adminRes = await adminSignOut(
      new Request("http://localhost:3030/api/auth/signout", {
        method: "POST",
        headers: { origin: "http://localhost:3030" },
      }),
    );

    expect(adminRes.status).toBe(200);
    expect(
      adminRes.headers
        .getSetCookie()
        .find((c) => c.startsWith(`${WEB_STUDIO_TENANT_COOKIE}=`)),
    ).toMatch(/^asym_web_studio_tenant=; Path=\/web-studio; Max-Age=0/);
  });
});
