import { randomInt, randomUUID } from "node:crypto";

import {
  isOrganizationNameRequest,
  organizationNameRefusalResponse,
} from "@asym/auth/organization-name";
import { readAccountTenantState } from "@asym/auth/request-headers";
import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { after } from "next/server";

import { signInMail } from "./auth-mail";
import { surfaceOfRequest } from "./doorway-page";
import {
  codeAccountKey,
  issuanceLeaseKey,
  mailboxOf,
  signInMailKeys,
} from "./issuance-keys";
import { linkOrigin, readMailAsk, underSendLease } from "./link-request";
import type { LinkMail, MailAskAnswers } from "./link-request";
import { newLandingId, verifierDigest } from "./link-seal";
import { readNamedSender } from "./organization-name";
import { noStoreJson } from "./sign-in-answers";
import {
  codeDigest,
  keepSignInAsk,
  newSignInAsk,
  selectorOf,
} from "./sign-in-ask-cookie";
import { endUnsentLink, mailNotSent, reportLinkOutcome } from "./unsent-link";
import type { LinkOutcome } from "./unsent-link";
import { authMailConsent, deliverAuthMail } from "../identity/auth-mail-store";
import { issueSignIn, takeSignInMail } from "../identity/protected-links";

const PURPOSE = "auth_sign_in";
const LABEL = "sign_in";
const CODE_DIGITS = 8;

export const SIGN_IN_LINK_SECONDS = 30 * 60;

export const SIGN_IN_LINK_ANSWERS = {
  sent: {
    ok: true,
    message:
      "If we can send to that address, a link and a code are on their way.",
  },
  invalid: {
    ok: false,
    code: "SIGN_IN_LINK_INVALID",
    error: "Enter a valid email address.",
  },
  unavailable: {
    ok: false,
    code: "SIGN_IN_LINK_UNAVAILABLE",
    error:
      "We can’t send an email right now. Try again in a few minutes, or use a password.",
  },
} as const satisfies MailAskAnswers;

type SignInMail = Pick<LinkMail, "authMailConsent" | "deliverAuthMail">;

interface AskedSignIn {
  tenantId: string;
  email: string;
  address: string;
  selector: string;
  secret: string;
}

const newCode = () =>
  randomInt(0, 10 ** CODE_DIGITS)
    .toString()
    .padStart(CODE_DIGITS, "0");

async function issueAndMail(
  asked: AskedSignIn,
  sender: { id: string; organization: string },
  dispatch: SignInMail,
  holdForSend: () => Promise<boolean>,
): Promise<LinkOutcome> {
  const { tenantId, email, selector } = asked;
  const verifier = newLandingId();
  const code = newCode();
  const link = { selector, verifierDigest: verifierDigest(selector, verifier) };

  const issued = await issueSignIn({
    ...link,
    tenantId,
    senderId: sender.id,
    email,
    codeDigest: codeDigest(asked.secret, code),
    lifetimeSeconds: SIGN_IN_LINK_SECONDS,
  });

  if (!issued) {
    return "not-issued";
  }

  const basePath = isServeUnderPathsEnabled() ? appBasePath() : "";
  const url = `${linkOrigin(issued.host)}${basePath}/auth/link/${selector}#v1.${verifier}`;
  let given = false;

  try {
    if (!(await holdForSend())) {
      return "lease-lost";
    }

    given = true;

    const mailed = await dispatch.deliverAuthMail(
      {
        tenantId,
        purpose: PURPOSE,
        requestId: randomUUID(),
        recipient: { kind: "link", email },
      },
      signInMail(sender.organization, url, code),
      { selector },
    );

    given = !mailNotSent(mailed);

    return mailed.status === "sent" || mailed.status === "suppressed"
      ? mailed.status
      : "send-failed";
  } finally {
    if (!given) {
      await endUnsentLink(link, LABEL);
    }
  }
}

async function mailSignIn(
  asked: AskedSignIn,
  dispatch: SignInMail,
): Promise<LinkOutcome> {
  const { tenantId, email, address } = asked;
  const sender = await readNamedSender(tenantId);

  if (!sender?.organization) {
    return "no-sender";
  }

  const { id, organization } = sender;

  if (!(await takeSignInMail(...signInMailKeys(tenantId, email, address)))) {
    return "limited";
  }

  const consent = await dispatch.authMailConsent({
    tenantId,
    purpose: PURPOSE,
    email,
  });

  if (!consent.allowed) {
    return "suppressed";
  }

  return await underSendLease(
    issuanceLeaseKey("donor_account", tenantId, email),
    LABEL,
    (holdForSend) =>
      issueAndMail(asked, { id, organization }, dispatch, holdForSend),
  );
}

async function mailQuietly(
  asked: AskedSignIn,
  dispatch: SignInMail,
): Promise<void> {
  try {
    reportLinkOutcome(LABEL, await mailSignIn(asked, dispatch));
  } catch {
    console.error(`[auth] ${LABEL}_link_unavailable`);
  }
}

const liveMail: SignInMail = { authMailConsent, deliverAuthMail };

export function signInLinkRoute(dispatch: SignInMail = liveMail) {
  return async function POST(request: Request): Promise<Response> {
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

    const posted = await readMailAsk(request, SIGN_IN_LINK_ANSWERS);

    if (posted instanceof Response) {
      return posted;
    }

    const { tenantId } = account;
    const { address } = posted;
    const email = mailboxOf(posted.email);

    const { ask, secret } = newSignInAsk(
      request,
      codeAccountKey(tenantId, email),
      posted.next,
    );

    const selector = selectorOf(ask, secret);

    after(() =>
      mailQuietly({ tenantId, email, address, selector, secret }, dispatch),
    );

    const sent = noStoreJson(SIGN_IN_LINK_ANSWERS.sent);
    sent.headers.append("set-cookie", keepSignInAsk(request, ask));

    return sent;
  };
}

export const POST = signInLinkRoute();
