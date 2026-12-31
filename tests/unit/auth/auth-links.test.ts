import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "../../../packages/api/node_modules/zod/index.js";
import * as links from "../../../packages/api/src/auth/auth-links";

const URL_BASE = "https://links-fixture.supabase.co";
const SECRET = "sb_secret_links-fixture-secret";
const PUBLIC_KEY = "fixture-publishable-key";
const VISITOR = "203.0.113.7";

const TOKEN_HASH =
  "pkce_9d3e7a5b1c2f4e6a8b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c";

const USER_ID = "4a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

const generateBody = z.object({
  type: z.enum(["recovery", "signup", "magiclink"]),
  email: z.string(),
  password: z.string().optional(),
});

const generateSignupBody = generateBody.extend({
  type: z.literal("signup"),
  password: z.string(),
});

type Call = { url: string; method: string; headers: Headers; body: unknown };

function stubProvider(
  respond: (call: Call) => Response | Promise<Response>,
): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : null;

      const body = z.string().parse(init?.body ?? "");

      const call: Call = {
        url: input instanceof Request ? input.url : input.toString(),
        method: (init?.method ?? request?.method ?? "GET").toUpperCase(),
        headers: new Headers(init?.headers ?? request?.headers),
        body: body === "" ? null : z.json().parse(JSON.parse(body)),
      };

      calls.push(call);

      return await respond(call);
    }),
  );

  return calls;
}

const json = (status: number, body: unknown) =>
  Response.json(body, {
    status,
    headers: { "content-type": "application/json" },
  });

