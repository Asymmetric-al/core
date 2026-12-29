import { randomUUID } from "node:crypto";

import {
  isOrganizationNameRequest,
  organizationNameRefusalResponse,
} from "@asym/auth/organization-name";
import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { after } from "next/server";
import { z } from "zod";

import { generateProviderToken } from "./auth-links";
import type { ProviderTokenKind } from "./auth-links";
import { readAuthSender } from "./auth-mail";
import type { AuthMail, AuthSender } from "./auth-mail";
import { surfaceOfRequest } from "./doorway-page";
import {
  CORE_LINK_GENERATION,
  newLinkSecrets,
  sealWithVerifier,
  verifierDigest,
} from "./link-seal";
import {
  noStoreJson,
  readEmail,
  signInAccountKey,
  signInClientAddress,
  visitorAddress,
} from "./sign-in-answers";
import { endUnsentLink, mailNotSent } from "./unsent-link";
import { keepEntryGift, readEntrySite } from "./website-hand-off";
import type { MailOutcome } from "../email/gateway";
import { authMailConsent, deliverAuthMail } from "../identity/auth-mail-store";
import type {
  AuthMailRequest,
  AuthMailAnchor,
} from "../identity/auth-mail-store";
import {
  extendLinkIssuanceLease,
  issueProtectedLink,
  readSoleRecoveryAssignment,
  releaseLinkIssuanceLease,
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
  email: string;
  tenantId: string;
  anchor: OrganizationAnchor;
  surface: ProtectedSurface;
  basePath: string;
  address: string | null;
  visitor: string | null;
  sender: AuthSender;
}

interface Refusal {
  ok: false;
  code: string;
  error: string;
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
  mail: (request: LinkRequest) => LinkText | Promise<LinkText | null>;
  answers: {
    sent: { ok: true; message: string };
    invalid: Refusal;
    unavailable: Refusal;
  };
}

const purposeOf = (link: MailedLink) =>
  link.kind === "recovery" ? "auth_recovery" : "auth_registration";

async function issueAndSend(
  request: LinkRequest,
  link: MailedLink,
  dispatch: LinkMail,
  holdForSend: () => Promise<boolean>,
): Promise<string> {
  const mailTo = await link.mail(request);

  if (mailTo === null) {
    return "unavailable";
  }

  const token = await generateProviderToken(
    link.tokenKind,
    request.email,
    request.visitor,
  );

  if (token === null) {
    return "no-login";
  }

  if (token === "unavailable") {
    return "unavailable";
  }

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
    recipientEmail: token.email,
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
        recipient: { kind: "login", id: token.userId, email: token.email },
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

export async function issueMailedLink(
  request: LinkRequest,
  link: MailedLink,
  dispatch: LinkMail = defaultLinkMail(),
): Promise<string> {
  if (!request.address) {
    return "no-address";
  }

  if (
    !(await takeLinkIssuance(signInAccountKey(request.email), request.address))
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

  const lease = await takeLinkIssuanceLease(request.email);

  if (!lease) {
    return "leased";
  }

  try {
    return await issueAndSend(request, link, dispatch, () =>
      extendLinkIssuanceLease(request.email, lease, SEND_LEASE_SECONDS),
    );
  } finally {
    try {
      await releaseLinkIssuanceLease(request.email, lease);
    } catch {
      console.error(`[auth] ${link.kind}_lease_not_released`);
    }
  }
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
  const entry = await readEntrySite(asked.request);

  if (entry) {
    return { tenantId: entry.tenantId, anchor: { site: entry.siteId } };
  }

  if (link.needsEntrySite) {
    return null;
  }

  const sole = await readSoleRecoveryAssignment(asked.email);

  return sole
    ? { tenantId: sole.tenantId, anchor: { membership: sole.membershipId } }
    : null;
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

    const sender = await readAuthSender(chosen.tenantId);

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
        visitor: asked.visitor,
        sender,
      },
      link,
      dispatch,
    );

    if (outcome === "unavailable" || outcome === "send-failed") {
      console.error(`[auth] ${link.kind}_link_${outcome.replace("-", "_")}`);
    }
  } catch {
    console.error(`[auth] ${link.kind}_link_unavailable`);
  }
}

export function mailedLinkRoute(
  link: MailedLink,
  dispatch: LinkMail = defaultLinkMail(),
) {
  return async function POST(request: Request): Promise<Response> {
    if (isOrganizationNameRequest(request)) {
      return organizationNameRefusalResponse();
    }

    const surface = surfaceOfRequest(request);

    if (!surface || !link.surfaces.includes(surface)) {
      return new Response(null, { status: 404 });
    }

    let body: unknown;

    try {
      body = await ensureJsonBody(request);
    } catch (error) {
      return noStoreJson(
        {
          ...link.answers.invalid,
          error:
            error instanceof ApiHttpError ? error.message : "Invalid JSON body",
        },
        400,
      );
    }

    const parsed = mailedLinkBody.safeParse(body);
    const email = parsed.success ? readEmail(parsed.data.email) : null;

    if (!parsed.success || !email) {
      return noStoreJson(link.answers.invalid, 400);
    }

    const address = signInClientAddress(request);

    if (!address) {
      return noStoreJson(link.answers.unavailable, 503);
    }

    const asked: AskedLink = {
      request,
      email,
      surface,
      basePath: isServeUnderPathsEnabled() ? appBasePath() : "",
      address,
      visitor: visitorAddress(request),
    };

    after(() => issueQuietly(asked, link, dispatch));

    const sent = noStoreJson(link.answers.sent);

    const gift = link.keepsEntryGift ? keepEntryGift(parsed.data.next) : null;

    if (gift) {
      sent.headers.append("set-cookie", gift);
    }

    return sent;
  };
}
