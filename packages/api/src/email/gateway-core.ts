import { createHash } from "node:crypto";

import { rpcArgs, toJson, toJsonObject } from "@asym/database/types";
import { sendEmail } from "@asym/email";
import { RESEND_ERROR_CODES } from "@asym/email/constants";
import { z } from "zod";

import { isBareMailbox, withoutAddress } from "./address";
import {
  EMAIL_CONSENT_RULE_VERSION,
  evaluateEmailConsentRecord,
} from "./consent";
import type { EmailConsentRecord } from "./consent";
import { asString, isRecord, isText } from "../shared/json-coerce";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { Json, JsonObject } from "@asym/database/types";
import type { SendEmailOptions } from "@asym/email";
import type { EmailSendResult } from "@asym/email/types";

export { withoutAddress } from "./address";

export const MAIL_RECORD_MARK = { name: "asym_record", value: "1" } as const;

export type MailPurpose =
  | "receipt"
  | "updated_receipt"
  | "correction_notice"
  | "approval_notice"
  | "test_send"
  | "operator_notification"
  | "auth_recovery"
  | "auth_registration"
  | "auth_invitation"
  | "auth_address_change_current"
  | "auth_address_change_new"
  | "auth_address_changed"
  | "auth_account_claim"
  | "auth_monthly_gift_proof"
  | "auth_account_address"
  | "auth_account_closure"
  | "auth_sign_in";

const RECEIPT_PURPOSES: ReadonlySet<MailPurpose> = new Set([
  "receipt",
  "updated_receipt",
]);

export type MailSourceKind =
  | "staged_gift"
  | "receipt_snapshot"
  | "operation_audit_event"
  | "correction_request"
  | "test_request"
  | "operator_notification"
  | "auth_request"
  | "address_change";

export type MailRecipientKind = "donor" | "profile" | "typed" | "login";

export type MailRecordStatus =
  | "pending"
  | "submitting"
  | "sent"
  | "failed"
  | "unknown"
  | "suppressed"
  | "not_sent"
  | "bounced"
  | "complained";

const mailRecordStatusSchema = z.enum([
  "pending",
  "submitting",
  "sent",
  "failed",
  "unknown",
  "suppressed",
  "not_sent",
  "bounced",
  "complained",
]);

function parseMailRecordStatus(value: Json | undefined): MailRecordStatus {
  const parsed = mailRecordStatusSchema.safeParse(value);

  return parsed.success ? parsed.data : "unknown";
}

const jsonRecordSchema: z.ZodType<JsonObject> = z.record(
  z.string(),
  z.json().optional(),
);

export interface MailRpcClient {
  rpc: (
    fn: string,
    args: JsonObject,
  ) => PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
}

export type MailClient = AdminSupabaseClient | MailRpcClient;

export interface MailSender {
  apiKey: string;
  fromEmail: string;
  fromName: string;
  replyToEmail: string | null;
}

export interface MailAttachment {
  filename: string;
  contentType: "application/pdf";
  content: Uint8Array;
}

export interface PostedReceiptFacts {
  factsId: string;
  factsVersion: number;
  receiptNumber: number;
  donorName: string;
  amountCents: number;
  currency: string;
  giftDate: string;
  replacesPrior?: boolean;
}

export interface MailContent {
  subject: string;
  html: string;
  text: string;
  attachments?: MailAttachment[];
}

export interface MailRecipient {
  kind: MailRecipientKind;
  id: string;
  email: string;
  name: string | null;
  donorId: string | null;
}

export interface MailSubmission {
  tenantId: string;
  purpose: MailPurpose;
  source: { kind: MailSourceKind; id: string };
  stagedGiftId: string | null;
  recipient: MailRecipient;
  submissionKey: string;
  followUp: boolean;
  takeUp?: boolean;
  resendOf?: string | null;
  reconciled?: boolean;
  templateId?: string | null;
  templateVersionId?: string | null;
  artifactId?: string | null;
  metadata: Record<string, string | number | string[] | null>;
  refusalMessage?: (consent: EmailConsentRecord) => string | null;
  beforeOpen?: () => Promise<boolean>;
  requestedAt?: string;
  receiptPayload?: (submission: MailSubmission) => Promise<
    | { superseded: true }
    | {
        refusal:
          | "corrected_receipt_file_unavailable"
          | "receipt_file_not_ready";
      }
    | {
        attachment: MailAttachment;
        factsId?: string;
        facts?: PostedReceiptFacts;
        reissueAmount?: number;
      }
    | {
        existingKey: string;
        loadClaimedAttachment?: () => Promise<{
          attachment: MailAttachment;
          facts?: PostedReceiptFacts;
          reissueAmount?: number;
        }>;
      }
  >;
  content: (
    requestedAt: Date,
    timestamp?: string,
    facts?: PostedReceiptFacts,
  ) => MailContent;
  preCutoverContent?: (
    requestedAt: Date,
    timestamp?: string,
    reissueAmount?: number,
  ) => MailContent;
}

