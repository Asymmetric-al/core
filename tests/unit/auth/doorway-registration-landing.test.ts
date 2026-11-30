import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  timeline: [] as string[],
  open: vi.fn(),
  confirm: vi.fn(),
  stash: vi.fn(),
  consume: vi.fn(),
  advance: vi.fn(),
  redeem: vi.fn(),
  clear: vi.fn(),
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "https://doorway-fixture.supabase.co",
    key: "fixture-anon-key",
    keyType: "anon",
  }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => Array.from(h.jar, ([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      if (value) h.jar.set(name, value);
      else h.jar.delete(name);
    },
  }),
}));
vi.mock("../../../packages/api/src/identity/protected-links", () => ({
  openProtectedLanding: h.open,
  confirmProtectedLanding: h.confirm,
  stashProtectedLandingSession: h.stash,
  consumeProtectedLanding: h.consume,
  advanceLoginLinkEpoch: h.advance,
}));
vi.mock("../../../packages/api/src/auth/auth-links", () => ({
  redeemProviderToken: h.redeem,
  visitorForwardingFetch: () => undefined,
}));
vi.mock(
  "../../../packages/api/src/identity/sign-in-limits",
  async (importActual) => ({
    ...(await importActual<Record<string, unknown>>()),
    clearSignInAccount: h.clear,
  }),
);

import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import {
  newLandingId,
  sealWithLanding,
} from "../../../packages/api/src/auth/link-seal";

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const SELECTOR = "s".repeat(43);
const USER = {
  id: "2d4c6b8a-0f1e-4d3c-9b2a-1e0f9d8c7b6a",
  aud: "authenticated",
  role: "authenticated",
  email: "owner@example.test",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-11-01T00:00:00Z",
};
const HASH = "pkce_7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d";
const LINK = {
  tenantId: TENANT,
  nameGeneration: 7,
  surface: "donor_account",
  kind: "registration",
  selector: SELECTOR,
};
const WEAK = "a refused phrase";
const STRONG = "a far stronger phrase";
const now = () => Math.floor(Date.now() / 1000);
const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = (method: string) =>
  [
    part({ alg: "HS256", typ: "JWT" }),
    part({
      sub: USER.id,
      email: USER.email,
      aud: "authenticated",
      role: "authenticated",
      session_id: `s-${method}`,
      exp: now() + 3600,
      amr: [{ method, timestamp: now() }],
    }),
    "c2ln",
  ].join(".");

type Call = { method: string; url: string; body: string; auth: string };

function provider(refuse: string[] = []) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const call = {
        method: init?.method ?? "GET",
        url,
        body: String(init?.body ?? ""),
        auth: new Headers(init?.headers).get("authorization") ?? "",
      };
      calls.push(call);
      if (url.endsWith("/auth/v1/user") && call.method === "GET")
        return Response.json(USER);
      if (url.endsWith("/auth/v1/user") && call.method === "PUT") {
        const typed = (JSON.parse(call.body) as { password: string }).password;
        h.timeline.push(
          typed === WEAK || typed === STRONG ? `save:${typed}` : "save:unkept",
        );
        if (refuse.includes(typed))
          return Response.json(
            { code: 422, error_code: "weak_password", msg: "weak" },
            { status: 422 },
          );
        return Response.json(USER);
      }
      if (url.includes("/auth/v1/logout")) {
        h.timeline.push("end");
        return new Response(null, { status: 204 });
      }
      if (url.includes("grant_type=password")) {
        h.timeline.push("sign-in");
        return Response.json({
          access_token: jwt("password"),
          token_type: "bearer",
          expires_in: 3600,
          expires_at: now() + 3600,
          refresh_token: "fresh",
          user: USER,
        });
      }
      return Response.json({}, { status: 404 });
    }),
  );
  return calls;
}

function context(landingId: string) {
  return {
    request: new Request("https://a.example.test/auth/link/x", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.40" },
    }),
    selector: SELECTOR,
    path: `/auth/link/${SELECTOR}`,
    recoveryPath: "/forgot-password",
    tenantId: TENANT,
    nameGeneration: 7,
    surface: "donor_account" as const,
    landingId,
    csrf: "c".repeat(43),
  };
}

