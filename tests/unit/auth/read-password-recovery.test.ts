import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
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
  readPasswordRecovery,
  requireAnonymousVisitor,
} from "../../../packages/auth/auth-screen";

const auth = vi.hoisted(() => ({ getClaims: vi.fn(), getUser: vi.fn() }));
const createServerClient = vi.hoisted(() => vi.fn(() => ({ auth })));

const connection = vi.hoisted(() =>
  vi.fn(async (): Promise<void> => undefined),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The anonymous gate checks client construction order relative to connection() and the first user read, which transport alone cannot observe.
vi.mock("@supabase/ssr", () => ({ createServerClient }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Recovery reads require a local request host and empty cookie store even when the deferred connection is released outside a Next request.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({ getAll: () => [] }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The test deliberately suspends connection() to prove that client creation and the recovery clock wait for a request.
vi.mock("next/server", () => ({ connection }));

const NOW_MS = 1_800_000_000_000;
const NOW = NOW_MS / 1000;

beforeEach(() => {
  stubSupabasePublicEnv();
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("reading a password recovery session", () => {
  it("returns the address of a session the recovery link just created", async () => {
    auth.getClaims.mockResolvedValue({
      data: {
        claims: {
          email: "recover@example.com",
          amr: [{ method: "recovery", timestamp: NOW - 30 }],
        },
      },
      error: null,
    });

    // The time left goes to the screen, which refuses to save after it
    // (council round 2, B2).
    await expect(readPasswordRecovery()).resolves.toEqual({
      email: "recover@example.com",
      secondsLeft: 60 * 60 - 30,
    });
  });

  it("waits for a request before reading the session and the clock", async () => {
    auth.getClaims.mockResolvedValue({ data: null, error: null });
    await readPasswordRecovery();
    expect(connection).toHaveBeenCalledOnce();
    const callOrder = auth.getClaims.mock.invocationCallOrder[0];
    assert.isDefined(callOrder);
    expect(connection.mock.invocationCallOrder[0]).toBeLessThan(callOrder);
  });

  it("refuses an ordinary signed-in session, which must give its current password", async () => {
    auth.getClaims.mockResolvedValue({
      data: {
        claims: {
          email: "signed-in@example.com",
          amr: [{ method: "password", timestamp: NOW - 30 }],
        },
      },
      error: null,
    });

    await expect(readPasswordRecovery()).resolves.toBeNull();
  });

  it("accepts a sign-in by mail only where the caller names it (AL-2671)", async () => {
    auth.getClaims.mockResolvedValue({
      data: {
        claims: {
          email: "mailed@example.com",
          amr: [{ method: "otp", timestamp: NOW - 30 }],
        },
      },
      error: null,
    });

    await expect(readPasswordRecovery()).resolves.toBeNull();
    await expect(readPasswordRecovery(["recovery", "otp"])).resolves.toEqual({
      email: "mailed@example.com",
      secondsLeft: 60 * 60 - 30,
    });
  });

  it.each([
    ["no session", { data: null, error: null }],
    [
      "a token that fails verification",
      {
        data: null,
        error: Object.assign(new Error("Invalid JWT signature"), {
          name: "AuthInvalidJwtError",
          status: 400,
        }),
      },
    ],
    [
      "a token the provider refuses",
      {
        data: null,
        error: { name: "AuthApiError", status: 403, code: "bad_jwt" },
      },
    ],
  ])("refuses %s", async (_label, result) => {
    auth.getClaims.mockResolvedValue(result);
    await expect(readPasswordRecovery()).resolves.toBeNull();
  });

  it.each([
    [
      "a fetch that never arrived",
      { name: "AuthRetryableFetchError", status: 0 },
    ],
    ["a gateway failure", { name: "AuthRetryableFetchError", status: 503 }],
    ["the provider's own failure", { name: "AuthApiError", status: 500 }],
    [
      "a time-out the provider answers (408)",
      { name: "AuthApiError", status: 408, code: "request_timeout" },
    ],
  ])(
    "answers unavailable, never expired, when the provider could not be reached: %s (N4 1b, issue 2877 item 8)",
    async (_label, error) => {
      auth.getClaims.mockResolvedValue({ data: null, error });
      await expect(readPasswordRecovery()).resolves.toBe("unavailable");
    },
  );
});

describe("requiring an anonymous visitor", () => {
  it("awaits connection() before creating the Supabase client and reading the session", async () => {
    let releaseConnection!: () => void;
    connection.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseConnection = resolve;
        }),
    );
    auth.getUser.mockResolvedValue({ data: { user: null }, error: null });

    const pending = requireAnonymousVisitor({ appId: "admin" });
    await Promise.resolve();
    await Promise.resolve();

    expect(connection).toHaveBeenCalledOnce();
    expect(createServerClient).not.toHaveBeenCalled();
    expect(auth.getUser).not.toHaveBeenCalled();

    releaseConnection();
    await expect(pending).resolves.toEqual({
      nextPath: null,
      endReason: null,
    });
    expect(createServerClient).toHaveBeenCalledWith(
      "https://example.supabase.co",
      "anon-key",
      expect.objectContaining({ global: { headers: {} } }),
    );
    const callOrder1 = createServerClient.mock.invocationCallOrder[0];
    assert.isDefined(callOrder1);
    expect(connection.mock.invocationCallOrder[0]).toBeLessThan(callOrder1);
    const callOrder2 = auth.getUser.mock.invocationCallOrder[0];
    assert.isDefined(callOrder2);
    expect(createServerClient.mock.invocationCallOrder[0]).toBeLessThan(
      callOrder2,
    );
  });

  it("returns a safe next path for an anonymous visitor and drops unsafe targets", async () => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error: null });

    await expect(
      requireAnonymousVisitor({
        appId: "admin",
        searchParams: { next: "/settings/eve" },
      }),
    ).resolves.toEqual({ nextPath: "/settings/eve", endReason: null });

    await expect(
      requireAnonymousVisitor({
        appId: "admin",
        searchParams: { next: ["https://evil.example/steal"] },
      }),
    ).resolves.toEqual({ nextPath: null, endReason: null });
  });

  it.each([
    ["expired", "expired"],
    ["signed_out", "signed_out"],
    ["revoked", null],
    ["<b>Call us</b>", null],
    [undefined, null],
  ])("reads the reason %s for the sign-in page as %s", async (reason, told) => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error: null });

    await expect(
      requireAnonymousVisitor({ appId: "admin", searchParams: { reason } }),
    ).resolves.toEqual({ nextPath: null, endReason: told });
  });

  it("redirects a signed-in visitor to a safe next path or the app default", async () => {
    auth.getUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });

    const requested = requireAnonymousVisitor({
      appId: "admin",
      searchParams: { next: "/settings/eve" },
    });

    await expect(requested).rejects.toThrow("NEXT_REDIRECT");
    await expect(requested).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/settings/eve;307;",
    });

    const fallback = requireAnonymousVisitor({ appId: "admin" });

    await expect(fallback).rejects.toThrow("NEXT_REDIRECT");
    await expect(fallback).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/;307;",
    });
  });
});
