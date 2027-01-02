import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2676: The middleware reads a signed-out session for every spelling of a path. No Auth service runs here.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
  }),
}));

const { createAuthMiddleware } =
  await import("../../../packages/auth/middleware");

const ORIGIN = "https://give.asymmetric.al";

const ask = (path: string, headers: Record<string, string> = {}) =>
  new NextRequest(`${ORIGIN}${path}`, {
    headers: { host: "give.asymmetric.al", ...headers },
  });

function nextOf(response: Response) {
  const location = response.headers.get("location");

  return location === null
    ? undefined
    : new URL(location).searchParams.get("next");
}

beforeEach(() => {
  stubSupabasePublicEnv();
  vi.stubEnv("E2E_AUTH_BYPASS", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("createAuthMiddleware protects every spelling of a path by itself (AL-2676)", () => {
  const middleware = createAuthMiddleware({
    publicRoutes: ["/", "/open"],
    protectedRoutePrefixes: ["/private"],
    unauthenticatedRedirects: [
      { prefix: "/private/area", redirectTo: "/area-sign-in" },
    ],
  });

  it.each([
    ["/private", "/private"],
    ["/%70rivate", "/private"],
    ["/private/", "/private"],
    ["/private.rsc", "/private"],
    ["/private.segments/_tree.segment.rsc", "/private"],
    ["/%70rivate/x%20y", "/private/x%20y"],
    ["/private/a%3Fb=c%23d", "/private/a%3Fb=c%23d"],
    ["/private/%E6%97%A5", "/private/%E6%97%A5"],
  ])("asks for a sign-in at %s and returns to %s", async (path, next) => {
    const response = await middleware(ask(path));

    expect(response.status).toBe(307);
    expect(nextOf(response)).toBe(next);
  });

  it("applies a prefix's own sign-in page to another spelling", async () => {
    const response = await middleware(ask("/private/%61rea"));
    const location = new URL(response.headers.get("location") ?? "");

    expect(location.pathname).toBe("/area-sign-in");
  });

  it.each([
    "/%zzprivate",
    "/private/%",
    "/%2570rivate",
    "//private",
    "/private%2fx",
    "//evil.com",
    "/%2f/evil.com",
    "/\\evil.com",
    "/%5cevil.com",
  ])("answers an empty 404 at %s", async (path) => {
    const response = await middleware(ask(path));

    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBeNull();
  });

  it("forwards an open page and an API path with letters outside Latin-1 as they were sent", async () => {
    for (const path of ["/open/%E6%97%A5", "/api/%E6%97%A5"]) {
      const response = await middleware(ask(path));

      expect(response.headers.get("x-middleware-next"), path).toBe("1");
      expect(
        response.headers.get("x-middleware-request-x-asym-pathname"),
        path,
      ).toBe(path);
    }
  });
});

describe("a dashboard that protects every path keeps doing so", () => {
  it.each([
    ["staff", "/%63ontacts"],
    ["staff", "/contacts.rsc"],
    ["staff", "/%zz"],
    ["staff", "//evil.com"],
    ["staff", "/%2f/evil.com"],
    ["missionary", "/%63ontacts"],
    ["missionary", "//evil.com"],
  ] as const)(
    "sends a signed-out %s visitor at %s to sign in on the same origin",
    async (roleClass, path) => {
      const dashboard = createAuthMiddleware({
        publicRoutes: ["/login"],
        protectedRoutePrefixes: ["/"],
        roleClass,
        tenantAddress: true,
      });

      const response = await dashboard(ask(path));
      const location = new URL(response.headers.get("location") ?? "");

      expect(location.origin).toBe(ORIGIN);
      expect(location.pathname).toBe("/login");
      expect(nextOf(response) ?? "").not.toContain("evil");
    },
  );
});
