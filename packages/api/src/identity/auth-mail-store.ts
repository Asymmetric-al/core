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
  | "auth_address_changed";

export type AuthMailRequest = {
  tenantId: string;
  requestId: string;
  recipient: { kind: "login" | "typed"; id: string; email: string };
} & (
  | { purpose: "auth_address_changed"; anchor?: never }
  | {
      purpose: Exclude<AuthMailPurpose, "auth_address_changed">;
      anchor: { selector: string };
    }
  | {
      purpose: "auth_address_change_current" | "auth_address_change_new";
      anchor: { membershipId: string };
    }
);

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
): Promise<MailRefusal> {
  let sourceId: string;
  const metadata: MailRefusal["metadata"] = { source: "auth_mail" };
  if (request.purpose === "auth_address_changed") {
    sourceId = request.requestId;
  } else if ("membershipId" in request.anchor) {
    sourceId = request.anchor.membershipId;
    metadata.anchor_kind = "membership";
  } else {
    const { data, error } = await mailClient(client).rpc(
      "mail_link_source_id",
      {
        p_kind: request.purpose.slice("auth_".length),
        p_selector: request.anchor.selector,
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
    await refusalOf(client, request),
    dependencies(client, request.purpose),
    consent,
  );
}

export async function deliverAuthMail(
  request: AuthMailRequest,
  mail: AuthMail,
): Promise<MailOutcome> {
  if (!isBareMailbox(request.recipient.email)) return unaddressableMail();
  const client = adminClient();
  return deliverMail(
    mailClient(client),
    {
      ...(await refusalOf(client, request)),
      followUp: request.purpose === "auth_address_changed",
      content: () => ({
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
      }),
    },
    dependencies(client, request.purpose),
  );
}
