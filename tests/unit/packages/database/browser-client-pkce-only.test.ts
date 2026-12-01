// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * AL-2671 N6 PR 1, invariant 3 and ruling Q1: the browser's own data client
 * takes the session cookie's name from the one module and writes only the
 * PKCE verifier. A session the provider hands it (a project with
 * confirmation off returns one from sign-up) never reaches `document.cookie`.
 */

const ENV_REF = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname.split(
  ".",
)[0];

const now = () => Math.floor(Date.now() / 1000);
const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const ACCESS = [
  part({ alg: "HS256", typ: "JWT" }),
  part({
    sub: "0b6f3c1e-2d4a-4e5f-8a9b-0c1d2e3f4a5b",
    aud: "authenticated",
    role: "authenticated",
    session_id: "s-browser",
    exp: now() + 3600,
  }),
  "c2ln",
].join(".");

const USER = {
  id: "0b6f3c1e-2d4a-4e5f-8a9b-0c1d2e3f4a5b",
  aud: "authenticated",
  role: "authenticated",
  email: "new@example.test",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-11-01T00:00:00Z",
};

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.includes("/auth/v1/recover")) return Response.json({});
  if (url.includes("/auth/v1/signup"))
    return Response.json({
      access_token: ACCESS,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: now() + 3600,
      refresh_token: "browser-refresh",
      user: USER,
    });
  if (url.includes("/auth/v1/user")) return Response.json(USER);
  return new Response("{}", { status: 404 });
});

type BrowserClient = ReturnType<
  typeof import("../../../../packages/database/supabase/client").createClient
>;
let supabase: BrowserClient;

const cookieNames = () =>
  document.cookie
    .split(";")
    .map((pair) => pair.trim().split("=", 1)[0])
    .filter(Boolean);

beforeAll(async () => {
  (
    globalThis as unknown as {
      jsdom: { reconfigure: (o: { url: string }) => void };
    }
  ).jsdom.reconfigure({ url: "https://donor.ministry.org/register" });
  vi.stubGlobal("fetch", fetchMock);
  const { createClient } =
    await import("../../../../packages/database/supabase/client");
  supabase = createClient();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("AL-2671 N6 PR 1, ruling Q1: the browser client writes only the PKCE verifier", () => {
  it("a password-recovery request writes the verifier under the __Host- name over HTTPS", async () => {
    await supabase.auth.resetPasswordForEmail("new@example.test", {
      redirectTo: "https://donor.ministry.org/auth/callback",
    });
    expect(cookieNames()).toEqual([
      `__Host-sb-${ENV_REF}-auth-token-code-verifier`,
    ]);
  });

  it("a sign-up that returns a session leaves no session cookie and no token in document.cookie", async () => {
    await supabase.auth.signUp({
      email: "new@example.test",
      password: "a long enough phrase",
    });
    expect(
      cookieNames().filter((name) => !name.endsWith("-code-verifier")),
    ).toEqual([]);
    expect(document.cookie).not.toContain("browser-refresh");
    for (const piece of ACCESS.split("."))
      expect(document.cookie).not.toContain(piece);
  });
});
