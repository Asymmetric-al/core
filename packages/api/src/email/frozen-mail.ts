import { createHash, randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import {
  automaticMail,
  isAutomaticMail,
  preparedEmailSchema,
} from "@asym/email";
import type {
  PreparedEmail,
  PreparedSendAnswer,
  sendPreparedEmail,
} from "@asym/email";
import { z } from "zod";

import { extractEmailAddress, withoutAddress } from "./address";
import {
  decryptResendApiKey,
  heldMailKeyIds,
  openSealedMail,
  sealMail,
} from "./crypto";
import { callMailCommand, MAIL_RECORD_MARK } from "./gateway-core";
import type { MailClient, MailRecordStatus } from "./gateway-core";
import type { TenantSenderRow } from "./sender-secrets";

export type FrozenMailPurpose =
  | "newsletter"
  | "newsletter_test"
  | "newsletter_confirmation"
  | "newsletter_reply_check"
  | "support_reply"
  | "reply_mailbox_check"
  | "reply_route_check";

const PURPOSES = [
  "newsletter",
  "newsletter_test",
  "newsletter_confirmation",
  "newsletter_reply_check",
  "support_reply",
  "reply_mailbox_check",
  "reply_route_check",
] as const satisfies readonly FrozenMailPurpose[];

const AUTOMATIC_PURPOSES: ReadonlySet<FrozenMailPurpose> = new Set([
  "reply_mailbox_check",
  "reply_route_check",
]);

const finishedEmail = (purpose: FrozenMailPurpose) =>
  preparedEmailSchema.refine(
    (email) => isAutomaticMail(email) === AUTOMATIC_PURPOSES.has(purpose),
    "Only the check mails say that they are automatic.",
  );

const ENVELOPE_VERSION = "sealed_request@1";
const SEALED_LIMIT = 600_000;

export type FrozenMailSender = Pick<
  TenantSenderRow,
  | "id"
  | "is_connected"
  | "default_from_email"
  | "default_from_name"
  | "reply_to_email"
  | "resend_api_key_encrypted"
>;

export interface FreezeMailInput {
  tenantId: string;
  purpose: FrozenMailPurpose;
  sourceId: string;
  recipientId: string;
  recipientRef: string;
  profileRef: string;
  submissionKey: string;
  sender: FrozenMailSender;
  email: PreparedEmail;
  artifactVersion: string;
  rendererVersion: string;
  metadata?: JsonObject;
  expiresAt?: Date;
}

export interface FrozenMail {
  request: JsonObject;
  frozen: JsonObject;
}

const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf-8").digest("hex");

const deploymentEnvironment = () => process.env.VERCEL_ENV ?? "local";

function senderRefs(sender: FrozenMailSender) {
  const {
    default_from_email: fromEmail,
    default_from_name: fromName,
    resend_api_key_encrypted: storedKey,
  } = sender;

  if (!sender.is_connected || !fromEmail || !fromName || !storedKey) {
    return null;
  }

  return {
    storedKey,
    connection_sha256: sha256(
      [sender.id, fromEmail, fromName, sender.reply_to_email ?? ""].join(
        "\u001F",
      ),
    ),
    credential_sha256: sha256(storedKey),
  };
}

const marked = (email: PreparedEmail): PreparedEmail => ({
  ...email,
  tags: [
    { ...MAIL_RECORD_MARK },
    ...email.tags.filter(({ name }) => name !== MAIL_RECORD_MARK.name),
  ],
});

const isSameMailbox = (one: string, other: string | null) => {
  const mailbox = extractEmailAddress(one);

  return mailbox !== null && mailbox === extractEmailAddress(other);
};

interface Binding {
  id: string;
  envelope_version: string;
  artifact_version: string;
  renderer_version: string;
  request_sha256: string;
  recipient_ref: string;
  profile_ref: string;
  connection_sha256: string;
  credential_sha256: string;
}

interface BoundTo {
  tenantId: string;
  purpose: string;
  sourceId: string;
  recipientId: string;
}

const associatedData =
  (to: BoundTo, binding: Binding) =>
  (keyId: string): string =>
    JSON.stringify([
      "provider_submission_envelope_aad@1",
      "tenant",
      to.tenantId,
      deploymentEnvironment(),
      binding.id,
      binding.envelope_version,
      binding.request_sha256,
      keyId,
      binding.connection_sha256,
      binding.credential_sha256,
      sha256(
        JSON.stringify([
          to.purpose,
          to.sourceId,
          to.recipientId,
          binding.recipient_ref,
          binding.profile_ref,
          binding.artifact_version,
          binding.renderer_version,
        ]),
      ),
    ]);

export function freezeMail(input: FreezeMailInput): FrozenMail {
  const sender = senderRefs(input.sender);

  if (!sender) {
    throw new Error("A message can be frozen only for a connected sender.");
  }

  if (!isSameMailbox(input.email.from, input.sender.default_from_email)) {
    throw new Error("A message leaves only from its sender's own address.");
  }

  const email = AUTOMATIC_PURPOSES.has(input.purpose)
    ? automaticMail(input.email)
    : input.email;

  const plain = JSON.stringify(
    finishedEmail(input.purpose).parse(marked(email)),
  );

  const binding: Binding = {
    id: randomUUID(),
    envelope_version: ENVELOPE_VERSION,
    artifact_version: input.artifactVersion,
    renderer_version: input.rendererVersion,
    request_sha256: sha256(plain),
    recipient_ref: input.recipientRef,
    profile_ref: input.profileRef,
    connection_sha256: sender.connection_sha256,
    credential_sha256: sender.credential_sha256,
  };

  const { keyId, sealed } = sealMail(plain, associatedData(input, binding));

  if (sealed.length > SEALED_LIMIT) {
    throw new Error("The finished message is too large to store.");
  }

  return {
    request: {
      purpose: input.purpose,
      submission_key: input.submissionKey,
      source_id: input.sourceId,
      recipient_id: input.recipientId,
      metadata: input.metadata ?? {},
    },
    frozen: {
      ...binding,
      environment: deploymentEnvironment(),
      key_id: keyId,
      sealed,
      expires_at: input.expiresAt?.toISOString() ?? null,
    },
  };
}

const recordSchema = z.object({
  id: z.string(),
  status: z.enum([
    "pending",
    "submitting",
    "sent",
    "failed",
    "unknown",
    "suppressed",
    "not_sent",
    "bounced",
    "complained",
  ]),
  error_code: z.string().nullable(),
  message_id: z.string().nullish(),
});

const refusalSchema = z.object({
  reason: z.string(),
  suppression_type: z.string().nullable(),
});

const claimSchema = z.discriminatedUnion("claimed", [
  recordSchema.extend({
    claimed: z.literal(false),
    refused: refusalSchema.nullish(),
  }),
  z.object({
    claimed: z.literal(true),
    id: z.string(),
    call: z.int().positive(),
    submission_key: z.string(),
    purpose: z.enum(PURPOSES),
    source_id: z.string(),
    recipient_id: z.string(),
    recipient_email: z.string(),
    frozen: z.object({
      id: z.string(),
      envelope_version: z.string(),
      artifact_version: z.string(),
      renderer_version: z.string(),
      request_sha256: z.string(),
      recipient_ref: z.string(),
      profile_ref: z.string(),
      connection_sha256: z.string(),
      credential_sha256: z.string(),
      key_id: z.string(),
      sealed: z.string(),
    }),
  }),
]);

type Claimed = Extract<z.infer<typeof claimSchema>, { claimed: true }>;

export interface FrozenMailDependencies {
  isEnabled: (purpose: FrozenMailPurpose) => boolean;
  readSender: (tenantId: string) => Promise<FrozenMailSender | null>;
  sendPreparedEmail: typeof sendPreparedEmail;
  audit: (entry: { recordId: string; details: JsonObject }) => Promise<void>;
}

export interface FrozenMailOutcome {
  recordId: string;
  status: MailRecordStatus;
  errorCode: string | null;
  messageId: string | null;
  called: boolean;
}

export interface FrozenMailRecord {
  tenantId: string;
  recordId: string;
  purpose: FrozenMailPurpose;
}

function outcomeOf(
  row: z.infer<typeof recordSchema>,
  called: boolean,
): FrozenMailOutcome {
  return {
    recordId: row.id,
    status: row.status,
    errorCode: row.error_code,
    messageId: row.message_id ?? null,
    called,
  };
}

const refused = (code: string): PreparedSendAnswer => ({
  answer: "refused",
  code,
  message: null,
});

interface ProviderAccess {
  apiKey: string;
  credentialSha256: string;
}

function accessOf(sender: FrozenMailSender | null): ProviderAccess | null {
  const refs = sender && senderRefs(sender);

  if (!refs) {
    return null;
  }

  try {
    const apiKey = decryptResendApiKey(refs.storedKey);

    return apiKey.trim()
      ? { apiKey, credentialSha256: refs.credential_sha256 }
      : null;
  } catch {
    return null;
  }
}

function openClaimed(tenantId: string, claim: Claimed): PreparedEmail | null {
  const { frozen } = claim;

  const plain = openSealedMail(
    { keyId: frozen.key_id, sealed: frozen.sealed },
    associatedData(
      {
        tenantId,
        purpose: claim.purpose,
        sourceId: claim.source_id,
        recipientId: claim.recipient_id,
      },
      frozen,
    ),
  );

  if (plain === null || sha256(plain) !== frozen.request_sha256) {
    return null;
  }

  const parsed = finishedEmail(claim.purpose).safeParse(JSON.parse(plain));

  return parsed.success ? parsed.data : null;
}

function readClaimed(tenantId: string, claim: Claimed): PreparedEmail | null {
  try {
    return openClaimed(tenantId, claim);
  } catch {
    return null;
  }
}

async function submit(
  tenantId: string,
  claim: Claimed,
  access: ProviderAccess | null,
  send: FrozenMailDependencies["sendPreparedEmail"],
): Promise<{ called: boolean; answer: PreparedSendAnswer }> {
  const email = readClaimed(tenantId, claim);

  if (!access || !email) {
    return { called: false, answer: refused("material_unreadable") };
  }

  if (!isSameMailbox(email.to, claim.recipient_email)) {
    return { called: false, answer: refused("recipient_changed") };
  }

  return {
    called: true,
    answer: await send(access.apiKey, email, claim.submission_key),
  };
}

const dueSchema = z.object({
  rows: z.array(z.object({ id: z.guid(), tenant_id: z.guid() })),
});

export async function listDueFrozenMail(
  client: MailClient,
  purpose: FrozenMailPurpose,
  sourceKind: string,
  limit: number,
) {
  const result = await callMailCommand(client, {
    fn: "mail_frozen_due",
    args: {
      p_environment: deploymentEnvironment(),
      p_key_ids: heldMailKeyIds(),
      p_limit: limit,
      p_purpose: purpose,
      p_source_kind: sourceKind,
    },
  });

  return dueSchema.parse(result).rows;
}

export async function deliverFrozenMail(
  client: MailClient,
  record: FrozenMailRecord,
  deps: FrozenMailDependencies,
): Promise<FrozenMailOutcome | null> {
  if (!deps.isEnabled(record.purpose)) {
    return null;
  }

  const { recordId, tenantId } = record;
  const keyIds = heldMailKeyIds();
  const access = accessOf(await deps.readSender(tenantId));

  const claim = claimSchema.parse(
    await callMailCommand(client, {
      fn: "mail_frozen_claim",
      args: {
        p_expected_tenant_id: tenantId,
        p_id: recordId,
        p_environment: deploymentEnvironment(),
        p_key_ids: keyIds,
        p_credential_sha256: access?.credentialSha256 ?? null,
      },
    }),
  );

  if (!claim.claimed) {
    if (claim.refused) {
      await deps.audit({
        recordId,
        details: {
          source: record.purpose,
          channel: "email",
          reason: claim.refused.reason,
          suppressionType: claim.refused.suppression_type,
          recordId,
        },
      });
    }

    return outcomeOf(claim, false);
  }

  const { answer, called } = await submit(
    tenantId,
    claim,
    access,
    deps.sendPreparedEmail,
  );

  const accepted = answer.answer === "accepted";

  const args = {
    p_expected_tenant_id: tenantId,
    p_id: recordId,
    p_call: claim.call,
    p_answer: answer.answer,
    p_code: accepted ? null : answer.code,
    p_message_id: accepted ? answer.messageId : null,
    p_message: accepted ? null : withoutAddress(answer.message),
  };

  const settled = await callMailCommand(
    client,
    answer.answer === "no_answer" && answer.retryAfterSeconds !== undefined
      ? {
          fn: "mail_frozen_settle_after",
          args: { ...args, p_retry_after_seconds: answer.retryAfterSeconds },
        }
      : { fn: "mail_frozen_settle", args },
  );

  return outcomeOf(recordSchema.parse(settled), called);
}