const form = (password: string) =>
  new URLSearchParams({ step: "password", password });
const producer = () => doorwayProducer("registration")!;
const authCookies = () =>
  Array.from(h.jar.keys()).filter((name) => /auth-token/.test(name));
const authSetCookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .filter((cookie) => /^sb-.*auth-token/.test(cookie));
const landingCleared = (response: Response) =>
  response.headers
    .getSetCookie()
    .some((cookie) => cookie.startsWith("asym_landing=;"));
const saves = (calls: Call[]) =>
  calls
    .filter((call) => call.method === "PUT")
    .map((call) => (JSON.parse(call.body) as { password: string }).password);

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
  h.jar.clear();
  h.timeline.length = 0;
  for (const fn of [
    h.open,
    h.confirm,
    h.stash,
    h.consume,
    h.advance,
    h.redeem,
    h.clear,
  ])
    fn.mockReset();
  h.confirm.mockImplementation(async () => {
    h.timeline.push("confirm");
    return true;
  });
  h.consume.mockImplementation(async () => {
    h.timeline.push("use");
    return true;
  });
  h.stash.mockResolvedValue(true);
  h.advance.mockResolvedValue(undefined);
  h.clear.mockResolvedValue(undefined);
  h.redeem.mockResolvedValue({
    accessToken: jwt("otp"),
    refreshToken: "otp-refresh",
    userId: USER.id,
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AL-2671 N4 2b fix round F1 (ruling D4): a registration's landing step writes no session to the browser before the password stands", () => {
  it("answers a password the provider refuses with no session in the browser, having already replaced any earlier password with one nobody keeps; nothing is confirmed and the landing stays", async () => {
    const calls = provider([WEAK]);
    const landing = newLandingId();
    h.open.mockResolvedValue({
      status: "sealed",
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing, LINK),
      awaitsConfirmation: true,
    });
    const response = await producer().act(context(landing), form(WEAK));
    expect(response.status).toBe(422);
    const [unkept, typed] = saves(calls);
    expect(unkept).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(typed).toBe(WEAK);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.consume).not.toHaveBeenCalled();
    expect(authCookies()).toEqual([]);
    expect(authSetCookies(response)).toEqual([]);
    expect(landingCleared(response)).toBe(false);
  });

  it("lands on the retry from the stashed session with a stronger password: the save comes before the landing is confirmed and used, and only then is the person signed in", async () => {
    provider([WEAK]);
    const landing = newLandingId();
    h.open.mockResolvedValue({
      status: "sealed",
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing, LINK),
      awaitsConfirmation: true,
    });
    await producer().act(context(landing), form(WEAK));
    const stashed = h.stash.mock.calls[0]![3] as Buffer;
    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: stashed,
    });
    h.timeline.length = 0;
    const calls = provider();
    const response = await producer().act(context(landing), form(STRONG));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/donor-dashboard");
    expect(h.redeem).toHaveBeenCalledOnce();
    expect(saves(calls)[1]).toBe(STRONG);
    expect(h.timeline).toEqual([
      "save:unkept",
      `save:${STRONG}`,
      "confirm",
      "use",
      "end",
      "sign-in",
    ]);
    expect(authCookies()).not.toEqual([]);
  });

  it("stops at once when the records refuse to keep the verified session: no session, no save, nothing confirmed", async () => {
    const calls = provider();
    const landing = newLandingId();
    h.open.mockResolvedValue({
      status: "sealed",
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing, LINK),
      awaitsConfirmation: true,
    });
    h.stash.mockResolvedValue(false);
    const response = await producer().act(context(landing), form(STRONG));
    expect(response.status).toBe(410);
    expect(calls.filter((call) => call.url.endsWith("/auth/v1/user"))).toEqual(
      [],
    );
    expect(h.confirm).not.toHaveBeenCalled();
    expect(authCookies()).toEqual([]);
  });
});
