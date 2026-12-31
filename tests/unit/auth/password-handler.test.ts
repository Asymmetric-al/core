import type { Database } from "@asym/database/types";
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
import { issuanceLimitKeys } from "../../../packages/api/src/auth/issuance-keys";
import { POST } from "../../../packages/api/src/auth/password";
import { SignInLimitsUnavailableError } from "../../../packages/api/src/identity/sign-in-limits";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

type RpcName =
  | "reserve_sign_in_attempt"
  | "settle_sign_in_attempt"
  | "clear_sign_in_account"
  | "login_recovery_unused"
  | "advance_login_link_epoch";

type RpcCall = {
  [Name in RpcName]: [Name, Database["public"]["Functions"][Name]["Args"]];
}[RpcName];

const fixture = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  take: vi.fn<
    typeof import("../../../packages/api/src/identity/sign-in-limits").takeSignInAttempt
  >(),
  settle: vi.fn(),
  clear: vi.fn(),
  epochs: new Map<string, number>(),
  recoveryUnused:
    vi.fn<
      typeof import("../../../packages/api/src/identity/protected-links").loginRecoveryUnused
    >(),
  advanceEpoch: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-limits-key");
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The password route uses a privileged client for reservations and recovery epochs. Those writes must be recorded separately from the real SDK's password checks.
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/supabase-js")>();

  return {
    ...sdk,
    createClient: (
      url: string,
      key: string,
      options: Parameters<typeof sdk.createClient<Database>>[2],
    ) => {
      if (key !== "fixture-limits-key") {
        return sdk.createClient<Database>(url, key, options);
      }

      return {
        rpc: async (...[name, args]: RpcCall) => {
          switch (name) {
            case "reserve_sign_in_attempt": {
              const reservation = await fixture.take({
                account: z.string().parse(args.p_account),
                address: z.string().parse(args.p_address),
              });

              return { data: reservation?.window ?? null, error: null };
            }

            case "settle_sign_in_attempt": {
              await fixture.settle(
                {
                  account: args.p_account,
                  address: args.p_address,
                  window: args.p_window,
                },
                args.p_outcome,
              );

              return { data: null, error: null };
            }

            case "clear_sign_in_account": {
              await fixture.clear(args.p_account);

              return { data: null, error: null };
            }

            case "login_recovery_unused": {
              return {
                data: await fixture.recoveryUnused(
                  z.string().parse(args.p_user_id),
                  new Date(z.string().parse(args.p_started_at)),
                ),
                error: null,
              };
            }

            case "advance_login_link_epoch": {
              await fixture.advanceEpoch(args.p_user_id);

              return { data: null, error: null };
            }

            default: {
              throw new Error(name);
            }
          }
        },
      };
    },
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Password changes read and replace session cookies across requests, so the fixture must retain writes without a running Next server.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({
    getAll: () =>
      Array.from(fixture.cookies, ([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      fixture.cookies.set(name, value);
    },
  }),
}));

const CURRENT = "current account phrase";
const NEXT = "next account phrase";
const EMAIL = "Known@Example.test";

const USER = {
  id: "0f8fa7b5-2d8a-4c9e-9a51-2a4b7d0e8c11",
  aud: "authenticated",
  role: "authenticated",
  email: EMAIL.toLowerCase(),
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-11-01T00:00:00Z",
};

const nowSeconds = () => Math.floor(Date.now() / 1000);

const SIGNATURE = Buffer.from("fixture-signature").toString("base64url");

function jwt(
  amr: { method: string; timestamp: number }[],
  options: { sessionId?: string; signature?: string } = {},
) {
  const part = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");

  return [
    part({ alg: "HS256", typ: "JWT" }),
    part({
      sub: USER.id,
      email: USER.email,
      aud: "authenticated",
      role: "authenticated",
      session_id: options.sessionId ?? "session-1",
      exp: nowSeconds() + 3600,
      amr,
    }),
    options.signature ?? SIGNATURE,
  ].join(".");
}

