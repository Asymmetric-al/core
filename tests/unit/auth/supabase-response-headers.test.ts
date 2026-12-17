import type { Database } from "@asym/database/types";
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

const CACHE_HEADERS = {
  "Cache-Control": "private, no-store",
  Expires: "0",
  Pragma: "no-cache",
};

const ROOT = "http://127.0.0.1:54321";
const USER = "00000000-0000-4000-8000-000000000001";
const TENANT = "00000000-0000-4000-8000-000000000002";
const ASSIGNMENT = "00000000-0000-4000-8000-000000000003";
const unexpected: string[] = [];

async function provider(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const endpoint = `${request.method} ${request.url}`;

  if (
    request.headers.get("apikey") === "test-anon-key" &&
    request.headers.get("authorization") === "Bearer test-token"
  ) {
    if (endpoint === `GET ${ROOT}/auth/v1/user`) {
      return Response.json({ id: USER });
    }

    if (
      endpoint === `GET ${ROOT}/rest/v1/profiles?select=id&user_id=eq.${USER}`
    ) {
      return Response.json({ id: USER });
    }

    if (
      endpoint === `POST ${ROOT}/rest/v1/rpc/current_user_assignments` &&
      (await request.text()) === "{}"
    ) {
      return Response.json([
        {
          id: ASSIGNMENT,
          user_id: USER,
          tenant_id: TENANT,
          role: "staff",
          staff_role: "development",
          is_tenant_admin: true,
          updated_at: "2026-12-01T00:00:00Z",
        },
      ]);
    }

    if (
      request.headers.get("x-asym-tenant") === TENANT &&
      request.headers.get("x-asym-assignment") === ASSIGNMENT
    ) {
      if (
        endpoint ===
        `GET ${ROOT}/rest/v1/missionaries?select=id%2Ctenant_id&tenant_id=eq.${TENANT}&id=eq.missionary-123`
      ) {
        return Response.json([]);
      }

      if (
        endpoint === `POST ${ROOT}/rest/v1/rpc/staff_resolve_metrics_worker` &&
        (await request.text()) ===
          JSON.stringify({ p_identifier: "missionary-123" })
      ) {
        return Response.json(null);
      }
    }
  }

  unexpected.push(endpoint);
  throw new Error("Unexpected metrics request");
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(provider));
  vi.stubEnv("E2E_AUTH_BYPASS", "false");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
});

afterEach(() => {
  const results = vi.mocked(fetch).mock.settledResults;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  assert.deepEqual(unexpected.splice(0), []);
  assert.deepEqual(
    results.filter((result) => result.type !== "fulfilled"),
    [],
  );
});

type Ssr = typeof import("../../../packages/auth/node_modules/@supabase/ssr");

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Exercise the cookie adapter with a specific SDK setAll expiry header set and an empty sb-session cookie without making a live sign-out.
vi.mock("@supabase/ssr", async (importOriginal) => {
  const actual = await importOriginal<Ssr>();

  return {
    ...actual,
    createServerClient: (...args: Parameters<Ssr["createServerClient"]>) => {
      const options = args[2];

      if (options.global?.headers) {
        return actual.createServerClient<Database>(...args);
      }

      return {
        auth: {
          signOut: async () => {
            if (!options.cookies.setAll) {
              throw new Error("Missing SDK cookie writer");
            }

            await options.cookies.setAll(
              [{ name: "sb-session", value: "", options: { maxAge: 0 } }],
              CACHE_HEADERS,
            );

            return { error: null };
          },
        },
      };
    },
  };
});

describe("Supabase route response adapters", () => {
  it("runs metrics on the request session client without service-key fallback (D-18, AL-2677 WP4b Wave 2A: metrics moved to withOperation and createRequestSessionClient)", async () => {
    const { GET } =
      await import("../../../packages/api/src/missionaries/metrics");

    const response = await GET(
      new NextRequest("http://localhost/api/metrics", {
        headers: {
          authorization: "Bearer test-token",
          "x-asym-role-class": "staff",
        },
      }),
      {
        params: Promise.resolve({ id: "missionary-123" }),
      },
    );

    expect(response.status).toBe(404);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it("keeps cookie cleanup and SDK expiry headers while signout answers uncached (D-18, fix round 1, R6: the cookie module's one cache header)", async () => {
    const { POST } = await import("../../../packages/api/src/auth/signout");

    const response = await POST(
      new Request("http://localhost/api/auth/signout", {
        method: "POST",
        headers: { origin: "http://localhost" },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.cookies.get("sb-session")?.value).toBe("");
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    expect(response.headers.get("expires")).toBe("0");
    expect(response.headers.get("pragma")).toBe("no-cache");
  });
});
