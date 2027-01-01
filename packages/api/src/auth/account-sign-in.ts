import {
  isSuspendedTenantDonor,
  isUnassignedGiver,
} from "@asym/auth/resolve-user-role";
import { createClient } from "@asym/database/supabase/server";

import { donorLogin } from "./account-login";
import { loginAwaitsConfirmation, redeemProviderToken } from "./auth-links";
import type { ProviderToken } from "./auth-links";
import { claimAfterLink } from "./claim-after-link";
import type { ClaimAfterLink, ClaimingLanding } from "./claim-after-link";
import { endOtherSessions, visitorClient } from "./doorway-password";
import type { VerifiedClient } from "./doorway-password";
import { CORE_LINK_GENERATION, landingDigest, newLandingId } from "./link-seal";
import { reserveLogin } from "./login-reservation";
import { endSession } from "./password";
import { signInAccountKey, visitorAddress, wait } from "./sign-in-answers";
import { endSignInAsk } from "./sign-in-ask-cookie";
import type { SignInRequest } from "./sign-in-ask-cookie";
import { signedInPerson } from "./signed-in-person";
import { endEntryGift, entryGiftCheckout } from "./website-hand-off";
import {
  bindSignIn,
  redeemSignIn,
  releaseSignIn,
  resetUnconfirmedLogin,
} from "../identity/protected-links";
import type {
  LoginAnchor,
  SignInLanding,
  SignInProof,
} from "../identity/protected-links";

const LABEL = "sign_in";
const PORTAL = "/donor-dashboard";
const NO_RECORD = "/no-access";
const BUSY_WAITS_MS = [1000, 2000] as const;

export interface ProvenMailbox {
  status: "proven";
  landing: SignInLanding;
  email: string;
}

export type SignInAttempt =
  | ProvenMailbox
  | {
      status:
        | "refused"
        | "ended"
        | "other-account"
        | "unavailable"
        | "unfinished";
    };

async function tryRelease(
  landing: SignInLanding,
): Promise<"given-back" | "not-held" | "unknown"> {
  try {
    return (await releaseSignIn(landing)) ? "given-back" : "not-held";
  } catch {
    return "unknown";
  }
}

export async function proveMailbox(link: {
  tenantId: string;
  selector: string;
  proof: SignInProof;
}): Promise<SignInAttempt> {
  const seen = await redeemSignIn({ ...link, landingDigest: null });

  if (seen.status === "refused" || seen.status === "ended") {
    return seen;
  }

  const person = await signedInPerson();

  if (person === "unavailable") {
    return { status: "unavailable" };
  }

  if (
    person &&
    signInAccountKey(person.email) !== signInAccountKey(seen.email)
  ) {
    return { status: "other-account" };
  }

  const landing: SignInLanding = {
    tenantId: link.tenantId,
    selector: link.selector,
    landingDigest: landingDigest(newLandingId()),
  };

  try {
    const taken = await redeemSignIn({
      ...link,
      landingDigest: landing.landingDigest,
    });

    return taken.status === "refused" || taken.status === "ended"
      ? taken
      : { status: "proven", landing, email: taken.email };
  } catch {
    return {
      status:
        (await tryRelease(landing)) === "unknown"
          ? "unfinished"
          : "unavailable",
    };
  }
}

interface StartedSession {
  client: VerifiedClient;
  userId: string;
  tokens: { access_token: string; refresh_token: string };
}

const endStarted = (session: StartedSession) =>
  endSession(
    session.client,
    session.tokens.access_token,
    `${LABEL}_session_not_ended`,
  );

async function redeemPatiently(token: ProviderToken, visitor: string | null) {
  const redeem = () =>
    redeemProviderToken(token.verificationType, token.tokenHash, visitor);

  let answer = await redeem();

  for (const milliseconds of BUSY_WAITS_MS) {
    if (answer !== "busy") {
      break;
    }

    await wait(milliseconds);
    answer = await redeem();
  }

  return answer === "unavailable" ? await redeem() : answer;
}

async function openSession(
  token: ProviderToken,
  visitor: string | null,
): Promise<StartedSession | "busy" | "unavailable"> {
  const client = visitorClient(visitor);

  if (!client) {
    return "unavailable";
  }

  const redeemed = await redeemPatiently(token, visitor);

  if (redeemed === "busy") {
    return "busy";
  }

  if (redeemed === "refused" || redeemed === "unavailable") {
    return "unavailable";
  }

  const session: StartedSession = {
    client,
    userId: redeemed.userId,
    tokens: {
      access_token: redeemed.accessToken,
      refresh_token: redeemed.refreshToken,
    },
  };

  const { error } = await client.auth.setSession(session.tokens);

  if (error) {
    await endStarted(session);

    return "unavailable";
  }

  return session;
}

