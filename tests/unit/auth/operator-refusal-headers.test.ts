import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { admitOperatorArea } from "../../../packages/auth/operator-area";
import { isLoopbackHost } from "../../../packages/database/session-cookie";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const fetchSession = vi.fn(async () => {
  throw new Error(
    "An operator request without a session must be refused locally",
  );
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchSession);
  const restorePublicEnv = stubSupabasePublicEnv();

  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  if (fetchSession.mock.calls.length > 0) {
    throw new Error("The signed-out refusal attempted a session fetch");
  }
});

describe("AL-2671 N6 PR 1 fix round 1, R7", () => {
  it("(c) the operator API's signed-out 401 carries the area's CDN and referrer headers, as its other refusals do", async () => {
    const response = await admitOperatorArea(
      new NextRequest("https://ops.example.test/api/operator/mfa", {
        headers: { host: "ops.example.test" },
      }),
      { OPERATIONS_NAMES: "ops.example.test" },
    );

    expect(response?.status).toBe(401);
    expect(response?.headers.get("cdn-cache-control")).toBe("no-store");
    expect(response?.headers.get("vercel-cdn-cache-control")).toBe("no-store");
    expect(response?.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it.each([
    ".localhost",
    "a..localhost",
    "..localhost",
    "\u00A0localhost",
    "localhost\u00A0",
  ])("(e) %j is not a loopback host", (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });

  it.each([
    "localhost",
    "LOCALHOST:3000",
    "app.localhost",
    " localhost ",
    "127.0.0.1:443",
    "[::1]:3000",
  ])("(e) %j stays a loopback host", (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });
});
