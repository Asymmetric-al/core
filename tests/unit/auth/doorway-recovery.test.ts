import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  open: vi.fn(),
  consume: vi.fn(),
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
  consumeProtectedLanding: h.consume,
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

import { recoveryProducer } from "../../../packages/api/src/auth/doorway-recovery";
import {
  landingDigest,
  newLandingId,
  sealWithLanding,
} from "../../../packages/api/src/auth/link-seal";

const USER = {
  id: "2d4c6b8a-0f1e-4d3c-9b2a-1e0f9d8c7b6a",
  aud: "authenticated",
  role: "authenticated",
  email: "recover@example.test",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-11-01T00:00:00Z",
};
const HASH = "pkce_7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d";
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

type Call = { method: string; url: string; body: string };

function provider(options: { saveRefusal?: string } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const call = {
        method: init?.method ?? "GET",
        url,
        body: String(init?.body ?? ""),
      };
      calls.push(call);
      if (url.endsWith("/auth/v1/user") && call.method === "GET")
        return Response.json(USER);
      if (url.endsWith("/auth/v1/user") && call.method === "PUT") {
        if (options.saveRefusal)
          return Response.json(
            { code: 422, error_code: options.saveRefusal, msg: "refused" },
            { status: 422 },
          );
        return Response.json(USER);
      }
      if (url.includes("/auth/v1/logout"))
        return new Response(null, { status: 204 });
      if (url.includes("grant_type=password"))
        return Response.json({
          access_token: jwt("password"),
          token_type: "bearer",
          expires_in: 3600,
          expires_at: now() + 3600,
          refresh_token: "fresh",
          user: USER,
        });
      return Response.json({}, { status: 404 });
    }),
  );
  return calls;
}

function context(landingId: string) {
  return {
    request: new Request("https://a.example.test/admin/auth/link/x", {
      method: "POST",
      headers: { "x-asym-front-visitor": "198.51.100.40" },
    }),
    selector: "s".repeat(43),
    path: "/admin/auth/link/sss",
    recoveryPath: "/admin/forgot-password",
    nameGeneration: 7,
    landingId,
    csrf: "c".repeat(43),
  };
}

const form = (password: string) =>
  new URLSearchParams({ step: "password", password });

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  h.jar.clear();
  for (const fn of [h.open, h.consume, h.redeem, h.clear]) fn.mockReset();
  h.consume.mockResolvedValue(true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("AL-2671 N4 2a: recovery at the doorway's landing step (ruling D4: the password is typed after the link is pressed)", () => {
  it("refuses a password too short or empty without opening the landing", async () => {
    provider();
    const landing = newLandingId();
    for (const password of ["", "short"]) {
      const response = await recoveryProducer.act(
        context(landing),
        form(password),
      );
      expect(response.status).toBe(400);
      expect(await response.text()).toContain('name="password"');
    }
    expect(h.open).not.toHaveBeenCalled();
  });

  it("redeems the provider token only now, saves the typed password through that session, uses the landing once and signs the person in afresh on the asked surface", async () => {
    const calls = provider();
    const landing = newLandingId();
    h.open.mockResolvedValue({
      status: "opened",
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing),
    });
    h.redeem.mockResolvedValue({
      accessToken: jwt("otp"),
      refreshToken: "otp-refresh",
      userId: USER.id,
    });
    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );
    expect(h.open.mock.calls[0]![0].equals(landingDigest(landing))).toBe(true);
    expect(h.redeem).toHaveBeenCalledWith("recovery", HASH, "198.51.100.40");
    const save = calls.find((c) => c.method === "PUT")!;
    expect(JSON.parse(save.body)).toMatchObject({
      password: "a long new phrase",
    });
    expect(h.consume).toHaveBeenCalledWith(
      expect.any(Buffer),
      7,
      "recovery",
      USER.id,
    );
    expect(h.clear).toHaveBeenCalledWith(USER.email);
    expect(calls.some((c) => c.url.includes("grant_type=password"))).toBe(true);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/admin");
    expect(response.headers.get("cache-control")).toBe(
      "private, no-store, no-transform, max-age=0",
    );
    expect(response.headers.getSetCookie().join("\n")).toMatch(
      /asym_landing=; Path=\/admin\/auth\/link\/sss; Max-Age=0/,
    );
  });

  it("asks again with the provider's true reason when it refuses the password, and uses nothing", async () => {
    provider({ saveRefusal: "same_password" });
    const landing = newLandingId();
    h.open.mockResolvedValue({
      status: "opened",
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing),
    });
    h.redeem.mockResolvedValue({
      accessToken: jwt("otp"),
      refreshToken: "otp-refresh",
      userId: USER.id,
    });
    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );
    expect(response.status).toBe(422);
    expect(await response.text()).toContain(
      "Choose a password you haven’t used here.",
    );
    expect(h.consume).not.toHaveBeenCalled();
  });

  it("refuses a landing whose provider token is no longer good, or that names someone else, and clears it", async () => {
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue({
      status: "opened",
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing),
    });
    h.redeem.mockResolvedValueOnce("refused");
    const expired = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );
    expect(expired.status).toBe(410);
    h.redeem.mockResolvedValueOnce({
      accessToken: jwt("otp"),
      refreshToken: "r",
      userId: "9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a",
    });
    const someoneElse = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );
    expect(someoneElse.status).toBe(410);
    expect(h.consume).not.toHaveBeenCalled();
  });

  it("refuses a landing the records refuse", async () => {
    provider();
    h.open.mockResolvedValue({ status: "refused" });
    const response = await recoveryProducer.act(
      context(newLandingId()),
      form("a long new phrase"),
    );
    expect(response.status).toBe(410);
    expect(h.redeem).not.toHaveBeenCalled();
  });
});
