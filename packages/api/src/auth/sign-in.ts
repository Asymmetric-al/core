import { ownCookieRoute } from "@asym/auth/account-cookies";
import { markSharedOriginSessionChange } from "@asym/auth/clipboard-reset";
import {
  accountTenantIdOf,
  readAccountTenantState,
} from "@asym/auth/request-headers";
import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import { createClient } from "@asym/database/supabase/server";
import { after } from "next/server";
import type { NextResponse } from "next/server";
import { z } from "zod";

import { loginAddressAt } from "./account-login";
import { visitorForwardingFetch } from "./auth-links";
import { refuseUnlessCoreName } from "./core-name-only";
import { passwordLimitKey } from "./issuance-keys";
import { endSession } from "./password";
import {
  noStoreJson,
  providerUnavailable,
  readEmail,
  readPassword,
  signInClientAddress,
  visitorAddress,
  wait,
} from "./sign-in-answers";
import { endSignInAsk } from "./sign-in-ask-cookie";
import { readOrganizationAccount } from "../identity/protected-links";
import {
  settleSignInQuietly,
  takeSignInAttempt,
} from "../identity/sign-in-limits";
import type { SignInReservation } from "../identity/sign-in-limits";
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

type Credentials = { email: string; password: string };

type VisitorTransport = Parameters<typeof createAnonymousClient>[0];

type Outcome = "accepted" | "refused" | "provider_failed";

async function signInHere(
  transport: VisitorTransport,
  credentials: Credentials,
): Promise<Outcome> {
  const supabase = await createClient(null, transport);

  const { error } = await supabase.auth.signInWithPassword(credentials);

  if (error) {
    return providerUnavailable(error) ? "provider_failed" : "refused";
  }

  return "accepted";
}

async function signInAtOrganization(
  transport: VisitorTransport,
  tenantId: string,
  { email, password }: Credentials,
): Promise<Outcome> {
  const membership = await readOrganizationAccount(tenantId, email);

  const provider = createAnonymousClient(transport);

  if (!provider) {
    return "provider_failed";
  }

  const { data, error } = await provider.auth.signInWithPassword({
    email: await loginAddressAt(tenantId, email),
    password,
  });

  if (error) {
    return providerUnavailable(error) ? "provider_failed" : "refused";
  }

  const { access_token, refresh_token } = data.session;

  const end = () =>
    after(() =>
      endSession(provider, access_token, "sign_in_session_not_ended"),
    );

  if (membership === null) {
    end();

    return "refused";
  }

  const browser = await createClient(null, transport);

  const { error: notKept } = await browser.auth.setSession({
    access_token,
    refresh_token,
  });

  if (notKept) {
    end();

    return "provider_failed";
  }

  return "accepted";
}

const REFUSAL_FLOOR_MS = 1000;

async function answerPassword(
  request: Request,
  tenantId: string | null,
  credentials: Credentials,
): Promise<NextResponse> {
  if (!ASCII_ADDRESS.test(credentials.email)) {
    return refused();
  }

  const address = signInClientAddress(request);

  if (!address) {
    return unavailable();
  }

  let reservation: SignInReservation | null;

  try {
    reservation = await takeSignInAttempt(
      passwordLimitKey(tenantId, credentials.email, address),
    );
  } catch {
    console.error("[auth] Core's sign-in limits are unavailable.");

    return unavailable();
  }

  if (!reservation) {
    return refused();
  }

  const transport = { fetch: visitorForwardingFetch(visitorAddress(request)) };
  let outcome: Outcome;

  try {
    outcome = await (tenantId === null
      ? signInHere(transport, credentials)
      : signInAtOrganization(transport, tenantId, credentials));
  } catch {
    outcome = "provider_failed";
  }

  await settleSignInQuietly(reservation, outcome);

  if (outcome !== "accepted") {
    return outcome === "refused" ? refused() : unavailable();
  }

  const signedIn = markSharedOriginSessionChange(noStoreJson({ ok: true }));

  if (tenantId !== null) {
    signedIn.headers.append("set-cookie", endSignInAsk(request));
  }

  return signedIn;
}

async function signIn(request: Request): Promise<NextResponse> {
  const startedAt = Date.now();
  const refusal = refuseUnlessCoreName(request);

  if (refusal) {
    return refusal;
  }

  const account = readAccountTenantState(request.headers);

  if (account.kind === "invalid") {
    return unavailable();
  }

  const credentials = await readCredentials(request);

  if (credentials instanceof ApiHttpError) {
    return noStoreJson(
      { ok: false, code: "SIGN_IN_INVALID", error: credentials.message },
      credentials.status,
    );
  }

  const tenantId = accountTenantIdOf(account);
  const answer = await answerPassword(request, tenantId, credentials);

  if (tenantId !== null && answer.status === 401) {
    await wait(startedAt + REFUSAL_FLOOR_MS - Date.now());
  }

  return answer;
}

export const POST = ownCookieRoute(signIn);
