import {
  readNameGeneration,
  readNameTenantState,
} from "@asym/auth/request-headers";
import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { after } from "next/server";
import { z } from "zod";

import { generateProviderToken, type ProviderTokenKind } from "./auth-links";
import {
  readAuthSender,
  sendAuthMail,
  type AuthMail,
  type AuthSender,
} from "./auth-mail";
import { surfaceOfBase } from "./doorway-page";
import { newLinkSecrets, sealWithVerifier, verifierDigest } from "./link-seal";
import {
  noStoreJson,
  readEmail,
  signInAccountKey,
  signInClientAddress,
  visitorAddress,
} from "./sign-in-answers";
import { hasHardSuppression } from "../identity/auth-mail-store";
import {
  extendLinkIssuanceLease,
  issueProtectedLink,
  releaseLinkIssuanceLease,
  takeLinkIssuance,
  takeLinkIssuanceLease,
  type ProtectedSurface,
} from "../identity/protected-links";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";

const SEND_LEASE_SECONDS = 300;

export const mailedLinkBody = z.object({ email: z.string() });

export function linkOrigin(host: string): string {
  if (host === "localhost" || host.endsWith(".localhost")) {
    const port = process.env.CORE_LOCAL_NAME_PORT?.trim() ?? "";
    return `http://${host}${/^\d{2,5}$/.test(port) ? `:${port}` : ""}`;
  }
  return `https://${host}`;
}

export interface LinkRequest {
  email: string;
  tenantId: string;
  nameGeneration: number;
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

export interface MailedLink {
  kind: "recovery" | "registration";
  tokenKind: ProviderTokenKind;
  lifetimeSeconds: number;
  surfaces: readonly ProtectedSurface[];
  admit(request: LinkRequest): Promise<boolean>;
  mail(organization: string | null, url: string): AuthMail;
  answers: {
    sent: { ok: true; message: string };
    invalid: Refusal;
    unavailable: Refusal;
    senderUnready: Refusal;
  };
}

export async function issueMailedLink(
  request: LinkRequest,
  link: MailedLink,
): Promise<string> {
  if (!request.address) return "no-address";
  if (
    !(await takeLinkIssuance(signInAccountKey(request.email), request.address))
  )
    return "limited";
  if (await hasHardSuppression(request.tenantId, request.email))
    return "suppressed";
  if (!(await link.admit(request))) return "not-admitted";
  const lease = await takeLinkIssuanceLease(request.email);
  if (!lease) return "leased";
  try {
    return await issueAndSend(request, link, () =>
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

async function issueAndSend(
  request: LinkRequest,
  link: MailedLink,
  holdForSend: () => Promise<boolean>,
): Promise<string> {
  const token = await generateProviderToken(
    link.tokenKind,
    request.email,
    request.visitor,
  );
  if (token === null) return "no-login";
  if (token === "unavailable") return "unavailable";
  const { selector, verifier } = newLinkSecrets();
  const issued = await issueProtectedLink({
    nameGeneration: request.nameGeneration,
    surface: request.surface,
    kind: link.kind,
    recipientUserId: token.userId,
    recipientEmail: token.email,
    selector,
    verifierDigest: verifierDigest(selector, verifier),
    sealedCredential: sealWithVerifier(token.tokenHash, verifier, {
      tenantId: request.tenantId,
      nameGeneration: request.nameGeneration,
      surface: request.surface,
      kind: link.kind,
      selector,
    }),
    lifetimeSeconds: link.lifetimeSeconds,
  });
  if (!issued) return "not-issued";
  const url = `${linkOrigin(issued.host)}${request.basePath}/auth/link/${selector}#v1.${verifier}`;
  if (!(await holdForSend())) return "lease-lost";
  const sent = await sendAuthMail(
    request.sender,
    token.email,
    link.mail(request.sender.fromName, url),
    `auth-link:${selector}`,
  );
  return sent ? "sent" : "send-failed";
}

async function issueQuietly(
  request: LinkRequest,
  link: MailedLink,
): Promise<void> {
  try {
    const outcome = await issueMailedLink(request, link);
    if (outcome === "unavailable" || outcome === "send-failed")
      console.error(`[auth] ${link.kind}_link_${outcome.replace("-", "_")}`);
  } catch {
    console.error(`[auth] ${link.kind}_link_unavailable`);
  }
}

export function mailedLinkRoute(link: MailedLink) {
  return async function POST(request: Request): Promise<Response> {
    if (!isServeUnderPathsEnabled()) return new Response(null, { status: 404 });
    const base = appBasePath();
    const surface = surfaceOfBase(base);
    if (!link.surfaces.includes(surface))
      return new Response(null, { status: 404 });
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
    if (!email) return noStoreJson(link.answers.invalid, 400);

    const name = readNameTenantState(request.headers);
    const generation = readNameGeneration(request.headers);
    if (name.kind !== "valid" || generation.kind !== "valid")
      return noStoreJson(link.answers.unavailable, 503);
    const address = signInClientAddress(request);
    if (!address) return noStoreJson(link.answers.unavailable, 503);

    let sender: AuthSender | null;
    try {
      sender = await readAuthSender(name.tenantId);
    } catch {
      return noStoreJson(link.answers.unavailable, 503);
    }
    if (!sender) return noStoreJson(link.answers.senderUnready, 503);

    const issue: LinkRequest = {
      email,
      tenantId: name.tenantId,
      nameGeneration: generation.generation,
      surface,
      basePath: base,
      address,
      visitor: visitorAddress(request),
      sender,
    };
    after(() => issueQuietly(issue, link));
    return noStoreJson(link.answers.sent);
  };
}
