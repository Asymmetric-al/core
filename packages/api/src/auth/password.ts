import { loginMailbox, providerAddressOf } from "@asym/auth/login-mailbox";
import type { MailAddress, ProviderAddress } from "@asym/auth/login-mailbox";
import {
  keySetWatch,
  readRecoveryWindow,
} from "@asym/auth/password-recovery-session";
import {
  accountTenantIdOf,
  readAccountTenantState,
} from "@asym/auth/request-headers";
import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import { createClient } from "@asym/database/supabase/server";
import { z } from "zod";

import { visitorForwardingFetch } from "./auth-links";
import { refuseUnlessCoreName } from "./core-name-only";
import { mailboxKey, passwordLimitKey } from "./issuance-keys";
import {
  noStoreJson,
  providerUnavailable,
  readPassword,
  signInClientAddress,
  visitorAddress,
} from "./sign-in-answers";
import {
  advanceLoginLinkEpoch,
  loginRecoveryUnused,
} from "../identity/protected-links";
import {
  clearSignInAccount,
  settleSignInQuietly,
  takeSignInAttempt,
} from "../identity/sign-in-limits";
import type { SignInReservation } from "../identity/sign-in-limits";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";

export const PASSWORD_MIN_LENGTH = 8;

export type Refusal = { status: number; code: string; error: string };

const REFUSALS = {
  invalid: {
    status: 400,
    code: "PASSWORD_INVALID",
    error: "Enter a new password.",
  },
  short: {
    status: 400,
    code: "PASSWORD_TOO_SHORT",
    error: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
  },
  same: {
    status: 400,
    code: "PASSWORD_UNCHANGED",
    error: "Choose a password you haven’t used here.",
  },
  signedOut: {
    status: 401,
    code: "PASSWORD_SIGNED_OUT",
    error: "Sign in again, then change your password.",
  },
  currentRequired: {
    status: 403,
    code: "CURRENT_PASSWORD_REQUIRED",
    error: "Enter your current password.",
  },
  currentRefused: {
    status: 403,
    code: "CURRENT_PASSWORD_REFUSED",
    error: "That isn’t your current password.",
  },
  checkRefused: {
    status: 403,
    code: "PASSWORD_CHECK_REFUSED",
    error:
      "We couldn’t check your current password, so your password wasn’t changed.",
  },
  limited: {
    status: 429,
    code: "PASSWORD_CHECK_LIMITED",
    error:
      "Too many attempts. Try again in a few minutes, or reset your password.",
  },
  notAccepted: {
    status: 422,
    code: "PASSWORD_NOT_ACCEPTED",
    error: "That password can’t be used. Choose a longer or less common one.",
  },
  unavailable: {
    status: 503,
    code: "PASSWORD_UNAVAILABLE",
    error:
      "Your password can’t be changed right now. Try again in a few minutes.",
  },
} satisfies Record<string, Refusal>;

const UNCONFIRMED = {
  change: {
    status: 502,
    code: "PASSWORD_UNCONFIRMED",
    error:
      "We couldn’t confirm whether your password changed. Sign in with your new password; if that doesn’t work, use your old one.",
  },
  recovery: {
    status: 502,
    code: "PASSWORD_UNCONFIRMED",
    error:
      "We couldn’t confirm whether your new password was saved. Sign in with it; if that doesn’t work, ask for a new link.",
  },
} satisfies Record<string, Refusal>;

const refuse = ({ status, code, error }: Refusal) =>
  noStoreJson({ ok: false, code, error }, status);

