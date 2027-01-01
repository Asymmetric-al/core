import { ownCookieRoute } from "@asym/auth/account-cookies";
import { markSharedOriginSessionChange } from "@asym/auth/clipboard-reset";
import {
  isOrganizationNameRequest,
  organizationNameRefusalResponse,
} from "@asym/auth/organization-name";
import { readAccountTenantState } from "@asym/auth/request-headers";
import { z } from "zod";

import { finishSignIn, proveMailbox } from "./account-sign-in";
import type { SignInAttempt, SignInFinish } from "./account-sign-in";
import { surfaceOfRequest } from "./doorway-page";
import { codeLimitKey } from "./issuance-keys";
import { noStoreJson, signInClientAddress, wait } from "./sign-in-answers";
import { codeDigest, readSignInAsk, selectorOf } from "./sign-in-ask-cookie";
import type { SignInAsk, SignInRequest } from "./sign-in-ask-cookie";
import {
  settleSignInQuietly,
  takeSignInAttempt,
} from "../identity/sign-in-limits";
import type {
  SignInLimitKey,
  SignInReservation,
} from "../identity/sign-in-limits";
import { ensureJsonBody } from "../shared/http-errors";

const CODE_MAX_LENGTH = 64;
const CODE = /^\d{8}$/;
const CROWD_WAIT_MS = 1000;

const codeBody = z.object({
  code: z
    .string()
    .max(CODE_MAX_LENGTH)
    .transform((code) => code.replaceAll(/[\s-]/g, ""))
    .refine((code) => CODE.test(code)),
});

const ANSWERS = {
  invalid: {
    status: 400,
    code: "SIGN_IN_CODE_INVALID",
    error: "Enter the 8 digits from the email.",
  },
  refused: {
    status: 401,
    code: "SIGN_IN_CODE_REFUSED",
    error: "That code didn’t work. Check it, or send a new email.",
  },
  otherAccount: {
    status: 409,
    code: "SIGN_IN_OTHER_ACCOUNT",
    error:
      "You’re signed in with a different account in this browser. Sign out, then enter the code again.",
  },
  busy: {
    status: 503,
    code: "SIGN_IN_BUSY",
    error:
      "Many people are signing in from here right now. Wait a minute, then enter the code again.",
  },
  unavailable: {
    status: 503,
    code: "SIGN_IN_UNAVAILABLE",
    error: "Sign-in isn’t available right now. Try again in a few minutes.",
  },
  unfinished: {
    status: 503,
    code: "SIGN_IN_UNFINISHED",
    error: "We couldn’t finish signing you in. Ask for a new email.",
  },
} as const;

const UNPROVEN = {
  refused: { outcome: "refused", answer: ANSWERS.refused },
  ended: { outcome: "refused", answer: ANSWERS.refused },
  unavailable: { outcome: "provider_failed", answer: ANSWERS.unavailable },
  unfinished: { outcome: "provider_failed", answer: ANSWERS.unfinished },
  "other-account": { outcome: "provider_failed", answer: ANSWERS.otherAccount },
} as const;

const refuse = ({
  status,
  code,
  error,
}: (typeof ANSWERS)[keyof typeof ANSWERS]) =>
  noStoreJson({ ok: false, code, error }, status);

async function readCode(request: Request): Promise<string | null> {
  try {
    const parsed = codeBody.safeParse(await ensureJsonBody(request));

    return parsed.success ? parsed.data.code : null;
  } catch {
    return null;
  }
}

async function takePlace(
  key: SignInLimitKey,
): Promise<SignInReservation | null> {
  const place = await takeSignInAttempt(key);

  if (place) {
    return place;
  }

  await wait(CROWD_WAIT_MS);

  return await takeSignInAttempt(key);
}

async function proveByCode(
  tenantId: string,
  ask: SignInAsk,
  code: string,
): Promise<{ attempt: SignInAttempt; asked: SignInRequest | null }> {
  for (const asked of ask.requests) {
    const attempt = await proveMailbox({
      tenantId,
      selector: selectorOf(ask, asked.secret),
      proof: { kind: "code", digest: codeDigest(asked.secret, code) },
    });

    if (attempt.status !== "refused" && attempt.status !== "ended") {
      return { attempt, asked };
    }
  }

  return { attempt: { status: "refused" }, asked: null };
}

function answerOf(finish: SignInFinish): Response {
  if (finish.status === "signed-in") {
    const signedIn = markSharedOriginSessionChange(
      noStoreJson({ ok: true, to: finish.to }),
    );

    for (const cookie of finish.cookies) {
      signedIn.headers.append("set-cookie", cookie);
    }

    return signedIn;
  }

  return refuse(ANSWERS[finish.status]);
}

async function signInWithCode(request: Request): Promise<Response> {
  if (isOrganizationNameRequest(request)) {
    return organizationNameRefusalResponse();
  }

  const account = readAccountTenantState(request.headers);

  if (
    surfaceOfRequest(request) !== "donor_account" ||
    account.kind !== "valid"
  ) {
    return new Response(null, { status: 404 });
  }

  const code = await readCode(request);

  if (code === null) {
    return refuse(ANSWERS.invalid);
  }

  const address = signInClientAddress(request);

  if (!address) {
    return refuse(ANSWERS.unavailable);
  }

  const ask = readSignInAsk(request);

  if (!ask) {
    return refuse(ANSWERS.refused);
  }

  const { tenantId } = account;
  let reservation: SignInReservation | null;

  try {
    reservation = await takePlace(codeLimitKey(tenantId, ask.account, address));
  } catch {
    console.error("[auth] Core's sign-in limits are unavailable.");

    return refuse(ANSWERS.unavailable);
  }

  if (!reservation) {
    return refuse(ANSWERS.refused);
  }

  let proof: Awaited<ReturnType<typeof proveByCode>>;

  try {
    proof = await proveByCode(tenantId, ask, code);
  } catch {
    proof = { attempt: { status: "unavailable" }, asked: null };
  }

  const { attempt, asked } = proof;

  if (attempt.status === "proven") {
    await settleSignInQuietly(reservation, "accepted");

    return answerOf(await finishSignIn(request, attempt, asked));
  }

  const { outcome, answer } = UNPROVEN[attempt.status];
  await settleSignInQuietly(reservation, outcome);

  return refuse(answer);
}

export const POST = ownCookieRoute(signInWithCode);
