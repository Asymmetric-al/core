import { MIMEType } from "node:util";
import { settledRoute, takeInboundMail } from "./inbound-custody";
import {
  ensureRoutingReview,
  resolveInboundRouteDecision,
} from "./inbound-routing";
import type { InboundRouteDecision } from "./inbound-routing";
import {
  routeInboundToSupportHub,
  runWithInboundWorkerClient,
} from "../../admin/support-hub/inbound-router";
import type { InboundRouterResult } from "../../admin/support-hub/inbound-router";
import { isInboundTenantActive } from "../../email/inbound-tenant";
import { getHeaderValue } from "../../email/webhooks/resend";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../events";

import type { getAdminClient } from "@asym/database/supabase/admin";
import { rpcArgs } from "@asym/database/types";
import type { Json, RpcArgs } from "@asym/database/types";
import { z } from "zod";

export type InboundWorkflowClient = NonNullable<
  ReturnType<typeof getAdminClient>["client"]
>;

const INBOUND_TABLE = "email_inbound_messages";

export interface InboundEmailRow {
  id: string;
  tenant_id: string;
  resend_email_id: string;
  received_via_connection: boolean;
  from_email: string;
  subject: string | null;
  to_recipients: string[];
  cc_recipients: string[];
  bcc_recipients: string[];
  received_at: string | null;
  parsed_text: string | null;
  parsed_html: string | null;
  message_id_header: string | null;
  in_reply_to_header: string | null;
  references_headers: string[];
  attachment_count: number | null;
  body_retrieval_status: string;
  body_retrieval_attempts: number;
  attachment_retrieval_status: string;
  attachment_retrieval_attempts: number;
  attachments_retrieved_at: string | null;
  conversation_id: string | null;
  support_message_id: string | null;
}

const inboundEmailRowSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  resend_email_id: z.string(),
  received_via_connection: z.boolean(),
  from_email: z.string(),
  subject: z.string().nullable(),
  to_recipients: z.array(z.string()),
  cc_recipients: z.array(z.string()),
  bcc_recipients: z.array(z.string()),
  received_at: z.string().nullable(),
  parsed_text: z.string().nullable(),
  parsed_html: z.string().nullable(),
  message_id_header: z.string().nullable(),
  in_reply_to_header: z.string().nullable(),
  references_headers: z.array(z.string()),
  attachment_count: z.number().nullable(),
  body_retrieval_status: z.string(),
  body_retrieval_attempts: z.number(),
  attachment_retrieval_status: z.string(),
  attachment_retrieval_attempts: z.number(),
  attachments_retrieved_at: z.string().nullable(),
  conversation_id: z.string().nullable(),
  support_message_id: z.string().nullable(),
});

const INBOUND_COLUMNS =
  "id, tenant_id, resend_email_id, received_via_connection, from_email, subject, to_recipients, cc_recipients, bcc_recipients, received_at, parsed_text, parsed_html, message_id_header, in_reply_to_header, references_headers, attachment_count, body_retrieval_status, body_retrieval_attempts, attachment_retrieval_status, attachment_retrieval_attempts, attachments_retrieved_at, conversation_id, support_message_id";

export type InboundRun = {
  tenantId: string;
  inboundEmailRowId: string;
  dispatchRequestId?: string;
  attachmentRetry?: boolean;
};

export async function holdInboundForInactiveTenant(
  client: InboundWorkflowClient,
  input: InboundRun,
): Promise<boolean> {
  if (await isInboundTenantActive(client, input.tenantId)) {
    return false;
  }

  if (!input.dispatchRequestId) {
    return true;
  }

  const { error } = await client.rpc("inbound_email_release_dispatch", {
    p_expected_tenant_id: input.tenantId,
    p_inbound_email_id: input.inboundEmailRowId,
    p_dispatch_request_id: input.dispatchRequestId,
  });

  if (error) {
    throw new Error(`inbound_email_hold_failed: ${error.message}`);
  }

  return true;
}

const dispatchState = z.object({
  outcome: z.enum(["current", "superseded"]),
});

export async function claimInboundRun(
  client: InboundWorkflowClient,
  input: InboundRun,
): Promise<boolean> {
  if (!input.dispatchRequestId || input.attachmentRetry) {
    return true;
  }

  const { data, error } = await client.rpc("inbound_email_dispatch_state", {
    p_expected_tenant_id: input.tenantId,
    p_inbound_email_id: input.inboundEmailRowId,
    p_dispatch_request_id: input.dispatchRequestId,
  });

  const reply = dispatchState.safeParse(data);

  if (error || !reply.success) {
    throw new Error("inbound_email_run_claim_failed");
  }

  return reply.data.outcome === "current";
}

