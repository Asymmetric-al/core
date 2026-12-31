import {
  stubIdentityRequests,
  ExpectedOutageError,
} from "./identity-transport";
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
import { recoveryProducer } from "../../../packages/api/src/auth/doorway-recovery";
import {
  landingDigest,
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
  sets: new Array<{
    name: string;
    value: string;
    options?: Partial<
      import("next/dist/compiled/@edge-runtime/cookies").ResponseCookie
    >;
  }>(),
  open: vi.fn<
    typeof import("../../../packages/api/src/identity/protected-links").openProtectedLanding
  >(),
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
  host: "localhost:3000",
  proto: "http",
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The recovery checks need each raw cookie write including secure false and epoch expiry before Next serializes and combines cookie values.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => Array.from(h.jar, ([name, value]) => ({ name, value })),
    set: (
      name: string,
      value: string,
      options?: Partial<
        import("next/dist/compiled/@edge-runtime/cookies").ResponseCookie
      >,
    ) => {
      h.sets.push({ name, value, options });

      if (value) {
        h.jar.set(name, value);
      } else {
        h.jar.delete(name);
      }
    },
  }),
  headers: async () =>
    new Headers({ host: h.host, "x-forwarded-proto": h.proto }),
}));

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const SELECTOR = "s".repeat(43);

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

const LINK = {
  tenantId: TENANT,
  nameGeneration: 7,
  surface: "staff",
  kind: "recovery",
  selector: SELECTOR,
};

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

function provider(
  options: {
    saveRefusal?: string;
    who?: typeof USER;
    mailbox?: string;
    userOutageOn?: number;
    logoutFails?: boolean;
    signInFails?: boolean;
  } = {},
) {
  const calls: Call[] = [];
  const who = options.who ?? USER;
  let userReads = 0;
  stubIdentityRequests(
    {
      openProtectedLanding: h.open,
      confirmProtectedLanding: h.confirm,
      stashProtectedLandingSession: h.stash,
      consumeProtectedLanding: h.consume,
      advanceLoginLinkEpoch: h.advance,
    },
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

      if (new URL(url).origin !== "https://doorway-fixture.supabase.co") {
        throw new Error("Unexpected auth host");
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

        if (result === "unavailable" || result === "busy") {
          return Response.json({}, { status: 503 });
        }

        return Response.json({
          access_token: result.accessToken,
          refresh_token: result.refreshToken,
          user: { id: result.userId },
        });
      }

      if (url.endsWith("/rest/v1/rpc/own_login_mailbox")) {
        return options.mailbox === undefined
          ? Response.json({ message: "down" }, { status: 503 })
          : Response.json(options.mailbox);
      }

      if (url.endsWith("/auth/v1/user") && call.method === "GET") {
        userReads += 1;

        if (userReads === options.userOutageOn) {
          return Response.json({ message: "down" }, { status: 503 });
        }

        return Response.json(who);
      }

      if (url.endsWith("/auth/v1/user") && call.method === "PUT") {
        if (options.saveRefusal) {
          return Response.json(
            { code: 422, error_code: options.saveRefusal, msg: "refused" },
            { status: 422 },
          );
        }

        return Response.json(who);
      }

      if (
        new URL(url).pathname === "/auth/v1/logout" &&
        call.method === "POST"
      ) {
        return options.logoutFails
          ? Response.json({ message: "down" }, { status: 503 })
          : new Response(null, { status: 204 });
      }

      if (
        url ===
          "https://doorway-fixture.supabase.co/auth/v1/token?grant_type=password" &&
        call.method === "POST"
      ) {
        return options.signInFails
          ? Response.json({ message: "down" }, { status: 503 })
          : Response.json({
              access_token: jwt("password"),
              token_type: "bearer",
              expires_in: 3600,
              expires_at: now() + 3600,
              refresh_token: "fresh",
              user: who,
            });
      }

      unexpected.push(url);
      throw new Error("Unexpected auth provider request");
    }),
    "clear",
  );

  return calls;
}

