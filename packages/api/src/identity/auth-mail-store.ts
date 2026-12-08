import { getAdminClient } from "@asym/database/supabase/admin";
import { sendEmail } from "@asym/email";

import { readAuthSender, type AuthMail } from "../auth/auth-mail";
import { isBareMailbox } from "../email/address";
import {
  evaluateEmailConsentRecord,
  type EmailConsentRecord,
} from "../email/consent";
import {
  deliverMail,
  mailClient,
  refuseMail,
  unaddressableMail,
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
  | "auth_address_changed"
  | "auth_account_claim";

export type AuthMailRequest<P extends AuthMailPurpose = AuthMailPurpose> = {
  purpose: P;
  tenantId: string;
  requestId: string;
  recipient: { kind: "login" | "typed"; id: string; email: string };
};

export type AuthMailAnchor = { selector: string } | { membershipId: string };

export class AuthMailStoreUnavailableError extends Error {
  constructor() {
    super("Auth mail's records are unavailable.");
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

async function refusalOf(
  client: AdminClient,
  request: AuthMailRequest,
  anchor?: AuthMailAnchor,
): Promise<MailRefusal> {
  let sourceId: string;
  const metadata: MailRefusal["metadata"] = { source: "auth_mail" };
  if (request.purpose === "auth_address_changed") {
    sourceId = request.requestId;
  } else if (!anchor) {
    throw new AuthMailStoreUnavailableError();
  } else if ("membershipId" in anchor) {
    sourceId = anchor.membershipId;
    metadata.anchor_kind = "membership";
  } else {
    const { data, error } = await mailClient(client).rpc(
      "mail_link_source_id",
      {
        p_kind: request.purpose.slice("auth_".length),
        p_selector: anchor.selector,
      },
    );
    if (error) throw new AuthMailStoreUnavailableError();
    if (data === null)
      throw Object.assign(new Error("mail_anchor_not_found"), {
        code: "42501",
      });
    if (typeof data !== "string" || !data)
      throw new AuthMailStoreUnavailableError();
    sourceId = data;
  }
  return {
    tenantId: request.tenantId,
    purpose: request.purpose,
    source: {
      kind:
        request.purpose === "auth_address_changed"
          ? "address_change"
          : "auth_request",
      id: sourceId,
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
    metadata,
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
  anchor: AuthMailAnchor,
): Promise<MailOutcome | null> {
  if (!isBareMailbox(request.recipient.email)) return unaddressableMail();
  const client = adminClient();
  const consent = await consentFor(
    client,
    request.purpose,
    request.tenantId,
    request.recipient.email,
  );
  if (consent.allowed) return null;
  return refuseMail(
    mailClient(client),
    await refusalOf(client, request, anchor),
    dependencies(client, request.purpose),
    consent,
  );
}

export function deliverAuthMail(
  request: AuthMailRequest<"auth_address_changed">,
  mail: AuthMail,
): Promise<MailOutcome>;
export function deliverAuthMail(
  request: AuthMailRequest,
  mail: AuthMail,
  anchor: AuthMailAnchor,
  onProviderCall?: () => void,
): Promise<MailOutcome>;
export async function deliverAuthMail(
  request: AuthMailRequest,
  mail: AuthMail,
  anchor?: AuthMailAnchor,
  onProviderCall?: () => void,
): Promise<MailOutcome> {
  if (!isBareMailbox(request.recipient.email)) return unaddressableMail();
  const client = adminClient();
  let source: MailRefusal;
  try {
    source = await refusalOf(client, request, anchor);
  } catch (error) {
    if (
      !anchor ||
      !("selector" in anchor) ||
      (typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "42501")
    )
      throw error;
    return { ...unaddressableMail(), errorCode: "mail_source_unavailable" };
  }
  return deliverMail(
    mailClient(client),
    {
      ...source,
      followUp: request.purpose === "auth_address_changed",
      content: () => ({
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
      }),
    },
    {
      ...dependencies(client, request.purpose),
      sendEmail: onProviderCall
        ? (key, options) => sendEmail(key, options, onProviderCall)
        : sendEmail,
    },
  );
}