const PASSWORD_SAVE_PATH = /\/auth\/v1\/user(?:[?#]|$)/;

function passwordSaveWitness() {
  const witness = {
    sent: false,
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      let request: Request | null = null;
      let url: string;

      if (input instanceof Request) {
        request = input;
        url = input.url;
      } else if (input instanceof URL) {
        url = input.href;
      } else {
        url = input;
      }

      const method = (init?.method ?? request?.method ?? "GET").toUpperCase();

      if (method === "PUT" && PASSWORD_SAVE_PATH.test(url)) {
        witness.sent = true;
      }

      return await fetch(input, init);
    },
  };

  return witness;
}

type ProviderError = { name?: string; status?: number; code?: string };

function parsedRefusal({ name, status }: ProviderError): boolean {
  return (
    status !== undefined &&
    status >= 400 &&
    status < 500 &&
    name !== "AuthRetryableFetchError" &&
    name !== "AuthUnknownError"
  );
}

function refusalOfSave(error: ProviderError): Refusal {
  if (providerUnavailable(error)) {
    return REFUSALS.unavailable;
  }

  if (
    error.status === 401 ||
    error.status === 403 ||
    error.name === "AuthSessionMissingError" ||
    error.code === "session_not_found"
  ) {
    return REFUSALS.signedOut;
  }

  if (error.code === "same_password") {
    return REFUSALS.same;
  }

  return REFUSALS.notAccepted;
}

type PasswordChange = { current: string | null; next: string };

const rawBodySchema = z.record(z.string(), z.unknown());

async function readChange(request: Request): Promise<PasswordChange | Refusal> {
  let body: unknown;

  try {
    body = await ensureJsonBody(request);
  } catch (error) {
    return error instanceof ApiHttpError
      ? { status: error.status, code: "PASSWORD_INVALID", error: error.message }
      : REFUSALS.invalid;
  }

  const fields = rawBodySchema.safeParse(body);

  const parsedNext = fields.success
    ? z.string().safeParse(fields.data.newPassword)
    : null;

  const next = parsedNext?.success ? readPassword(parsedNext.data) : null;

  if (!next) {
    return REFUSALS.invalid;
  }

  if (next.length < PASSWORD_MIN_LENGTH) {
    return REFUSALS.short;
  }

  const rawCurrent = fields.success ? fields.data.currentPassword : undefined;

  if (rawCurrent === undefined || rawCurrent === null) {
    return { current: null, next };
  }

  const parsedCurrent = z.string().safeParse(rawCurrent);

  const current = parsedCurrent.success
    ? readPassword(parsedCurrent.data)
    : null;

  if (!current) {
    return REFUSALS.currentRequired;
  }

  if (current === next) {
    return REFUSALS.same;
  }

  return { current, next };
}

type SessionEnder = {
  auth: {
    admin: {
      signOut: (
        jwt: string,
        scope: "local",
      ) => Promise<{ error: ProviderError | null }>;
    };
  };
};

function alreadyEnded(error: ProviderError): boolean {
  return (
    error.name === "AuthSessionMissingError" ||
    error.status === 404 ||
    error.code === "session_not_found"
  );
}

export async function endSession(
  client: SessionEnder,
  accessToken: string | null,
  code: string,
): Promise<void> {
  if (!accessToken) {
    console.error(`[auth] ${code}`);

    return;
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { error } = await client.auth.admin.signOut(accessToken, "local");

      if (!error || alreadyEnded(error)) {
        return;
      }
    } catch {
      continue;
    }
  }

  console.error(`[auth] ${code}`);
}

export async function checkCurrentPassword(
  request: Request,
  {
    subject,
    mailbox,
    current,
    loginAddress,
  }: {
    subject: string;
    mailbox: MailAddress;
    current: string;
    loginAddress: ProviderAddress;
  },
): Promise<Refusal | null> {
  const address = signInClientAddress(request);

  if (!address) {
    return REFUSALS.unavailable;
  }

  const key = passwordLimitKey(
    accountTenantIdOf(readAccountTenantState(request.headers)),
    mailbox,
    address,
  );

  let reservation: SignInReservation | null;

  try {
    reservation = await takeSignInAttempt(key);
  } catch {
    console.error("[auth] Core's sign-in limits are unavailable.");

    return REFUSALS.unavailable;
  }

  if (!reservation) {
    return REFUSALS.limited;
  }

  const verifier = createAnonymousClient({
    fetch: visitorForwardingFetch(visitorAddress(request)),
  });

  if (!verifier) {
    await settleSignInQuietly(reservation, "provider_failed");

    return REFUSALS.unavailable;
  }

  let checked;

  try {
    checked = await verifier.auth.signInWithPassword({
      email: loginAddress,
      password: current,
    });
  } catch {
    await settleSignInQuietly(reservation, "provider_failed");

    return REFUSALS.unavailable;
  }

  if (checked.error?.name === "AuthInvalidTokenResponseError") {
    await settleSignInQuietly(reservation, "provider_failed");

    return REFUSALS.checkRefused;
  }

  if (checked.error) {
    if (!providerUnavailable(checked.error)) {
      await settleSignInQuietly(reservation, "refused");

      return checked.error.code === "invalid_credentials"
        ? REFUSALS.currentRefused
        : REFUSALS.checkRefused;
    }

    await settleSignInQuietly(reservation, "provider_failed");

    return REFUSALS.unavailable;
  }

  const ownSubject = checked.data.user?.id === subject;
  await settleSignInQuietly(reservation, ownSubject ? "accepted" : "refused");

  await endSession(
    verifier,
    checked.data.session?.access_token ?? null,
    "password_check_session_not_ended",
  );

  return ownSubject ? null : REFUSALS.checkRefused;
}

type SessionWriter = {
  auth: SessionEnder["auth"] & {
    setSession: (session: {
      access_token: string;
      refresh_token: string;
    }) => Promise<{ error: ProviderError | null }>;
    signOut: (options: {
      scope: "local";
    }) => Promise<{ error: ProviderError | null }>;
  };
};

async function endRecoverySession(
  supabase: SessionWriter,
  recoveryToken: string | null,
): Promise<void> {
  let ended = false;

  try {
    const { error } = await supabase.auth.signOut({ scope: "local" });
    ended = !error;
  } catch {
    ended = false;
  }

  if (!ended) {
    await endSession(supabase, recoveryToken, "recovery_session_not_revoked");
  }
}

