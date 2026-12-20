import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { signInAccountKey } from "../../../packages/api/src/auth/sign-in-answers";
import {
  clearSignInAccount,
  settleSignInAttempt,
  SignInLimitsUnavailableError,
  takeSignInAttempt,
} from "../../../packages/api/src/identity/sign-in-limits";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-admin-key");
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Reservation tests verify the privileged key before any RPC and replay the database's blank-key refusals without opening a sign-in window.
vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, key: string) => {
    if (key !== "fixture-admin-key") {
      throw new Error("Unexpected database client");
    }

    return { rpc: admin.rpc };
  },
}));

const admin = vi.hoisted(() => ({
  rpc: vi.fn(),
}));

const WINDOW = "2026-11-28T12:00:00+00:00";

function databaseRpcRefusingBlankKeys(answer: string | null) {
  return async (
    name: string,
    args: { p_account?: string; p_address?: string },
  ) => {
    const account = (args.p_account ?? "").trim();
    const address = (args.p_address ?? "").trim();
    const needsAddress = name !== "clear_sign_in_account";

    if (
      !account ||
      account.length > 320 ||
      (needsAddress && (!address || address.length > 100))
    ) {
      return {
        data: null,
        error: { code: "22023", message: "sign_in_account_required" },
      };
    }

    if (name === "reserve_sign_in_attempt") {
      return { data: answer, error: null };
    }

    return { data: null, error: null };
  };
}

beforeEach(() => {
  admin.rpc.mockReset();
});

afterEach(() => vi.unstubAllEnvs());

describe("Core's sign-in limits adapter (AL-2671 N4 PR 1)", () => {
  it("keys the account by the address in the provider's normalisation: trimmed, case folded, non-ASCII capitals included", () => {
    expect(signInAccountKey("  Mixed.Case@Example.TEST ")).toBe(
      "mixed.case@example.test",
    );
    expect(signInAccountKey("ÉCOLE.Ünique@Example.test")).toBe(
      "école.ünique@example.test",
    );
    expect(signInAccountKey("école.ünique@example.test")).toBe(
      signInAccountKey("ÉCOLE.ÜNIQUE@EXAMPLE.TEST"),
    );
  });

  it("asks the database to reserve an attempt in flight, by account and client address, before it may go to the provider", async () => {
    admin.rpc.mockImplementation(databaseRpcRefusingBlankKeys(WINDOW));
    await expect(
      takeSignInAttempt({
        account: "known@example.test",
        address: "198.51.100.7",
      }),
    ).resolves.toEqual({
      account: "known@example.test",
      address: "198.51.100.7",
      window: WINDOW,
    });
    expect(admin.rpc).toHaveBeenCalledWith("reserve_sign_in_attempt", {
      p_account: "known@example.test",
      p_address: "198.51.100.7",
    });

    admin.rpc.mockImplementation(databaseRpcRefusingBlankKeys(null));
    await expect(
      takeSignInAttempt({
        account: "known@example.test",
        address: "198.51.100.7",
      }),
    ).resolves.toBeNull();
  });

  it("settles a reservation by the provider's answer: accepted, refused, or the provider's own failure (review of pull request 2875)", async () => {
    admin.rpc.mockImplementation(databaseRpcRefusingBlankKeys(WINDOW));

    const reservation = {
      account: "known@example.test",
      address: "198.51.100.7",
      window: WINDOW,
    };

    for (const outcome of ["accepted", "refused", "provider_failed"] as const) {
      await settleSignInAttempt(reservation, outcome);
      expect(admin.rpc).toHaveBeenLastCalledWith("settle_sign_in_attempt", {
        p_account: "known@example.test",
        p_address: "198.51.100.7",
        p_window: WINDOW,
        p_outcome: outcome,
      });
    }

    expect(admin.rpc).toHaveBeenCalledTimes(3);
  });

  it("hands the window a reservation was taken in from the take to its settlement (N4 closing round, J3)", async () => {
    const window = "2026-11-28T12:15:00+00:00";
    admin.rpc.mockImplementation(async (name: string) =>
      name === "reserve_sign_in_attempt"
        ? { data: window, error: null }
        : { data: null, error: null },
    );

    const reservation = await takeSignInAttempt({
      account: "known@example.test",
      address: "198.51.100.7",
    });

    expect(reservation).toEqual({
      account: "known@example.test",
      address: "198.51.100.7",
      window,
    });
    assert.isNotNull(reservation);
    await settleSignInAttempt(reservation, "accepted");
    expect(admin.rpc).toHaveBeenLastCalledWith("settle_sign_in_attempt", {
      p_account: "known@example.test",
      p_address: "198.51.100.7",
      p_window: window,
      p_outcome: "accepted",
    });
  });

  it("clears an account after a recovery", async () => {
    admin.rpc.mockImplementation(databaseRpcRefusingBlankKeys(WINDOW));
    await clearSignInAccount("known@example.test");
    expect(admin.rpc).toHaveBeenLastCalledWith("clear_sign_in_account", {
      p_account: "known@example.test",
    });
  });

  it("fails closed: a database refusal, an error, an answer that is not a window or no service client is unavailable, never a pass; no window is no reservation", async () => {
    admin.rpc.mockImplementation(databaseRpcRefusingBlankKeys(WINDOW));
    await expect(
      takeSignInAttempt({ account: " ", address: "198.51.100.7" }),
    ).rejects.toBeInstanceOf(SignInLimitsUnavailableError);
    await expect(
      settleSignInAttempt(
        { account: "known@example.test", address: "", window: WINDOW },
        "refused",
      ),
    ).rejects.toBeInstanceOf(SignInLimitsUnavailableError);

    admin.rpc.mockResolvedValue({ data: null, error: null });
    await expect(
      takeSignInAttempt({
        account: "known@example.test",
        address: "198.51.100.7",
      }),
    ).resolves.toBeNull();

    for (const data of [true, "", 1]) {
      admin.rpc.mockResolvedValueOnce({ data, error: null });
    }

    for (let i = 0; i < 3; i += 1) {
      await expect(
        takeSignInAttempt({
          account: "known@example.test",
          address: "198.51.100.7",
        }),
      ).rejects.toBeInstanceOf(SignInLimitsUnavailableError);
    }

    admin.rpc.mockRejectedValue(new TypeError("fetch failed"));
    await expect(
      takeSignInAttempt({
        account: "known@example.test",
        address: "198.51.100.7",
      }),
    ).rejects.toBeInstanceOf(SignInLimitsUnavailableError);

    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
    vi.resetModules();

    const unavailable =
      await import("../../../packages/api/src/identity/sign-in-limits");

    await expect(
      unavailable.takeSignInAttempt({
        account: "known@example.test",
        address: "198.51.100.7",
      }),
    ).rejects.toBeInstanceOf(unavailable.SignInLimitsUnavailableError);
  });
});
