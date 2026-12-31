import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { proxy } from "../../../../apps/admin/proxy";
import { safeNextParam } from "../../../../packages/auth/demo-login";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const HOST = "localhost:3030";
const USER = "00000000-0000-4000-8000-0000000000b1";
const HOME = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

const QUERY = `?${new URLSearchParams({
  response_type: "code",
  client_id: "https://program.example/oauth/client.json?v=1&x=//y",
  redirect_uri: "http://127.0.0.1:43117/callback?a=b&c=d",
  code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  code_challenge_method: "S256",
  resource: "https://give.example",
  scope: "accounting.view offline_access",
  state: String.raw`a b+c/%2F\"'<>&=#`,
})}`;

const FOR_PROGRAMS = [
  ["GET", "/.well-known/oauth-authorization-server"],
  ["POST", "/oauth/token"],
  ["POST", "/oauth/revoke"],
] as const;

const part = (value: Record<string, string | number>) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

function staffCookie() {
  const exp = Math.floor(Date.now() / 1000) + 3600;

  const session = Buffer.from(
    JSON.stringify({
      access_token: [
        part({ alg: "HS256", typ: "JWT" }),
        part({ sub: USER, session_id: "session-a", exp }),
        "c2ln",
      ].join("."),
      refresh_token: "refresh",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: exp,
      user: { id: USER },
    }),
  ).toString("base64url");

  return `sb-local-db-auth-token=base64-${session}`;
}

describe("AL-2898: which of the paths for programs ask a person to sign in", () => {
  const asked = vi.fn<(path: string) => void>();
  let role = "staff";
  let organizations = [HOME];
  let sessionState = "active";

  beforeEach(() => {
    asked.mockReset();
    role = "staff";
    organizations = [HOME];
    sessionState = "active";
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname } = new URL(new Request(input, init).url);
        asked(pathname);

        if (pathname === "/auth/v1/user") {
          return Response.json({ id: USER, aud: "authenticated" });
        }

        if (pathname === "/rest/v1/rpc/check_staff_session") {
          return Response.json({
            state: sessionState,
            user_id: USER,
            session_id: "session-a",
          });
        }

        if (pathname === "/rest/v1/rpc/current_user_assignments") {
          return Response.json(
            organizations.map((tenant, index) => ({
              id: `00000000-0000-4000-8000-0000000000c${index}`,
              user_id: USER,
              tenant_id: tenant,
              role,
              staff_role: role === "staff" ? "finance" : null,
              is_tenant_admin: false,
              updated_at: "2026-11-17T09:00:00.000000+00:00",
            })),
          );
        }

        throw new Error(`Unexpected request: ${pathname}`);
      },
    );

    return stubSupabasePublicEnv("http://local-db.example", "fixture");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const open = async (path: string, method = "GET", cookie?: string) =>
    await proxy(
      new NextRequest(`http://${HOST}${path}`, {
        method,
        headers: cookie ? { host: HOST, cookie } : { host: HOST },
      }),
    );

  it.each(FOR_PROGRAMS)(
    "answers a program's %s %s without asking about a session, and passes no cookie on",
    async (method, path) => {
      for (const state of ["active", "expired", "forbidden"]) {
        sessionState = state;

        for (const cookie of [undefined, staffCookie()]) {
          const answer = await open(path, method, cookie);
          expect(answer.status).toBe(200);
          expect(answer.headers.get("x-middleware-next")).toBe("1");
          expect(answer.headers.get("set-cookie")).toBeNull();
          expect(
            answer.headers.get("x-middleware-override-headers"),
          ).not.toContain("cookie");
        }
      }

      expect(asked).not.toHaveBeenCalled();
    },
  );

  it("asks a person to sign in first, and brings the whole request back", async () => {
    const answer = await open(`/oauth/authorize${QUERY}`);
    expect(answer.status).toBe(307);
    const login = new URL(answer.headers.get("location") ?? "");
    expect(login.pathname).toBe("/login");
    const next = login.searchParams.get("next");
    expect(next).toBe(`/oauth/authorize${QUERY}`);
    expect(safeNextParam(next)).toBe(next);
  });

  it.each([
    ["works for one organization", "staff", [HOME]],
    ["works for two", "staff", [HOME, OTHER]],
    ["gives only", "donor", [HOME]],
  ])(
    "lets the page itself choose the organization for a person who %s",
    async (_name, membership, tenants) => {
      role = membership;
      organizations = tenants;

      const answer = await open(
        `/oauth/authorize${QUERY}`,
        "GET",
        staffCookie(),
      );

      expect(answer.headers.get("location")).toBeNull();
      expect(answer.status).toBe(200);
      expect(answer.headers.get("x-middleware-rewrite")).toBeNull();
    },
  );

  it("keeps the whole request when the session has ended", async () => {
    sessionState = "expired";

    const answer = await open(`/oauth/authorize${QUERY}`, "GET", staffCookie());

    const login = new URL(answer.headers.get("location") ?? "");
    expect(login.pathname).toBe("/login");
    expect(login.searchParams.get("next")).toBe(`/oauth/authorize${QUERY}`);
  });
});
