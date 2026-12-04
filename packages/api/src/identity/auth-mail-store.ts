import { getAdminClient } from "@asym/database/supabase/admin";
import { sendEmail } from "@asym/email";

import { readAuthSender, type AuthMail } from "../auth/auth-mail";
import {
  evaluateEmailConsentRecord,
  type EmailConsentRecord,
} from "../email/consent";
import {
  deliverMail,
  mailClient,
  refuseMail,
  type MailDependencies,
  type MailOutcome,
  type MailRefusal,
  type MailSender,
} from "../email/gateway";

export type AuthMailPurpose =
  | "auth_recovery"
  | "auth_registration"
  | "auth_invitation"
  | "auth_address_change_current"
  | "auth_address_change_new"
  | "auth_address_changed";

export interface AuthMailRequest {
  tenantId: string;
  purpose: AuthMailPurpose;
  requestId: string;
  recipient: { kind: "login" | "typed"; id: string; email: string };
}

const HARD_SUPPRESSIONS = ["bounce", "spam", "manual"] as const;
const PAGE = 50;

export class AuthMailStoreUnavailableError extends Error {
  constructor() {
    super("Auth mail's suppression list is unavailable.");
    this.name = "AuthMailStoreUnavailableError";
  }
}

type AdminClient = NonNullable<ReturnType<typeof getAdminClient>["client"]>;

function adminClient(): AdminClient {
  const { client } = getAdminClient();
  if (!client) throw new AuthMailStoreUnavailableError();
  return client;
}

async function authSenderOf(tenantId: string): Promise<MailSender | null> {
  const sender = await readAuthSender(tenantId);
  return sender
    ? {
        apiKey: sender.apiKey,
        fromEmail: sender.fromEmail,
        fromName: sender.fromName ?? "",
        replyToEmail: sender.replyTo,
      }
    : null;
}

function consentFor(
  client: AdminClient,
  purpose: AuthMailPurpose,
  tenantId: string,
  email: string,
): Promise<EmailConsentRecord> {
  return evaluateEmailConsentRecord({
    supabaseAdmin: client,
    tenantId,
    email,
    donorId: null,
    messageType: "transactional",
    ...(purpose === "auth_invitation"
      ? { everyDonorAtAddress: true }
      : { hardSuppressionsOnly: true }),
  });
}

function dependencies(
  client: AdminClient,
  purpose: AuthMailPurpose,
): MailDependencies {
  return {
    sendEmail,
    readSender: authSenderOf,
    evaluateConsent: (input) =>
      consentFor(client, purpose, input.tenantId, input.email),
  };
}

function refusalOf(request: AuthMailRequest): MailRefusal {
  return {
    tenantId: request.tenantId,
    purpose: request.purpose,
    source: {
      kind:
        request.purpose === "auth_address_changed"
          ? "address_change"
          : "auth_request",
      id: request.requestId,
    },
    stagedGiftId: null,
    recipient: {
      kind: request.recipient.kind,
      id: request.recipient.id,
      email: request.recipient.email,
      name: null,
      donorId: null,
    },
    submissionKey: `auth/${request.tenantId}/${request.requestId}/${request.purpose}`,
    metadata: { source: "auth_mail" },
  };
}

export async function authMailConsent(input: {
  tenantId: string;
  purpose: AuthMailPurpose;
  email: string;
}): Promise<EmailConsentRecord> {
  return consentFor(adminClient(), input.purpose, input.tenantId, input.email);
}

export async function refuseAuthMail(
  request: AuthMailRequest,
): Promise<MailOutcome | null> {
  const client = adminClient();
  return refuseMail(
    mailClient(client),
    refusalOf(request),
    dependencies(client, request.purpose),
  );
}

export async function deliverAuthMail(
  request: AuthMailRequest,
  mail: AuthMail,
): Promise<MailOutcome> {
  const client = adminClient();
  return deliverMail(
    mailClient(client),
    {
      ...refusalOf(request),
      followUp: false,
      content: () => ({
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
      }),
    },
    dependencies(client, request.purpose),
  );
}

const likePattern = (address: string) =>
  address
    .replace(/[\\%_]/g, (character) => `\\${character}`)
    .replace(/\*/g, "_");

const sameAddress = (stored: unknown, address: string) =>
  typeof stored === "string" &&
  stored.localeCompare(address, "en", { sensitivity: "accent" }) === 0;

export async function hasHardSuppression(
  tenantId: string,
  email: string,
): Promise<boolean> {
  const { client } = getAdminClient();
  if (!client) throw new AuthMailStoreUnavailableError();
  const address = email.trim();
  try {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await client
        .from("email_suppressions")
        .select("id, email, suppression_type")
        .eq("tenant_id", tenantId)
        .ilike("email", likePattern(address))
        .in("suppression_type", [...HARD_SUPPRESSIONS])
        .order("id", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error || !Array.isArray(data))
        throw new AuthMailStoreUnavailableError();
      if (
        data.some((row: { email?: unknown }) => sameAddress(row.email, address))
      )
        return true;
      if (data.length < PAGE) return false;
    }
  } catch {
    throw new AuthMailStoreUnavailableError();
  }
}