function context(landingId: string) {
  return {
    request: new Request("https://a.example.test/admin/auth/link/x", {
      method: "POST",
      headers: { "x-asym-front-visitor": "198.51.100.40" },
    }),
    selector: SELECTOR,
    path: "/admin/auth/link/sss",
    recoveryPath: "/admin/forgot-password",
    tenantId: TENANT,
    nameGeneration: 7,
    surface: "staff" as const,
    landingId,
    csrf: "c".repeat(43),
  };
}

const keyOf = (landing: string) => ({
  selector: SELECTOR,
  surface: "staff",
  landingDigest: landingDigest(landing),
  nameGeneration: 7,
});

const form = (password: string) =>
  new URLSearchParams({ step: "password", password });

type SealedOpening = {
  status: "sealed";
  awaitsConfirmation: boolean;
  recipientUserId: string;
  sealed: Buffer;
};

const sealedFor = (landing: string): SealedOpening => ({
  status: "sealed",
  awaitsConfirmation: false,
  recipientUserId: USER.id,
  sealed: sealWithLanding(HASH, landing, LINK),
});

const session = () => ({
  accessToken: jwt("otp"),
  refreshToken: "otp-refresh",
  userId: USER.id,
});

const landingCleared = (response: Response) =>
  response.headers
    .getSetCookie()
    .some((cookie) => cookie.startsWith("asym_landing=;"));

const authCookies = () =>
  [...h.jar.keys()].filter((name) => name.includes("auth-token"));

function holdSession(method: string, name = "sb-doorway-fixture-auth-token") {
  const held = {
    access_token: jwt(method),
    token_type: "bearer",
    expires_in: 3600,
    expires_at: now() + 3600,
    refresh_token: "held-refresh",
    user: USER,
  };

  h.jar.set(
    name,
    `base64-${Buffer.from(JSON.stringify(held)).toString("base64url")}`,
  );
}