describe("AL-2671 N4 2a: the Auth module, the one holder of the provider's secret key", () => {
  const logs: string[] = [];

  beforeEach(() => {
    logs.length = 0;

    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map(String).join(" "));
      });
    }

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", URL_BASE);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", PUBLIC_KEY);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
    vi.stubEnv("SUPABASE_SECRET_KEY", SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();

    for (const line of logs) {
      assert.notInclude(line, TOKEN_HASH);
      assert.notInclude(line, SECRET);
    }
  });

  it("creates only the reserved login without sending an invitation or setting a password", async () => {
    const email = "reserved@example.invalid";
    const calls = stubProvider(() => json(200, { id: USER_ID, email }));

    await expect(links.createReservedLogin(USER_ID, email)).resolves.toBe(
      "changed",
    );
    expect(calls).toMatchObject([
      {
        url: `${URL_BASE}/auth/v1/admin/users`,
        method: "POST",
        body: { id: USER_ID, email, email_confirm: true },
      },
    ]);
    expect(calls[0]?.body).toEqual({ id: USER_ID, email, email_confirm: true });
  });

  it("stops when the provider gives the reservation a different id", async () => {
    const email = "reserved@example.invalid";
    const calls = stubProvider(() => json(200, { id: "other", email }));

    await expect(links.createReservedLogin(USER_ID, email)).resolves.toBe(
      "unavailable",
    );
    await expect(links.createReservedLogin("invalid", email)).resolves.toBe(
      "refused",
    );
    expect(calls).toHaveLength(1);
  });

  it("distinguishes database refusals from missing replies for the move", async () => {
    const email = "reserved@example.invalid";
    stubProvider(() => json(500, { error_code: "unexpected_failure" }));
    await expect(links.setLoginAddress(USER_ID, email, true)).resolves.toBe(
      "refused",
    );
    await expect(links.createReservedLogin(USER_ID, email)).resolves.toBe(
      "refused",
    );
    stubProvider(() => json(503, {}));
    await expect(links.createReservedLogin(USER_ID, email)).resolves.toBe(
      "unavailable",
    );
  });

  it("exports only its named calls", () => {
    expect(Object.keys(links).sort()).toEqual([
      "confirmedLoginAddress",
      "createReservedLogin",
      "generateProviderToken",
      "isAuthLinkKeyConfigured",
      "loginAwaitsConfirmation",
      "redeemProviderToken",
      "setLoginAddress",
      "visitorForwardingFetch",
    ]);
  });

  it("knows whether the key is configured, and calls nothing without it", async () => {
    expect(links.isAuthLinkKeyConfigured()).toBe(true);
    vi.stubEnv("SUPABASE_SECRET_KEY", "");
    expect(links.isAuthLinkKeyConfigured()).toBe(false);
    const calls = stubProvider(() => json(200, {}));
    await expect(
      links.generateProviderToken("recovery", "a@example.test", VISITOR),
    ).resolves.toBe("unavailable");
    await expect(
      links.redeemProviderToken("recovery", TOKEN_HASH, VISITOR),
    ).resolves.toBe("unavailable");
    expect(links.visitorForwardingFetch(VISITOR)).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("generates a recovery token on the server with the secret key, carrying the visitor's address when it has one", async () => {
    const calls = stubProvider(() =>
      json(200, {
        id: USER_ID,
        email: "known@example.test",
        hashed_token: TOKEN_HASH,
        action_link: `${URL_BASE}/auth/v1/verify?token=${TOKEN_HASH}`,
        verification_type: "recovery",
      }),
    );

    await expect(
      links.generateProviderToken("recovery", "Known@Example.test", VISITOR),
    ).resolves.toEqual({
      userId: USER_ID,
      email: "known@example.test",
      tokenHash: TOKEN_HASH,
      verificationType: "recovery",
    });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    assert.isDefined(call);
    expect(call.url).toBe(`${URL_BASE}/auth/v1/admin/generate_link`);
    expect(call.method).toBe("POST");
    expect(call.headers.get("apikey")).toBe(SECRET);
    expect(call.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(call.headers.get("sb-forwarded-for")).toBe(VISITOR);
    expect(call.body).toEqual({
      type: "recovery",
      email: "Known@Example.test",
    });

    await links.generateProviderToken("recovery", "known@example.test", null);
    const second = calls[1];
    assert.isDefined(second);
    expect(second.headers.has("sb-forwarded-for")).toBe(false);
  });

  it("answers no token for an unknown address and unavailable when the provider fails, never throwing", async () => {
    stubProvider(() =>
      json(404, {
        code: 404,
        error_code: "user_not_found",
        msg: "User not found",
      }),
    );
    await expect(
      links.generateProviderToken("recovery", "nobody@example.test", VISITOR),
    ).resolves.toBeNull();
    stubProvider(() => json(422, { error_code: "validation_failed" }));
    await expect(
      links.generateProviderToken("recovery", "nobody@example.test", VISITOR),
    ).resolves.toBeNull();
    stubProvider(() => json(503, { msg: "down" }));
    await expect(
      links.generateProviderToken("recovery", "known@example.test", VISITOR),
    ).resolves.toBe("unavailable");
    stubProvider(() => {
      throw new TypeError("fetch failed");
    });
    await expect(
      links.generateProviderToken("recovery", "known@example.test", VISITOR),
    ).resolves.toBe("unavailable");
    stubProvider(() => json(200, { id: USER_ID }));
    await expect(
      links.generateProviderToken("recovery", "known@example.test", VISITOR),
    ).resolves.toBe("unavailable");
  });

  it("redeems a token hash for a session on the server, refusing a used or expired token", async () => {
    const calls = stubProvider(() =>
      json(200, {
        access_token: "access-fixture",
        refresh_token: "refresh-fixture",
        user: { id: USER_ID },
      }),
    );

    await expect(
      links.redeemProviderToken("recovery", TOKEN_HASH, VISITOR),
    ).resolves.toEqual({
      accessToken: "access-fixture",
      refreshToken: "refresh-fixture",
      userId: USER_ID,
    });
    const verify = calls[0];
    assert.isDefined(verify);
    expect(verify.url).toBe(`${URL_BASE}/auth/v1/verify`);
    expect(verify.method).toBe("POST");
    expect(verify.body).toEqual({ type: "recovery", token_hash: TOKEN_HASH });
    expect(verify.headers.get("sb-forwarded-for")).toBe(VISITOR);

    stubProvider(() => json(403, { error_code: "otp_expired" }));
    await expect(
      links.redeemProviderToken("recovery", TOKEN_HASH, VISITOR),
    ).resolves.toBe("refused");
    stubProvider(() => json(500, {}));
    await expect(
      links.redeemProviderToken("recovery", TOKEN_HASH, VISITOR),
    ).resolves.toBe("unavailable");
  });

  it("generates a sign-up token for a registration with a fresh random password nobody keeps, and none for an address whose login is confirmed (N4 2b, ruling D4)", async () => {
    const calls = stubProvider((call) =>
      generateBody.parse(call.body).email === "taken@example.test"
        ? json(422, { code: 422, error_code: "email_exists", msg: "taken" })
        : json(200, {
            id: USER_ID,
            email: "new@example.test",
            hashed_token: TOKEN_HASH,
          }),
    );

    for (let i = 0; i < 2; i += 1) {
      await expect(
        links.generateProviderToken("signup", "new@example.test", null),
      ).resolves.toEqual({
        userId: USER_ID,
        email: "new@example.test",
        tokenHash: TOKEN_HASH,
        verificationType: "signup",
      });
    }

    await expect(
      links.generateProviderToken("signup", "taken@example.test", null),
    ).resolves.toBeNull();
    const bodies = calls.map((call) => generateSignupBody.parse(call.body));
    expect(
      calls.every((call) => call.url.endsWith("/admin/generate_link")),
    ).toBe(true);
    expect(bodies.map((body) => body.type)).toEqual([
      "signup",
      "signup",
      "signup",
    ]);

    for (const body of bodies) {
      expect(body.password).toHaveLength(64);
    }

    expect(new Set(bodies.map((body) => body.password)).size).toBe(3);

    for (const line of logs) {
      for (const body of bodies) {
        expect(line).not.toContain(body.password);
      }
    }
  });

  it("asks for a sign-in token with the address alone, and redeems it as the provider says (AL-2671 FR-59)", async () => {
    for (const verificationType of ["magiclink", "signup"] as const) {
      const calls = stubProvider(() =>
        json(200, {
          id: USER_ID,
          email: "known@example.test",
          hashed_token: TOKEN_HASH,
          verification_type: verificationType,
        }),
      );

      await expect(
        links.generateProviderToken("magiclink", "known@example.test", VISITOR),
      ).resolves.toEqual({
        userId: USER_ID,
        email: "known@example.test",
        tokenHash: TOKEN_HASH,
        verificationType,
      });
      expect(calls[0]?.body).toEqual({
        type: "magiclink",
        email: "known@example.test",
      });
    }
  });

  it("tells a provider that has too much to do from one that is down (AL-2671 FR-59)", async () => {
    stubProvider(() => json(429, { error_code: "over_request_rate_limit" }));
    await expect(
      links.redeemProviderToken("magiclink", TOKEN_HASH, VISITOR),
    ).resolves.toBe("busy");
    stubProvider(() => json(502, {}));
    await expect(
      links.redeemProviderToken("magiclink", TOKEN_HASH, VISITOR),
    ).resolves.toBe("unavailable");
  });

  it("sends no password with a recovery token, and redeems a sign-up token hash as a sign-up (N4 2b)", async () => {
    const calls = stubProvider((call) =>
      call.url.endsWith("/verify")
        ? json(200, {
            access_token: "access-fixture",
            refresh_token: "refresh-fixture",
            user: { id: USER_ID },
          })
        : json(200, {
            id: USER_ID,
            email: "known@example.test",
            hashed_token: TOKEN_HASH,
          }),
    );

    await links.generateProviderToken("recovery", "known@example.test", null);
    const call1 = calls[0];
    assert.isDefined(call1);
    expect(call1.body).toEqual({
      type: "recovery",
      email: "known@example.test",
    });
    await expect(
      links.redeemProviderToken("signup", TOKEN_HASH, VISITOR),
    ).resolves.toEqual({
      accessToken: "access-fixture",
      refreshToken: "refresh-fixture",
      userId: USER_ID,
    });
    const call2 = calls[1];
    assert.isDefined(call2);
    expect(call2.body).toEqual({ type: "signup", token_hash: TOKEN_HASH });
  });

  it("reads a provider that refuses Core's own key (401) as unavailable, never as an unknown address or a refused token (issue 2877 item 24)", async () => {
    stubProvider(() => json(401, { message: "Invalid API key" }));
    await expect(
      links.generateProviderToken("recovery", "known@example.test", VISITOR),
    ).resolves.toBe("unavailable");
    await expect(
      links.redeemProviderToken("recovery", TOKEN_HASH, VISITOR),
    ).resolves.toBe("unavailable");
  });

  it("parses each provider answer through its named schema, so an answer of the wrong shape is unavailable (issue 2877 item 24)", async () => {
    stubProvider(() =>
      json(200, { id: USER_ID, email: 42, hashed_token: TOKEN_HASH }),
    );
    await expect(
      links.generateProviderToken("recovery", "known@example.test", VISITOR),
    ).resolves.toBe("unavailable");
    stubProvider(() =>
      json(200, {
        access_token: "access-fixture",
        refresh_token: "refresh-fixture",
        user: { id: 7 },
      }),
    );
    await expect(
      links.redeemProviderToken("recovery", TOKEN_HASH, VISITOR),
    ).resolves.toBe("unavailable");
  });

  it("forwards the visitor's address on the provider's Auth calls only, with the secret key, and never to the Data API", async () => {
    const calls = stubProvider(() => json(200, {}));
    const forward = links.visitorForwardingFetch(VISITOR);
    assert.isDefined(forward);
    expect(forward).toBeTypeOf("function");

    await forward(`${URL_BASE}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: PUBLIC_KEY, Authorization: `Bearer ${PUBLIC_KEY}` },
      body: "{}",
    });
    const first = calls[0];
    assert.isDefined(first);
    expect(first.headers.get("sb-forwarded-for")).toBe(VISITOR);
    expect(first.headers.get("apikey")).toBe(SECRET);
    expect(first.headers.get("authorization")).toBe(`Bearer ${SECRET}`);

    await forward(`${URL_BASE}/auth/v1/user`, {
      method: "PUT",
      headers: { apikey: PUBLIC_KEY, Authorization: "Bearer user-session-jwt" },
      body: "{}",
    });
    const second = calls[1];
    assert.isDefined(second);
    expect(second.headers.get("authorization")).toBe("Bearer user-session-jwt");
    expect(second.headers.get("sb-forwarded-for")).toBe(VISITOR);

    await forward(`${URL_BASE}/rest/v1/profiles?select=id`, {
      headers: { apikey: PUBLIC_KEY },
    });
    const third = calls[2];
    assert.isDefined(third);
    expect(third.headers.get("apikey")).toBe(PUBLIC_KEY);
    expect(third.headers.has("sb-forwarded-for")).toBe(false);

    await forward(`https://elsewhere.example/auth/v1/token`, {
      method: "POST",
      headers: { apikey: PUBLIC_KEY },
      body: "{}",
    });
    const fourth = calls[3];
    assert.isDefined(fourth);
    expect(fourth.headers.get("apikey")).toBe(PUBLIC_KEY);

    await expect(forward(`${URL_BASE}/auth/v1/admin/users`)).rejects.toThrow(
      "Visitor forwarding refuses provider administration.",
    );
    expect(calls).toHaveLength(4);
    expect(links.visitorForwardingFetch(null)).toBeUndefined();
  });

  it("AL-2910 (audit M-2): keeps the secret key to the GoTrue allowlist, refuses administration in any case and follows no redirect", async () => {
    const calls = stubProvider(() => json(200, {}));
    const forward = links.visitorForwardingFetch(VISITOR);
    assert.isDefined(forward);

    for (const path of ["admin", "admin/users", "ADMIN/users", "Admin/"]) {
      await expect(
        forward(`${URL_BASE}/auth/v1/${path}`, {
          method: "POST",
          headers: { apikey: PUBLIC_KEY },
          body: "{}",
        }),
      ).rejects.toThrow("Visitor forwarding refuses provider administration.");
    }

    expect(calls).toHaveLength(0);

    for (const path of ["logout", "settings", "invite", "sso", "token/x"]) {
      await forward(`${URL_BASE}/auth/v1/${path}`, {
        method: "POST",
        headers: { apikey: PUBLIC_KEY },
        body: "{}",
      });
    }

    expect(calls).toHaveLength(5);

    for (const call of calls) {
      expect(call.headers.get("apikey")).toBe(PUBLIC_KEY);
      expect(call.headers.has("sb-forwarded-for")).toBe(false);
      expect(call.headers.get("authorization")).not.toBe(`Bearer ${SECRET}`);
    }

    for (const path of [
      "otp",
      "verify",
      "recover",
      "factors",
      "factors/factor-1/challenge",
    ]) {
      await forward(`${URL_BASE}/auth/v1/${path}`, {
        method: "POST",
        headers: { apikey: PUBLIC_KEY },
        body: "{}",
      });
    }

    expect(calls).toHaveLength(10);

    for (const call of calls.slice(5)) {
      expect(call.headers.get("apikey")).toBe(SECRET);
      expect(call.headers.get("sb-forwarded-for")).toBe(VISITOR);
    }

    expect(
      vi.mocked(globalThis.fetch).mock.calls.map(([, init]) => init?.redirect),
    ).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "error",
      "error",
      "error",
      "error",
      "error",
    ]);
  });
});

