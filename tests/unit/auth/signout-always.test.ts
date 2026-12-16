import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as signOut } from "../../../packages/api/src/auth/signout";

const REF = "example";
const CURRENT = `__Host-sb-${REF}-auth-token`;
const PRE_RELEASE = `sb-${REF}-auth-token`;
const HOST = "donor.asymmetric.al";

const base64url = (text: string) => Buffer.from(text).toString("base64url");

function sessionCookie(tag: string): { value: string; token: string } {
  const exp = Math.floor(Date.now() / 1000) + 3600;

  const token = [
    base64url(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    base64url(
      JSON.stringify({
        sub: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
        session_id: `session-${tag}`,
        aud: "authenticated",
        role: "authenticated",
        exp,
      }),
    ),
    base64url(`signature-${tag}`),
  ].join(".");

  const session = {
    access_token: token,
    refresh_token: `refresh-${tag}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: exp,
    user: { id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d" },
  };

  return { value: `base64-${base64url(JSON.stringify(session))}`, token };
}

const provider = vi.fn<typeof fetch>();

function revoked(): string[] {
  const tokens: string[] = [];

  for (const [input, init] of provider.mock.calls) {
    const url = input instanceof Request ? input.url : input.toString();

    if (url.includes("/auth/v1/logout")) {
      const authorization = new Headers(init?.headers).get("authorization");

      if (authorization !== null) {
        tokens.push(authorization);
      }
    }
  }

  return tokens;
}

function clearedNames(response: Response): string[] {
  return response.headers
    .getSetCookie()
    .filter((line) => /max-age=0/i.test(line))
    .map((line) => line.slice(0, line.indexOf("=")))
    .sort();
}

function signOutWith(cookie: string) {
  return signOut(
    new Request(`https://${HOST}/api/auth/signout`, {
      method: "POST",
      headers: { host: HOST, origin: `https://${HOST}`, cookie },
    }),
  );
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", `https://${REF}.supabase.co`);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("E2E_AUTH_BYPASS", "false");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  provider
    .mockReset()
    .mockImplementation(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", provider);
  vi.spyOn(console, "error").mockReturnValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("AL-2671 N6 PR 1 addendum 1, A7: signing out always signs out", () => {
  it("(a) an unrelated cookie that cannot be decoded never stops the revocation or the clearing", async () => {
    const current = sessionCookie("current");

    const response = await signOutWith(
      `${CURRENT}=${current.value}; sibling=%E0%A4%A; other=%`,
    );

    expect(response.status).toBe(200);
    expect(revoked()).toEqual([`Bearer ${current.token}`]);
    expect(clearedNames(response)).toContain(CURRENT);
  });

  it("(b) a pre-release cookie alone: its session is revoked at the provider, then the cookie is cleared", async () => {
    const old = sessionCookie("pre-release");
    const response = await signOutWith(`${PRE_RELEASE}=${old.value}`);
    expect(response.status).toBe(200);
    expect(revoked()).toEqual([`Bearer ${old.token}`]);
    expect(clearedNames(response)).toContain(PRE_RELEASE);
  });

  it("(b) a pre-release cookie beside the current one: both sessions are revoked and both cookies cleared", async () => {
    const current = sessionCookie("current");
    const old = sessionCookie("pre-release");

    const response = await signOutWith(
      `${CURRENT}=${current.value}; ${PRE_RELEASE}=${old.value}`,
    );

    expect(response.status).toBe(200);
    expect(revoked().sort()).toEqual(
      [`Bearer ${current.token}`, `Bearer ${old.token}`].sort(),
    );
    expect(clearedNames(response)).toEqual(
      expect.arrayContaining([CURRENT, PRE_RELEASE]),
    );
  });

  it("(b) a pre-release session the provider cannot revoke now is still cleared from the browser, and no token is logged", async () => {
    const old = sessionCookie("pre-release");
    provider.mockImplementation(async () =>
      Response.json({ msg: "unavailable" }, { status: 503 }),
    );
    const response = await signOutWith(`${PRE_RELEASE}=${old.value}`);
    expect(response.status).toBe(200);
    expect(clearedNames(response)).toContain(PRE_RELEASE);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      old.token,
    );
  });
});
