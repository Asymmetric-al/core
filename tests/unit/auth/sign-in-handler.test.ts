import type { Database } from "@asym/database/types";
import { isText } from "../../../packages/auth/guards";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { POST } from "../../../packages/api/src/auth/sign-in";
import { SignInLimitsUnavailableError } from "../../../packages/api/src/identity/sign-in-limits";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

type RpcName = "reserve_sign_in_attempt" | "settle_sign_in_attempt";

type RpcCall = {
  [Name in RpcName]: [Name, Database["public"]["Functions"][Name]["Args"]];
}[RpcName];

const fixture = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  writes: new Array<{ name: string; value: string }>(),
  take: vi.fn<
    typeof import("../../../packages/api/src/identity/sign-in-limits").takeSignInAttempt
  >(),
  settle: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-limits-key");
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Sign-in attempts must reserve and settle a database window independently of the public client's offline password exchange.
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

            default: {
              throw new Error(name);
            }
          }
        },
      };
    },
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The sign-in handler writes through Next's request cookie API. The test needs those writes to compare successful and refused attempts.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({
    getAll: () =>
      Array.from(fixture.cookies, ([name, value]) => ({ name, value })),
    set: (name: string, value: string) => {
      fixture.writes.push({ name, value });
      fixture.cookies.set(name, value);
    },
  }),
}));

const RIGHT = "right sign-in phrase";
const WRONG = "wrong sign-in phrase";

const USER = {
  id: "0f8fa7b5-2d8a-4c9e-9a51-2a4b7d0e8c11",
  aud: "authenticated",
  role: "authenticated",
  email: "known@example.test",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-11-01T00:00:00Z",
};

const PROVIDER_TEXT = /invalid login credentials|email not confirmed/i;

function fakeInstalledPasswordGrant(options: { down?: boolean } = {}) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();

    if (options.down) {
      throw new TypeError("fetch failed");
    }

    if (url.includes("/auth/v1/token?grant_type=password")) {
      const body = z
        .object({ email: z.string(), password: z.string() })
        .parse(JSON.parse(z.string().parse(init?.body)));

      const email = body.email.toLowerCase();

      if (email === "unconfirmed@example.test") {
        return Response.json(
          {
            code: 400,
            error_code: "email_not_confirmed",
            msg: "Email not confirmed",
          },
          { status: 400 },
        );
      }

      if (email === USER.email && body.password === RIGHT) {
        return Response.json({
          access_token: "fixture-access-token",
          token_type: "bearer",
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          refresh_token: "fixture-refresh-token",
          user: USER,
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

    throw new Error(`Unexpected request from Core's sign-in: ${url}`);
  });
}

function signIn(body: unknown, headers?: Record<string, string>) {
  return POST(
    new Request("http://localhost:3000/api/auth/sign-in", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(headers ?? { "x-forwarded-for": "198.51.100.7" }),
      },
      body: isText(body) ? body : JSON.stringify(body),
    }),
  );
}

async function answer(response: Response) {
  return {
    status: response.status,
    body: await response.text(),
    cacheControl: response.headers.get("cache-control"),
  };
}

const WINDOW = "2026-11-28T12:00:00+00:00";

let provider: ReturnType<typeof fakeInstalledPasswordGrant>;
const logged: unknown[][] = [];

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://sign-in-fixture.supabase.co",
    "fixture-anon-key",
  );

  fixture.cookies.clear();
  fixture.writes.length = 0;
  fixture.take
    .mockReset()
    .mockImplementation(
      async (
        key: import("../../../packages/api/src/identity/sign-in-limits").SignInLimitKey,
      ) => ({ ...key, window: WINDOW }),
    );
  fixture.settle.mockReset().mockResolvedValue(undefined);
  provider = fakeInstalledPasswordGrant();
  vi.stubGlobal("fetch", provider);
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

