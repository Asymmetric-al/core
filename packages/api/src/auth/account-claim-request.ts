import { createHash, randomBytes, randomUUID } from "node:crypto";

import { loginMailbox } from "@asym/auth/login-mailbox";
import type { MailAddress } from "@asym/auth/login-mailbox";
import {
  isOrganizationNameRequest,
  organizationNameRefusalResponse,
} from "@asym/auth/organization-name";
import { providerDidNotAnswer } from "@asym/auth/provider-answer";
import {
  accountTenantIdOf,
  readAccountTenantState,
  TENANT_HEADER,
} from "@asym/auth/request-headers";
import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { createClient } from "@asym/database/supabase/server";
import { after } from "next/server";

import { accountClaimMail } from "./auth-mail";
import type { AuthMail } from "./auth-mail";
import { historyIsConnected } from "./doorway-account-claim";
import { surfaceOfRequest } from "./doorway-page";
import { issuanceLeaseKey, issuanceLimitKeys } from "./issuance-keys";
import { linkOrigin } from "./link-request";
import {
  CORE_LINK_GENERATION,
  newLinkSecrets,
  sealWithVerifier,
  verifierDigest,
} from "./link-seal";
import { readNamedSender } from "./organization-name";
import { noStoreJson, signInClientAddress } from "./sign-in-answers";
import { endUnsentLink, mailNotSent, reportLinkOutcome } from "./unsent-link";
import type { LinkOutcome } from "./unsent-link";
import { lookUpRegistrationSite } from "./website-hand-off";
import type { MailOutcome } from "../email/gateway";
import { authMailConsent, deliverAuthMail } from "../identity/auth-mail-store";
import type {
  AuthMailRequest,
  AuthMailAnchor,
} from "../identity/auth-mail-store";
import {
  extendLinkIssuanceLease,
  issueAccountClaimLink,
  releaseLinkIssuanceLease,
  takeLinkIssuance,
  takeLinkIssuanceLease,
} from "../identity/protected-links";
import { ensureJsonBody } from "../shared/http-errors";
import { createRequestSessionClient } from "../shared/request-session-client";
import type { RequestSessionClient } from "../shared/request-session-client";

const KIND = "account_claim";
const PURPOSE = "auth_account_claim";
const SEND_LEASE_SECONDS = 300;

export const CLAIM_RECEIVED = {
  ok: true,
  message: "Request received.",
} as const;

const CLAIM_INVALID = {
  ok: false,
  code: "CLAIM_INVALID",
  error: "Send the request as JSON.",
} as const;

const CLAIM_SIGN_IN = {
  ok: false,
  code: "CLAIM_SIGN_IN",
  error: "Sign in to add your giving history.",
} as const;

const CLAIM_NO_SITE = {
  ok: false,
  code: "CLAIM_NO_SITE",
  error: "Open this page from your organization’s website.",
} as const;

const CLAIM_UNAVAILABLE = {
  ok: false,
  code: "CLAIM_UNAVAILABLE",
  error: "We can’t send a link right now. Try again in a few minutes.",
} as const;

interface ClaimMail {
  authMailConsent: (
    input: Parameters<typeof authMailConsent>[0],
  ) => Promise<{ allowed: boolean }>;
  deliverAuthMail: (
    request: AuthMailRequest,
    mail: AuthMail,
    anchor: AuthMailAnchor,
    onProviderCall: () => void,
  ) => Promise<Pick<MailOutcome, "status" | "called">>;
}

interface AskedClaim {
  mail: ClaimMail;
  session: RequestSessionClient;
  userId: string;
  email: MailAddress;
  tenantId: string;
  siteId: string;
  address: string;
  addressTenantId: string | null;
  basePath: string;
}

async function openAndSend(
  asked: AskedClaim,
  organization: string,
  holdForSend: () => Promise<boolean>,
): Promise<LinkOutcome> {
  const { error } = await asked.session
    .rpc("start_account_claim", { p_tenant_id: asked.tenantId })
    .setHeader(TENANT_HEADER, asked.tenantId);

  if (error) {
    return "unavailable";
  }

  const token = randomBytes(32).toString("base64url");
  const { selector, verifier } = newLinkSecrets();

  const issuedLink = {
    selector,
    verifierDigest: verifierDigest(selector, verifier),
  };

  const issuance = {
    site: asked.siteId,
    userId: asked.userId,
    selector,
    verifierDigest: issuedLink.verifierDigest,
    sealedCredential: sealWithVerifier(token, verifier, {
      tenantId: asked.tenantId,
      nameGeneration: CORE_LINK_GENERATION,
      surface: "donor_account",
      kind: KIND,
      selector,
    }),
    tokenSha256: createHash("sha256").update(token, "utf-8").digest(),
  };

  let providerCalled = false;

  try {
    const issued = await issueAccountClaimLink(issuance);

    if (!issued) {
      return "not-issued";
    }

    const url = `${linkOrigin(issued.host)}${asked.basePath}/auth/link/${selector}#v1.${verifier}`;

    if (!(await holdForSend())) {
      await endUnsentLink(issuedLink, KIND);

      return "lease-lost";
    }

    const mailed = await asked.mail.deliverAuthMail(
      {
        tenantId: asked.tenantId,
        purpose: PURPOSE,
        requestId: randomUUID(),
        recipient: { kind: "login", id: asked.userId, email: issued.email },
      },
      accountClaimMail(organization, url),
      { selector },
      () => {
        providerCalled = true;
      },
    );

    if (mailed.status === "sent") {
      return "sent";
    }

    if (mailNotSent(mailed) || (mailed.called && !providerCalled)) {
      await endUnsentLink(issuedLink, KIND);
    }

    return mailed.status === "suppressed" ? "suppressed" : "send-failed";
  } catch (error_) {
    if (!providerCalled) {
      await endUnsentLink(issuedLink, KIND);
    }

    throw error_;
  }
}