export type MailRefusal = Pick<
  MailSubmission,
  | "tenantId"
  | "purpose"
  | "source"
  | "stagedGiftId"
  | "recipient"
  | "submissionKey"
  | "metadata"
>;

export interface MailDependencies {
  sendEmail: (
    apiKey: string,
    options: SendEmailOptions,
  ) => Promise<EmailSendResult>;
  readSender: (tenantId: string) => Promise<MailSender | null>;
  evaluateConsent: (input: {
    tenantId: string;
    email: string;
    donorId: string | null;
    everyDonorAtAddress?: boolean;
    receipt?: boolean;
  }) => Promise<EmailConsentRecord>;
  audit?: (entry: SuppressionAuditEntry) => Promise<void>;
  now?: () => Date;
}

export interface MailOutcome {
  recordId: string;
  status: MailRecordStatus;
  created: boolean;
  called: boolean;
  repaired: boolean;
  messageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  consent: EmailConsentRecord;
  withdrawn?: true;
}

type Verdict = "sent" | "failed" | "uncertain" | "unknown";

interface DeliveryVerdict {
  outcome: Verdict;
  code?: string;
}

export function mailClient(client: AdminSupabaseClient): AdminSupabaseClient;
export function mailClient(client: MailRpcClient): MailClient;
export function mailClient(client: MailClient): MailClient {
  return client;
}

export interface SuppressionAuditEntry {
  recordId: string;
  details: JsonObject;
}

export function suppressionAudit(
  client: MailClient,
): (entry: SuppressionAuditEntry) => Promise<void> {
  return async (entry) => {
    const { error } = await ("from" in client
      ? client.rpc("record_mail_suppression_audit", {
          p_email_send_log_id: entry.recordId,
          p_details: toJson(entry.details),
        })
      : client.rpc("record_mail_suppression_audit", {
          p_email_send_log_id: entry.recordId,
          p_details: entry.details,
        }));

    if (error) {
      console.warn("[audit] Audit write failed");
    }
  };
}

export function buildMailDependencies(
  supabaseAdmin: AdminSupabaseClient,
  readSender: MailDependencies["readSender"],
): MailDependencies {
  return {
    sendEmail,
    readSender,
    evaluateConsent: (input) =>
      evaluateEmailConsentRecord({
        supabaseAdmin,
        tenantId: input.tenantId,
        email: input.email,
        donorId: input.donorId,
        everyDonorAtAddress: input.everyDonorAtAddress === true,
        receipt: input.receipt === true,
        messageType: "transactional",
      }),
    audit: suppressionAudit(supabaseAdmin),
  };
}

type CanonicalValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

function isCanonicalRecord(
  value: CanonicalValue,
): value is { readonly [key: string]: CanonicalValue } {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonical(value: CanonicalValue): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }

  if (isCanonicalRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }

  return JSON.stringify(value ?? null);
}

function sha256(value: string | Uint8Array) {
  return createHash("sha256").update(value).digest("hex");
}

function requestOf(
  submission: MailSubmission,
  sender: MailSender | null,
  content: MailContent,
): Omit<SendEmailOptions, "idempotencyKey"> & {
  from: { email: string; name?: string };
} {
  return {
    to: {
      email: submission.recipient.email,
      name: submission.recipient.name ?? undefined,
    },
    from: { email: sender?.fromEmail ?? "", name: sender?.fromName },
    replyTo: sender?.replyToEmail ? { email: sender.replyToEmail } : undefined,
    subject: content.subject,
    html: content.html,
    text: content.text,
    tags: [{ ...MAIL_RECORD_MARK }],
    attachments: content.attachments,
  };
}

