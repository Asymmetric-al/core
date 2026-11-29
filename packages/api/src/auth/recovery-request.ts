import {
  readNameGeneration,
  readNameTenantState,
} from "@asym/auth/request-headers";
import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { after } from "next/server";

import { generateProviderToken } from "./auth-links";
import {
  readAuthSender,
  recoveryMail,
  sendAuthMail,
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
  admitRecoveryRecipient,
  extendLinkIssuanceLease,
  issueProtectedLink,
  releaseLinkIssuanceLease,
  takeLinkIssuance,
  takeLinkIssuanceLease,
  type ProtectedSurface,
} from "../identity/protected-links";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";

export const RECOVERY_LINK_SECONDS = 30 * 60;
const SEND_LEASE_SECONDS = 300;

export const RECOVERY_SENT = {
  ok: true,
  message:
    "If an account uses that address here, we’ve sent it a link to choose a new password.",
} as const;

const SENDER_UNREADY = {
  ok: false,
  code: "RECOVERY_MAIL_UNAVAILABLE",
  error:
    "This organization can’t send email right now, so we couldn’t send a reset link. Ask the organization for help.",
} as const;

const UNAVAILABLE = {
  ok: false,
  code: "RECOVERY_UNAVAILABLE",
  error: "We can’t send a reset link right now. Try again in a few minutes.",
} as const;

export function linkOrigin(host: string): string {
  if (host === "localhost" || host.endsWith(".localhost")) {
    const port = process.env.CORE_LOCAL_NAME_PORT?.trim() ?? "";
    return `http://${host}${/^\d{2,5}$/.test(port) ? `:${port}` : ""}`;
  }
  return `https://${host}`;
}

export interface RecoveryIssue {
  email: string;
  tenantId: string;
  nameGeneration: number;
  surface: ProtectedSurface;
  basePath: string;
  address: string | null;
  visitor: string | null;
  sender: AuthSender;
}

export async function issueRecoveryLink(issue: RecoveryIssue): Promise<string> {
  if (!issue.address) return "no-address";
  if (!(await takeLinkIssuance(signInAccountKey(issue.email), issue.address)))
    return "limited";
  if (await hasHardSuppression(issue.tenantId, issue.email))
    return "suppressed";
  if (!(await admitRecoveryRecipient(issue.nameGeneration, issue.email)))
    return "not-admitted";
  const lease = await takeLinkIssuanceLease(issue.email);
  if (!lease) return "leased";
  try {
    return await issueAndSend(issue, () =>
      extendLinkIssuanceLease(issue.email, lease, SEND_LEASE_SECONDS),
    );
  } finally {
    try {
      await releaseLinkIssuanceLease(issue.email, lease);
    } catch {
      console.error("[auth] recovery_lease_not_released");
    }
  }
}

async function issueAndSend(
  issue: RecoveryIssue,
  holdForSend: () => Promise<boolean>,
): Promise<string> {
  const token = await generateProviderToken(
    "recovery",
    issue.email,
    issue.visitor,
  );
  if (token === null) return "no-login";
  if (token === "unavailable") return "unavailable";
  const { selector, verifier } = newLinkSecrets();
  const issued = await issueProtectedLink({
    nameGeneration: issue.nameGeneration,
    surface: issue.surface,
    kind: "recovery",
    recipientUserId: token.userId,
    recipientEmail: token.email,
    selector,
    verifierDigest: verifierDigest(selector, verifier),
    sealedCredential: sealWithVerifier(token.tokenHash, verifier, {
      tenantId: issue.tenantId,
      nameGeneration: issue.nameGeneration,
      surface: issue.surface,
      kind: "recovery",
      selector,
    }),
    lifetimeSeconds: RECOVERY_LINK_SECONDS,
  });
  if (!issued) return "not-issued";
  const url = `${linkOrigin(issued.host)}${issue.basePath}/auth/link/${selector}#v1.${verifier}`;
  if (!(await holdForSend())) return "lease-lost";
  const sent = await sendAuthMail(
    issue.sender,
    token.email,
    recoveryMail(issue.sender.fromName, url),
    `auth-link:${selector}`,
  );
  return sent ? "sent" : "send-failed";
}

async function issueQuietly(issue: RecoveryIssue): Promise<void> {
  try {
    const outcome = await issueRecoveryLink(issue);
    if (outcome === "unavailable" || outcome === "send-failed")
      console.error(`[auth] recovery_link_${outcome.replace("-", "_")}`);
  } catch {
    console.error("[auth] recovery_link_unavailable");
  }
}

export async function POST(request: Request) {
  if (!isServeUnderPathsEnabled()) return new Response(null, { status: 404 });
  let body: unknown;
  try {
    body = await ensureJsonBody(request);
  } catch (error) {
    return noStoreJson(
      {
        ok: false,
        code: "RECOVERY_INVALID",
        error:
          error instanceof ApiHttpError ? error.message : "Invalid JSON body",
      },
      400,
    );
  }
  const email = readEmail((body as { email?: unknown } | null)?.email);
  if (!email)
    return noStoreJson(
      {
        ok: false,
        code: "RECOVERY_INVALID",
        error: "Enter your email address.",
      },
      400,
    );

  const name = readNameTenantState(request.headers);
  const generation = readNameGeneration(request.headers);
  if (name.kind !== "valid" || generation.kind !== "valid")
    return noStoreJson(UNAVAILABLE, 503);
  const address = signInClientAddress(request);
  if (!address) return noStoreJson(UNAVAILABLE, 503);

  let sender: AuthSender | null;
  try {
    sender = await readAuthSender(name.tenantId);
  } catch {
    return noStoreJson(UNAVAILABLE, 503);
  }
  if (!sender) return noStoreJson(SENDER_UNREADY, 503);

  const base = appBasePath();
  const issue: RecoveryIssue = {
    email,
    tenantId: name.tenantId,
    nameGeneration: generation.generation,
    surface: surfaceOfBase(base),
    basePath: base,
    address,
    visitor: visitorAddress(request),
    sender,
  };
  after(() => issueQuietly(issue));
  return noStoreJson(RECOVERY_SENT);
}
