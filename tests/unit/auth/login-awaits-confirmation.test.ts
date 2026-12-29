import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  confirmedLoginAddress,
  loginAwaitsConfirmation,
} from "../../../packages/api/src/auth/auth-links";

const URL_BASE = "https://links-fixture.supabase.co";
const SECRET = "sb_secret_links-fixture-secret";
const USER = "4a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const OTHER = "7b0e4c1a-9d2f-4e6b-8a3c-5f1d2e0b9a47";

const provider = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", URL_BASE);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fixture-publishable-key");
  vi.stubEnv("SUPABASE_SECRET_KEY", SECRET);
  provider.mockReset();
  vi.stubGlobal("fetch", provider);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("AL-2671 R49b (FR-110): whether a login still awaits its confirmation", () => {
  it("reads the one login with the secret key, in a GET that carries no body and no visitor and does not wait for ever", async () => {
    provider.mockResolvedValue(Response.json({ id: USER }));
    await loginAwaitsConfirmation(USER);
    expect(provider).toHaveBeenCalledOnce();
    const call = provider.mock.calls[0];
    assert.isDefined(call);
    const [url, init] = call;
    expect(url).toBe(`${URL_BASE}/auth/v1/admin/users/${USER}`);
    assert.isDefined(init);
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(init.headers);
    expect(headers.get("apikey")).toBe(SECRET);
    expect(headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(headers.has("content-type")).toBe(false);
    expect(headers.has("sb-forwarded-for")).toBe(false);
  });

  it.each([
    ["a time", { email_confirmed_at: "2026-11-01T00:00:00Z" }, false],
    ["null", { email_confirmed_at: null }, true],
    ["nothing", {}, true],
  ] as const)(
    "answers from a confirmation of %s",
    async (_what, confirmation, awaits) => {
      provider.mockResolvedValue(
        Response.json({ id: USER, email: "a@example.test", ...confirmation }),
      );
      await expect(loginAwaitsConfirmation(USER)).resolves.toBe(awaits);
    },
  );

  it.each([400, 401, 403, 404, 422, 429, 500, 503])(
    "is unavailable on a %i, whatever the body says",
    async (status) => {
      provider.mockResolvedValue(Response.json({ id: USER }, { status }));
      await expect(loginAwaitsConfirmation(USER)).resolves.toBe("unavailable");
    },
  );

  it.each([
    ["another login", { id: OTHER }],
    ["no login", {}],
    ["a confirmation that is not a time", { id: USER, email_confirmed_at: 7 }],
    ["an empty confirmation", { id: USER, email_confirmed_at: "" }],
    ["a list", [{ id: USER }]],
  ])("is unavailable when a 200 answers %s", async (_what, body) => {
    provider.mockResolvedValue(Response.json(body));
    await expect(loginAwaitsConfirmation(USER)).resolves.toBe("unavailable");
  });

  it("is unavailable when a 200 is not JSON, or the provider answers too late or not at all", async () => {
    provider.mockResolvedValueOnce(new Response("<html>"));
    await expect(loginAwaitsConfirmation(USER)).resolves.toBe("unavailable");
    provider.mockRejectedValueOnce(new DOMException("late", "TimeoutError"));
    await expect(loginAwaitsConfirmation(USER)).resolves.toBe("unavailable");
    provider.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(loginAwaitsConfirmation(USER)).resolves.toBe("unavailable");
  });

  it("asks nothing for an id that is not a login's, or without the key", async () => {
    for (const id of ["", "..", `${USER}/factors`, USER.toUpperCase()]) {
      await expect(loginAwaitsConfirmation(id)).resolves.toBe("unavailable");
    }

    vi.stubEnv("SUPABASE_SECRET_KEY", "");
    await expect(loginAwaitsConfirmation(USER)).resolves.toBe("unavailable");
    expect(provider).not.toHaveBeenCalled();
  });
});

describe("AL-2671 FR-114: the address a login has confirmed", () => {
  it.each([
    [
      "its address once confirmed",
      { email: "a@example.test", email_confirmed_at: "2026-11-01T00:00:00Z" },
      "a@example.test",
    ],
    [
      "nothing while it is unconfirmed",
      { email: "a@example.test", email_confirmed_at: null },
      null,
    ],
    [
      "nothing without an address",
      { email_confirmed_at: "2026-11-01T00:00:00Z" },
      null,
    ],
  ] as const)("is %s", async (_what, login, address) => {
    provider.mockResolvedValue(Response.json({ id: USER, ...login }));
    await expect(confirmedLoginAddress(USER)).resolves.toEqual({
      email: address,
    });
  });

  it("is unavailable when the provider fails or answers another login", async () => {
    provider.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await expect(confirmedLoginAddress(USER)).resolves.toBe("unavailable");
    provider.mockResolvedValueOnce(
      Response.json({
        id: OTHER,
        email: "b@example.test",
        email_confirmed_at: "2026-11-01T00:00:00Z",
      }),
    );
    await expect(confirmedLoginAddress(USER)).resolves.toBe("unavailable");
  });
});