export async function loadInboundEmailForWorkflow(
  client: InboundWorkflowClient,
  input: InboundRun,
): Promise<InboundEmailRow> {
  const { data, error } = await client
    .from(INBOUND_TABLE)
    .select(INBOUND_COLUMNS)
    .eq("id", input.inboundEmailRowId)
    .eq("tenant_id", input.tenantId)
    .maybeSingle();

  if (error) {
    throw new Error(`inbound_email_load_failed: ${error.message}`);
  }

  if (!data) {
    throw new Error("inbound_email_not_found");
  }

  const row = inboundEmailRowSchema.parse(data);

  if (row.tenant_id !== input.tenantId) {
    // Tenant isolation: a workflow event may never operate on another
    // tenant's inbound email.
    throw new Error("inbound_email_tenant_mismatch");
  }

  return row;
}

export interface InboundProviderClient {
  fetchReceivedEmail: (
    apiKey: string,
    emailId: string,
  ) => Promise<{
    success: boolean;
    error?: string | null;
    data?: {
      text?: string | null;
      html?: string | null;
      headers?: Json;
      reply_to?: Json;
    } | null;
  }>;
  fetchAttachments: (
    apiKey: string,
    emailId: string,
  ) => Promise<{
    success: boolean;
    error?: string | null;
    data?: unknown[] | null;
  }>;
  apiKey: string | undefined;
  tenantKey?: (tenantId: string) => Promise<string>;
}

export type InboundProviderSource =
  | InboundProviderClient
  | {
      getProviderClient: (
        receivedViaConnection: boolean,
      ) => InboundProviderClient;
    };

export type ListedFiles = ProviderAnswer<unknown[]> | "held";

export interface InboundFileSource {
  listFiles: (row: InboundEmailRow) => Promise<ListedFiles>;
}

function resolveProvider(source: InboundProviderSource, row: InboundEmailRow) {
  return "getProviderClient" in source
    ? source.getProviderClient(row.received_via_connection)
    : source;
}

async function inboundKey(
  provider: InboundProviderClient,
  row: InboundEmailRow,
) {
  if (row.received_via_connection) {
    if (!provider.tenantKey) {
      throw new Error("inbound_email_connection_unavailable");
    }

    return await provider.tenantKey(row.tenant_id);
  }

  if (!provider.apiKey) {
    throw new Error("inbound_email_provider_unconfigured");
  }

  return provider.apiKey;
}

const FUNCTION_NOT_FOUND = "PGRST202";

const namedAddresses = z
  .array(z.string().trim())
  .nullish()
  .transform((entries) => entries?.filter((entry) => entry !== "") ?? []);

export function readReplyTo(mail: { headers?: Json; reply_to?: Json }) {
  const listed = namedAddresses.safeParse(mail.reply_to);

  if (!listed.success || listed.data.length > 0) {
    return listed.data ?? null;
  }

  if (mail.headers === undefined || mail.headers === null) {
    return mail.reply_to === undefined ? null : [];
  }

  const fields = receivedHeaders.safeParse(mail.headers).data;

  return fields
    ? namedAddresses.parse(
        fields.flatMap(([name, value]) =>
          name.toLowerCase() === "reply-to" ? [value] : [],
        ),
      )
    : null;
}

export interface RetrieveInboundBodyResult {
  status: "available" | "already_available" | "held" | "superseded";
  attempts: number;
}

type ProviderAnswer<T> = {
  success: boolean;
  error?: string | null;
  data?: T | null;
};

function providerFailure(cause: unknown) {
  return {
    success: false,
    error: cause instanceof Error ? cause.message : "provider call failed",
    data: null,
  };
}

async function callProviderWhileActive<T>(
  client: InboundWorkflowClient,
  provider: InboundProviderClient,
  row: InboundEmailRow,
  input: InboundRun,
  call: (key: string) => Promise<ProviderAnswer<T>>,
): Promise<ProviderAnswer<T> | "held"> {
  let key: string;

  try {
    key = await inboundKey(provider, row);
  } catch (error) {
    let code: string;

    if (
      error instanceof Error &&
      ALLOWED_PROVIDER_ERROR_CODES.has(error.message)
    ) {
      code = error.message;
    } else if (row.received_via_connection) {
      code = "inbound_email_connection_unavailable";
    } else {
      code = "inbound_email_provider_unconfigured";
    }

    return { success: false, error: code, data: null };
  }

  if (await holdInboundForInactiveTenant(client, input)) {
    return "held";
  }

  try {
    return await call(key);
  } catch (error) {
    return providerFailure(error);
  }
}

