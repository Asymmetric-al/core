import { randomUUID } from "node:crypto";

import { ownCookieRoute } from "@asym/auth/account-cookies";
import { isDonorAccountZoneSet } from "@asym/auth/donor-account-zone";
import { providerAddressOf } from "@asym/auth/login-mailbox";
import type { MailAddress, ProviderAddress } from "@asym/auth/login-mailbox";
import {
  isOrganizationNameRequest,
  organizationNameRefusalResponse,
} from "@asym/auth/organization-name";
import {
  accountTenantIdOf,
  readAccountTenantState,
} from "@asym/auth/request-headers";
import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { after } from "next/server";
import { z } from "zod";

import { loginAddressAt } from "./account-login";
import { generateProviderToken } from "./auth-links";
import type { ProviderTokenKind } from "./auth-links";
import type { AuthMail } from "./auth-mail";
import { surfaceOfRequest } from "./doorway-page";
import { issuanceLeaseKey, issuanceLimitKeys } from "./issuance-keys";
import {
  CORE_LINK_GENERATION,
  newLinkSecrets,
  sealWithVerifier,
  verifierDigest,
} from "./link-seal";
import { readNamedSender } from "./organization-name";
import type { NamedSender } from "./organization-name";
import {
  noStoreJson,
  readEmail,
  signInClientAddress,
  visitorAddress,
} from "./sign-in-answers";
import { endUnsentLink, mailNotSent, reportLinkOutcome } from "./unsent-link";
import type { LinkOutcome } from "./unsent-link";
import {
  keepEntryGift,
  readEntrySite,
  readRegistrationSite,
} from "./website-hand-off";
import type { MailOutcome } from "../email/gateway";
import { authMailConsent, deliverAuthMail } from "../identity/auth-mail-store";
import type {
  AuthMailRequest,
  AuthMailAnchor,
} from "../identity/auth-mail-store";
import {
  extendLinkIssuanceLease,
  issueProtectedLink,
  readOrganizationAccount,
  readSoleRecoveryAssignment,
  releaseLinkIssuanceLease,
  reserveDonorLogin,
  takeLinkIssuance,
  takeLinkIssuanceLease,
} from "../identity/protected-links";
import type { ProtectedSurface } from "../identity/protected-links";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";

const SEND_LEASE_SECONDS = 300;

export const mailedLinkBody = z.object({
  email: z.string(),
  next: z.string().optional().catch(undefined),
});

const LOOPBACK_NAME = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;

export function linkOrigin(host: string): string {
  const port = /:(\d{2,5})$/.exec(host);
  const name = port ? host.slice(0, -port[0].length) : host;

  if (LOOPBACK_NAME.test(name) || name.endsWith(".localhost")) {
    const local = process.env.CORE_LOCAL_NAME_PORT?.trim() ?? "";

    return `http://${host}${!port && /^\d{2,5}$/.test(local) ? `:${local}` : ""}`;
  }

  return `https://${host}`;
}

export type OrganizationAnchor =
  | { readonly site: string }
  | { readonly membership: string };

export interface LinkRequest {
  email: MailAddress;
  tenantId: string;
  anchor: OrganizationAnchor;
  surface: ProtectedSurface;
  basePath: string;
  address: string | null;
  addressTenantId: string | null;
  visitor: string | null;
  sender: NamedSender;
}

interface Refusal {
  ok: false;
  code: string;
  error: string;
}

export interface MailAskAnswers {
  sent: { ok: true; message: string };
  invalid: Refusal;
  unavailable: Refusal;
}

export interface LinkMail {
  issueProtectedLink?: typeof issueProtectedLink;
  authMailConsent: (
    input: Parameters<typeof authMailConsent>[0],
  ) => Promise<{ allowed: boolean }>;
  deliverAuthMail: (
    request: AuthMailRequest,
    mail: AuthMail,
    anchor: AuthMailAnchor,
  ) => Promise<Pick<MailOutcome, "status">>;
}

function defaultLinkMail(): LinkMail {
  return { authMailConsent, deliverAuthMail };
}

type LinkText = (url: string) => AuthMail;

export interface MailedLink {
  kind: "recovery" | "registration";
  tokenKind: ProviderTokenKind;
  lifetimeSeconds: number;
  surfaces: readonly ProtectedSurface[];
  needsEntrySite: boolean;
  keepsEntryGift: boolean;
  admit: (request: LinkRequest) => Promise<boolean>;
  issue?: typeof issueProtectedLink;
  mail: (request: LinkRequest) => LinkText | null;
  answers: MailAskAnswers;
}