function withSession(
  method: "password" | "recovery" | "otp",
  ageSeconds = 60,
  signature?: string,
) {
  const accessToken = jwt([{ method, timestamp: nowSeconds() - ageSeconds }], {
    signature,
  });

  const session = {
    access_token: accessToken,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: nowSeconds() + 3600,
    refresh_token: "fixture-refresh-token",
    user: USER,
  };

  fixture.cookies.set(
    "sb-password-fixture-auth-token",
    `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
  );

  return accessToken;
}

type Call = { method: string; url: string; auth: string | null; body: string };

function sessionInJar(): { access_token: string } | null {
  const value = fixture.cookies.get("sb-password-fixture-auth-token");

  if (!value?.startsWith("base64-")) {
    return null;
  }

  return z
    .object({ access_token: z.string() })
    .parse(JSON.parse(Buffer.from(value.slice(7), "base64url").toString()));
}

const passwordBody = z.object({ password: z.string() });

function fakeProvider(
  options: {
    updateRefusal?: "weak_password" | "same_password";
    refuseFreshSignIn?: boolean;
    refuseFreshUser?: boolean;
    failedLogouts?: number;
    logoutFailure?: "503" | "dropped";
    logoutEndsUnconfirmed?: "503" | "dropped";
    saveAnswer?:
      | "429"
      | "502 after saving"
      | "500 after saving"
      | "dropped after saving"
      | "unreadable after saving"
      | "session not found"
      | "no user after saving";
    checkRefusal?: "email_not_confirmed" | "user_banned";
    checkUser?: "none" | "another";
    userReadsAnswered?: number;
  } = {},
) {
  const calls: Call[] = [];
  const issued: string[] = [];
  let stored = CURRENT;
  let logoutsFailed = 0;
  const ended = new Set<string | null>();
  let userReads = 0;

  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    const headers = new Headers(init?.headers);

    const call = {
      method: init?.method ?? "GET",
      url,
      auth: headers.get("authorization"),
      body: z.string().parse(init?.body ?? ""),
    };

    calls.push(call);

    if (url.includes("/auth/v1/token?grant_type=password")) {
      const body = passwordBody
        .extend({ email: z.string() })
        .parse(JSON.parse(call.body));

      if (options.checkRefusal) {
        return Response.json(
          {
            code: 400,
            error_code: options.checkRefusal,
            msg:
              options.checkRefusal === "user_banned"
                ? "User is banned"
                : "Email not confirmed",
          },
          { status: 400 },
        );
      }

      const fresh = stored !== CURRENT;

      if (
        body.email.toLowerCase() === USER.email &&
        body.password === stored &&
        !(fresh && options.refuseFreshSignIn)
      ) {
        const token = jwt([{ method: "password", timestamp: nowSeconds() }], {
          sessionId: `session-${issued.length + 2}`,
        });

        issued.push(token);

        return Response.json({
          access_token: token,
          token_type: "bearer",
          expires_in: 3600,
          expires_at: nowSeconds() + 3600,
          refresh_token: `refresh-${issued.length}`,
          ...(options.checkUser === "none"
            ? undefined
            : {
                user:
                  options.checkUser === "another"
                    ? { ...USER, id: "7b0e4c1a-9d2f-4e6b-8a3c-5f1d2e0b9a47" }
                    : USER,
              }),
        });
      }

      return Response.json(
        {
          code: 400,
          error_code: "invalid_credentials",
          msg: "Invalid login credentials",
        },
        { status: 400 },
      );
    }

    if (url.includes("/auth/v1/logout")) {
      if (ended.has(call.auth)) {
        return Response.json(
          {
            code: 403,
            error_code: "session_not_found",
            msg: "Session from session_id claim in JWT does not exist",
          },
          { status: 403 },
        );
      }

      if (options.logoutEndsUnconfirmed) {
        ended.add(call.auth);

        if (options.logoutEndsUnconfirmed === "dropped") {
          throw new TypeError("fetch failed");
        }

        return Response.json(
          { code: 503, error_code: "unexpected_failure", msg: "unavailable" },
          { status: 503 },
        );
      }

      if (logoutsFailed < (options.failedLogouts ?? 0)) {
        logoutsFailed += 1;

        if (options.logoutFailure === "dropped") {
          throw new TypeError("fetch failed");
        }

        return Response.json(
          { code: 503, error_code: "unexpected_failure", msg: "unavailable" },
          { status: 503 },
        );
      }

      return new Response(null, { status: 204 });
    }

    if (
      url.endsWith("/auth/v1/user") &&
      call.method === "GET" &&
      options.refuseFreshUser &&
      issued.some((token) => call.auth === `Bearer ${token}`)
    ) {
      return Response.json(
        { code: 403, error_code: "bad_jwt", msg: "invalid JWT" },
        { status: 403 },
      );
    }

    if (url.endsWith("/auth/v1/user") && call.method === "PUT") {
      if (options.updateRefusal) {
        return Response.json(
          {
            code: 422,
            error_code: options.updateRefusal,
            msg:
              options.updateRefusal === "same_password"
                ? "New password should be different from the old password."
                : "Password should contain at least one character of each",
          },
          { status: 422 },
        );
      }

      if (options.saveAnswer === "session not found") {
        return Response.json(
          {
            code: 403,
            error_code: "session_not_found",
            msg: "Session from session_id claim in JWT does not exist",
          },
          { status: 403 },
        );
      }

      if (options.saveAnswer === "429") {
        return Response.json(
          {
            code: 429,
            error_code: "over_request_rate_limit",
            msg: "Request rate limit reached",
          },
          { status: 429 },
        );
      }

      stored = passwordBody.parse(JSON.parse(call.body)).password;

      if (options.saveAnswer === "502 after saving") {
        return new Response("Bad Gateway", { status: 502 });
      }

      if (options.saveAnswer === "500 after saving") {
        return Response.json(
          { code: 500, error_code: "unexpected_failure", msg: "failure" },
          { status: 500 },
        );
      }

      if (options.saveAnswer === "dropped after saving") {
        throw new TypeError("fetch failed");
      }

      if (options.saveAnswer === "unreadable after saving") {
        return new Response("<html>", { status: 200 });
      }

      if (options.saveAnswer === "no user after saving") {
        return Response.json({});
      }

      return Response.json(USER);
    }

    if (url.endsWith("/auth/v1/user")) {
      userReads += 1;

      if (
        options.userReadsAnswered !== undefined &&
        userReads > options.userReadsAnswered
      ) {
        return new Response("Service Unavailable", { status: 503 });
      }

      if (!call.auth?.endsWith(`.${SIGNATURE}`)) {
        return Response.json(
          { code: 403, error_code: "bad_jwt", msg: "invalid JWT" },
          { status: 403 },
        );
      }

      return Response.json(USER);
    }

    throw new Error(`Unexpected request from Core's password route: ${url}`);
  });

  return { fetch, calls, issued };
}