export const RECEIVED_MAIL_CODES = {
  waiting: "inbound_receiving_waiting",
  gone: "inbound_receiving_key_gone",
  withdrawn: "inbound_receiving_withdrawn",
  unopened: "inbound_receiving_key_unopened",
  unread: "inbound_receiving_key_unread",
  missing: "inbound_receiving_message_missing",
  incomplete: "inbound_receiving_answer_incomplete",
  too_large: "inbound_receiving_message_too_large",
  original: "inbound_receiving_original_unread",
  origin: "inbound_receiving_origin_unrecorded",
} as const;

const ALLOWED_PROVIDER_ERROR_CODES = new Set<string>([
  "inbound_email_connection_unavailable",
  "inbound_email_provider_unconfigured",
  "inbound_body_provider_error",
  "inbound_attachments_provider_error",
  ...Object.values(RECEIVED_MAIL_CODES),
]);

function classifyProviderErrorCode(
  raw: string | null | undefined,
  fallback:
    | "inbound_body_provider_error"
    | "inbound_attachments_provider_error",
): string {
  const trimmed = (raw ?? "").trim();

  return ALLOWED_PROVIDER_ERROR_CODES.has(trimmed) ? trimmed : fallback;
}

async function sendBodyRecord(
  client: InboundWorkflowClient,
  input: InboundRun,
  args: RpcArgs<"inbound_email_record_body">,
  replyTo?: string[] | null,
) {
  if (!input.dispatchRequestId) {
    return await client.rpc("inbound_email_record_body", args);
  }

  const dispatch = { ...args, p_dispatch_request_id: input.dispatchRequestId };

  if (replyTo !== undefined) {
    const result = await client.rpc(
      "inbound_email_record_dispatch_reply_body",
      {
        ...dispatch,
        p_reply_to: replyTo,
      },
    );

    if (result.error?.code !== FUNCTION_NOT_FOUND) {
      return result;
    }
  }

  return await client.rpc("inbound_email_record_dispatch_body", dispatch);
}

async function recordBody(
  client: InboundWorkflowClient,
  input: InboundRun,
  args: RpcArgs<"inbound_email_record_body">,
  errorCode:
    | "inbound_body_persist_failed"
    | "inbound_body_failure_record_failed" = "inbound_body_persist_failed",
  fallbackStatus?: string,
  replyTo?: string[] | null,
) {
  let result = await sendBodyRecord(client, input, args, replyTo);

  if (
    fallbackStatus &&
    result.error?.code === "22023" &&
    result.error.message === "Invalid body retrieval status."
  ) {
    result = await sendBodyRecord(
      client,
      input,
      { ...args, p_status: fallbackStatus },
      replyTo,
    );
  }

  if (result.error) {
    throw new Error(errorCode);
  }

  return !z.object({ outcome: z.literal("superseded") }).safeParse(result.data)
    .success;
}

export async function recordBodyFailure(
  client: InboundWorkflowClient,
  input: InboundRun,
  attempts: number | null,
  error: string | null,
  ended = attempts === null,
) {
  return await recordBody(
    client,
    input,
    {
      p_expected_tenant_id: input.tenantId,
      p_inbound_email_id: input.inboundEmailRowId,
      p_status: ended ? "failed" : "attempt_failed",
      p_attempts: attempts,
      p_parsed_text: null,
      p_parsed_html: null,
      p_message_id_header: null,
      p_in_reply_to_header: null,
      p_references_headers: null,
      p_error: error,
    },
    attempts === null
      ? "inbound_body_failure_record_failed"
      : "inbound_body_persist_failed",
  );
}

const receivedHeaders = z.union([
  z
    .record(z.string(), z.string())
    .transform((fields) => Object.entries(fields)),
  z
    .array(z.object({ name: z.string(), value: z.string() }))
    .transform((fields) =>
      fields.map(({ name, value }) => [name, value] as const),
    ),
]);

