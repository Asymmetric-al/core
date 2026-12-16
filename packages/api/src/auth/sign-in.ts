import { markSharedOriginSessionChange } from "@asym/auth/clipboard-reset";
import { createClient } from "@asym/database/supabase/server";
import { z } from "zod";

import { visitorForwardingFetch } from "./auth-links";
import { refuseUnlessCoreName } from "./core-name-only";
import {
  noStoreJson,
  providerUnavailable,
  readEmail,
  readPassword,
  signInClientAddress,
  signInAccountKey,
  visitorAddress,
} from "./sign-in-answers";
import {
  settleSignInAttempt,
  takeSignInAttempt,
} from "../identity/sign-in-limits";
import type {
  SignInOutcome,
  SignInReservation,
} from "../identity/sign-in-limits";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";

export const SIGN_IN_REFUSED = {
  ok: false,
  code: "SIGN_IN_REFUSED",
  error:
    "We couldn’t sign you in with that email and password. Check them and try again, or reset your password.",
} as const;

const unavailable = () =>
  noStoreJson(
    {
      ok: false,
      code: "SIGN_IN_UNAVAILABLE",
      error: "Sign-in isn’t available right now. Try again in a few minutes.",
    },
    503,
  );

const refused = () => noStoreJson(SIGN_IN_REFUSED, 401);

const ASCII_ADDRESS = /^[!-?A-~]+@[!-?A-~]+$/;

const signInBodySchema = z.object({
  email: z.string(),
  password: z.string(),
});

async function readCredentials(
  request: Request,
): Promise<{ email: string; password: string } | ApiHttpError> {
  let body: unknown;

  try {
    body = await ensureJsonBody(request);
  } catch (error) {
    return error instanceof ApiHttpError
      ? error
      : new ApiHttpError(400, "Invalid JSON body");
  }

  const parsed = signInBodySchema.safeParse(body);

  if (!parsed.success) {
    return new ApiHttpError(400, "Enter your email and password.");
  }

  const email = readEmail(parsed.data.email);
  const password = readPassword(parsed.data.password);

  if (!email || !password) {
    return new ApiHttpError(400, "Enter your email and password.");
  }

  return { email, password };
}

async function settle(
  reservation: SignInReservation,
  outcome: SignInOutcome,
): Promise<void> {
  try {
    await settleSignInAttempt(reservation, outcome);
  } catch {
    console.error("[auth] sign_in_release_failed");
  }
}

export async function POST(request: Request) {
  const refusal = refuseUnlessCoreName(request);

  if (refusal) {
    return refusal;
  }

  const credentials = await readCredentials(request);

  if (credentials instanceof ApiHttpError) {
    return noStoreJson(
      { ok: false, code: "SIGN_IN_INVALID", error: credentials.message },
      credentials.status,
    );
  }

  if (!ASCII_ADDRESS.test(credentials.email)) {
    return refused();
  }

  const address = signInClientAddress(request);

  if (!address) {
    return unavailable();
  }

  const key = { account: signInAccountKey(credentials.email), address };

  let reservation: SignInReservation | null;

  try {
    reservation = await takeSignInAttempt(key);
  } catch {
    console.error("[auth] Core's sign-in limits are unavailable.");

    return unavailable();
  }

  if (!reservation) {
    return refused();
  }

  let error: { status?: number; name?: string } | null;

  try {
    const supabase = await createClient(null, {
      fetch: visitorForwardingFetch(visitorAddress(request)),
    });

    ({ error } = await supabase.auth.signInWithPassword(credentials));
  } catch {
    await settle(reservation, "provider_failed");

    return unavailable();
  }

  if (error) {
    if (!providerUnavailable(error)) {
      await settle(reservation, "refused");

      return refused();
    }

    await settle(reservation, "provider_failed");

    return unavailable();
  }

  await settle(reservation, "accepted");

  return markSharedOriginSessionChange(noStoreJson({ ok: true }));
}