export function requestDigest(
  submission: MailSubmission,
  sender: MailSender | null,
  content: MailContent,
) {
  const request = requestOf(submission, sender, content);

  const canonicalRequest: CanonicalValue = {
    to: {
      email: submission.recipient.email,
      name: submission.recipient.name ?? undefined,
    },
    from: { email: sender?.fromEmail ?? "", name: sender?.fromName },
    replyTo: sender?.replyToEmail ? { email: sender.replyToEmail } : undefined,
    subject: request.subject,
    html: request.html,
    text: request.text,
    tags: [{ name: MAIL_RECORD_MARK.name, value: MAIL_RECORD_MARK.value }],
    sender: sender !== null,
    attachments: (content.attachments ?? []).map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      sha256: sha256(a.content),
    })),
  };

  return sha256(canonical(canonicalRequest));
}

function verdictOf(result: EmailSendResult, repeat: boolean): DeliveryVerdict {
  if (result.success) {
    return { outcome: "sent" };
  }

  const status = result.providerStatus;

  const refused =
    result.refusedLocally === true ||
    (status !== undefined &&
      status >= 400 &&
      status < 500 &&
      status !== 408 &&
      status !== 409 &&
      status !== 429);

  if (refused) {
    return repeat || (result.unansweredAttempts ?? 0) > 0
      ? { outcome: "unknown", code: "refused_after_unanswered" }
      : { outcome: "failed" };
  }

  if (
    status === 409 &&
    result.providerErrorName === "invalid_idempotent_request"
  ) {
    return { outcome: "unknown" };
  }

  return { outcome: "uncertain" };
}

interface FrozenSettlement {
  p_expected_tenant_id: string;
  p_id: string;
  p_call: number;
  p_answer: string;
  p_code: string | null;
  p_message_id: string | null;
  p_message: string | null;
}

type MailRpcCall =
  | {
      fn: "mail_delivery_open_anchored";
      args: {
        p_expected_tenant_id: string;
        p_source_id: string;
        p_request: JsonObject;
      };
    }
  | {
      fn: "mail_delivery_claim_anchored";
      args: {
        p_expected_tenant_id: string;
        p_source_id: string;
        p_id: string;
        p_request_digest: string;
        p_consent: EmailConsentRecord | null;
        p_refusal_message: string | null;
        p_withhold: string | null;
        p_take_up: boolean;
      };
    }
  | {
      fn: "mail_delivery_settle_anchored";
      args: {
        p_expected_tenant_id: string;
        p_source_id: string;
        p_id: string;
        p_outcome: string;
        p_message_id: string | null;
        p_error_code: string | null;
        p_error_message: string | null;
        p_claimed_at: string | null;
      };
    }
  | {
      fn: "mail_delivery_repair_anchored";
      args: {
        p_expected_tenant_id: string;
        p_gift_id: string;
        p_purpose: MailPurpose;
        p_source_id: string;
      };
    }
  | {
      fn: "mail_delivery_defer_target_anchored";
      args: {
        p_expected_tenant_id: string;
        p_source_id: string;
        p_facts_id: string;
        p_reason: ReceiptTargetFailure;
      };
    }
  | {
      fn: "mail_frozen_claim";
      args: {
        p_expected_tenant_id: string;
        p_id: string;
        p_environment: string;
        p_key_ids: string[];
        p_credential_sha256: string | null;
      };
    }
  | {
      fn: "mail_frozen_due";
      args: {
        p_purpose: string;
        p_source_kind: string;
        p_limit: number;
        p_key_ids: string[];
        p_environment: string;
      };
    }
  | {
      fn: "mail_frozen_settle";
      args: FrozenSettlement;
    }
  | {
      fn: "mail_frozen_settle_after";
      args: FrozenSettlement & { p_retry_after_seconds: number };
    };