export function replyKind(headers: Json) {
  const parsed = receivedHeaders.safeParse(headers);

  if (!parsed.success || parsed.data.length === 0) {
    return null;
  }

  const fields = new Map<string, string>();
  let repeatedReturnPath = false;

  for (const [name, value] of parsed.data) {
    const key = name.toLowerCase();

    if (fields.has(key)) {
      if (key === "return-path") {
        repeatedReturnPath = true;
      } else if (
        key === "auto-submitted" ||
        key === "content-type" ||
        key === "x-autoreply" ||
        key === "x-autorespond" ||
        key === "x-failed-recipients"
      ) {
        return null;
      }
    }

    fields.set(key, value.trim().toLowerCase());
  }

  const contentType = fields.get("content-type");
  let mime: MIMEType | undefined;

  if (contentType !== undefined) {
    try {
      mime = new MIMEType(
        contentType
          .replaceAll(/\r?\n[ \t]+/g, " ")
          .replaceAll(/\([^()]*\)/g, " ")
          .replaceAll(/;\s*report-type\s*=\s*/g, ";report-type="),
      );
    } catch {
      return null;
    }
  }

  const report =
    mime?.essence === "multipart/report"
      ? mime.params.get("report-type")
      : null;

  if (
    mime?.essence === "message/delivery-status" ||
    report === "delivery-status" ||
    fields.has("x-failed-recipients")
  ) {
    return "delivery_report";
  }

  if (
    mime?.essence === "message/disposition-notification" ||
    report === "disposition-notification"
  ) {
    return "automatic";
  }

  if (mime?.essence === "multipart/report") {
    return null;
  }

  const token = fields
    .get("auto-submitted")
    ?.split(";", 1)[0]
    ?.replaceAll(/\([^()]*\)/g, " ")
    .trim();

  if (token !== undefined && !/^[!#$%&'*+.\d^_a-z`{|}~-]+$/.test(token)) {
    return null;
  }

  if (token === "no") {
    return "human";
  }

  if (
    token === "auto-replied" ||
    fields.get("x-autoreply") === "yes" ||
    fields.get("x-autorespond") === "yes"
  ) {
    return "automatic";
  }

  const returnPath = fields.get("return-path");

  if (
    token === "auto-generated" &&
    !repeatedReturnPath &&
    (returnPath === "<>" || returnPath === "")
  ) {
    return "automatic";
  }

  return token === undefined ? "human" : null;
}

export async function recordReadBody(
  client: InboundWorkflowClient,
  input: InboundRun,
  attempts: number,
  read: {
    text: string;
    html: string | null;
    kind: ReturnType<typeof replyKind>;
    messageId: string | null;
    inReplyTo: string | null;
    references: string[];
    replyTo: string[] | null;
  },
  failure: string | null = null,
) {
  if (!input.dispatchRequestId && read.replyTo) {
    const kept = await client.rpc("inbound_email_record_reply_to", {
      p_expected_tenant_id: input.tenantId,
      p_inbound_email_id: input.inboundEmailRowId,
      p_reply_to: read.replyTo,
    });

    if (kept.error && kept.error.code !== FUNCTION_NOT_FOUND) {
      throw new Error("inbound_reply_to_persist_failed");
    }
  }

  const status = failure === null ? "available" : "attempt_failed";

  return await recordBody(
    client,
    input,
    {
      p_expected_tenant_id: input.tenantId,
      p_inbound_email_id: input.inboundEmailRowId,
      p_status: read.kind ? `${read.kind}:${status}` : status,
      p_attempts: attempts,
      p_parsed_text: failure === null ? read.text : null,
      p_parsed_html: failure === null ? read.html : null,
      p_message_id_header: read.messageId,
      p_in_reply_to_header: read.inReplyTo,
      p_references_headers: read.references,
      p_error: failure,
    },
    "inbound_body_persist_failed",
    read.kind ? status : undefined,
    read.replyTo,
  );
}

/**
 * Inbound body retrieval: the durable workflow step that loads the received
 * email body from the provider. Until it succeeds the placeholder stays
 * pending and must never become an empty Support Hub message. Retryable
 * failures throw so the workflow step retries; exhaustion is recorded by the
 * workflow failure handler.
 */
export async function retrieveInboundBody(
  client: InboundWorkflowClient,
  source: InboundProviderSource,
  input: InboundRun,
): Promise<RetrieveInboundBodyResult> {
  const row = await loadInboundEmailForWorkflow(client, input);

  if (row.body_retrieval_status === "available") {
    return {
      status: "already_available",
      attempts: row.body_retrieval_attempts,
    };
  }

  if (input.attachmentRetry) {
    return { status: "superseded", attempts: row.body_retrieval_attempts };
  }

  const attempts = row.body_retrieval_attempts + 1;

  const provider = resolveProvider(source, row);

  const received = await callProviderWhileActive(
    client,
    provider,
    row,
    input,
    (key) => provider.fetchReceivedEmail(key, row.resend_email_id),
  );

  if (received === "held") {
    return { status: "held", attempts: row.body_retrieval_attempts };
  }

  if (!received.success || !received.data) {
    const errorCode = classifyProviderErrorCode(
      received.error,
      "inbound_body_provider_error",
    );

    if (!(await recordBodyFailure(client, input, attempts, errorCode))) {
      return { status: "superseded", attempts: row.body_retrieval_attempts };
    }

    throw new Error(`inbound_body_retrieval_failed: ${errorCode}`);
  }

  const parsedText = received.data.text?.trim() ?? "";
  const parsedHtml = received.data.html?.trim() ?? null;

  const headers = received.data.headers ?? null;

  const messageIdHeader =
    getHeaderValue(headers, ["message-id", "message_id"]) ??
    row.message_id_header;

  const inReplyToHeader =
    getHeaderValue(headers, ["in-reply-to", "in_reply_to"]) ??
    row.in_reply_to_header;

  const referencesHeader = getHeaderValue(headers, ["references"]);

  const referencesHeaders = referencesHeader
    ? referencesHeader.split(/\s+/).filter(Boolean)
    : row.references_headers;

  const empty = !parsedText && !parsedHtml;

  const updated = await recordReadBody(
    client,
    input,
    attempts,
    {
      text: parsedText,
      html: parsedHtml,
      kind: replyKind(headers),
      messageId: messageIdHeader,
      inReplyTo: inReplyToHeader,
      references: referencesHeaders,
      replyTo: readReplyTo(received.data),
    },
    empty ? "provider returned empty body" : null,
  );

  if (!updated) {
    return { status: "superseded", attempts: row.body_retrieval_attempts };
  }

  if (empty) {
    throw new Error(
      "inbound_body_retrieval_failed: provider returned empty body",
    );
  }

  return { status: "available", attempts };
}

interface AttachmentListing {
  status: "available" | "none" | "failed";
  attempts: number;
  count: number;
  errorCode: string | null;
}

export type ListInboundAttachmentsResult =
  | {
      status:
        | AttachmentListing["status"]
        | "already_available"
        | "held"
        | "retrying";
      count: number;
    }
  | { status: "superseded" }
  | { status: "unconfirmed"; listing: AttachmentListing };

const attachmentWriteReply = z.object({
  status: z.string(),
  updated: z.literal(true),
});

async function recordAttachmentListing(
  client: InboundWorkflowClient,
  input: InboundRun,
  listing: AttachmentListing,
): Promise<boolean> {
  try {
    const { data, error } = await client.rpc(
      "inbound_email_record_attachments",
      rpcArgs("inbound_email_record_attachments", {
        p_expected_tenant_id: input.tenantId,
        p_inbound_email_id: input.inboundEmailRowId,
        p_status: input.attachmentRetry
          ? listing.status
          : `unless_retrying:${listing.status}`,
        p_attempts: listing.attempts,
        p_count: listing.status === "failed" ? null : listing.count,
        p_error: listing.errorCode,
      }),
    );

    const reply = attachmentWriteReply.safeParse(data);

    return !error && reply.success && reply.data.status === listing.status;
  } catch {
    return false;
  }
}

async function resolveAttachmentRetry(
  client: InboundWorkflowClient,
  row: InboundEmailRow,
  dispatchRequestId: string | undefined,
): Promise<AttachmentListing["status"] | "retrying" | "superseded"> {
  const status = row.attachment_retrieval_status;

  const retrieved =
    (status === "available" || status === "none") &&
    row.attachments_retrieved_at !== null;

  const attemptsBeforeListing =
    row.attachment_retrieval_attempts - (status === "retrying" ? 0 : 1);

  if (
    !dispatchRequestId ||
    attemptsBeforeListing < 0 ||
    (status !== "retrying" && status !== "failed" && !retrieved)
  ) {
    return "superseded";
  }

  const { data, error } = await client
    .from("workflow_dispatch_requests")
    .select("context")
    .eq("tenant_id", row.tenant_id)
    .eq("id", dispatchRequestId)
    .eq("product_area", "email")
    .eq("workflow_name", EMAIL_INBOUND_PROCESS_EVENT)
    .eq("subject_type", "email_inbound_message")
    .eq("subject_id", row.id)
    .eq(
      "idempotency_key",
      `inbound-email-retry/${row.id}/attachments/attempt-${attemptsBeforeListing}`,
    )
    .maybeSingle();

  if (error) {
    throw new Error("inbound_email_run_claim_failed");
  }

  return z
    .object({ retryKind: z.literal("attachments") })
    .safeParse(data?.context).success
    ? status
    : "superseded";
}

export async function listFilesAtProvider(
  client: InboundWorkflowClient,
  source: InboundProviderSource,
  row: InboundEmailRow,
  input: InboundRun,
): Promise<ListedFiles> {
  const provider = resolveProvider(source, row);

  return await callProviderWhileActive(client, provider, row, input, (key) =>
    provider.fetchAttachments(key, row.resend_email_id),
  );
}

/**
 * Attachment metadata listing. Attachment failures are visible and retryable
 * but never block the support conversation after the body is available, so
 * this step records failures instead of throwing.
 */
export async function listInboundAttachments(
  client: InboundWorkflowClient,
  source: InboundProviderSource | InboundFileSource,
  input: InboundRun,
): Promise<ListInboundAttachmentsResult> {
  const row = await loadInboundEmailForWorkflow(client, input);

  if (input.attachmentRetry) {
    const status = await resolveAttachmentRetry(
      client,
      row,
      input.dispatchRequestId,
    );

    if (status === "superseded") {
      return { status };
    }

    if (status !== "retrying") {
      return { status, count: row.attachment_count ?? 0 };
    }
  } else if (row.attachment_retrieval_status === "retrying") {
    return { status: "retrying", count: row.attachment_count ?? 0 };
  }

  if (
    row.attachment_retrieval_status === "available" ||
    (row.attachment_retrieval_status === "none" && row.attachments_retrieved_at)
  ) {
    return { status: "already_available", count: row.attachment_count ?? 0 };
  }

  const attempts = row.attachment_retrieval_attempts + 1;

  const listed =
    "listFiles" in source
      ? await source.listFiles(row)
      : await listFilesAtProvider(client, source, row, input);

  if (listed === "held") {
    return { status: "held", count: row.attachment_count ?? 0 };
  }

  const listing: AttachmentListing =
    listed.success && listed.data
      ? {
          status: listed.data.length > 0 ? "available" : "none",
          attempts,
          count: listed.data.length,
          errorCode: null,
        }
      : {
          status: "failed",
          attempts,
          count: row.attachment_count ?? 0,
          errorCode: classifyProviderErrorCode(
            listed.error,
            "inbound_attachments_provider_error",
          ),
        };

  if (!(await recordAttachmentListing(client, input, listing))) {
    return { status: "unconfirmed", listing };
  }

  return { status: listing.status, count: listing.count };
}

export async function confirmInboundAttachmentListing(
  client: InboundWorkflowClient,
  input: InboundRun,
  listing: AttachmentListing,
) {
  try {
    if (!(await claimInboundRun(client, input))) {
      return { superseded: true as const };
    }

    if (!(await isInboundTenantActive(client, input.tenantId))) {
      return { held: true as const };
    }
  } catch {
    throw new Error("inbound_attachments_persist_unconfirmed");
  }

  const row = await loadInboundEmailForWorkflow(client, input);
  const { attempts, status, count } = listing;

  if (
    row.attachment_retrieval_attempts === attempts &&
    row.attachment_retrieval_status === status &&
    (status === "failed" ||
      (row.attachments_retrieved_at && row.attachment_count === count))
  ) {
    return { status, count };
  }

  if (
    row.attachment_retrieval_attempts + 1 !== attempts ||
    (!input.attachmentRetry && row.attachment_retrieval_status === "retrying")
  ) {
    return { superseded: true as const };
  }

  if (!(await recordAttachmentListing(client, input, listing))) {
    throw new Error("inbound_attachments_persist_unconfirmed");
  }

  return { status, count };
}

export interface RouteReadyInboundEmailResult {
  status:
    | "routed"
    | "already_routed"
    | "skipped"
    | "skipped_no_body"
    | "review_pending"
    | "superseded"
    | "kept"
    | "held";
  conversationId: string | null;
  messageId: string | null;
  reason: string;
  problem?: string;
}

/**
 * Support Hub routing for a ready inbound email. Support message readiness
 * requires the body: placeholders never become empty support messages, and a
 * fresh read prevents duplicate routing on replay or concurrent runs. Known
 * routes (thread replies, inbox addresses, saved routes, approved domain
 * defaults) route automatically; unknown or ambiguous safe routes hold for
 * tenant routing review.
 */
export async function routeReadyInboundEmail(
  client: InboundWorkflowClient,
  input: InboundRun,
  route: (
    envelope: Parameters<typeof routeInboundToSupportHub>[0],
  ) => Promise<InboundRouterResult> = routeInboundToSupportHub,
  resolveDecision: (
    decisionClient: InboundWorkflowClient,
    row: InboundEmailRow,
  ) => Promise<InboundRouteDecision> = resolveInboundRouteDecision,
  getWorkerClient?: () => InboundWorkflowClient,
): Promise<RouteReadyInboundEmailResult> {
  const row = await loadInboundEmailForWorkflow(client, input);

  if (row.support_message_id) {
    return {
      status: "already_routed",
      conversationId: row.conversation_id,
      messageId: row.support_message_id,
      reason: "inbound email already has a Support Hub message.",
    };
  }

  // Recovery lookup: a previous run may have inserted the support message but
  // lost the bridge write. Backfill the link instead of routing a duplicate.
  // limit(1) instead of maybeSingle: if duplicates already exist, recover to
  // the first message rather than erroring on every re-dispatch.
  const existingMessage = await client
    .from("support_messages")
    .select("id, conversation_id")
    .eq("tenant_id", row.tenant_id)
    .eq("inbound_email_id", row.id)
    .limit(1);

  if (existingMessage.error) {
    // A failed lookup must not be treated as "not routed yet" — that would
    // mint a duplicate support message. Throw so the step retries.
    throw new Error(
      `inbound_recovery_lookup_failed: ${existingMessage.error.message}`,
    );
  }

  const existingRow = existingMessage.data?.[0];

  if (existingRow?.id) {
    const recoveredConversationId = existingRow.conversation_id ?? null;

    const recoveredMessageId = existingRow.id;

    const recovered = await client.rpc(
      "inbound_email_link_support_message",
      rpcArgs("inbound_email_link_support_message", {
        p_expected_tenant_id: row.tenant_id,
        p_inbound_email_id: row.id,
        p_conversation_id: recoveredConversationId,
        p_support_message_id: recoveredMessageId,
      }),
    );

    if (recovered.error) {
      throw new Error(
        `inbound_bridge_persist_failed: ${recovered.error.message}`,
      );
    }

    return {
      status: "already_routed",
      conversationId: recoveredConversationId,
      messageId: recoveredMessageId,
      reason: "recovered existing Support Hub message link.",
    };
  }

  if (row.body_retrieval_status !== "available") {
    return {
      status: "skipped_no_body",
      conversationId: null,
      messageId: null,
      reason:
        "Support Hub routing requires the received email body; the placeholder stays pending.",
    };
  }

  const held = {
    status: "held" as const,
    conversationId: null,
    messageId: null,
    reason: "The organization is not active; the message waits.",
  };

  const taken = await takeInboundMail(client, input);

  if (taken.outcome === "inactive") {
    if (await holdInboundForInactiveTenant(client, input)) {
      return held;
    }

    throw new Error("inbound_tenant_inactive");
  }

  if (taken.outcome !== "none") {
    return settledRoute(taken);
  }

  if (
    !row.received_via_connection &&
    !row.parsed_text?.trim() &&
    !row.parsed_html?.trim()
  ) {
    return {
      status: "skipped_no_body",
      conversationId: null,
      messageId: null,
      reason:
        "Support Hub routing requires non-empty email content; empty placeholders are not routed.",
    };
  }

  const decision = await resolveDecision(client, row);

  if (await holdInboundForInactiveTenant(client, input)) {
    return held;
  }

  if (decision.kind === "review") {
    const review = await ensureRoutingReview(
      client,
      row,
      decision,
      input.dispatchRequestId,
    );

    if (review === "superseded") {
      return {
        status: "superseded",
        conversationId: null,
        messageId: null,
        reason: "A newer inbound request owns the routing decision.",
      };
    }

    return {
      status: "review_pending",
      conversationId: null,
      messageId: null,
      reason:
        decision.reason === "ambiguous"
          ? "Multiple safe routes matched; held for tenant routing review."
          : "No known safe route matched; held for tenant routing review.",
    };
  }

  let routing: InboundRouterResult;

  try {
    routing = await runWithInboundWorkerClient(
      getWorkerClient ?? (() => client),
      () =>
        route({
          tenantId: row.tenant_id,
          resendEmailId: row.resend_email_id,
          inboundEmailRowId: row.id,
          dispatchRequestId: input.dispatchRequestId,
          inboxId: decision.inboxId,
          checkSavedRoute:
            decision.source === "saved_route" ||
            decision.source === "domain_default",
          fromAddress: row.from_email,
          fromName: null,
          toAddresses: row.to_recipients,
          ccAddresses: row.cc_recipients,
          bccAddresses: row.bcc_recipients,
          subject: row.subject,
          messageIdHeader: row.message_id_header,
          inReplyToHeader: row.in_reply_to_header,
          referencesHeaders: row.references_headers,
          bodyText: row.parsed_text ?? "",
          bodyHtml: row.parsed_html,
          receivedAt: row.received_at ?? new Date().toISOString(),
        }),
    );
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "inbound_tenant_inactive" &&
      (await holdInboundForInactiveTenant(client, input))
    ) {
      return held;
    }

    throw error;
  }

  if (routing.status === "superseded") {
    return { ...routing, status: "superseded" };
  }

  if (
    routing.status === "routed" &&
    routing.conversationId &&
    routing.messageId
  ) {
    const bridge = await client.rpc("inbound_email_link_support_message", {
      p_expected_tenant_id: row.tenant_id,
      p_inbound_email_id: row.id,
      p_conversation_id: routing.conversationId,
      p_support_message_id: routing.messageId,
    });

    if (bridge.error) {
      // Throwing makes the step retry; the recovery lookup above then finds
      // the inserted message and backfills the bridge instead of re-routing.
      throw new Error(`inbound_bridge_persist_failed: ${bridge.error.message}`);
    }

    return {
      status: "routed",
      conversationId: routing.conversationId,
      messageId: routing.messageId,
      reason: routing.reason,
    };
  }

  return {
    status: "skipped",
    conversationId: null,
    messageId: null,
    reason: routing.reason,
  };
}

