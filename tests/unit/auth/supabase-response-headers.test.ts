import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CACHE_HEADERS = {
  "Cache-Control": "private, no-store",
  Expires: "0",
  Pragma: "no-cache",
};

beforeEach(() => {
  vi.stubEnv("E2E_AUTH_BYPASS", "false");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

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
    assignment: {
      assignmentId: "assignment-123",
      userId: "user-123",
      tenantId: "tenant-123",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: true,
      revision: "rev-1",
    },
  }),
  hasAnyContextRole: () => true,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Exercise the cookie adapter with a specific SDK setAll expiry header set and an empty sb-session cookie without making a live sign-out.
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
        const chain = {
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
      rpc: () => {
        const chain = {
          select: () => chain,
          maybeSingle: async () => {
            refresh();

            return { data: null, error: null };
          },
        };

        return chain;
      },
    };
  },
}));

describe("Supabase route response adapters", () => {
  it("runs metrics on the request session client without service-key fallback (D-18, AL-2677 WP4b Wave 2A: metrics moved to withOperation and createRequestSessionClient)", async () => {
    const { GET } =
      await import("../../../packages/api/src/missionaries/metrics");

    const response = await GET(
      new NextRequest("http://localhost/api/metrics", {
        headers: { authorization: "Bearer test-token" },
      }),
      {
        params: Promise.resolve({ id: "missionary-123" }),
      },
    );

    expect(response.status).toBe(404);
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
