import { beforeEach, describe, expect, it, vi } from "vitest";

const admin = vi.hoisted(() => ({
  rpc: vi.fn(),
  available: true,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () =>
    admin.available
      ? { client: { rpc: admin.rpc }, error: null }
      : { client: null, error: "Admin client unavailable." },
}));

import { signInAccountKey } from "../../../packages/api/src/auth/sign-in-answers";
import {
  clearSignInAccount,
  releaseSignInAttempt,
  SignInLimitsUnavailableError,
  takeSignInAttempt,
} from "../../../packages/api/src/identity/sign-in-limits";

const WINDOW = "2026-11-28T12:00:00+00:00";

function databaseRpcRefusingBlankKeys(answer: string | null) {
  return async (name: string, args: Record<string, unknown>) => {
    const account = String(args.p_account ?? "").trim();
    const address = String(args.p_address ?? "").trim();
    const needsAddress = name !== "clear_sign_in_account";
    if (
      !account ||
      account.length > 320 ||
      (needsAddress && (!address || address.length > 100))
    )
      return {
        data: null,
        error: { code: "22023", message: "sign_in_account_required" },
      };
    if (name === "take_sign_in_attempt") return { data: answer, error: null };
    return { data: null, error: null };
  };
}

beforeEach(() => {
  admin.rpc.mockReset();
  admin.available = true;
});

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

  it("asks the database whether an attempt may go to the provider, by account and client address", async () => {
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
    expect(admin.rpc).toHaveBeenCalledWith("take_sign_in_attempt", {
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

  it("gives a reservation back, clearing the account when the password was accepted", async () => {
    admin.rpc.mockImplementation(databaseRpcRefusingBlankKeys(WINDOW));
    const reservation = {
      account: "known@example.test",
      address: "198.51.100.7",
      window: WINDOW,
    };
    await releaseSignInAttempt(reservation, { cleared: true });
    expect(admin.rpc).toHaveBeenLastCalledWith("release_sign_in_attempt", {
      p_account: "known@example.test",
      p_address: "198.51.100.7",
      p_window: WINDOW,
      p_cleared: true,
    });
    await releaseSignInAttempt(reservation, { cleared: false });
    expect(admin.rpc).toHaveBeenLastCalledWith("release_sign_in_attempt", {
      p_account: "known@example.test",
      p_address: "198.51.100.7",
      p_window: WINDOW,
      p_cleared: false,
    });
  });

  it("hands the window a reservation was taken in from the take to its release (N4 closing round, J3)", async () => {
    const window = "2026-11-28T12:15:00+00:00";
    admin.rpc.mockImplementation(async (name: string) =>
      name === "take_sign_in_attempt"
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
    await releaseSignInAttempt(reservation!, { cleared: true });
    expect(admin.rpc).toHaveBeenLastCalledWith("release_sign_in_attempt", {
      p_account: "known@example.test",
      p_address: "198.51.100.7",
      p_window: window,
      p_cleared: true,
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
      releaseSignInAttempt(
        { account: "known@example.test", address: "", window: WINDOW },
        { cleared: true },
      ),
    ).rejects.toBeInstanceOf(SignInLimitsUnavailableError);

    admin.rpc.mockResolvedValue({ data: null, error: null });
    await expect(
      takeSignInAttempt({
        account: "known@example.test",
        address: "198.51.100.7",
      }),
    ).resolves.toBeNull();

    for (const data of [true, "", 1])
      admin.rpc.mockResolvedValueOnce({ data, error: null });
    for (let i = 0; i < 3; i += 1)
      await expect(
        takeSignInAttempt({
          account: "known@example.test",
          address: "198.51.100.7",
        }),
      ).rejects.toBeInstanceOf(SignInLimitsUnavailableError);

    admin.rpc.mockRejectedValue(new TypeError("fetch failed"));
    await expect(
      takeSignInAttempt({
        account: "known@example.test",
        address: "198.51.100.7",
      }),
    ).rejects.toBeInstanceOf(SignInLimitsUnavailableError);

    admin.available = false;
    await expect(
      takeSignInAttempt({
        account: "known@example.test",
        address: "198.51.100.7",
      }),
    ).rejects.toBeInstanceOf(SignInLimitsUnavailableError);
  });
});