export async function markInboundBodyRetrievalFailed(
  client: InboundWorkflowClient,
  input: InboundRun,
): Promise<void> {
  await recordBodyFailure(client, input, null, null);
}

export const INBOUND_ROUTING_FAILED = "inbound_routing_failed";

const routingFailureCodes = new Set([
  INBOUND_ROUTING_FAILED,
  "inbound_route_reply_invalid",
  "inbound_route_to_support_hub_failed",
  "inbound_bridge_persist_failed",
  "inbound_recovery_lookup_failed",
  "inbound_routing_review_failed",
  "inbound_inbox_lookup_failed",
  "inbound_route_inbox_lookup_failed",
  "inbound_route_lookup_failed",
]);

export function isInboundLifecycleFailure(message: string | undefined) {
  const code = message?.split(":", 1)[0];

  return (
    code === "inbound_tenant_status_failed" ||
    code === "inbound_email_run_claim_failed" ||
    code === "inbound_email_hold_failed" ||
    code === "inbound_tenant_inactive"
  );
}

export async function endUnfinishedAttachmentRetry(
  client: InboundWorkflowClient,
  input: InboundRun,
) {
  const row = await loadInboundEmailForWorkflow(client, input);

  if (
    (await resolveAttachmentRetry(client, row, input.dispatchRequestId)) !==
    "retrying"
  ) {
    return;
  }

  const recorded = await recordAttachmentListing(client, input, {
    status: "failed",
    attempts: row.attachment_retrieval_attempts + 1,
    count: row.attachment_count ?? 0,
    errorCode: "inbound_attachments_retry_failed",
  });

  if (!recorded) {
    throw new Error("inbound_attachment_retry_failure_record_failed");
  }
}