async function replaceRecoverySession(
  supabase: SessionWriter,
  loginAddress: string | null,
  password: string,
  recoveryToken: string | null,
  visitor: string | null,
): Promise<void> {
  const fresh = createAnonymousClient({
    fetch: visitorForwardingFetch(visitor),
  });

  if (!fresh || !loginAddress) {
    console.error("[auth] recovery_session_not_replaced");
    await endRecoverySession(supabase, recoveryToken);

    return;
  }

  let session;

  try {
    const signedIn = await fresh.auth.signInWithPassword({
      email: loginAddress,
      password,
    });

    session = signedIn.data.session;

    if (signedIn.error || !session) {
      throw new Error("recovery_session_not_replaced");
    }

    const { error } = await supabase.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });

    if (error) {
      throw new Error("recovery_session_not_replaced");
    }
  } catch {
    console.error("[auth] recovery_session_not_replaced");

    if (session) {
      await endSession(
        fresh,
        session.access_token,
        "recovery_fresh_session_not_ended",
      );
    }

    await endRecoverySession(supabase, recoveryToken);

    return;
  }

  if (!recoveryToken) {
    return;
  }

  await endSession(fresh, recoveryToken, "recovery_session_not_revoked");
}

async function recordPasswordChange(userId: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await advanceLoginLinkEpoch(userId);

      return true;
    } catch {
      continue;
    }
  }

  console.error("[auth] password_change_not_recorded");

  return false;
}

async function clearAfterRecovery(
  addressTenantId: string | null,
  mailbox: string | null,
): Promise<void> {
  if (!mailbox) {
    return;
  }

  try {
    await clearSignInAccount(mailboxKey(addressTenantId, mailbox));
  } catch {
    console.error("[auth] sign_in_clear_failed");
  }
}

export async function POST(request: Request) {
  const refusal = refuseUnlessCoreName(request);

  if (refusal) {
    return refusal;
  }

  const change = await readChange(request);

  if ("status" in change) {
    return refuse(change);
  }

  const witness = passwordSaveWitness();
  const keySet = keySetWatch(witness.fetch);
  let supabase;
  let person;
  let mailbox: string | null;

  try {
    supabase = await createClient(null, { fetch: keySet.fetch });
    const { data, error } = await supabase.auth.getUser();

    if (error && error.name !== "AuthSessionMissingError") {
      return refuse(
        providerUnavailable(error) ? REFUSALS.unavailable : REFUSALS.signedOut,
      );
    }

    person = data.user;
    mailbox = person ? await loginMailbox(supabase, person) : null;
  } catch {
    return refuse(REFUSALS.unavailable);
  }

  if (!person) {
    return refuse(REFUSALS.signedOut);
  }

  const loginAddress = providerAddressOf(person);

  const addressTenantId = accountTenantIdOf(
    readAccountTenantState(request.headers),
  );

  let recoveryToken: string | null = null;

  if (change.current === null) {
    let recovery: { startedAt: number } | null;
    let unused: boolean;

    try {
      recovery = await readRecoveryWindow(
        supabase,
        undefined,
        keySet,
        addressTenantId === null ? undefined : ["recovery", "otp"],
      );
      recoveryToken =
        (await supabase.auth.getSession()).data.session?.access_token ?? null;
      unused =
        recovery !== null &&
        (await loginRecoveryUnused(
          person.id,
          new Date(recovery.startedAt * 1000),
        ));
    } catch {
      return refuse(REFUSALS.unavailable);
    }

    if (!unused) {
      return refuse(REFUSALS.currentRequired);
    }
  } else {
    if (!mailbox || !loginAddress) {
      return refuse(REFUSALS.signedOut);
    }

    const checkRefusal = await checkCurrentPassword(request, {
      subject: person.id,
      mailbox,
      current: change.current,
      loginAddress,
    });

    if (checkRefusal) {
      return refuse(checkRefusal);
    }
  }

  const unconfirmed =
    change.current === null ? UNCONFIRMED.recovery : UNCONFIRMED.change;

  try {
    const { data, error } = await supabase.auth.updateUser({
      password: change.next,
    });

    if (error) {
      return refuse(
        witness.sent && !parsedRefusal(error)
          ? unconfirmed
          : refusalOfSave(error),
      );
    }

    if (data.user?.id !== person.id) {
      return refuse(unconfirmed);
    }
  } catch {
    return refuse(witness.sent ? unconfirmed : REFUSALS.unavailable);
  }

  const recorded = await recordPasswordChange(person.id);

  if (change.current === null) {
    await clearAfterRecovery(addressTenantId, mailbox);

    await (recorded
      ? replaceRecoverySession(
          supabase,
          loginAddress,
          change.next,
          recoveryToken,
          visitorAddress(request),
        )
      : endRecoverySession(supabase, recoveryToken));
  }

  return recorded ? noStoreJson({ ok: true }) : refuse(unconfirmed);
}
