import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const USER = "00000000-0000-4000-8000-0000000000e1";
const PROFILE = "00000000-0000-4000-8000-0000000000e2";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const NAME = "x-asym-name-tenant";

const state = vi.hoisted(() => ({
  rows: new Array<unknown>(),
  headersCalls: 0,
}));

const transport = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);

  if (new URL(request.url).origin !== "https://project.supabase.co") {
    throw new Error("Unexpected database destination");
  }

  const { pathname, searchParams } = new URL(request.url);
  const token = request.headers.get("authorization");

  if (
    token !== "Bearer direct-token" &&
    token !== "Bearer cookie-access-token"
  ) {
    throw new Error("Missing the assistant's session");
  }

  if (request.method === "GET" && pathname === "/auth/v1/user") {
    return Response.json({ id: USER, email: "admin@example.test" });
  }

  if (
    request.method === "GET" &&
    pathname === "/rest/v1/profiles" &&
    searchParams.get("select") === "id" &&
    searchParams.get("user_id") === `eq.${USER}`
  ) {
    return Response.json({ id: PROFILE });
  }

  if (
    request.method === "POST" &&
    pathname === "/rest/v1/rpc/current_user_assignments"
  ) {
    return Response.json(state.rows);
  }

  if (
    request.method === "POST" &&
    pathname === "/rest/v1/rpc/check_staff_session"
  ) {
    return Response.json({
      state: "active",
      user_id: USER,
      session_id: "session",
      proof: null,
    });
  }

  throw new Error(`Unexpected assistant request ${pathname}`);
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Eve runs outside a Next request and the test counts even swallowed attempts to read the verified-name header.
vi.mock("next/headers", () => ({
  cookies: async () => {
    throw new Error("the assistant has no Next request scope");
  },
  headers: async () => {
    state.headersCalls += 1;
    throw new Error("the assistant has no Next request scope");
  },
}));

const { resolveAdminEveSessionIdentity } =
  await import("../../../../packages/api/src/eve/session-ownership/identity");

function adminRow(tenantId: string, id: string) {
  return {
    id,
    user_id: USER,
    tenant_id: tenantId,
    role: "staff",
    staff_role: "development",
    is_tenant_admin: true,
    updated_at: "2026-11-25T09:00:00.000000+00:00",
  };
}

const ROW_A = adminRow(TA, "00000000-0000-4000-8000-0000000000a1");

function eveRequest(
  credential: "bearer" | "cookie",
  headers: Record<string, string>,
) {
  const cookie = Buffer.from(
    JSON.stringify({
      access_token: "cookie-access-token",
      refresh_token: "refresh-fixture",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      token_type: "bearer",
      user: { id: USER, email: "admin@example.test" },
    }),
  ).toString("base64url");

  return new Request("https://eve.test/eve/v1/session", {
    method: "POST",
    headers: {
      ...(credential === "bearer"
        ? { authorization: "Bearer direct-token" }
        : {
            cookie: `sb-project-auth-token=base64-e30; __Host-sb-project-auth-token=base64-${cookie}`,
          }),
      ...headers,
    },
  });
}

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://project.supabase.co",
    "public-key",
  );

  vi.stubGlobal("fetch", transport);
  state.rows = [ROW_A];
  state.headersCalls = 0;

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});

describe.each([
  ["on, inside the staff dashboard's base path", "1", "/admin"],
  ["on, with no base path", "1", ""],
  ["off (switch unset)", undefined, ""],
  ["off (switch 0)", "0", ""],
] as const)(
  "the assistant's routes never read the verified-name header: %s",
  (_label, serve, base) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", serve);
      vi.stubEnv("CORE_APP_BASE_PATH", base);
    });

    it.each(["bearer", "cookie"] as const)(
      "a %s request naming another organization resolves exactly as one without the header",
      async (credential) => {
        const without = await resolveAdminEveSessionIdentity(
          eveRequest(credential, {}),
        );

        const foreign = await resolveAdminEveSessionIdentity(
          eveRequest(credential, { [NAME]: TB }),
        );

        const malformed = await resolveAdminEveSessionIdentity(
          eveRequest(credential, { [NAME]: "not-a-uuid" }),
        );

        expect(without).toMatchObject({ ok: true, identity: { tenantId: TA } });
        expect(foreign).toEqual(without);
        expect(malformed).toEqual(without);
        expect(state.headersCalls).toBe(0);

        const expectedToken =
          credential === "bearer"
            ? "Bearer direct-token"
            : "Bearer cookie-access-token";

        const checks = transport.mock.calls
          .map(([input, init]) => new Request(input, init))
          .filter(
            (request) =>
              new URL(request.url).pathname ===
              "/rest/v1/rpc/check_staff_session",
          );

        expect(
          checks.map((request) => request.headers.get("authorization")),
        ).toEqual([expectedToken, expectedToken, expectedToken]);
      },
    );
  },
);