export async function recordInboundProcessingFailure(
  client: InboundWorkflowClient,
  input: {
    tenantId?: string;
    inboundEmailRowId: string;
    dispatchRequestId?: string;
    attachmentRetry?: boolean;
  },
  errorMessage: string | undefined,
): Promise<void> {
  if (!input.tenantId) {
    console.error("[workflows] inbound_processing_failure_missing_tenant");

    return;
  }

  if (input.attachmentRetry && errorMessage !== "inbound_email_not_found") {
    await endUnfinishedAttachmentRetry(client, {
      tenantId: input.tenantId,
      inboundEmailRowId: input.inboundEmailRowId,
      dispatchRequestId: input.dispatchRequestId,
      attachmentRetry: true,
    });
  }

  if (routingFailureCodes.has(errorMessage?.split(":", 1)[0] ?? "")) {
    if (!input.dispatchRequestId) {
      throw new Error("inbound_routing_failure_missing_dispatch");
    }

    const { error } = await client.rpc("inbound_email_record_routing_failure", {
      p_expected_tenant_id: input.tenantId,
      p_inbound_email_id: input.inboundEmailRowId,
      p_dispatch_request_id: input.dispatchRequestId,
    });

    if (error) {
      throw new Error("inbound_routing_failure_record_failed");
    }

    return;
  }

  if (isInboundLifecycleFailure(errorMessage)) {
    if (!input.dispatchRequestId) {
      return;
    }

    const { error } = await client.rpc("inbound_email_release_dispatch", {
      p_expected_tenant_id: input.tenantId,
      p_inbound_email_id: input.inboundEmailRowId,
      p_dispatch_request_id: input.dispatchRequestId,
    });

    if (error) {
      throw new Error(`inbound_email_release_failed: ${error.message}`);
    }

    return;
  }

  await markInboundBodyRetrievalFailed(client, {
    tenantId: input.tenantId,
    dispatchRequestId: input.dispatchRequestId,
    inboundEmailRowId: input.inboundEmailRowId,
  });
}