const addressBody = z
  .object({ email: z.string(), email_confirm: z.literal(true) })
  .strict();

describe("AL-2671 N4 2c (rulings D2 and D3): the one address update", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", URL_BASE);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", PUBLIC_KEY);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
    vi.stubEnv("SUPABASE_SECRET_KEY", SECRET);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sets a login's address by the provider's admin update with the secret key, confirmed so the provider sends no mail of its own, forwarding no visitor", async () => {
    const calls = stubProvider(() =>
      json(200, { id: USER_ID, email: "next@example.test" }),
    );

    await expect(
      links.setLoginAddress(USER_ID, "next@example.test"),
    ).resolves.toBe("changed");
    expect(calls).toHaveLength(1);
    const call = calls[0];
    assert.isDefined(call);
    expect(call.method).toBe("PUT");
    expect(call.url).toBe(`${URL_BASE}/auth/v1/admin/users/${USER_ID}`);
    expect(addressBody.parse(call.body)).toEqual({
      email: "next@example.test",
      email_confirm: true,
    });
    expect(call.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(call.headers.get("apikey")).toBe(SECRET);
    expect(call.headers.get("sb-forwarded-for")).toBeNull();
  });

  it("answers taken for an address another login has, refused for any other refusal, and unavailable for an outage or an answer that does not show the change", async () => {
    stubProvider(() =>
      json(422, { code: 422, error_code: "email_exists", msg: "exists" }),
    );
    await expect(
      links.setLoginAddress(USER_ID, "next@example.test"),
    ).resolves.toBe("taken");
    stubProvider(() =>
      json(500, {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "users_email_partial_key"',
      }),
    );
    await expect(
      links.setLoginAddress(USER_ID, "next@example.test"),
    ).resolves.toBe("taken");
    stubProvider(() => json(400, { error_code: "validation_failed" }));
    await expect(
      links.setLoginAddress(USER_ID, "next@example.test"),
    ).resolves.toBe("refused");

    for (const answer of [
      json(503, {}),
      json(500, { code: "57014", message: "canceling statement" }),
      json(401, { message: "Invalid API key" }),
      json(200, { id: USER_ID, email: "old@example.test" }),
      json(200, { id: "another", email: "next@example.test" }),
      json(200, { id: USER_ID }),
    ]) {
      stubProvider(() => answer.clone());
      await expect(
        links.setLoginAddress(USER_ID, "next@example.test"),
      ).resolves.toBe("unavailable");
    }
  });

  it("calls nothing for a login that is not an identifier, or without the key", async () => {
    const calls = stubProvider(() => json(200, {}));
    await expect(
      links.setLoginAddress("../settings", "next@example.test"),
    ).resolves.toBe("refused");
    vi.stubEnv("SUPABASE_SECRET_KEY", "");
    await expect(
      links.setLoginAddress(USER_ID, "next@example.test"),
    ).resolves.toBe("unavailable");
    expect(calls).toEqual([]);
  });
});
