import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * AL-2671 N6 PR 1, invariant 4 (check correction 1, ruling 6): the operator
 * area's second factor and history move behind `/api/operator/*`, admitted by
 * `admitOperatorArea` on the operations names alone: stamped requests and
 * other hosts refused, writes through `admitApiMutation`, a signed-out
 * request answered 401 rather than sent to sign-in, never cached.
 */

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  operator: true,
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "https://example.supabase.co",
    key: "anon-key",
    keyType: "anon",
  }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user }, error: null }),
    },
    rpc: async (fn: string) =>
      fn === "caller_is_platform_operator"
        ? { data: state.operator, error: null }
        : { data: null, error: { code: "42883", message: "unknown" } },
  }),
}));

import { admitOperatorArea } from "../../../packages/auth/operator-area";

const OPS = "ops.example.test";
const ENV = { OPERATIONS_NAMES: OPS };

function request(
  path: string,
  init: {
    method?: string;
    host?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const host = init.host ?? OPS;
  return new NextRequest(`https://${host}${path}`, {
    method: init.method ?? "GET",
    headers: { host, ...init.headers },
  });
}

beforeEach(() => {
  state.user = { id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d" };
  state.operator = true;
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AL-2671 N6 PR 1, invariant 4: /api/operator/* is admitted like /operator", () => {
  it.each([
    ["GET", "/api/operator/mfa"],
    ["GET", "/api/operator/history"],
    ["POST", "/api/operator/mfa/verify"],
    ["POST", "/api/operator/mfa/enrol"],
    ["POST", "/api/operator/mfa/remove"],
  ])(
    "admits a signed-in operator's %s %s on an operations name, uncached and with every x-asym-* header removed",
    async (method, path) => {
      const response = await admitOperatorArea(
        request(path, {
          method,
          headers: {
            origin: `https://${OPS}`,
            "sec-fetch-site": "same-origin",
            "x-asym-tenant": "11111111-1111-4111-8111-111111111111",
          },
        }),
        ENV,
      );
      expect(response).not.toBeNull();
      expect(response!.headers.get("x-middleware-next")).toBe("1");
      expect(response!.headers.get("cache-control")).toContain("no-store");
      expect(response!.headers.get("referrer-policy")).toBe("no-referrer");
      const forwarded = [...response!.headers.keys()].filter((name) =>
        name.startsWith("x-middleware-request-x-asym-"),
      );
      expect(forwarded).toEqual([]);
    },
  );

  it("refuses a stamped request from the front with 404", async () => {
    const response = await admitOperatorArea(
      request("/api/operator/mfa", {
        headers: { "x-asym-front-stamp": "v2.stamp" },
      }),
      ENV,
    );
    expect(response?.status).toBe(404);
  });

  it("refuses a host that is not an operations name with 404 while the switch is off", async () => {
    const response = await admitOperatorArea(
      request("/api/operator/mfa", { host: "admin.ministry.org" }),
      ENV,
    );
    expect(response?.status).toBe(404);
  });

  it("refuses the address under an organization's segment with 404", async () => {
    const response = await admitOperatorArea(
      request("/11111111-1111-4111-8111-111111111111/api/operator/mfa"),
      ENV,
    );
    expect(response?.status).toBe(404);
  });

  it("answers a signed-out request 401, uncached, and never a redirect to sign-in", async () => {
    state.user = null;
    const response = await admitOperatorArea(request("/api/operator/mfa"), ENV);
    expect(response?.status).toBe(401);
    expect(response?.headers.get("location")).toBeNull();
    expect(response?.headers.get("cache-control")).toContain("no-store");
  });

  it("answers a signed-in person who is not an operator 404", async () => {
    state.operator = false;
    const response = await admitOperatorArea(request("/api/operator/mfa"), ENV);
    expect(response?.status).toBe(404);
  });

  it("refuses a write from another origin through admitApiMutation", async () => {
    const response = await admitOperatorArea(
      request("/api/operator/mfa/verify", {
        method: "POST",
        headers: {
          origin: "https://evil.example",
          "sec-fetch-site": "cross-site",
        },
      }),
      ENV,
    );
    expect(response?.status).toBe(403);
  });

  it("refuses any other method with 404", async () => {
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const response = await admitOperatorArea(
        request("/api/operator/mfa", {
          method,
          headers: { origin: `https://${OPS}` },
        }),
        ENV,
      );
      expect(response?.status, method).toBe(404);
    }
  });

  it("leaves every other API path to the rest of the proxy", async () => {
    expect(
      await admitOperatorArea(request("/api/operatorx/mfa"), ENV),
    ).toBeNull();
    expect(
      await admitOperatorArea(request("/api/auth/session"), ENV),
    ).toBeNull();
  });
});