const recoverySession = () => ({ ...session(), accessToken: jwt("recovery") });

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://doorway-fixture.supabase.co",
    "fixture-anon-key",
  );

  vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-provider-key");
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  h.jar.clear();
  h.sets.length = 0;
  h.host = "localhost:3000";
  h.proto = "http";

  for (const fn of [
    h.open,
    h.confirm,
    h.consume,
    h.advance,
    h.redeem,
    h.clear,
  ]) {
    fn.mockReset();
  }

  h.confirm.mockResolvedValue(true);
  h.stash.mockResolvedValue(true);
  h.consume.mockResolvedValue(true);
  h.advance.mockResolvedValue(undefined);

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllEnvs();

  vi.restoreAllMocks();
  assert.deepEqual(unexpected.splice(0), []);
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
      await expect(response.text()).resolves.toContain('name="password"');
    }

    expect(h.open).not.toHaveBeenCalled();
  });

  it("redeems the provider token only now, confirms the landing once its session stands, saves the typed password through that session, uses the landing once and signs the person in afresh on the asked surface", async () => {
    const calls = provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    const redeemed = session();
    h.redeem.mockResolvedValue(redeemed);

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    const firstCall = h.open.mock.calls[0];
    assert.isDefined(firstCall);
    const key = firstCall[0];
    expect(key).toMatchObject({
      selector: SELECTOR,
      surface: "staff",
      nameGeneration: 7,
    });
    expect(key.landingDigest.equals(landingDigest(landing))).toBe(true);
    expect(h.redeem).toHaveBeenCalledWith("recovery", HASH, "198.51.100.40");
    expect(h.confirm).toHaveBeenCalledWith(keyOf(landing), "recovery", USER.id);
    const save = calls.find((c) => c.method === "PUT");
    assert.isDefined(save);
    expect(save.auth, "the save rides the redeemed session").toBe(
      `Bearer ${redeemed.accessToken}`,
    );
    expect(JSON.parse(save.body)).toMatchObject({
      password: "a long new phrase",
    });
    expect(h.consume).toHaveBeenCalledWith(keyOf(landing), "recovery", USER.id);
    expect(h.advance).not.toHaveBeenCalled();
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

  it("with the switch off, a staff member's completed recovery lands on Mission Control's own home, never the donor portal's (AL-2671)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    vi.stubEnv("CORE_APP_BASE_PATH", "");
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValue(session());

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/");
  });

  it("marks the shared origin's session change when the landing step signs the person in, so an earlier session's clipboard is cleared (N4 2b)", async () => {
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValue(session());

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(303);

    const marker = response.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("asym_clipboard_reset=1;"));

    expect(marker).toBeDefined();
    expect(marker).toContain("Path=/;");
    expect(marker).not.toMatch(/HttpOnly/i);
  });

  it("asks again with the provider's true reason when it refuses the password, and uses nothing", async () => {
    provider({ saveRefusal: "same_password" });
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValue(session());

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(422);
    await expect(response.text()).resolves.toContain(
      "Choose a password you haven’t used here.",
    );
    expect(h.consume).not.toHaveBeenCalled();
  });

  it("answers a password the provider refuses with no session in the browser and the landing kept (fix round F1)", async () => {
    provider({ saveRefusal: "weak_password" });
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValue(session());

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(422);
    expect(authCookies()).toEqual([]);
    expect(
      response.headers
        .getSetCookie()
        .filter((cookie) => /^sb-.*auth-token/.test(cookie)),
    ).toEqual([]);
    expect(landingCleared(response)).toBe(false);
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it("refuses a landing whose provider token is no longer good, that names someone else, or whose seal belongs to another link, and confirms nothing", async () => {
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValueOnce("refused");

    const expired = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(expired.status).toBe(410);
    h.redeem.mockResolvedValueOnce({
      ...session(),
      userId: "9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a",
    });

    const someoneElse = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(someoneElse.status).toBe(410);
    h.open.mockResolvedValue({
      status: "sealed",
      awaitsConfirmation: false,
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing, {
        ...LINK,
        surface: "missionary",
      }),
    });

    const elsewhere = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(elsewhere.status).toBe(410);
    expect(h.redeem).toHaveBeenCalledTimes(2);
    expect(h.confirm).not.toHaveBeenCalled();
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

describe("AL-2671 N4 2a fix round F4: an outage is truthful and can be tried again, and nothing after the save leaves a recovery session behind", () => {
  it("answers a provider outage while redeeming the token with 503, keeps the landing and confirms nothing, and the same landing then succeeds", async () => {
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValueOnce("unavailable");

    const down = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(down.status).toBe(503);
    expect(landingCleared(down)).toBe(false);
    expect(h.confirm).not.toHaveBeenCalled();
    h.redeem.mockResolvedValueOnce(session());

    const retried = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(retried.status).toBe(303);
    expect(h.confirm).toHaveBeenCalledOnce();
  });

  it("answers an outage while reading the person with 503 and keeps the landing cookie, never 410", async () => {
    provider({ userOutageOn: 2 });
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValue(session());

    const down = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(down.status).toBe(503);
    expect(landingCleared(down)).toBe(false);
    expect(h.consume).not.toHaveBeenCalled();
  });

  it("after the save, a failing landing use, a failing sign-out and a failing sign-in still end the recovery session, clear the landing, advance the epoch and send the person to sign in with the saved password (item 39)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    provider({ logoutFails: true, signInFails: true });
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValue(session());
    h.consume.mockRejectedValue(new ExpectedOutageError("store down"));
    h.clear.mockRejectedValue(new ExpectedOutageError("limits down"));

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toContain("Your password is saved");
    expect(landingCleared(response)).toBe(true);
    expect(h.advance).toHaveBeenCalledWith(USER.id);
    expect(authCookies()).toEqual([]);
    expect(error).toHaveBeenCalledWith("[auth] recovery_landing_not_consumed");
    expect(error).toHaveBeenCalledWith("[auth] recovery_session_not_ended");
  });

  it("after the save, a landing the records no longer use still advances the epoch", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValue(session());
    h.consume.mockResolvedValue(false);

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(303);
    expect(h.advance).toHaveBeenCalledWith(USER.id);
  });
});

describe("AL-2671 N4 2a fix round 2 (R1): a recovery session never outlives a refusal, and a confirmation outage can be tried again", () => {
  it("ends the verified session it just made when the landing cannot be confirmed after the save, and answers 410 with no session in the browser (fix round F1: the save comes first; base: nothing was saved)", async () => {
    const calls = provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    const verified = recoverySession();
    h.redeem.mockResolvedValue(verified);
    h.confirm.mockResolvedValue(false);

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(410);
    expect(landingCleared(response)).toBe(true);
    expect(authCookies()).toEqual([]);
    expect(
      calls.filter((c) => c.url.includes("/auth/v1/logout")).map((c) => c.auth),
    ).toContain(`Bearer ${verified.accessToken}`);
    expect(calls.some((c) => c.method === "PUT")).toBe(true);
  });

  it("once the provider has taken the new password, a landing the records refuse at confirmation (link replaced or landing expired meanwhile) still advances the login's epoch, so every earlier link ends, and the person reads 410 (confirmation N1)", async () => {
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValue(recoverySession());
    h.confirm.mockResolvedValue(false);

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(410);
    expect(h.advance).toHaveBeenCalledWith(USER.id);
    expect(h.consume).not.toHaveBeenCalled();
  });

  it("a password the provider refuses advances no epoch: nothing was taken (confirmation N1, guard)", async () => {
    provider({ saveRefusal: "weak_password" });
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValue(session());

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(422);
    expect(h.advance).not.toHaveBeenCalled();
  });

  it("after the save, a confirmation outage ends the landing by the epoch and still signs the person in, saving once (fix round F1: the confirmation follows the save; base: 503 and a retry on the held session)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const calls = provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValue(recoverySession());
    h.confirm.mockRejectedValueOnce(new ExpectedOutageError("store down"));

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(303);
    expect(landingCleared(response)).toBe(true);
    expect(h.advance).toHaveBeenCalledWith(USER.id);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
  });

  it("never lets a session that is not a recovery session stand in for the link's token (guard)", async () => {
    provider();
    holdSession("password");
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValue(recoverySession());

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(303);
    expect(h.redeem).toHaveBeenCalledOnce();
  });

  it("clears the auth cookies itself, with both Max-Age=0 and an expiry at the epoch, when ending a recovery session the browser already held throws (D-18, AL-2671 N6 PR 1: the clear now carries the one module's attributes, HttpOnly and SameSite=Lax, and no Secure on loopback HTTP)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { AuthClient } = await import("@supabase/supabase-js");
    vi.spyOn(AuthClient.prototype, "signOut").mockRejectedValue(
      new Error("sign-out failed"),
    );
    provider();
    holdSession("recovery");
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.confirm.mockResolvedValue(false);

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(410);
    expect(h.redeem).not.toHaveBeenCalled();
    expect(h.sets).toContainEqual({
      name: "sb-doorway-fixture-auth-token",
      value: "",
      options: {
        path: "/",
        sameSite: "lax",
        httpOnly: true,
        secure: false,
        maxAge: 0,
        expires: new Date(0),
      },
    });
    expect(authCookies()).toEqual([]);
  });
});