async function issueClaim(asked: AskedClaim): Promise<LinkOutcome> {
  const sender = await readNamedSender(asked.tenantId);

  if (!sender?.organization) {
    return "no-sender";
  }

  const { organization } = sender;

  if (
    !(await takeLinkIssuance(
      ...issuanceLimitKeys(asked.addressTenantId, asked.email, asked.address),
    ))
  ) {
    return "limited";
  }

  const consent = await asked.mail.authMailConsent({
    tenantId: asked.tenantId,
    purpose: PURPOSE,
    email: asked.email,
  });

  if (!consent.allowed) {
    return "suppressed";
  }

  const leaseKey = issuanceLeaseKey(
    "donor_account",
    asked.tenantId,
    asked.email,
  );

  const lease = await takeLinkIssuanceLease(leaseKey);

  if (!lease) {
    return "leased";
  }

  try {
    return await openAndSend(asked, organization, () =>
      extendLinkIssuanceLease(leaseKey, lease, SEND_LEASE_SECONDS),
    );
  } finally {
    try {
      await releaseLinkIssuanceLease(leaseKey, lease);
    } catch {
      console.error(`[auth] ${KIND}_lease_not_released`);
    }
  }
}

async function claimQuietly(asked: AskedClaim): Promise<void> {
  try {
    reportLinkOutcome(KIND, await issueClaim(asked));
  } catch {
    console.error(`[auth] ${KIND}_link_unavailable`);
  }
}

async function signedInLogin(
  session: RequestSessionClient,
): Promise<{ id: string; email?: string } | null | "unavailable"> {
  try {
    const { data, error } = await session.auth.getUser();

    if (providerDidNotAnswer(error)) {
      return "unavailable";
    }

    return data.user?.email?.trim() ? data.user : null;
  } catch {
    return "unavailable";
  }
}

export async function requestAccountClaim(
  request: Request,
  mail: ClaimMail,
): Promise<Response> {
  if (isOrganizationNameRequest(request)) {
    return organizationNameRefusalResponse();
  }

  if (surfaceOfRequest(request) !== "donor_account") {
    return new Response(null, { status: 404 });
  }

  try {
    await ensureJsonBody(request);
  } catch {
    return noStoreJson(CLAIM_INVALID, 400);
  }

  const session = await createRequestSessionClient(request, null);
  const login = await signedInLogin(session);

  if (login === "unavailable") {
    return noStoreJson(CLAIM_UNAVAILABLE, 503);
  }

  if (!login) {
    return noStoreJson(CLAIM_SIGN_IN, 401);
  }

  const email = await loginMailbox(session, login).catch(() => null);

  if (!email) {
    return noStoreJson(CLAIM_UNAVAILABLE, 503);
  }

  const entry = await lookUpRegistrationSite(request);

  if (entry.kind === "unavailable") {
    return noStoreJson(CLAIM_UNAVAILABLE, 503);
  }

  if (entry.kind === "none") {
    return noStoreJson(CLAIM_NO_SITE, 409);
  }

  const address = signInClientAddress(request);

  if (!address) {
    return noStoreJson(CLAIM_UNAVAILABLE, 503);
  }

  const asked: AskedClaim = {
    mail,
    session,
    userId: login.id,
    email: email.trim(),
    tenantId: entry.site.tenantId,
    siteId: entry.site.siteId,
    address,
    addressTenantId: accountTenantIdOf(readAccountTenantState(request.headers)),
    basePath: isServeUnderPathsEnabled() ? appBasePath() : "",
  };

  after(() => claimQuietly(asked));

  return noStoreJson(CLAIM_RECEIVED);
}

export type ClaimPageState =
  | "signed_out"
  | "no_site"
  | "linked"
  | "claim"
  | "unavailable";

export async function readClaimPageState(
  headers: Headers,
): Promise<ClaimPageState> {
  const session = await createClient(null);
  const login = await signedInLogin(session);

  if (login === "unavailable") {
    return login;
  }

  if (!login) {
    return "signed_out";
  }

  const entry = await lookUpRegistrationSite(
    new Request("http://localhost/auth/claim", { headers }),
  );

  if (entry.kind === "unavailable") {
    return entry.kind;
  }

  if (entry.kind === "none") {
    return "no_site";
  }

  return (await historyIsConnected(entry.site.tenantId, session))
    ? "linked"
    : "claim";
}

export async function POST(request: Request): Promise<Response> {
  return await requestAccountClaim(request, {
    authMailConsent,
    deliverAuthMail,
  });
}