describe("Core's sign-in route (AL-2671 N4 PR 1)", () => {
  it("answers an unknown address, a wrong password, an unconfirmed address and a limited attempt alike, with no provider text and no session", async () => {
    const unknown = await answer(
      await signIn({ email: "nobody@example.test", password: WRONG }),
    );

    const wrong = await answer(
      await signIn({ email: USER.email, password: WRONG }),
    );

    const unconfirmed = await answer(
      await signIn({ email: "unconfirmed@example.test", password: RIGHT }),
    );

    fixture.take.mockResolvedValueOnce(null);

    const limited = await answer(
      await signIn({ email: USER.email, password: RIGHT }),
    );

    expect(wrong).toEqual(unknown);
    expect(unconfirmed).toEqual(unknown);
    expect(limited).toEqual(unknown);
    expect(unknown.status).toBe(401);
    expect(unknown.cacheControl).toContain("no-store");
    expect(unknown.body).not.toMatch(PROVIDER_TEXT);
    expect(JSON.parse(unknown.body)).toMatchObject({ ok: false });
    expect(fixture.writes).toEqual([]);
  });

  it("counts by the account in the provider's normalisation and the client address the platform set", async () => {
    await signIn(
      { email: "  Known@Example.TEST ", password: WRONG },
      { "x-forwarded-for": "198.51.100.7, 10.0.0.1" },
    );
    expect(fixture.take).toHaveBeenCalledWith({
      account: "known@example.test",
      address: "198.51.100.7",
    });
    expect(fixture.settle).toHaveBeenCalledWith(
      {
        account: "known@example.test",
        address: "198.51.100.7",
        window: WINDOW,
      },
      "refused",
    );
  });

  it("a refused password settles its reservation as refused, an unconfirmed address too, so a later clear does not forget it while it waits; a limited attempt never reaches the provider and settles nothing (review of pull request 2875)", async () => {
    await signIn({ email: USER.email, password: WRONG });
    await signIn({ email: "unconfirmed@example.test", password: RIGHT });
    expect(fixture.settle.mock.calls).toEqual([
      [
        { account: USER.email, address: "198.51.100.7", window: WINDOW },
        "refused",
      ],
      [
        {
          account: "unconfirmed@example.test",
          address: "198.51.100.7",
          window: WINDOW,
        },
        "refused",
      ],
    ]);

    fixture.settle.mockClear();
    provider.mockClear();
    fixture.take.mockResolvedValueOnce(null);
    await signIn({ email: USER.email, password: RIGHT });
    expect(provider).not.toHaveBeenCalled();
    expect(fixture.settle).not.toHaveBeenCalled();
  });

  it("settles a reservation the provider answered for itself: a success as accepted, which clears what was refused before it, an unavailable provider as its own failure", async () => {
    await signIn({ email: USER.email, password: RIGHT });
    expect(fixture.settle).toHaveBeenLastCalledWith(
      { account: USER.email, address: "198.51.100.7", window: WINDOW },
      "accepted",
    );
    provider = fakeInstalledPasswordGrant({ down: true });
    vi.stubGlobal("fetch", provider);
    await signIn({ email: USER.email, password: RIGHT });
    expect(fixture.settle).toHaveBeenLastCalledWith(
      { account: USER.email, address: "198.51.100.7", window: WINDOW },
      "provider_failed",
    );
    expect(fixture.settle).toHaveBeenCalledTimes(2);
  });

  it("logs a refusal it could not record with the same countable code, and keeps the one refused answer", async () => {
    fixture.settle.mockRejectedValueOnce(new SignInLimitsUnavailableError());
    const response = await signIn({ email: USER.email, password: WRONG });
    expect(response.status).toBe(401);
    expect(JSON.parse(await response.text())).toMatchObject({
      code: "SIGN_IN_REFUSED",
    });
    expect(JSON.stringify(logged)).toContain("sign_in_release_failed");
  });

  it("gives a reservation back to the window it was taken in (N4 closing round, J3)", async () => {
    const reservation = {
      account: USER.email,
      address: "198.51.100.7",
      window: "2026-11-28T12:00:00+00:00",
    };

    fixture.take.mockResolvedValueOnce(reservation);
    await signIn({ email: USER.email, password: RIGHT });
    expect(fixture.settle).toHaveBeenLastCalledWith(reservation, "accepted");
  });

  it("logs a reservation it could not give back with a countable code, and keeps its answer", async () => {
    fixture.settle.mockRejectedValueOnce(new SignInLimitsUnavailableError());
    const response = await signIn({ email: USER.email, password: RIGHT });
    expect(response.status).toBe(200);
    expect(JSON.stringify(logged)).toContain("sign_in_release_failed");
  });

  it("signs in with the right password: the server sets the session cookie, and the body carries no token", async () => {
    const response = await signIn({ email: USER.email, password: RIGHT });
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(body)).toEqual({ ok: true });
    expect(body).not.toContain("fixture-access-token");
    expect(body).not.toContain("fixture-refresh-token");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(
      fixture.writes.some(({ name }) =>
        name.startsWith("sb-sign-in-fixture-auth-token"),
      ),
    ).toBe(true);
  });

  it.each(["unknown", "[2001:db8::1", "198.51.100.256"])(
    "answers a client address that is not an address (%s) as unavailable, before the limits and the provider (N4 closing round, J4)",
    async (forwarded) => {
      const response = await signIn(
        { email: USER.email, password: RIGHT },
        { "x-forwarded-for": forwarded },
      );

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        code: "SIGN_IN_UNAVAILABLE",
      });
      expect(fixture.take).not.toHaveBeenCalled();
      expect(provider).not.toHaveBeenCalled();
    },
  );

  it("is unavailable, never a pass, without a client address or without its limits; the provider is not called", async () => {
    const noAddress = await signIn({ email: USER.email, password: RIGHT }, {});
    expect(noAddress.status).toBe(503);

    fixture.take.mockRejectedValueOnce(new SignInLimitsUnavailableError());
    const noLimits = await signIn({ email: USER.email, password: RIGHT });
    expect(noLimits.status).toBe(503);

    expect(provider).not.toHaveBeenCalled();
    expect(fixture.writes).toEqual([]);
  });

  it("is unavailable when the provider is", async () => {
    provider = fakeInstalledPasswordGrant({ down: true });
    vi.stubGlobal("fetch", provider);
    const response = await signIn({ email: USER.email, password: RIGHT });
    const body = await response.text();
    expect(response.status).toBe(503);
    expect(body).not.toContain("fetch failed");
  });

  it.each([
    ["2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"],
    ["2001:DB8:1:2:bbbb:cccc:dddd:2", "2001:db8:1:2::/64"],
    ["2001:db8::7", "2001:db8:0:0::/64"],
    ["::ffff:198.51.100.7", "198.51.100.7"],
    ["198.51.100.8", "198.51.100.8"],
  ])(
    "counts the client address %s as %s (an IPv6 client by its /64)",
    async (from, counted) => {
      await signIn(
        { email: USER.email, password: WRONG },
        { "x-forwarded-for": `${from}, 10.0.0.1` },
      );
      expect(fixture.take).toHaveBeenLastCalledWith({
        account: USER.email,
        address: counted,
      });
    },
  );

  it("refuses an address with a letter outside ASCII exactly as an unknown one, before the limits and the provider", async () => {
    const unknown = await answer(
      await signIn({ email: "nobody@example.test", password: WRONG }),
    );

    fixture.take.mockClear();
    provider.mockClear();

    for (const email of [
      "KNOWN@EXAMPLE.TEST".replace("K", "\u0130"),
      `${"\u0130".repeat(300)}@example.test`,
    ]) {
      await expect(
        answer(await signIn({ email, password: RIGHT })),
        email,
      ).resolves.toEqual(unknown);
    }

    expect(fixture.take).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
  });

  it("answers an over-long address 400, like any other malformed body", async () => {
    const response = await signIn({
      email: `${"a".repeat(320)}@example.test`,
      password: RIGHT,
    });

    expect(response.status).toBe(400);
    expect(fixture.take).not.toHaveBeenCalled();
  });

  it("refuses a body without an email and a password, and a body that is not JSON", async () => {
    expect((await signIn({ email: USER.email })).status).toBe(400);
    expect((await signIn({ email: "", password: RIGHT })).status).toBe(400);
    expect((await signIn({ email: USER.email, password: 7 })).status).toBe(400);
    expect((await signIn("not json")).status).toBe(400);
    expect(fixture.take).not.toHaveBeenCalled();
  });

  it("never writes the password to a log, whatever the outcome", async () => {
    await signIn({ email: USER.email, password: WRONG });
    await signIn({ email: USER.email, password: RIGHT });
    fixture.take.mockRejectedValueOnce(new SignInLimitsUnavailableError());
    await signIn({ email: USER.email, password: RIGHT });
    fixture.settle.mockRejectedValueOnce(new SignInLimitsUnavailableError());
    await signIn({ email: USER.email, password: RIGHT });
    provider = fakeInstalledPasswordGrant({ down: true });
    vi.stubGlobal("fetch", provider);
    await signIn({ email: USER.email, password: RIGHT });

    const text = JSON.stringify(logged.map((args) => args.map(String)));
    expect(text).not.toContain(RIGHT);
    expect(text).not.toContain(WRONG);
    expect(text).not.toContain("fixture-access-token");
  });
});

describe("the provider sign-in call carries the visitor address (N4 2a, invariant 9)", () => {
  const grant = () => {
    const call = provider.mock.calls.find(([input]) =>
      String(input instanceof Request ? input.url : input).includes(
        "grant_type=password",
      ),
    );

    assert.isDefined(call);

    return new Headers(call[1]?.headers);
  };

  it("forwards the visitor address with the secret key when the key is set", async () => {
    vi.stubEnv("SUPABASE_SECRET_KEY", "sb_secret_fixture");

    try {
      const response = await signIn({ email: USER.email, password: RIGHT });
      expect(response.status).toBe(200);
      const headers = grant();
      expect(headers.get("sb-forwarded-for")).toBe("198.51.100.7");
      expect(headers.get("apikey")).toBe("sb_secret_fixture");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("forwards nothing without the key", async () => {
    const response = await signIn({ email: USER.email, password: RIGHT });
    expect(response.status).toBe(200);
    const headers = grant();
    expect(headers.has("sb-forwarded-for")).toBe(false);
    expect(headers.get("apikey")).toBe("fixture-anon-key");
  });
});