describe("AL-2671 N6 PR 1, invariant 2: the doorway's clearer takes the session cookie from the one module", () => {
  it("over HTTPS, the not-ended path removes the host-only __Host- session cookie and the tab signal with Secure, Path=/ and Max-Age=0, and keeps the doorway's own cookies", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { AuthClient } = await import("@supabase/supabase-js");
    vi.spyOn(AuthClient.prototype, "signOut").mockRejectedValue(
      new Error("sign-out failed"),
    );
    h.host = "a.example.test";
    h.proto = "https";
    provider();
    holdSession("recovery", "__Host-sb-doorway-fixture-auth-token");
    h.jar.set("__Host-asym-session", "signal");
    h.jar.set("asym_doorway_csrf", "c".repeat(43));
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.confirm.mockResolvedValue(false);

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(410);
    expect(h.sets).toContainEqual({
      name: "__Host-sb-doorway-fixture-auth-token",
      value: "",
      options: {
        path: "/",
        sameSite: "lax",
        httpOnly: true,
        secure: true,
        maxAge: 0,
        expires: new Date(0),
      },
    });
    expect(h.sets).toContainEqual({
      name: "__Host-asym-session",
      value: "",
      options: {
        path: "/",
        sameSite: "lax",
        httpOnly: false,
        secure: true,
        maxAge: 0,
        expires: new Date(0),
      },
    });
    expect(authCookies()).toEqual([]);
    expect(h.jar.has("__Host-asym-session")).toBe(false);
    expect(h.jar.get("asym_doorway_csrf")).toBe("c".repeat(43));
  });
});