function change(body: unknown, headers?: Record<string, string>) {
  return POST(
    new Request("http://localhost:3000/api/auth/password", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(headers ?? { "x-forwarded-for": "198.51.100.9" }),
      },
      body: JSON.stringify(body),
    }),
  );
}

const WINDOW = "2026-11-28T12:00:00+00:00";

let provider: ReturnType<typeof fakeProvider>;
const logged: unknown[][] = [];

const updates = () =>
  provider.calls.filter(
    (call) => call.method === "PUT" && call.url.endsWith("/auth/v1/user"),
  );

const verifications = () =>
  provider.calls.filter((call) => call.url.includes("grant_type=password"));

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://password-fixture.supabase.co",
    "fixture-anon-key",
  );

  fixture.cookies.clear();
  fixture.take
    .mockReset()
    .mockImplementation(
      async (
        key: import("../../../packages/api/src/identity/sign-in-limits").SignInLimitKey,
      ) => ({ ...key, window: WINDOW }),
    );
  fixture.settle.mockReset().mockResolvedValue(undefined);
  fixture.clear.mockReset().mockResolvedValue(undefined);
  fixture.epochs.clear();
  fixture.recoveryUnused
    .mockReset()
    .mockImplementation(
      async (user: string, startedAt: Date) =>
        (fixture.epochs.get(user) ?? -Infinity) < startedAt.getTime(),
    );
  fixture.advanceEpoch.mockReset().mockImplementation(async (user: string) => {
    fixture.epochs.set(user, Date.now());
  });
  provider = fakeProvider();
  vi.stubGlobal("fetch", provider.fetch);
  logged.length = 0;

  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
  }

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Core's password route (AL-2671 N4 PR 1)", () => {
  it("refuses a signed-out browser and calls nothing", async () => {
    const response = await change({
      currentPassword: CURRENT,
      newPassword: NEXT,
    });

    expect(response.status).toBe(401);
    expect(provider.calls).toEqual([]);
  });

  it("refuses a wrong current password, changes nothing, and counts it against the account and the address", async () => {
    withSession("password");

    const response = await change({
      currentPassword: "not the current phrase",
      newPassword: NEXT,
    });

    const body = await response.text();
    expect(response.status).toBe(403);
    expect(JSON.parse(body)).toMatchObject({
      ok: false,
      code: "CURRENT_PASSWORD_REFUSED",
    });
    expect(body).not.toMatch(/invalid login credentials/i);
    expect(updates()).toEqual([]);
    expect(fixture.take).toHaveBeenCalledWith({
      account: USER.email,
      address: "198.51.100.9",
    });
    expect(fixture.settle).toHaveBeenCalledWith(
      { account: USER.email, address: "198.51.100.9", window: WINDOW },
      "refused",
    );
  });

  it("with the right current password, ends the check's own session before changing the password on the person's session", async () => {
    const personToken = withSession("password");

    const response = await change({
      currentPassword: CURRENT,
      newPassword: NEXT,
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(response.headers.get("cache-control")).toContain("no-store");

    const order = provider.calls.map((call) => {
      if (call.url.includes("grant_type=password")) {
        return "verify";
      }

      if (call.url.includes("/logout")) {
        return `logout ${call.auth}`;
      }

      return call.method === "PUT" ? `update ${call.auth}` : null;
    });

    expect(order.filter(Boolean)).toEqual([
      "verify",
      `logout Bearer ${provider.issued[0]}`,
      `update Bearer ${personToken}`,
    ]);
    const entry = updates()[0];
    assert.isDefined(entry);
    expect(JSON.parse(entry.body)).toMatchObject({ password: NEXT });
    expect(fixture.settle).toHaveBeenCalledWith(
      { account: USER.email, address: "198.51.100.9", window: WINDOW },
      "accepted",
    );
  });

  it("gives the check's reservation back to the window it was taken in (N4 closing round, J3)", async () => {
    withSession("password");

    const reservation = {
      account: USER.email,
      address: "198.51.100.9",
      window: "2026-11-28T12:00:00+00:00",
    };

    fixture.take.mockResolvedValueOnce(reservation);
    await change({ currentPassword: CURRENT, newPassword: NEXT });
    expect(fixture.settle).toHaveBeenCalledWith(reservation, "accepted");
  });

  it("a limited check never reaches the provider and changes nothing", async () => {
    withSession("password");
    fixture.take.mockResolvedValueOnce(null);

    const response = await change({
      currentPassword: CURRENT,
      newPassword: NEXT,
    });

    expect(response.status).toBe(429);
    expect(verifications()).toEqual([]);
    expect(updates()).toEqual([]);

    fixture.take.mockRejectedValueOnce(new SignInLimitsUnavailableError());
    expect(
      (await change({ currentPassword: CURRENT, newPassword: NEXT })).status,
    ).toBe(503);
    expect(updates()).toEqual([]);
  });

  it("saves without a current password only on a recovery session inside its window, checked on the server", async () => {
    withSession("password");
    const ordinary = await change({ newPassword: NEXT });
    expect(ordinary.status).toBe(403);
    await expect(ordinary.json()).resolves.toMatchObject({
      code: "CURRENT_PASSWORD_REQUIRED",
    });
    expect(updates()).toEqual([]);

    withSession("recovery", 2 * 60 * 60);
    expect((await change({ newPassword: NEXT })).status).toBe(403);
    expect(updates()).toEqual([]);

    withSession("recovery", 60);
    const recovery = await change({ newPassword: NEXT });
    expect(recovery.status).toBe(200);
    expect(fixture.clear).toHaveBeenCalledWith(USER.email);
    expect(updates()).toHaveLength(1);
    expect(
      verifications().map(
        (call) => passwordBody.parse(JSON.parse(call.body)).password,
      ),
    ).toEqual([NEXT]);
  });

  it("saves a first password after a sign-in by mail on an organization's address, inside the same window and nowhere else (AL-2671 FR-59)", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");

    const tenant = "1f1e2d3c-4b5a-4968-8776-655443322110";

    const here = {
      "x-asym-account-tenant": tenant,
      "x-forwarded-for": "198.51.100.9",
    };

    withSession("otp");
    expect((await change({ newPassword: NEXT })).status).toBe(403);

    withSession("otp", 2 * 60 * 60);
    expect((await change({ newPassword: NEXT }, here)).status).toBe(403);
    expect(updates()).toEqual([]);

    withSession("otp", 60);
    expect((await change({ newPassword: NEXT }, here)).status).toBe(200);
    expect(updates()).toHaveLength(1);
    expect(fixture.clear).toHaveBeenCalledWith(
      issuanceLimitKeys(tenant, USER.email, "")[0],
    );

    withSession("otp", 60);
    expect((await change({ newPassword: NEXT }, here)).status).toBe(403);
    expect(updates()).toHaveLength(1);
  });

  it("refuses a short new password, and gives Core's words, not the provider's, when the provider refuses one", async () => {
    withSession("password");
    expect(
      (await change({ currentPassword: CURRENT, newPassword: "short" })).status,
    ).toBe(400);
    expect(verifications()).toEqual([]);

    provider = fakeProvider({ updateRefusal: "weak_password" });
    vi.stubGlobal("fetch", provider.fetch);

    const refused = await change({
      currentPassword: CURRENT,
      newPassword: NEXT,
    });

    const body = await refused.text();
    expect(refused.status).toBe(422);
    expect(body).not.toMatch(/at least one character/i);
  });

  it("answers the provider's refusal of the old password again in Core's words, as Core's own check does", async () => {
    withSession("recovery", 60);
    provider = fakeProvider({ updateRefusal: "same_password" });
    vi.stubGlobal("fetch", provider.fetch);
    const response = await change({ newPassword: NEXT });
    const body = await response.text();
    expect(response.status).toBe(400);
    expect(JSON.parse(body)).toMatchObject({ code: "PASSWORD_UNCHANGED" });
    expect(body).not.toMatch(/different from the old password/i);
  });

  it("ends the recovery exception with its save: the person goes on in a fresh session made from the new password, the recovery session is ended, and a second save needs the current password", async () => {
    const recoveryToken = withSession("recovery", 60);
    const saved = await change({ newPassword: NEXT });
    expect(saved.status).toBe(200);
    expect(
      provider.calls
        .filter((call) => call.url.includes("/auth/v1/logout"))
        .map((call) => call.auth),
    ).toEqual([`Bearer ${recoveryToken}`]);
    expect(sessionInJar()?.access_token).toBe(provider.issued.at(-1));

    const again = await change({ newPassword: "third account phrase" });
    expect(again.status).toBe(403);
    await expect(again.json()).resolves.toMatchObject({
      code: "CURRENT_PASSWORD_REQUIRED",
    });
  });

  it("ends the recovery session even when no fresh session can be made, so the person signs in again with the new password, and logs it (issue 2877 item 20; base: the recovery session was kept)", async () => {
    provider = fakeProvider({ refuseFreshSignIn: true });
    vi.stubGlobal("fetch", provider.fetch);
    const recoveryToken = withSession("recovery", 60);
    const saved = await change({ newPassword: NEXT });
    expect(saved.status).toBe(200);
    expect(
      provider.calls
        .filter((call) => call.url.includes("/auth/v1/logout"))
        .map((call) => call.auth),
    ).toContain(`Bearer ${recoveryToken}`);
    expect(sessionInJar()?.access_token).not.toBe(recoveryToken);
    expect(JSON.stringify(logged)).toContain("recovery_session_not_replaced");
  });

  it("refuses a session whose token the provider did not sign, however recent its recovery", async () => {
    withSession("recovery", 60, Buffer.from("forged").toString("base64url"));
    const response = await change({ newPassword: NEXT });
    expect(response.status).toBe(401);
    expect(updates()).toEqual([]);
  });

  describe("a session Core made is ended for real, or the failure is counted (N4 closing round, J2)", () => {
    const logouts = () =>
      provider.calls
        .filter((call) => call.url.includes("/auth/v1/logout"))
        .map((call) => call.auth);

    function failingLogouts(
      failedLogouts: number,
      logoutFailure: "503" | "dropped",
      extra: Parameters<typeof fakeProvider>[0] = {},
    ) {
      provider = fakeProvider({ failedLogouts, logoutFailure, ...extra });
      vi.stubGlobal("fetch", provider.fetch);
    }

    it.each(["503", "dropped"] as const)(
      "a check whose logout fails once (%s) is ended by a second request carrying that session's token, and nothing is logged",
      async (failure) => {
        failingLogouts(1, failure);
        withSession("password");

        const response = await change({
          currentPassword: CURRENT,
          newPassword: NEXT,
        });

        expect(response.status).toBe(200);
        const check = `Bearer ${provider.issued[0]}`;
        expect(logouts()).toEqual([check, check]);
        expect(JSON.stringify(logged)).not.toContain(
          "password_check_session_not_ended",
        );
      },
    );

    it.each(["503", "dropped"] as const)(
      "a check whose logout fails twice (%s) is logged as password_check_session_not_ended",
      async (failure) => {
        failingLogouts(2, failure);
        withSession("password");
        await change({ currentPassword: CURRENT, newPassword: NEXT });
        const check = `Bearer ${provider.issued[0]}`;
        expect(logouts()).toEqual([check, check]);
        expect(JSON.stringify(logged)).toContain(
          "password_check_session_not_ended",
        );
      },
    );

    it.each(["503", "dropped"] as const)(
      "a logout the provider carried out without confirming it (%s) counts as ended when the second request learns the session is gone, and nothing is logged (N4 bounded addition, K2)",
      async (failure) => {
        provider = fakeProvider({ logoutEndsUnconfirmed: failure });
        vi.stubGlobal("fetch", provider.fetch);
        withSession("password");

        const response = await change({
          currentPassword: CURRENT,
          newPassword: NEXT,
        });

        expect(response.status).toBe(200);
        const check = `Bearer ${provider.issued[0]}`;
        expect(logouts()).toEqual([check, check]);
        expect(JSON.stringify(logged)).not.toContain(
          "password_check_session_not_ended",
        );
      },
    );

    it("a recovery session whose end fails once is ended by a second request carrying its token, and nothing is logged", async () => {
      failingLogouts(1, "503");
      const recoveryToken = withSession("recovery", 60);
      expect((await change({ newPassword: NEXT })).status).toBe(200);
      expect(logouts()).toEqual([
        `Bearer ${recoveryToken}`,
        `Bearer ${recoveryToken}`,
      ]);
      expect(JSON.stringify(logged)).not.toContain(
        "recovery_session_not_revoked",
      );
    });

    it("a recovery session whose end fails twice is logged as recovery_session_not_revoked", async () => {
      failingLogouts(2, "dropped");
      const recoveryToken = withSession("recovery", 60);
      expect((await change({ newPassword: NEXT })).status).toBe(200);
      expect(logouts()).toEqual([
        `Bearer ${recoveryToken}`,
        `Bearer ${recoveryToken}`,
      ]);
      expect(JSON.stringify(logged)).toContain("recovery_session_not_revoked");
    });

    it("a fresh session that could not be set, whose end fails twice, gets two requests carrying its token and is logged as recovery_fresh_session_not_ended, and the recovery session is still ended (issue 2877 item 20)", async () => {
      failingLogouts(2, "503", { refuseFreshUser: true });
      const recoveryToken = withSession("recovery", 60);
      expect((await change({ newPassword: NEXT })).status).toBe(200);
      expect(sessionInJar()?.access_token).not.toBe(recoveryToken);
      const fresh = `Bearer ${provider.issued.at(-1)}`;
      expect(logouts()).toEqual([fresh, fresh, `Bearer ${recoveryToken}`]);
      expect(JSON.stringify(logged)).toContain(
        "recovery_fresh_session_not_ended",
      );
    });
  });

  describe("the provider calls carry the visitor address (N4 2a, invariant 9)", () => {
    it("forwards the visitor address on the current-password check when the key is set, and nothing without it", async () => {
      vi.stubEnv("SUPABASE_SECRET_KEY", "sb_secret_fixture");

      try {
        withSession("password");
        await change({ currentPassword: CURRENT, newPassword: NEXT });

        const grant = provider.fetch.mock.calls.find(([input]) =>
          String(input instanceof Request ? input.url : input).includes(
            "grant_type=password",
          ),
        );

        assert.isDefined(grant);

        const headers = new Headers(grant[1]?.headers);
        expect(headers.get("sb-forwarded-for")).toBe("198.51.100.9");
        expect(headers.get("apikey")).toBe("sb_secret_fixture");

        vi.stubEnv("SUPABASE_SECRET_KEY", "");
        provider.fetch.mockClear();
        withSession("password");
        await change({
          currentPassword: NEXT,
          newPassword: "a third account phrase",
        });

        const plain = provider.fetch.mock.calls.filter(([input]) =>
          String(input instanceof Request ? input.url : input).includes(
            "grant_type=password",
          ),
        );

        expect(plain).toHaveLength(1);
        const first = plain[0];
        assert.isDefined(first);
        const plainHeaders = new Headers(first[1]?.headers);
        expect(plainHeaders.get("sb-forwarded-for")).toBeNull();
        expect(plainHeaders.get("apikey")).toBeTruthy();
        expect(plainHeaders.get("apikey")).not.toBe("sb_secret_fixture");
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  describe("a recovery session authorizes one save (N4 2a, issue 2877 item 9)", () => {
    it("refuses a second save with no current password on a held copy of the same recovery session, even when the session could not be replaced", async () => {
      provider = fakeProvider({ refuseFreshSignIn: true });
      vi.stubGlobal("fetch", provider.fetch);
      withSession("recovery");
      const held = fixture.cookies.get("sb-password-fixture-auth-token");
      assert.isDefined(held);
      const first = await change({ newPassword: NEXT });
      expect(first.status).toBe(200);
      expect(logged.flat().join(" ")).toContain(
        "recovery_session_not_replaced",
      );
      fixture.cookies.set("sb-password-fixture-auth-token", held);
      const second = await change({ newPassword: "a third account phrase" });
      expect(second.status).toBe(403);
      await expect(second.json()).resolves.toMatchObject({
        code: "CURRENT_PASSWORD_REQUIRED",
      });
      expect(updates()).toHaveLength(1);
    });

    it("tries a failed advance of the login's epoch once more, and reports the save as done when it then holds (issue 2877 item 20)", async () => {
      fixture.advanceEpoch
        .mockRejectedValueOnce(new Error("down"))
        .mockResolvedValue(undefined);
      withSession("password");

      const response = await change({
        currentPassword: CURRENT,
        newPassword: NEXT,
      });

      expect(response.status).toBe(200);
      expect(fixture.advanceEpoch).toHaveBeenCalledTimes(2);
    });

    it("never reports a save as done while the login's earlier links may still work: an epoch that cannot be advanced reads as unconfirmed (issue 2877 item 20)", async () => {
      fixture.advanceEpoch.mockRejectedValue(new Error("down"));
      withSession("password");

      const response = await change({
        currentPassword: CURRENT,
        newPassword: NEXT,
      });

      expect(response.status).toBe(502);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        code: "PASSWORD_UNCONFIRMED",
      });
      expect(fixture.advanceEpoch).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(logged)).toContain("password_change_not_recorded");
    });

    it("on a recovery session, an epoch that cannot be advanced reads as unconfirmed, and the recovery session ends without a fresh one being made (issue 2877 item 20)", async () => {
      fixture.advanceEpoch.mockRejectedValue(new Error("down"));
      const recoveryToken = withSession("recovery", 60);
      const response = await change({ newPassword: NEXT });
      expect(response.status).toBe(502);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        code: "PASSWORD_UNCONFIRMED",
      });
      expect(verifications()).toEqual([]);
      expect(
        provider.calls
          .filter((call) => call.url.includes("/auth/v1/logout"))
          .map((call) => call.auth),
      ).toEqual([`Bearer ${recoveryToken}`]);
      expect(sessionInJar()).toBeNull();
    });

    it("ends the login's earlier links when a password is saved with the current one", async () => {
      withSession("password");

      const response = await change({
        currentPassword: CURRENT,
        newPassword: NEXT,
      });

      expect(response.status).toBe(200);
      expect(fixture.advanceEpoch).toHaveBeenCalledWith(USER.id);
    });

    it("answers unavailable, saving nothing, when it cannot read whether the recovery was used", async () => {
      fixture.recoveryUnused.mockRejectedValue(new Error("down"));
      withSession("recovery");
      const response = await change({ newPassword: NEXT });
      expect(response.status).toBe(503);
      expect(updates()).toEqual([]);
    });
  });

  describe("each refusal says the reason it has, or a neutral one (N4 1b, issue 2877 items 3 and 4)", () => {
    function answering(options: Parameters<typeof fakeProvider>[0]) {
      provider = fakeProvider(options);
      vi.stubGlobal("fetch", provider.fetch);
    }

    it.each(["email_not_confirmed", "user_banned"] as const)(
      "a current-password check the provider refuses for a reason that is not the password (%s) says it could not check, never that the password is wrong",
      async (checkRefusal) => {
        answering({ checkRefusal });
        withSession("password");

        const response = await change({
          currentPassword: CURRENT,
          newPassword: NEXT,
        });

        expect(response.status).toBe(403);
        await expect(response.json()).resolves.toEqual({
          ok: false,
          code: "PASSWORD_CHECK_REFUSED",
          error:
            "We couldn’t check your current password, so your password wasn’t changed.",
        });
        expect(updates()).toEqual([]);
      },
    );

    it.each([
      ["no one", "none"],
      ["someone else", "another"],
    ] as const)(
      "a current-password check the provider answers 200 naming %s says it could not check, never that the password is wrong (fix round R7)",
      async (_who, checkUser) => {
        answering({ checkUser });
        withSession("password");

        const response = await change({
          currentPassword: CURRENT,
          newPassword: NEXT,
        });

        expect(response.status).toBe(403);
        await expect(response.json()).resolves.toMatchObject({
          code: "PASSWORD_CHECK_REFUSED",
        });
        expect(updates()).toEqual([]);
      },
    );

    it("a check the provider answers 200 naming someone else counts as refused for this person, and never clears what they had refused (review of the auth pull request, note 1)", async () => {
      answering({ checkUser: "another" });
      withSession("password");
      await change({ currentPassword: CURRENT, newPassword: NEXT });
      expect(fixture.settle.mock.calls).toEqual([
        [
          { account: USER.email, address: "198.51.100.9", window: WINDOW },
          "refused",
        ],
      ]);
    });

    it("a check the provider answers 200 naming no one is an answer the route cannot read, so it counts for nothing and clears nothing (guard)", async () => {
      answering({ checkUser: "none" });
      withSession("password");
      await change({ currentPassword: CURRENT, newPassword: NEXT });
      expect(fixture.settle.mock.calls).toEqual([
        [
          { account: USER.email, address: "198.51.100.9", window: WINDOW },
          "provider_failed",
        ],
      ]);
    });

    it("a wrong current password is still named as wrong (guard)", async () => {
      withSession("password");

      const response = await change({
        currentPassword: "not the current phrase",
        newPassword: NEXT,
      });

      await expect(response.json()).resolves.toMatchObject({
        code: "CURRENT_PASSWORD_REFUSED",
      });
    });

    it("a save the provider refuses because the session is gone says to sign in again, never that the password can't be used", async () => {
      answering({ saveAnswer: "session not found" });
      withSession("password");

      const response = await change({
        currentPassword: CURRENT,
        newPassword: NEXT,
      });

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({
        code: "PASSWORD_SIGNED_OUT",
      });
    });

    it("a save the provider answers 200 naming no user is unconfirmed, never a success", async () => {
      answering({ saveAnswer: "no user after saving" });
      withSession("password");

      const response = await change({
        currentPassword: CURRENT,
        newPassword: NEXT,
      });

      expect(response.status).toBe(502);
      await expect(response.json()).resolves.toMatchObject({
        code: "PASSWORD_UNCONFIRMED",
      });
    });
  });

  describe("the words after a save was sent (N4 closing round, J5)", () => {
    const CHANGE_UNCONFIRMED =
      "We couldn’t confirm whether your password changed. Sign in with your new password; if that doesn’t work, use your old one.";

    const RESET_UNCONFIRMED =
      "We couldn’t confirm whether your new password was saved. Sign in with it; if that doesn’t work, ask for a new link.";

    function answering(options: Parameters<typeof fakeProvider>[0]) {
      provider = fakeProvider(options);
      vi.stubGlobal("fetch", provider.fetch);
    }

    it.each([
      "502 after saving",
      "500 after saving",
      "dropped after saving",
      "unreadable after saving",
    ] as const)(
      "a save sent to the provider and answered %s is unconfirmed, never a failure",
      async (saveAnswer) => {
        answering({ saveAnswer });
        withSession("password");

        const response = await change({
          currentPassword: CURRENT,
          newPassword: NEXT,
        });

        expect(response.status).toBe(502);
        await expect(response.json()).resolves.toEqual({
          ok: false,
          code: "PASSWORD_UNCONFIRMED",
          error: CHANGE_UNCONFIRMED,
        });
        expect(updates()).toHaveLength(1);
      },
    );

    it("a recovery save sent and then lost is unconfirmed in the reset screen's words", async () => {
      answering({ saveAnswer: "dropped after saving" });
      withSession("recovery", 60);
      const response = await change({ newPassword: NEXT });
      expect(response.status).toBe(502);
      await expect(response.json()).resolves.toEqual({
        ok: false,
        code: "PASSWORD_UNCONFIRMED",
        error: RESET_UNCONFIRMED,
      });
    });

    it("a save the provider refused in its own words is a known failure (twin)", async () => {
      answering({ saveAnswer: "429" });
      withSession("password");

      const response = await change({
        currentPassword: CURRENT,
        newPassword: NEXT,
      });

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        code: "PASSWORD_UNAVAILABLE",
      });
    });

    it("a recovery window the provider could not read is unavailable, not expired", async () => {
      answering({ userReadsAnswered: 1 });
      withSession("recovery", 60);
      const response = await change({ newPassword: NEXT });
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        code: "PASSWORD_UNAVAILABLE",
      });
      expect(updates()).toEqual([]);
    });
  });

  it("never writes a password to a log", async () => {
    withSession("password");
    await change({
      currentPassword: "not the current phrase",
      newPassword: NEXT,
    });
    await change({ currentPassword: CURRENT, newPassword: NEXT });
    const text = JSON.stringify(logged.map((args) => args.map(String)));
    expect(text).not.toContain(CURRENT);
    expect(text).not.toContain(NEXT);
    expect(text).not.toContain("not the current phrase");
  });
});
