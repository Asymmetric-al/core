import { getAdminClient } from "@asym/database/supabase/admin";
import type { Database, RpcClient } from "@asym/database/types";
import { z } from "zod";

export interface SignInLimitKey {
  account: string;
  address: string;
}

export class SignInLimitsUnavailableError extends Error {
  constructor() {
    super("Core's sign-in limits are unavailable.");
    this.name = "SignInLimitsUnavailableError";
  }
}

type SignInLimitRpcName =
  | "reserve_sign_in_attempt"
  | "settle_sign_in_attempt"
  | "clear_sign_in_account"
  | "trim_sign_in_windows";

async function callLimits<FnName extends SignInLimitRpcName>(
  name: FnName,
  args: Database["public"]["Functions"][FnName]["Args"],
): Promise<Database["public"]["Functions"][FnName]["Returns"]> {
  const { client } = getAdminClient();

  if (!client) {
    throw new SignInLimitsUnavailableError();
  }

  const functions: RpcClient = client;

  try {
    const { data, error } = await functions.rpc(name, args);

    if (error) {
      throw new SignInLimitsUnavailableError();
    }

    return data;
  } catch {
    throw new SignInLimitsUnavailableError();
  }
}

export interface SignInReservation extends SignInLimitKey {
  window: string;
}

export async function takeSignInAttempt(
  key: SignInLimitKey,
): Promise<SignInReservation | null> {
  const window = await callLimits("reserve_sign_in_attempt", {
    p_account: key.account,
    p_address: key.address,
  });

  const parsed = z.string().nullable().safeParse(window);

  if (!parsed.success) {
    throw new SignInLimitsUnavailableError();
  }

  if (parsed.data === null) {
    return null;
  }

  if (!parsed.data) {
    throw new SignInLimitsUnavailableError();
  }

  return { account: key.account, address: key.address, window: parsed.data };
}

export type SignInOutcome = "accepted" | "refused" | "provider_failed";

export async function settleSignInAttempt(
  reservation: SignInReservation,
  outcome: SignInOutcome,
): Promise<void> {
  await callLimits("settle_sign_in_attempt", {
    p_account: reservation.account,
    p_address: reservation.address,
    p_window: reservation.window,
    p_outcome: outcome,
  });
}

export async function settleSignInQuietly(
  reservation: SignInReservation,
  outcome: SignInOutcome,
): Promise<void> {
  try {
    await settleSignInAttempt(reservation, outcome);
  } catch {
    console.error("[auth] sign_in_release_failed");
  }
}

export async function clearSignInAccount(account: string): Promise<void> {
  await callLimits("clear_sign_in_account", { p_account: account });
}

export async function trimSignInWindows(): Promise<number> {
  const removed = await callLimits("trim_sign_in_windows", {});
  const parsed = z.number().safeParse(removed);

  return parsed.success ? parsed.data : 0;
}