describe("AL-2671 N4 2b (issue 2877 item 22): a verified session survives a failed session write", () => {
  it("stashes the verified session under the landing before writing it; when the write fails it answers 503, and the retry uses the stash without the spent token and lands", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    provider({ userOutageOn: 1 });
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedFor(landing));
    h.redeem.mockResolvedValue(recoverySession());

    const down = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(down.status).toBe(503);
    expect(landingCleared(down)).toBe(false);
    expect(h.stash).toHaveBeenCalledOnce();
    const firstCall1 = h.stash.mock.calls[0];
    assert.isDefined(firstCall1);
    const [key, kind, recipient, stashed] = firstCall1;
    expect(key.landingDigest.equals(landingDigest(landing))).toBe(true);
    expect([kind, recipient]).toEqual(["recovery", USER.id]);
    expect(stashed.indexOf(Buffer.from("otp-refresh"))).toBe(-1);
    expect(h.confirm).not.toHaveBeenCalled();

    provider();
    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: stashed,
    });

    const retried = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(retried.status).toBe(303);
    expect(h.redeem).toHaveBeenCalledOnce();
    expect(h.confirm).toHaveBeenCalledOnce();
  });

  it("refuses a stashed session sealed for another link", async () => {
    provider();
    const landing = newLandingId();

    const { sealWithLanding: seal } =
      await import("../../../packages/api/src/auth/link-seal");

    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: seal(
        JSON.stringify({ access_token: "a", refresh_token: "r" }),
        landing,
        { ...LINK, selector: "x".repeat(43) },
      ),
    });

    const response = await recoveryProducer.act(
      context(landing),
      form("a long new phrase"),
    );

    expect(response.status).toBe(410);
    expect(h.confirm).not.toHaveBeenCalled();
  });
});

describe("the password of a donor with a separate login, after a recovery link (AL-2671)", () => {
  const MAILBOX = "donor@example.test";

  const LOGIN = {
    ...USER,
    email: `${"6".repeat(32)}@donor-login.invalid`,
  };

  it.each(["the link's own session", "a recovery session already held"])(
    "signs in again at the login's address and clears the mailbox's tries, from %s",
    async (from) => {
      const calls = provider({ who: LOGIN, mailbox: MAILBOX });
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedFor(landing));
      h.redeem.mockResolvedValue(session());

      if (from === "a recovery session already held") {
        holdSession("recovery");
      }

      const response = await recoveryProducer.act(
        context(landing),
        form("a long new phrase"),
      );

      expect(response.status).toBe(303);
      expect(h.clear).toHaveBeenCalledExactlyOnceWith(MAILBOX);

      const again = calls.find((call) => call.url.includes("/token?"));
      expect(again?.body).toContain(LOGIN.email);
    },
  );

  it.each(["the link's own session", "a recovery session already held"])(
    "saves nothing and keeps the landing while the mailbox cannot be read, from %s",
    async (from) => {
      const calls = provider({ who: LOGIN });
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedFor(landing));
      h.redeem.mockResolvedValue(session());

      if (from === "a recovery session already held") {
        holdSession("recovery");
      }

      const response = await recoveryProducer.act(
        context(landing),
        form("a long new phrase"),
      );

      expect(response.status).toBe(503);
      expect(landingCleared(response)).toBe(false);
      expect(calls.some(({ method }) => method === "PUT")).toBe(false);
      expect(h.confirm).not.toHaveBeenCalled();
    },
  );
});