type ProvenLink = { anchor: LoginAnchor; email: string };

async function openUnconfirmed(
  link: ProvenLink,
  userId: string,
  visitor: string | null,
): Promise<StartedSession | "busy" | "unavailable"> {
  const login = await reserveLogin(userId);

  if (!login) {
    return "unavailable";
  }

  try {
    const { state } = await resetUnconfirmedLogin(userId);

    if (state === "unknown") {
      return "unavailable";
    }

    const token = await donorLogin(link.anchor, link.email, visitor);

    if (
      token === "refused" ||
      token === "unavailable" ||
      token.userId !== userId ||
      !(await login.keep())
    ) {
      return "unavailable";
    }

    const session = await openSession(token, visitor);

    if (session === "busy" || session === "unavailable") {
      return session;
    }

    if (!(await endOtherSessions(session.client, LABEL))) {
      await endStarted(session);

      return "unavailable";
    }

    return session;
  } finally {
    await login.release();
  }
}

async function startSession(
  link: ProvenLink,
  visitor: string | null,
): Promise<StartedSession | "busy" | "unavailable"> {
  try {
    const token = await donorLogin(link.anchor, link.email, visitor);

    if (token === "refused" || token === "unavailable") {
      return "unavailable";
    }

    const awaits = await loginAwaitsConfirmation(token.userId);

    if (awaits === "unavailable") {
      return "unavailable";
    }

    return awaits
      ? await openUnconfirmed(link, token.userId, visitor)
      : await openSession(token, visitor);
  } catch {
    return "unavailable";
  }
}

async function claimRecord(
  landing: SignInLanding,
  { client, userId }: StartedSession,
): Promise<ClaimAfterLink> {
  const claiming: ClaimingLanding = {
    ...landing,
    surface: "donor_account",
    nameGeneration: CORE_LINK_GENERATION,
  };

  const claim = () => claimAfterLink(claiming, client, userId);
  const first = await claim();
  const claimed = first === "unavailable" ? await claim() : first;

  if (claimed === "unavailable") {
    console.error(`[auth] ${LABEL}_claim_not_finished`);
  }

  return claimed;
}

const isPortalPath = (path: string) => {
  const { pathname } = new URL(path, "http://localhost");

  return pathname === PORTAL || pathname.startsWith(`${PORTAL}/`);
};

async function keepInBrowser({ tokens }: StartedSession): Promise<boolean> {
  try {
    const browser = await createClient(null);

    const { error } = await browser.auth.setSession(tokens);

    return !error;
  } catch {
    return false;
  }
}

export type SignInFinish =
  | { status: "signed-in"; to: string; cookies: string[] }
  | { status: "busy" | "unavailable" | "unfinished" };

export async function finishSignIn(
  request: Request,
  { landing, email }: ProvenMailbox,
  asked: SignInRequest | null,
): Promise<SignInFinish> {
  const visitor = visitorAddress(request);

  const giveBack = async (
    status: "busy" | "unavailable",
  ): Promise<SignInFinish> => ({
    status:
      (await tryRelease(landing)) === "given-back" ? status : "unfinished",
  });

  const session = await startSession(
    { anchor: { kind: "sign_in_link", selector: landing.selector }, email },
    visitor,
  );

  if (session === "busy" || session === "unavailable") {
    return await giveBack(session);
  }

  let bound: boolean;

  try {
    bound = await bindSignIn(landing, session.userId);
  } catch {
    await endStarted(session);

    return await giveBack("unavailable");
  }

  if (!bound) {
    await endStarted(session);

    return { status: "unfinished" };
  }

  const claimed = await claimRecord(landing, session);

  const hasNoRecord =
    claimed === "refused" &&
    !(await isSuspendedTenantDonor(session.client, landing.tenantId)) &&
    (await isUnassignedGiver(session.client, landing.tenantId));

  if (!(await keepInBrowser(session))) {
    await endStarted(session);

    return { status: "unfinished" };
  }

  const gift = entryGiftCheckout(request);
  const wanted = gift ?? asked?.next ?? PORTAL;

  return {
    status: "signed-in",
    to: hasNoRecord && isPortalPath(wanted) ? NO_RECORD : wanted,
    cookies: [endSignInAsk(request), ...(gift ? [endEntryGift()] : [])],
  };
}
