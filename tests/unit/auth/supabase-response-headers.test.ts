import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

const CACHE_HEADERS = {
  "Cache-Control": "private, no-store",
  Expires: "0",
  Pragma: "no-cache",
};

vi.mock("@asym/auth", () => ({
  E2E_AUTH_COOKIE_NAME: "asym_e2e_auth",
  isE2EAuthBypassEnabled: () => false,
}));
vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: async () => ({
    isAuthenticated: true,
    userId: "user-123",
    tenantId: "tenant-123",
    role: "admin",
    // AL-2675: an administrator is the flagged staff row.
    memberships: [
      {
        tenantId: "tenant-123",
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin: true,
      },
    ],
  }),
  hasAnyContextRole: () => true,
}));
vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "http://127.0.0.1:54321",
    key: "test-anon-key",
  }),
}));
vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: null }),
}));
vi.mock("@asym/env", () => ({
  serverEnv: {
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-anon-key",
  },
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: {
      cookies: {
        setAll: (
          cookies: {
            name: string;
            value: string;
            options?: { maxAge: number };
          }[],
          headers: Record<string, string>,
        ) => void;
      };
    },
  ) => {
    const refresh = () => {
      options.cookies.setAll(
        [{ name: "sb-session", value: "", options: { maxAge: 0 } }],
        CACHE_HEADERS,
      );
    };
    return {
      auth: {
        signOut: async () => {
          refresh();
          return { error: null };
        },
      },
      from: () => {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => {
            refresh();
            return { data: null, error: null };
          },
          limit: async () => {
            refresh();
            return { data: [], error: null };
          },
        };
        return chain;
      },
    };
  },
}));

describe("Supabase route response adapters", () => {
  it("keeps the SDK cache headers when metrics queries rotate the session (D-18, AL-2671 N6 PR 1: every session write sends the cookie module's one cache policy)", async () => {
    const { GET } =
      await import("../../../packages/api/src/missionaries/metrics");
    const response = await GET(
      new NextRequest("http://localhost/api/metrics"),
      {
        params: Promise.resolve({ id: "missionary-123" }),
      },
    );

    expect(response.status).toBe(404);
    expect(response.cookies.get("sb-session")?.value).toBe("");
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    expect(response.headers.get("expires")).toBe("0");
    expect(response.headers.get("pragma")).toBe("no-cache");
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