const purposeOf = (link: MailedLink) =>
  link.kind === "recovery" ? "auth_recovery" : "auth_registration";

async function loginAddressFor(
  { surface, tenantId, anchor, addressTenantId, email }: LinkRequest,
  kind: MailedLink["kind"],
): Promise<ProviderAddress | null> {
  const shared = providerAddressOf({ email });

  if (surface !== "donor_account" || !isDonorAccountZoneSet()) {
    return shared;
  }

  if (kind === "recovery") {
    return await loginAddressAt(tenantId, email);
  }

  const reserved =
    "site" in anchor
      ? await reserveDonorLogin({ kind: "site", siteId: anchor.site }, email)
      : null;

  return reserved ?? (addressTenantId === null ? shared : null);
}

async function issueAndSend(
  request: LinkRequest,
  link: MailedLink,
  dispatch: LinkMail,
  holdForSend: () => Promise<boolean>,
): Promise<LinkOutcome> {
  const mailTo = link.mail(request);

  if (mailTo === null) {
    return "unavailable";
  }

  const loginAddress = await loginAddressFor(request, link.kind);

  if (loginAddress === null) {
    return "no-login";
  }

  const token = await generateProviderToken(
    link.tokenKind,
    loginAddress,
    request.visitor,
  );

  if (token === null) {
    return "no-login";
  }

  if (token === "unavailable") {
    return "unavailable";
  }

  const mailbox = request.email.toLowerCase();
  const { selector, verifier } = newLinkSecrets();

  const issuedLink = {
    selector,
    verifierDigest: verifierDigest(selector, verifier),
  };

  const issueLink =
    dispatch.issueProtectedLink ?? link.issue ?? issueProtectedLink;

  const issued = await issueLink({
    anchor: request.anchor,
    surface: request.surface,
    kind: link.kind,
    recipientUserId: token.userId,
    recipientEmail: mailbox,
    selector,
    verifierDigest: issuedLink.verifierDigest,
    sealedCredential: sealWithVerifier(token.tokenHash, verifier, {
      tenantId: request.tenantId,
      nameGeneration: CORE_LINK_GENERATION,
      surface: request.surface,
      kind: link.kind,
      selector,
    }),
    lifetimeSeconds: link.lifetimeSeconds,
  });

  if (!issued) {
    return "not-issued";
  }

  const url = `${linkOrigin(issued.host)}${request.basePath}/auth/link/${selector}#v1.${verifier}`;
  let asked = false;

  try {
    if (!(await holdForSend())) {
      return "lease-lost";
    }

    asked = true;

    const mailed = await dispatch.deliverAuthMail(
      {
        tenantId: request.tenantId,
        purpose: purposeOf(link),
        requestId: randomUUID(),
        recipient: { kind: "login", id: token.userId, email: mailbox },
      },
      mailTo(url),
      { selector },
    );

    if (mailed.status === "sent") {
      return "sent";
    }

    if (mailNotSent(mailed)) {
      await endUnsentLink(issuedLink, link.kind);
    }

    return mailed.status === "suppressed" ? "suppressed" : "send-failed";
  } finally {
    if (!asked) {
      await endUnsentLink(issuedLink, link.kind);
    }
  }
}

export async function underSendLease<Outcome extends string>(
  leaseKey: string,
  label: string,
  send: (holdForSend: () => Promise<boolean>) => Promise<Outcome>,
): Promise<Outcome | "leased"> {
  const lease = await takeLinkIssuanceLease(leaseKey);

  if (!lease) {
    return "leased";
  }

  try {
    return await send(() =>
      extendLinkIssuanceLease(leaseKey, lease, SEND_LEASE_SECONDS),
    );
  } finally {
    try {
      await releaseLinkIssuanceLease(leaseKey, lease);
    } catch {
      console.error(`[auth] ${label}_lease_not_released`);
    }
  }
}

