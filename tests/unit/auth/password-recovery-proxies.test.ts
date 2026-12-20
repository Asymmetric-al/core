/**
 * Council round 2, B7: password recovery adds no public route of its own. It
 * lives under `/forgot-password`, which each app's proxy already serves to
 * anyone, and the proxies serve nothing wider because of it. Exercised
 * through the real proxies, with only Supabase's client and config doubled.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isMissionaryRoleGatePublicPath } from "../../../apps/missionary/lib/route-policy";
import { PASSWORD_RECOVERY_PATHS } from "../../../packages/auth/password-recovery";

const supabase = vi.hoisted(() => ({
  getUser: vi.fn(),
  createServerClient: vi.fn(),
  rpc: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Across all three proxies a recovery session must reach reset routes without an ordinary role lookup. The test counts both user and assignment reads.
vi.mock("@supabase/ssr", () => ({
  createServerClient: supabase.createServerClient,
}));

const PROXIES = {
  admin: () => import("../../../apps/admin/proxy"),
  donor: () => import("../../../apps/donor/proxy"),
  missionary: () => import("../../../apps/missionary/proxy"),
};

type App = keyof typeof PROXIES;

const APPS: App[] = ["admin", "donor", "missionary"];

const RECOVERY_PATHS = Object.values(PASSWORD_RECOVERY_PATHS);

/** Paths next to the recovery routes that each app still protects. */
const STILL_PROTECTED: Record<App, string[]> = {
  admin: [
    "/forgot-passwordx",
    "/forgot",
    "/forgot-password-reset",
    "/settings/forgot-password",
    "/",
  ],
  // The donor portal protects only its dashboard and checkout.
  donor: ["/donor-dashboard", "/checkout"],
  missionary: [
    "/forgot-passwordx",
    "/forgot",
    "/forgot-password-reset",
    "/settings/forgot-password",
    "/",
  ],
};

function request(path: string, method: string) {
  return new NextRequest(`https://app.asymmetric.al${path}`, { method });
}

async function visit(app: App, path: string, method = "GET") {
  const { proxy } = await PROXIES[app]();

  return await proxy(request(path, method));
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  supabase.createServerClient.mockReturnValue({
    auth: { getUser: supabase.getUser },
    rpc: supabase.rpc,
  });
  supabase.getUser.mockResolvedValue({ data: { user: null } });
  supabase.rpc.mockResolvedValue({ data: [], error: null });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe.each(APPS)("the %s proxy", (app) => {
  it.each(RECOVERY_PATHS)("serves %s to a signed-out visitor", async (path) => {
    const response = await visit(app, path);
    expect(response.headers.get("location")).toBeNull();
    expect(response.status).toBe(200);
  });

  it.each(RECOVERY_PATHS)(
    "serves %s to the recovery session, whatever its role",
    async (path) => {
      // The session a recovery link creates is signed in; the reset screen
      // must reach it without a role check or a bounce to the app's home.
      supabase.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
      const response = await visit(app, path);
      expect(response.headers.get("location")).toBeNull();
      expect(supabase.rpc).not.toHaveBeenCalledWith("current_user_assignments");
    },
  );

  it.each(STILL_PROTECTED[app])(
    "still sends a signed-out visitor at %s to sign in",
    async (path) => {
      const response = await visit(app, path);
      expect(response.status).toBe(307);
      expect(
        new URL(response.headers.get("location") ?? "", "https://x").pathname,
      ).toBe("/login");
    },
  );
});

describe("the donor proxy beside its recovery routes", () => {
  it.each(["GET", "HEAD"])(
    "answers a %s of /donor-dashboard/forgot-password, which no route serves, with the application's not-found page and no session read",
    async (method) => {
      const response = await visit(
        "donor",
        "/donor-dashboard/forgot-password",
        method,
      );

      expect(response.headers.get("x-middleware-rewrite")).toBe(
        "https://app.asymmetric.al/help/not-found",
      );
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("location")).toBeNull();
      expect(supabase.getUser).not.toHaveBeenCalled();
    },
  );

  it("answers a POST there with the empty 404 and no session read", async () => {
    const response = await visit(
      "donor",
      "/donor-dashboard/forgot-password",
      "POST",
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.text()).resolves.toBe("");
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    expect(supabase.getUser).not.toHaveBeenCalled();
  });
});

describe("the missionary role gate", () => {
  it.each(RECOVERY_PATHS)("lets %s through", (path) => {
    expect(isMissionaryRoleGatePublicPath(path)).toBe(true);
  });

  it.each(["/forgot-passwordx", "/forgot", "/settings/forgot-password"])(
    "does not let %s through",
    (path) => {
      expect(isMissionaryRoleGatePublicPath(path)).toBe(false);
    },
  );
});