async function invokeMailRpc(client: MailClient, rpc: MailRpcCall) {
  if (!("from" in client)) {
    return await client.rpc(rpc.fn, toJsonObject(rpc.args));
  }

  switch (rpc.fn) {
    case "mail_delivery_open_anchored": {
      return await client.rpc(
        "mail_delivery_open_anchored",
        rpcArgs("mail_delivery_open_anchored", {
          p_expected_tenant_id: rpc.args.p_expected_tenant_id,
          p_source_id: rpc.args.p_source_id,
          p_request: toJson(rpc.args.p_request),
        }),
      );
    }

    case "mail_delivery_claim_anchored": {
      return await client.rpc(
        "mail_delivery_claim_anchored",
        rpcArgs("mail_delivery_claim_anchored", {
          p_expected_tenant_id: rpc.args.p_expected_tenant_id,
          p_source_id: rpc.args.p_source_id,
          p_id: rpc.args.p_id,
          p_request_digest: rpc.args.p_request_digest,
          p_consent: toJson(rpc.args.p_consent),
          p_refusal_message: rpc.args.p_refusal_message,
          p_withhold: rpc.args.p_withhold,
          p_take_up: rpc.args.p_take_up,
        }),
      );
    }

    case "mail_delivery_settle_anchored": {
      return await client.rpc(
        "mail_delivery_settle_anchored",
        rpcArgs("mail_delivery_settle_anchored", {
          p_expected_tenant_id: rpc.args.p_expected_tenant_id,
          p_source_id: rpc.args.p_source_id,
          p_id: rpc.args.p_id,
          p_outcome: rpc.args.p_outcome,
          p_message_id: rpc.args.p_message_id,
          p_error_code: rpc.args.p_error_code,
          p_error_message: rpc.args.p_error_message,
          p_claimed_at: rpc.args.p_claimed_at,
        }),
      );
    }

    case "mail_delivery_repair_anchored": {
      return await client.rpc("mail_delivery_repair_anchored", rpc.args);
    }

    case "mail_delivery_defer_target_anchored": {
      return await client.rpc("mail_delivery_defer_target_anchored", rpc.args);
    }

    case "mail_frozen_claim": {
      return await client.rpc("mail_frozen_claim", rpc.args);
    }

    case "mail_frozen_due": {
      return await client.rpc("mail_frozen_due", rpc.args);
    }

    case "mail_frozen_settle_after": {
      return await client.rpc("mail_frozen_settle_after", rpc.args);
    }

    case "mail_frozen_settle": {
      return await client.rpc("mail_frozen_settle", rpc.args);
    }

    default: {
      const exhaustive: never = rpc;
      throw new Error(`Unsupported mail RPC: ${String(exhaustive)}`);
    }
  }
}

export async function callMailCommand(
  client: MailClient,
  rpc: MailRpcCall,
): Promise<JsonObject> {
  const { data, error } = await invokeMailRpc(client, rpc);

  if (error) {
    throw Object.assign(new Error(error.message ?? `${rpc.fn} failed`), {
      code: error.code,
    });
  }

  const parsed = jsonRecordSchema.safeParse(data);

  if (!parsed.success) {
    throw new Error(`${rpc.fn} returned no record`);
  }

  return parsed.data;
}

async function openForDelivery(
  client: MailClient,
  args: Extract<MailRpcCall, { fn: "mail_delivery_open_anchored" }>["args"],
): Promise<JsonObject> {
  const open = () =>
    callMailCommand(client, { fn: "mail_delivery_open_anchored", args });

  try {
    return await open();
  } catch (error) {
    if (!isRecord(error) || error.code !== "40P01") {
      throw error;
    }

    return await open();
  }
}

function outcomeOf(
  row: JsonObject,
  consent: EmailConsentRecord,
  extra: { created: boolean; called: boolean; repaired?: boolean },
): MailOutcome {
  return {
    recordId: asString(row.id) ?? "",
    status: parseMailRecordStatus(row.status),
    created: extra.created,
    called: extra.called,
    repaired: extra.repaired ?? row.repaired === true,
    messageId: asString(row.message_id),
    errorCode: asString(row.error_code),
    errorMessage: asString(row.error_message),
    consent,
  };
}

export function unaddressableMail(): MailOutcome {
  return {
    recordId: "",
    status: "not_sent",
    created: false,
    called: false,
    repaired: false,
    messageId: null,
    errorCode: "recipient_invalid",
    errorMessage: null,
    consent: {
      allowed: false,
      reason: null,
      suppression_type: null,
      flags: { donor_found: false, do_not_contact: false, do_not_email: false },
      suppressions: [],
      message_type: "transactional",
      rule_version: EMAIL_CONSENT_RULE_VERSION,
    },
  };
}

