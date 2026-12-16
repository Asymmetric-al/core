import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { doorwayProducer } from "../../../packages/api/src/auth/doorway-producers";
import {
  newLandingId,
  sealWithLanding,
} from "../../../packages/api/src/auth/link-seal";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-clear-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://clear.example.test");
});

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  timeline: [] as string[],
  open: vi.fn(),
  confirm: vi.fn(),
  stash:
    vi.fn<
      typeof import("../../../packages/api/src/identity/protected-links").stashProtectedLandingSession
    >(),
  consume: vi.fn(),
  advance: vi.fn(),
  redeem:
    vi.fn<
      typeof import("../../../packages/api/src/auth/auth-links").redeemProviderToken
    >(),
  clear: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({
    getAll: () => Array.from(h.jar, ([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      if (value) {
        h.jar.set(name, value);
      } else {
        h.jar.delete(name);
      }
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

const unexpected: string[] = [];

type Call = { method: string; url: string; body: string; auth: string };

const passwordBody = z.object({ password: z.string() });

function provider(
  refuse: string[] = [],
  options: { down?: string[]; signInDown?: boolean } = {},
) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);

      const call = {
        method: init?.method ?? "GET",
        url,
        body: z.string().parse(init?.body ?? ""),
        auth: new Headers(init?.headers).get("authorization") ?? "",
      };

      if (
        url ===
          "https://clear.example.test/rest/v1/rpc/clear_sign_in_account" &&
        call.method === "POST" &&
        new Headers(init?.headers).get("apikey") === "fixture-clear-key"
      ) {
        const args = z
          .strictObject({ p_account: z.string() })
          .parse(JSON.parse(call.body));

        await h.clear(args.p_account);

        return new Response(null, { status: 204 });
      }

      calls.push(call);

      if (
        url === "https://doorway-fixture.supabase.co/auth/v1/verify" &&
        call.method === "POST"
      ) {
        const body = z
          .object({
            type: z.enum(["recovery", "signup"]),
            token_hash: z.string(),
          })
          .parse(JSON.parse(call.body));

        const result = await h.redeem(
          body.type,
          body.token_hash,
          new Headers(init?.headers).get("sb-forwarded-for"),
        );

        if (result === "refused") {
          return Response.json({}, { status: 403 });
        }

        if (result === "unavailable") {
          return Response.json({}, { status: 503 });
        }

        return Response.json({
          access_token: result.accessToken,
          refresh_token: result.refreshToken,
          user: { id: result.userId },
        });
      }

      if (url.endsWith("/auth/v1/user") && call.method === "GET") {
        return Response.json(USER);
      }

      if (url.endsWith("/auth/v1/user") && call.method === "PUT") {
        const { password: typed } = passwordBody.parse(JSON.parse(call.body));
        h.timeline.push(
          typed === WEAK || typed === STRONG ? `save:${typed}` : "save:unkept",
        );

        if (refuse.includes(typed)) {
          return Response.json(
            { code: 422, error_code: "weak_password", msg: "weak" },
            { status: 422 },
          );
        }

        if (options.down?.includes(typed)) {
          return Response.json({}, { status: 503 });
        }

        return Response.json(USER);
      }

      if (url.includes("/auth/v1/logout")) {
        h.timeline.push("end");

        return new Response(null, { status: 204 });
      }

      if (url.includes("grant_type=password")) {
        h.timeline.push("sign-in");

        if (options.signInDown) {
          return Response.json({}, { status: 503 });
        }

        return Response.json({
          access_token: jwt("password"),
          token_type: "bearer",
          expires_in: 3600,
          expires_at: now() + 3600,
          refresh_token: "fresh",
          user: USER,
        });
      }

      unexpected.push(url);
      throw new Error("Unexpected auth provider request");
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

function producer() {
  const result = doorwayProducer("registration");
  assert.isDefined(result);

  return result;
}

const authCookies = () =>
  [...h.jar.keys()].filter((name) => name.includes("auth-token"));

const authSetCookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .filter((cookie) => /^sb-.*auth-token/.test(cookie));

const landingCleared = (response: Response) =>
  response.headers
    .getSetCookie()
    .some((cookie) => cookie.startsWith("asym_landing=;"));

const saves = (calls: Call[]) =>
  calls.flatMap((call) =>
    call.method === "PUT"
      ? [passwordBody.parse(JSON.parse(call.body)).password]
      : [],
  );

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://doorway-fixture.supabase.co",
    "fixture-anon-key",
  );

  vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-provider-key");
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
  ]) {
    fn.mockReset();
  }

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

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  assert.deepEqual(unexpected.splice(0), []);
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
    expect(unkept).toHaveLength(64);
    expect(unkept).not.toBe(WEAK);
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
    const firstCall = h.stash.mock.calls[0];
    assert.isDefined(firstCall);
    const stashed = firstCall[3];
    assert.isTrue(Buffer.isBuffer(stashed));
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

describe("AL-2671 N4 2c item zero: the landing step around the password save", () => {
  const sealedOpening = (landing: string) => ({
    status: "sealed" as const,
    recipientUserId: USER.id,
    sealed: sealWithLanding(HASH, landing, LINK),
    awaitsConfirmation: true,
  });

  it.each([
    [422, [WEAK], []],
    [503, [], [WEAK]],
  ] as const)(
    "keeps the retry in the same landing when the session stash fails on a database error and the password then answers %s (item 31)",
    async (outcome, refuse, down) => {
      let failures = 2;
      let written: Buffer | null = null;
      h.stash.mockImplementation(
        async (
          _key: unknown,
          _kind: unknown,
          _user: unknown,
          sealed: Buffer,
        ) => {
          if (failures > 0) {
            failures -= 1;
            throw new Error("database");
          }

          written = sealed;

          return true;
        },
      );
      provider([...refuse], { down: [...down] });
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const response = await producer().act(context(landing), form(WEAK));
      expect(response.status).toBe(outcome);
      expect(landingCleared(response)).toBe(false);
      expect(
        written,
        "the verified session is kept for the retry",
      ).not.toBeNull();

      h.open.mockResolvedValue({
        status: "session",
        recipientUserId: USER.id,
        sealed: written,
      });
      provider();
      const retry = await producer().act(context(landing), form(STRONG));
      expect(retry.status).toBe(303);
      expect(h.redeem).toHaveBeenCalledOnce();
    },
  );

  it("answers 503 and keeps the landing while, after the save, the landing can be neither confirmed nor used and the login's earlier links cannot be ended; it finishes once the advance is acknowledged (item 38)", async () => {
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    h.confirm.mockRejectedValue(new Error("down"));
    h.advance.mockRejectedValue(new Error("down"));
    const response = await producer().act(context(landing), form(STRONG));
    expect(response.status).toBe(503);
    expect(h.advance.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(landingCleared(response)).toBe(false);
    expect(authSetCookies(response)).toEqual([]);

    const firstCall1 = h.stash.mock.calls[0];
    assert.isDefined(firstCall1);
    const stashed = firstCall1[3];
    assert.isTrue(Buffer.isBuffer(stashed));
    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: stashed,
    });
    h.advance.mockReset();
    h.advance
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(undefined);
    provider();
    const retry = await producer().act(context(landing), form(STRONG));
    expect(retry.status).toBe(303);
    expect(h.advance).toHaveBeenCalledTimes(2);
  });

  it("stashes again before it answers 503 after a saved password when every first stash failed, so the retry lands in the same landing (R7, the review's case)", async () => {
    let failures = 3;
    let written: Buffer | null = null;
    h.stash.mockImplementation(
      async (_key: unknown, _kind: unknown, _user: unknown, sealed: Buffer) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error("database");
        }

        written = sealed;

        return true;
      },
    );
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    h.confirm.mockRejectedValue(new Error("down"));
    h.advance.mockRejectedValue(new Error("down"));
    const response = await producer().act(context(landing), form(STRONG));
    expect(response.status).toBe(503);
    expect(landingCleared(response)).toBe(false);
    expect(h.stash).toHaveBeenCalledTimes(4);
    expect(
      written,
      "the verified session is kept for the retry",
    ).not.toBeNull();

    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: written,
    });
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.advance.mockReset();
    h.advance.mockResolvedValue(undefined);
    provider();
    const retry = await producer().act(context(landing), form(STRONG));
    expect(retry.status).toBe(303);
    expect(h.redeem).toHaveBeenCalledOnce();
  });

  it("counts a stash that did not happen as not done: while the records stay down it tries again with its own attempts before the 503, and keeps the landing (R7)", async () => {
    h.stash.mockRejectedValue(new Error("database"));
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    h.confirm.mockRejectedValue(new Error("down"));
    h.advance.mockRejectedValue(new Error("down"));
    const response = await producer().act(context(landing), form(STRONG));
    expect(response.status).toBe(503);
    expect(landingCleared(response)).toBe(false);
    expect(h.stash).toHaveBeenCalledTimes(6);
  });

  it("sends a person whose fresh sign-in fails after the save to sign in, with a sentence that the password was saved (item 39)", async () => {
    provider([], { signInDown: true });
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await producer().act(context(landing), form(STRONG));
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    const html = await response.text();
    expect(html).toContain("Your password is saved");
    expect(html).toContain('href="/login"');
    expect(landingCleared(response)).toBe(true);
    expect(h.consume).toHaveBeenCalledOnce();
    expect(authCookies()).toEqual([]);
  });
});
