import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { proxy } from "../../../apps/admin/proxy";
import { sessionCookiePolicyForRequest } from "../../../packages/database/session-cookie";
import type { JsonObject } from "@asym/database/types";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const DATABASE = "https://example.supabase.co";
const USER = "00000000-0000-4000-8000-0000000000a1";
const EXPORT_ID = "00000000-0000-4000-8000-0000000000e1";
const DOWNLOAD = `/api/offboarding-exports/${EXPORT_ID}/download`;

const asked: string[] = [];

function sessionCookie(name: string) {
  const part = (value: JsonObject) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");

  const expiresAt = Math.floor(Date.now() / 1000) + 3600;

  const session = {
    access_token: `${part({ alg: "HS256" })}.${part({ sub: USER, exp: expiresAt })}.c2ln`,
    refresh_token: "refresh",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    user: { id: USER },
  };

  return `${name}=base64-${part(session)}`;
}

function visit(path: string, host = "app.asymmetric.al") {
  const url = `https://${host}${path}`;

  const policy = sessionCookiePolicyForRequest(
    new NextRequest(url, { headers: { host } }),
  );

  if (!policy) {
    throw new Error("This address has no session cookie");
  }

  return new NextRequest(url, {
    headers: { host, cookie: sessionCookie(policy.name) },
  });
}

beforeEach(() => {
  stubSupabasePublicEnv(DATABASE, "anon-key");
  asked.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(new Request(input, init).url);
      asked.push(pathname);

      if (pathname === "/auth/v1/user") {
        return Response.json({ id: USER });
      }

      return pathname === "/rest/v1/rpc/check_staff_session"
        ? Response.json({ state: "unrestricted" })
        : Response.json([]);
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("AL-2683: the admin proxy and a former administrator with no membership", () => {
  it("lets the export download through to its own check", async () => {
    const response = await proxy(visit(DOWNLOAD));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
    expect(asked).toContain("/rest/v1/rpc/check_staff_session");
  });

  it("still keeps the same person out of Mission Control's pages", async () => {
    const response = await proxy(visit("/contributions"));

    expect(response.headers.get("x-middleware-next")).toBeNull();
    expect(response.headers.get("location")).toMatch(/no-access/);
  });
});