async function auditSuppressed(
  deps: MailDependencies,
  submission: MailRefusal,
  consent: EmailConsentRecord,
  record: Json | undefined,
) {
  const recordId = asString(record);

  if (!recordId) {
    throw new Error("The suppressed send returned no record id.");
  }

  await deps.audit?.({
    recordId,
    details: {
      source: submission.purpose,
      channel: "email",
      reason: consent.reason,
      suppressionType: consent.suppression_type,
      recipientKind: submission.recipient.kind,
      recipientId: submission.recipient.id,
      stagedGiftId: submission.stagedGiftId,
      sourceKind: submission.source.kind,
      sourceId: submission.source.id,
      recordId,
    },
  });
}

type ConsentInput = Parameters<MailDependencies["evaluateConsent"]>[0];

function consentInput(request: MailRefusal): ConsentInput {
  const input: ConsentInput = {
    tenantId: request.tenantId,
    email: request.recipient.email,
    donorId: request.recipient.donorId,
  };

  if (request.recipient.kind === "typed") {
    input.everyDonorAtAddress = true;
  }

  if (RECEIPT_PURPOSES.has(request.purpose)) {
    input.receipt = true;
  }

  return input;
}

function refusalDigest(refusal: MailRefusal) {
  return sha256(
    canonical({
      refusal: true,
      purpose: refusal.purpose,
      source: refusal.source,
      recipient: { kind: refusal.recipient.kind, id: refusal.recipient.id },
    }),
  );
}

export async function refuseMail(
  client: MailClient,
  refusal: MailRefusal,
  deps: MailDependencies,
  checkedConsent?: EmailConsentRecord,
): Promise<MailOutcome | null> {
  if (!isBareMailbox(refusal.recipient.email)) {
    return unaddressableMail();
  }

  const now = deps.now?.() ?? new Date();

  const consent =
    checkedConsent ?? (await deps.evaluateConsent(consentInput(refusal)));

  if (consent.allowed) {
    return null;
  }

  const opened = await callMailCommand(client, {
    fn: "mail_delivery_open_anchored",
    args: {
      p_expected_tenant_id: refusal.tenantId,
      p_source_id: refusal.source.id,
      p_request: {
        purpose: refusal.purpose,
        submission_key: refusal.submissionKey,
        source_kind: refusal.source.kind,
        source_id: refusal.source.id,
        staged_gift_id: refusal.stagedGiftId,
        recipient_kind: refusal.recipient.kind,
        recipient_id: refusal.recipient.id,
        follow_up: false,
        resend_of: null,
        consent: toJson(consent),
        sender_ready: false,
        requested_at: now.toISOString(),
        request_digest: refusalDigest(refusal),
        metadata: refusal.metadata,
        message_type: "transactional",
        template_id: null,
        template_version_id: null,
        artifact_id: null,
        refusal_message: null,
      },
    },
  });

  const created = opened.created === true;

  if (created && asString(opened.status) === "suppressed") {
    await auditSuppressed(deps, refusal, consent, opened.id);
  }

  return outcomeOf(opened, consent, { created, called: false });
}