export async function issueMailedLink(
  request: LinkRequest,
  link: MailedLink,
  dispatch: LinkMail = defaultLinkMail(),
): Promise<LinkOutcome> {
  if (!request.address) {
    return "no-address";
  }

  if (
    !(await takeLinkIssuance(
      ...issuanceLimitKeys(
        request.addressTenantId,
        request.email,
        request.address,
      ),
    ))
  ) {
    return "limited";
  }

  const consent = await dispatch.authMailConsent({
    tenantId: request.tenantId,
    purpose: purposeOf(link),
    email: request.email,
  });

  if (!consent.allowed) {
    return "suppressed";
  }

  if (!(await link.admit(request))) {
    return "not-admitted";
  }

  return await underSendLease(
    issuanceLeaseKey(request.surface, request.tenantId, request.email),
    link.kind,
    (holdForSend) => issueAndSend(request, link, dispatch, holdForSend),
  );
}

interface AskedLink {
  request: Request;
  email: string;
  surface: ProtectedSurface;
  basePath: string;
  address: string;
  visitor: string | null;
}

async function chooseOrganization(
  asked: AskedLink,
  link: MailedLink,
): Promise<{ tenantId: string; anchor: OrganizationAnchor } | null> {
  if (link.needsEntrySite) {
    const site = await readRegistrationSite(asked.request);

    return site && { tenantId: site.tenantId, anchor: { site: site.siteId } };
  }

  const account = readAccountTenantState(asked.request.headers);

  if (account.kind === "invalid") {
    return null;
  }

  if (account.kind === "valid") {
    const { tenantId } = account;
    const membership = await readOrganizationAccount(tenantId, asked.email);

    return membership === null ? null : { tenantId, anchor: { membership } };
  }

  const entry = await readEntrySite(asked.request);

  if (entry) {
    return { tenantId: entry.tenantId, anchor: { site: entry.siteId } };
  }

  const sole = await readSoleRecoveryAssignment(asked.email);

  return (
    sole && {
      tenantId: sole.tenantId,
      anchor: { membership: sole.membershipId },
    }
  );
}

async function issueQuietly(
  asked: AskedLink,
  link: MailedLink,
  dispatch: LinkMail,
): Promise<void> {
  try {
    const chosen = await chooseOrganization(asked, link);

    if (!chosen) {
      return;
    }

    const sender = await readNamedSender(chosen.tenantId);

    if (!sender) {
      return;
    }

    const outcome = await issueMailedLink(
      {
        email: asked.email,
        tenantId: chosen.tenantId,
        anchor: chosen.anchor,
        surface: asked.surface,
        basePath: asked.basePath,
        address: asked.address,
        addressTenantId: accountTenantIdOf(
          readAccountTenantState(asked.request.headers),
        ),
        visitor: asked.visitor,
        sender,
      },
      link,
      dispatch,
    );

    reportLinkOutcome(link.kind, outcome);
  } catch {
    console.error(`[auth] ${link.kind}_link_unavailable`);
  }
}

export async function readMailAsk(
  request: Request,
  answers: MailAskAnswers,
): Promise<{ email: string; address: string; next?: string } | Response> {
  let body: unknown;

  try {
    body = await ensureJsonBody(request);
  } catch (error) {
    return noStoreJson(
      {
        ...answers.invalid,
        error:
          error instanceof ApiHttpError ? error.message : "Invalid JSON body",
      },
      400,
    );
  }

  const parsed = mailedLinkBody.safeParse(body);
  const email = parsed.success ? readEmail(parsed.data.email) : null;

  if (!parsed.success || !email) {
    return noStoreJson(answers.invalid, 400);
  }

  const address = signInClientAddress(request);

  if (!address) {
    return noStoreJson(answers.unavailable, 503);
  }

  return { email, address, next: parsed.data.next };
}

export function mailedLinkRoute(
  link: MailedLink,
  dispatch: LinkMail = defaultLinkMail(),
) {
  return ownCookieRoute(async (request): Promise<Response> => {
    if (isOrganizationNameRequest(request)) {
      return organizationNameRefusalResponse();
    }

    const surface = surfaceOfRequest(request);

    if (!surface || !link.surfaces.includes(surface)) {
      return new Response(null, { status: 404 });
    }

    const ask = await readMailAsk(request, link.answers);

    if (ask instanceof Response) {
      return ask;
    }

    const asked: AskedLink = {
      request,
      email: ask.email,
      surface,
      basePath: isServeUnderPathsEnabled() ? appBasePath() : "",
      address: ask.address,
      visitor: visitorAddress(request),
    };

    after(() => issueQuietly(asked, link, dispatch));

    const sent = noStoreJson(link.answers.sent);

    const gift = link.keepsEntryGift ? keepEntryGift(ask.next) : null;

    if (gift) {
      sent.headers.append("set-cookie", gift);
    }

    return sent;
  });
}