export async function deliverMail(
  client: MailClient,
  submission: MailSubmission,
  deps: MailDependencies,
): Promise<MailOutcome> {
  if (!isBareMailbox(submission.recipient.email)) {
    return unaddressableMail();
  }

  const requestTime =
    submission.requestedAt ?? (deps.now?.() ?? new Date()).toISOString();

  const now = new Date(requestTime);
  const sender = await deps.readSender(submission.tenantId);
  const consent = await deps.evaluateConsent(consentInput(submission));

  if (submission.beforeOpen && !(await submission.beforeOpen())) {
    return {
      recordId: "",
      status: "not_sent",
      created: false,
      called: false,
      repaired: false,
      messageId: null,
      errorCode: null,
      errorMessage: null,
      consent,
      withdrawn: true,
    };
  }

  if (
    sender === null &&
    consent.allowed &&
    Boolean(
      submission.metadata?.restriction_reissue ??
      submission.metadata?.receipt_target,
    )
  ) {
    return {
      recordId: "",
      status: "not_sent",
      created: false,
      called: false,
      repaired: false,
      messageId: null,
      errorCode: "sender_missing",
      errorMessage: null,
      consent,
    };
  }

  const refusalMessage = consent.allowed
    ? null
    : withoutAddress(submission.refusalMessage?.(consent) ?? null);

  const payload =
    sender && consent.allowed
      ? await submission.receiptPayload?.(submission)
      : undefined;

  const loadClaimedAttachment =
    payload && "loadClaimedAttachment" in payload
      ? payload.loadClaimedAttachment
      : undefined;

  const attachment =
    payload && "attachment" in payload ? payload.attachment : null;

  const superseded = payload && "superseded" in payload;

  const existingKey =
    payload && "existingKey" in payload ? payload.existingKey : null;

  const contentAt = (time: Date, timestamp: string) => {
    const content = submission.content(
      time,
      timestamp,
      payload && "attachment" in payload ? payload.facts : undefined,
    );

    return attachment ? { ...content, attachments: [attachment] } : content;
  };

  const first = contentAt(now, requestTime);
  const digest = requestDigest(submission, sender, first);

  const requestMetadata: JsonObject = {
    ...submission.metadata,
    address_format: 2,
  };

  if (payload && "refusal" in payload) {
    requestMetadata.receipt_file_refusal = payload.refusal;
  }

  if (submission.resendOf) {
    requestMetadata.reviewed_receipt = true;
  }

  if (attachment) {
    requestMetadata.receipt_attachment_version = 1;
  }

  if (payload && "attachment" in payload && payload.factsId) {
    requestMetadata.receipt_facts_id = payload.factsId;
  } else if (
    !consent.allowed &&
    submission.purpose === "receipt" &&
    isText(requestMetadata.restriction_reissue)
  ) {
    requestMetadata.receipt_facts_id ??= requestMetadata.restriction_reissue;
  }

  if (payload && "attachment" in payload && payload.facts) {
    requestMetadata.receipt_facts_version = payload.facts.factsVersion;
  }

  const openRequest: JsonObject = {
    purpose: submission.purpose,
    submission_key: existingKey ?? submission.submissionKey,
    source_kind: submission.source.kind,
    source_id: submission.source.id,
    staged_gift_id: submission.stagedGiftId,
    recipient_kind: submission.recipient.kind,
    recipient_id: submission.recipient.id,
    follow_up: !existingKey && submission.followUp,
    resend_of: existingKey ? null : (submission.resendOf ?? null),
    consent: toJson(consent),
    sender_ready: sender !== null && !existingKey,
    requested_at: requestTime,
    request_digest: digest,
    metadata: requestMetadata,
    message_type: "transactional",
    template_id: submission.templateId ?? null,
    template_version_id: submission.templateVersionId ?? null,
    artifact_id: submission.artifactId ?? null,
    refusal_message: refusalMessage,
  };

  if (submission.reconciled) {
    openRequest.reconciled = true;
  }

  const opened = await openForDelivery(client, {
    p_expected_tenant_id: submission.tenantId,
    p_source_id: submission.source.id,
    p_request: openRequest,
  });

  const created = opened.created === true;
  const status = asString(opened.status);

  if (created && status === "suppressed") {
    await auditSuppressed(deps, submission, consent, opened.id);
  }

  if (status !== "pending" && status !== "submitting") {
    return outcomeOf(opened, consent, { created, called: false });
  }

  if (payload && "refusal" in payload) {
    throw new Error("A withheld corrected receipt cannot be submitted.");
  }

  const requestedAt = asString(opened.requested_at);

  let content =
    created || !requestedAt
      ? first
      : contentAt(new Date(requestedAt), requestedAt);

  if (
    !created &&
    requestedAt &&
    requestDigest(submission, sender, content) !== opened.request_digest
  ) {
    const originalTime = new Date(requestedAt);
    const endOfMillisecond = originalTime.toISOString().replace("Z", "999Z");

    const reissueAmount =
      payload && "attachment" in payload ? payload.reissueAmount : undefined;

    const amounts =
      reissueAmount === undefined ? [undefined] : [reissueAmount, undefined];

    const stamps =
      submission.purpose === "receipt"
        ? [requestedAt, endOfMillisecond]
        : [requestedAt];

    const preCutoverFn = submission.preCutoverContent;

    const preCutover = preCutoverFn
      ? (time: Date, stamp: string, amount?: number) =>
          preCutoverFn(time, stamp, amount)
      : (time: Date, stamp: string) => submission.content(time, stamp);

    const candidates: MailContent[] = [];

    for (const stamp of stamps) {
      for (const amount of amounts) {
        const legacy = preCutover(originalTime, stamp, amount);

        if (attachment) {
          candidates.push({ ...legacy, attachments: [attachment] });
        }

        candidates.push(legacy);
      }
    }

    for (const candidate of candidates) {
      if (
        requestDigest(submission, sender, candidate) === opened.request_digest
      ) {
        content = candidate;
        break;
      }
    }
  }

  const claimDigest = created
    ? digest
    : requestDigest(submission, sender, content);

  const openedId = asString(opened.id) ?? "";

  const claim = await callMailCommand(client, {
    fn: "mail_delivery_claim_anchored",
    args: {
      p_expected_tenant_id: submission.tenantId,
      p_source_id: submission.source.id,
      p_id: openedId,
      p_request_digest:
        loadClaimedAttachment || (submission.receiptPayload && !consent.allowed)
          ? (asString(opened.request_digest) ?? "")
          : claimDigest,
      p_consent: consent,
      p_refusal_message: refusalMessage,
      p_withhold: superseded ? "gift_refunded" : null,
      p_take_up: submission.takeUp === true,
    },
  });

  if (claim.refused === true) {
    await auditSuppressed(deps, submission, consent, claim.id);
  }

  if (claim.claimed !== true || sender === null || !consent.allowed) {
    return outcomeOf(claim, consent, { created, called: false });
  }

  if (superseded) {
    throw new Error(
      "The delivery claim did not withhold a superseded receipt.",
    );
  }

  if (loadClaimedAttachment) {
    let claimed: {
      attachment: MailAttachment;
      facts?: PostedReceiptFacts;
      reissueAmount?: number;
    };

    try {
      claimed = await loadClaimedAttachment();
    } catch (error) {
      if (claim.repeat === false) {
        await callMailCommand(client, {
          fn: "mail_delivery_settle_anchored",
          args: {
            p_expected_tenant_id: submission.tenantId,
            p_source_id: submission.source.id,
            p_id: openedId,
            p_outcome: "preflight_failed",
            p_message_id: null,
            p_error_code: null,
            p_error_message: null,
            p_claimed_at: asString(claim.claimed_at),
          },
        });
      }

      throw error;
    }

    const claimStamp = requestedAt ?? requestTime;
    const claimTime = new Date(claimStamp);

    const posted = {
      ...submission.content(claimTime, claimStamp, claimed.facts),
      attachments: [claimed.attachment],
    };

    content = posted;

    if (requestDigest(submission, sender, content) !== opened.request_digest) {
      const preCutoverFn = submission.preCutoverContent;

      const preCutover = preCutoverFn
        ? (time: Date, stamp: string, amount?: number) =>
            preCutoverFn(time, stamp, amount)
        : (time: Date, stamp: string) => submission.content(time, stamp);

      const endOfMillisecond = claimTime.toISOString().replace("Z", "999Z");

      const amounts =
        claimed.reissueAmount === undefined
          ? [undefined]
          : [claimed.reissueAmount, undefined];

      const attempts = [claimStamp, endOfMillisecond].flatMap((stamp) =>
        amounts.map((amount) => ({ stamp, amount })),
      );

      for (const { stamp, amount } of attempts) {
        const candidate = {
          ...preCutover(claimTime, stamp, amount),
          attachments: [claimed.attachment],
        };

        if (
          requestDigest(submission, sender, candidate) === opened.request_digest
        ) {
          content = candidate;
          break;
        }
      }
    }

    if (requestDigest(submission, sender, content) !== opened.request_digest) {
      const settled = await callMailCommand(client, {
        fn: "mail_delivery_settle_anchored",
        args: {
          p_expected_tenant_id: submission.tenantId,
          p_source_id: submission.source.id,
          p_id: openedId,
          p_outcome: "unknown",
          p_message_id: null,
          p_error_code: "request_changed",
          p_error_message: null,
          p_claimed_at: asString(claim.claimed_at),
        },
      });

      return outcomeOf(settled, consent, { created, called: false });
    }
  }

  const key = asString(claim.submission_key) ?? submission.submissionKey;

  const hasReceiptTarget = Boolean(submission.metadata?.receipt_target);

  if (hasReceiptTarget) {
    const clock = await client.rpc("mail_receipt_clock", {});

    const clockTime = isText(clock.data) ? Date.parse(clock.data) : Number.NaN;

    const openedAt = requestedAt ? Date.parse(requestedAt) : Number.NaN;

    if (
      clock.error ||
      !Number.isFinite(clockTime - openedAt) ||
      clockTime - openedAt >= 23 * 60 * 60 * 1000
    ) {
      const expired = await callMailCommand(client, {
        fn: "mail_delivery_settle_anchored",
        args: {
          p_expected_tenant_id: submission.tenantId,
          p_source_id: submission.source.id,
          p_id: openedId,
          p_outcome: claim.repeat === true ? "unknown" : "preflight_failed",
          p_message_id: null,
          p_error_code:
            claim.repeat === true ? "outcome_unknown" : "not_taken_up",
          p_error_message: null,
          p_claimed_at: asString(claim.claimed_at),
        },
      });

      return outcomeOf(expired, consent, { created, called: false });
    }
  }

  let result: EmailSendResult;

  try {
    const options = {
      ...requestOf(submission, sender, content),
      idempotencyKey: key,
    };

    const unversionedRetry =
      claim.repeat === true && claim.address_format !== 2;

    result = await deps.sendEmail(
      sender.apiKey,
      unversionedRetry
        ? { ...options, legacyAddressFormatting: true }
        : options,
    );

    if (
      unversionedRetry &&
      result.providerStatus === 409 &&
      result.providerErrorName === "invalid_idempotent_request"
    ) {
      result = await deps.sendEmail(sender.apiKey, options);
    }
  } catch (error) {
    result = {
      success: false,
      correlationId: "",
      recipientCount: 1,
      errors: [
        {
          code: RESEND_ERROR_CODES.UNKNOWN,
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }

  const verdict = verdictOf(result, claim.repeat === true);
  const error = result.errors?.[0];
  const sent = verdict.outcome === "sent";
  const errorMessage = sent ? null : withoutAddress(error?.message);

  const settled = await callMailCommand(client, {
    fn: "mail_delivery_settle_anchored",
    args: {
      p_expected_tenant_id: submission.tenantId,
      p_source_id: submission.source.id,
      p_id: openedId,
      p_outcome: verdict.outcome,
      p_message_id: result.messageId ?? null,
      p_error_code: sent ? null : (verdict.code ?? error?.code ?? "unknown"),
      p_error_message: errorMessage,
      p_claimed_at: asString(claim.claimed_at),
    },
  });

  const outcome = outcomeOf(settled, consent, { created, called: true });

  if (!("error_message" in settled) && settled.current_claim !== false) {
    outcome.errorMessage = errorMessage;
  }

  return outcome;
}

export async function abandonMail(
  client: MailClient,
  input: { tenantId: string; id: string; sourceId: string },
) {
  const row = await callMailCommand(client, {
    fn: "mail_delivery_claim_anchored",
    args: {
      p_expected_tenant_id: input.tenantId,
      p_source_id: input.sourceId,
      p_consent: null,
      p_take_up: false,
      p_refusal_message: null,
      p_id: input.id,
      p_request_digest: "",
      p_withhold: null,
    },
  });

  return {
    claimed: row.claimed === true,
    status: parseMailRecordStatus(row.status),
  };
}

export async function withholdMail(
  client: MailClient,
  input: { tenantId: string; id: string; sourceId: string; code: string },
) {
  const row = await callMailCommand(client, {
    fn: "mail_delivery_claim_anchored",
    args: {
      p_expected_tenant_id: input.tenantId,
      p_source_id: input.sourceId,
      p_consent: null,
      p_take_up: false,
      p_refusal_message: null,
      p_id: input.id,
      p_request_digest: "",
      p_withhold: input.code,
    },
  });

  return {
    withheld: row.withheld === true,
    status: parseMailRecordStatus(row.status),
  };
}

export type ReceiptTargetFailure =
  | "sender_missing"
  | "recipient_invalid"
  | "recipient_changed"
  | "receipt_file_not_ready"
  | "receipt_preparation_failed";

export async function deferMailTarget(
  client: MailClient,
  input: {
    tenantId: string;
    stagedGiftId: string;
    factsId: string;
    reason: ReceiptTargetFailure;
  },
) {
  const row = await callMailCommand(client, {
    fn: "mail_delivery_defer_target_anchored",
    args: {
      p_expected_tenant_id: input.tenantId,
      p_source_id: input.stagedGiftId,
      p_facts_id: input.factsId,
      p_reason: input.reason,
    },
  });

  return { deferred: row.deferred === true };
}
