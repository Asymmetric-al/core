import { createHash, randomUUID } from "node:crypto";

import { getAdminClient } from "@asym/database/supabase/admin";
import { toJsonObject } from "@asym/database/types";
import type { Json, JsonObject } from "@asym/database/types";
import { verifyResendWebhookSignature } from "@asym/email";
import type {
  ResendWebhookEnvelope,
  ResendWebhookHeaders,
} from "@asym/email/types";
import { serverEnv } from "@asym/env";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import type { requestWorkflowDispatch } from "../../workflows/ledger";
import { withoutAddress } from "../address";
import { MAIL_RECORD_MARK, mailClient } from "../gateway";
import {
  dispatchInboundMessage,
  storeInboundMessage,
} from "../inbound-delivery";

type JsonRecord = JsonObject;

const errorWithCodeSchema = z.object({ code: z.string() });

const headerEntrySchema = z.object({
  name: z.string(),
  value: z.string(),
});

const headerRecordSchema = z.record(z.string(), z.string().catch(""));

type AdminSupabaseClient = NonNullable<
  ReturnType<typeof getAdminClient>["client"]
>;

interface SupabaseErrorLike {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
}

interface SupabaseWriteResult {
  error: SupabaseErrorLike | null;
}

class WebhookPersistenceError extends Error {
  readonly operation: string;
  readonly context: JsonRecord;
  readonly causeError: SupabaseErrorLike;

  constructor(
    operation: string,
    context: JsonRecord,
    causeError: SupabaseErrorLike,
  ) {
    super(
      causeError.message || `Failed to persist Resend webhook ${operation}`,
    );
    this.name = "WebhookPersistenceError";
    this.operation = operation;
    this.context = context;
    this.causeError = causeError;
  }
}

async function assertSupabaseWrite(
  operation: string,
  result: PromiseLike<SupabaseWriteResult> | SupabaseWriteResult,
  context: JsonRecord,
): Promise<void> {
  const { error } = await result;

  if (!error) {
    return;
  }

  console.error("Failed to persist Resend webhook data", {
    operation,
    ...context,
    sqlstate: error.code ?? null,
    message: withoutAddress(error.message),
  });
  throw new WebhookPersistenceError(operation, context, error);
}

function unexpectedFailureResponse(
  eventType: string,
  messageId: string | null,
  cause: unknown,
) {
  const parsedCode = errorWithCodeSchema.safeParse(cause);

  console.error("Unexpected Resend webhook handling failure", {
    operation: "webhook",
    eventType,
    messageId,
    sqlstate: parsedCode.success ? parsedCode.data.code : null,
    message: withoutAddress(
      cause instanceof Error ? cause.message : String(cause),
    ),
  });

  return NextResponse.json(
    {
      accepted: false,
      eventType,
      messageId,
      code: "webhook_processing_failed",
      error: "Failed to process Resend webhook event.",
    },
    { status: 503 },
  );
}

function toWebhookPersistenceResponse(error: WebhookPersistenceError) {
  const correlationId = randomUUID();

  console.error("Resend webhook persistence failure response", {
    correlationId,
    operation: error.operation,
    ...error.context,
    sqlstate: error.causeError.code ?? null,
    message: withoutAddress(error.causeError.message),
  });

  return NextResponse.json(
    {
      accepted: false,
      code: "webhook_persistence_failed",
      correlationId,
      error: "Failed to persist Resend webhook event.",
    },
    { status: 503 },
  );
}

function getResendWebhookConfig() {
  return {
    apiKey: serverEnv.RESEND_API_KEY,
    webhookSecret: serverEnv.RESEND_WEBHOOK_SECRET,
  };
}

// Looser than shared json-coerce isRecord on purpose: arrays pass, matching
// how this webhook's payloads have always been parsed. Do not swap without
// deciding the array behavior.
function isJsonRecord(value: Json | undefined): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

function isStringValue(value: Json | undefined): value is string {
  return typeof value === "string";
}

function asString(value: Json | undefined): string | null {
  return isStringValue(value) ? value : null;
}

function asStringArray(value: Json | undefined): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => asString(entry))
    .filter((entry): entry is string => Boolean(entry));
}

export function getHeaderValue(
  headers: Json | undefined,
  names: readonly string[],
): string | null {
  const normalizedNames = new Set(names.map((name) => name.toLowerCase()));

  if (Array.isArray(headers)) {
    for (const entry of headers) {
      const parsed = headerEntrySchema.safeParse(entry);

      if (!parsed.success) {
        continue;
      }

      if (!normalizedNames.has(parsed.data.name.toLowerCase())) {
        continue;
      }

      if (parsed.data.value) {
        return parsed.data.value;
      }
    }

    return null;
  }

  const parsedRecord = headerRecordSchema.safeParse(headers);

  if (!parsedRecord.success) {
    return null;
  }

  for (const [key, value] of Object.entries(parsedRecord.data)) {
    if (!normalizedNames.has(key.toLowerCase())) {
      continue;
    }

    if (value) {
      return value;
    }
  }

  return null;
}

function getWebhookHeaders(request: NextRequest): ResendWebhookHeaders {
  return {
    "svix-id": request.headers.get("svix-id"),
    "svix-timestamp": request.headers.get("svix-timestamp"),
    "svix-signature": request.headers.get("svix-signature"),
  };
}

function getEventData(event: ResendWebhookEnvelope): JsonRecord {
  return isJsonRecord(event.data) ? event.data : {};
}

function getInboundEmailId(event: ResendWebhookEnvelope): string | null {
  const emailId = asString(getEventData(event).email_id);

  return emailId && emailId.length > 0 ? emailId : null;
}

function extractTenantId(event: ResendWebhookEnvelope): string | null {
  const data = getEventData(event);
  const directTenantId = asString(data.tenant_id);

  if (directTenantId) {
    return directTenantId;
  }

  const metadata = isJsonRecord(data.metadata) ? data.metadata : null;
  const metadataTenantId = metadata ? asString(metadata.tenant_id) : null;

  if (metadataTenantId) {
    return metadataTenantId;
  }

  const tags = Array.isArray(data.tags) ? data.tags : [];

  for (const tag of tags) {
    if (!isJsonRecord(tag)) {
      continue;
    }

    const name = asString(tag.name);

    if (name !== "tenant_id") {
      continue;
    }

    const value = asString(tag.value);

    if (value) {
      return value;
    }
  }

  return null;
}

function tagValue(eventData: JsonRecord, name: string): string | null {
  const tags = eventData.tags;

  if (Array.isArray(tags)) {
    for (const tag of tags) {
      if (isJsonRecord(tag) && asString(tag.name) === name) {
        return asString(tag.value);
      }
    }

    return null;
  }

  return isJsonRecord(tags) ? asString(tags[name]) : null;
}

function isRecordMarked(eventData: JsonRecord): boolean {
  return tagValue(eventData, MAIL_RECORD_MARK.name) === MAIL_RECORD_MARK.value;
}

function eventRecipients(eventData: JsonRecord): string[] {
  if (Array.isArray(eventData.to) && eventData.to.length > 0) {
    return eventData.to.map((entry) => asString(entry) ?? "");
  }

  const email = asString(eventData.email);

  return email ? [email] : [];
}

async function applyEvent(
  supabaseAdmin: AdminSupabaseClient,
  event: JsonRecord,
  context: JsonRecord,
): Promise<JsonRecord> {
  const { data, error } = await mailClient(supabaseAdmin).rpc(
    "mail_delivery_apply_event",
    { p_event: toJsonObject(event) },
  );

  if (error) {
    throw new WebhookPersistenceError("mail_delivery_apply_event", context, {
      code: error.code,
      message: error.message,
    });
  }

  return isJsonRecord(data) ? data : {};
}

function heldNowhere(context: JsonRecord): WebhookPersistenceError {
  return new WebhookPersistenceError("mail_delivery_apply_event", context, {
    message: "The event was neither attached nor held.",
  });
}

async function applyOutboundEvent(
  supabaseAdmin: AdminSupabaseClient,
  input: {
    event: ResendWebhookEnvelope;
    eventData: JsonRecord;
    messageId: string | null;
    eventId: string;
    olderEventId: string;
    occurredAt: string;
  },
): Promise<NextResponse> {
  const { event, eventData, messageId } = input;
  const bounce = isJsonRecord(eventData.bounce) ? eventData.bounce : {};
  const context = { eventType: event.type, messageId };

  const eventPayload: JsonRecord = {
    message_id: messageId,
    type: event.type,
    occurred_at: input.occurredAt,
    event_id: input.eventId,
    legacy_event_id: input.olderEventId,
    recipients: eventRecipients(eventData),
    bounce_type: asString(bounce.type) ?? asString(eventData.type),
    bounce_sub_type: asString(bounce.subType),
    reason: withoutAddress(
      asString(bounce.message) ??
        (Array.isArray(bounce.diagnosticCode)
          ? asString(
              bounce.diagnosticCode
                .filter((code): code is string => typeof code === "string")
                .join(" "),
            )
          : null) ??
        asString(eventData.reason),
    ),
  };

  const rfcMessageId = asString(eventData.message_id);

  if (rfcMessageId) {
    eventPayload.rfc_message_id = rfcMessageId;
  }

  if (event.type === "email.failed" && isJsonRecord(eventData.failed)) {
    eventPayload.failure_reason = asString(eventData.failed.reason);
  }

  const answer = await applyEvent(supabaseAdmin, eventPayload, context);

  if (answer.held === true) {
    if (messageId && isRecordMarked(eventData)) {
      if (answer.duplicate !== true) {
        console.warn("Resend webhook event names no delivery record yet", {
          eventType: event.type,
          messageId,
        });
      }

      return NextResponse.json(
        {
          accepted: false,
          eventType: event.type,
          messageId,
          code: "mail_record_not_found",
          error: "No delivery record carries this message yet.",
        },
        { status: 503 },
      );
    }

    if (answer.duplicate !== true) {
      console.warn(
        "Resend webhook event held: no delivery record carries its message",
        { eventType: event.type, messageId, cause: asString(answer.cause) },
      );
    }

    return NextResponse.json(
      {
        accepted: true,
        held: true,
        duplicate: answer.duplicate === true,
        eventType: event.type,
        messageId,
      },
      { status: 200 },
    );
  }

  if (answer.attached !== true) {
    throw heldNowhere(context);
  }

  const tenantId = asString(answer.tenant_id);
  const recordId = asString(answer.id);

  const namedTenant =
    extractTenantId(event) ?? tagValue(eventData, "tenant_id");

  if (namedTenant && namedTenant !== tenantId) {
    console.warn(
      "Resend webhook event names another organization than its record",
      { eventType: event.type, messageId, recordId },
    );
  }

  if (answer.suppression === "skipped_recipients") {
    console.warn(
      "Resend webhook suppression skipped: the record or the event does not name exactly one recipient",
      { eventType: event.type, messageId, recordId },
    );
  }

  return NextResponse.json(
    {
      accepted: true,
      eventType: event.type,
      tenantId,
      messageId,
      recordId,
      duplicate: answer.duplicate === true,
      resolutionSource: "record",
    },
    { status: 200 },
  );
}

function extractMessageId(event: ResendWebhookEnvelope): string | null {
  const data = getEventData(event);

  return (
    asString(data.resend_message_id) ??
    asString(data.email_id) ??
    asString(data.message_id) ??
    null
  );
}

function extractEventId(event: ResendWebhookEnvelope): string | null {
  const data = getEventData(event);

  return (
    asString(data.resend_event_id) ??
    asString(data.id) ??
    asString(data.event_id) ??
    null
  );
}

function buildSyntheticEventId(
  event: ResendWebhookEnvelope,
  messageId: string | null,
  recipientEmail: string | null,
): string {
  const stableInput = JSON.stringify({
    type: event.type,
    createdAt: asString(event.created_at),
    messageId,
    recipientEmail,
    data: getEventData(event),
  });

  const digest = createHash("sha256").update(stableInput).digest("hex");

  return `synthetic_${digest}`;
}

function extractRecipientEmail(event: ResendWebhookEnvelope): string | null {
  const data = getEventData(event);
  const email = asString(data.email);

  if (email) {
    return email;
  }

  const to = asStringArray(data.to);

  if (to.length > 0) {
    return to[0] ?? null;
  }

  return null;
}

function extractOccurredAt(event: ResendWebhookEnvelope): string {
  return asString(event.created_at) ?? new Date().toISOString();
}

async function holdInbound(
  supabaseAdmin: AdminSupabaseClient,
  input: {
    event: ResendWebhookEnvelope;
    eventId: string;
    olderEventId: string;
    occurredAt: string;
  },
  emailId: string | null,
  cause: string | null,
): Promise<NextResponse> {
  const { event } = input;
  const context = { eventType: event.type, emailId };

  const answer = await applyEvent(
    supabaseAdmin,
    {
      type: event.type,
      message_id: emailId,
      event_id: input.eventId,
      legacy_event_id: input.olderEventId,
      occurred_at: input.occurredAt,
      hold_cause: cause,
    },
    context,
  );

  if (answer.held !== true) {
    throw heldNowhere(context);
  }

  if (answer.duplicate !== true) {
    console.warn(
      "Resend inbound email held: it has no message id or maps to no single organization that proved its domain",
      { ...context, cause: asString(answer.cause) },
    );
  }

  return NextResponse.json(
    {
      accepted: true,
      held: true,
      duplicate: answer.duplicate === true,
      eventType: event.type,
      emailId,
    },
    { status: 200 },
  );
}

async function receiveInboundEvent(
  supabaseAdmin: AdminSupabaseClient,
  input: {
    requestDispatch: typeof requestWorkflowDispatch | undefined;
    dispatcher: Parameters<typeof dispatchInboundMessage>[4];
    event: ResendWebhookEnvelope;
    eventData: JsonRecord;
    eventId: string;
    olderEventId: string;
    occurredAt: string;
  },
): Promise<NextResponse> {
  const { event, eventData, occurredAt } = input;
  const emailId = getInboundEmailId(event);

  if (!emailId) {
    return await holdInbound(supabaseAdmin, input, null, null);
  }

  const context = { eventType: event.type, emailId };

  const { data, error } = await storeInboundMessage(
    supabaseAdmin,
    {
      id: emailId,
      from: asString(eventData.from),
      subject: asString(eventData.subject),
      to: asStringArray(eventData.to),
      cc: asStringArray(eventData.cc),
      bcc: asStringArray(eventData.bcc),
      receivedAt: occurredAt,
    },
    { id: input.eventId, legacyId: input.olderEventId, payload: eventData },
  );

  if (error?.code === "MI001") {
    return NextResponse.json(
      {
        accepted: false,
        eventType: event.type,
        code: "tenant_resolution_dependency_unavailable",
        error: "Unable to resolve the organization for this inbound message.",
      },
      { status: 503 },
    );
  }

  await assertSupabaseWrite("mail_inbound_store", { error }, context);
  const stored = isJsonRecord(data) ? data : {};

  if (stored.held === true) {
    if (stored.duplicate !== true) {
      console.warn("Resend inbound email held", {
        eventType: event.type,
        emailId,
        cause: asString(stored.cause),
      });
    }

    return NextResponse.json(
      {
        accepted: true,
        held: true,
        duplicate: stored.duplicate === true,
        eventType: event.type,
        emailId,
      },
      { status: 200 },
    );
  }

  if (stored.stored !== true) {
    throw new WebhookPersistenceError("mail_inbound_store", context, {
      message: "The inbound email was neither stored nor held.",
    });
  }

  const inboundRowId = asString(stored.id);

  const tenantId = asString(stored.tenant_id);

  if (!inboundRowId || !tenantId) {
    return NextResponse.json(
      {
        accepted: false,
        eventType: event.type,
        emailId,
        code: "inbound_placeholder_missing_id",
        error: "Inbound email placeholder did not return an id.",
      },
      { status: 503 },
    );
  }

  // Provider webhook acceptance happened at durable storage. The workflow
  // handoff is recorded in the dispatch ledger; an immediate dispatch
  // failure is recovered internally instead of forcing Resend to replay
  // an already accepted event.
  let dispatchOutcome: string;

  try {
    const dispatch = await dispatchInboundMessage(
      supabaseAdmin,
      tenantId,
      inboundRowId,
      emailId,
      input.dispatcher,
      input.requestDispatch,
    );

    dispatchOutcome =
      dispatch.outcome === "held" ? "pending" : dispatch.outcome;
  } catch {
    return NextResponse.json(
      {
        accepted: false,
        eventType: event.type,
        emailId,
        code: "workflow_dispatch_unrecorded",
        error:
          "Inbound email stored, but the workflow handoff could not be recorded.",
      },
      { status: 503 },
    );
  }

  return NextResponse.json(
    {
      accepted: true,
      eventType: event.type,
      tenantId,
      resolutionSource: "inbound_recipients",
      emailId,
      inboundEmailRowId: inboundRowId,
      dispatch: dispatchOutcome,
    },
    { status: 200 },
  );
}

export async function processResendWebhook(
  request: NextRequest,
  verify: typeof verifyResendWebhookSignature,
  requestDispatch?: typeof requestWorkflowDispatch,
  dispatcher?: Parameters<typeof dispatchInboundMessage>[4],
) {
  const payload = await request.text();
  const { apiKey, webhookSecret } = getResendWebhookConfig();

  if (!webhookSecret) {
    return NextResponse.json(
      {
        code: "webhook_verification_unconfigured",
        error: "Resend webhook verification is not configured.",
      },
      { status: 503 },
    );
  }

  if (!apiKey) {
    return NextResponse.json(
      {
        code: "resend_api_key_unconfigured",
        error: "Resend API access is not configured.",
      },
      { status: 503 },
    );
  }

  const verification = verify({
    payload,
    headers: getWebhookHeaders(request),
    secret: webhookSecret,
    apiKey,
  });

  if (!verification.success || !verification.event) {
    return NextResponse.json(
      {
        error: verification.error ?? "Invalid webhook signature",
        code: verification.errorCode,
      },
      { status: 401 },
    );
  }

  const event = verification.event;

  if (!event.type.startsWith("email.")) {
    console.info("Resend webhook event ignored: it is not about mail", {
      eventType: event.type,
    });

    return NextResponse.json(
      { accepted: true, ignored: true, eventType: event.type },
      { status: 200 },
    );
  }

  const { client: supabaseAdmin, error: adminClientError } = getAdminClient();

  if (!supabaseAdmin) {
    console.error("Resend webhook persistence unavailable", {
      eventType: event.type,
      message: adminClientError,
    });

    return NextResponse.json(
      {
        accepted: false,
        eventType: event.type,
        code: "webhook_persistence_unavailable",
        error:
          adminClientError ??
          "Admin client unavailable; unable to persist Resend webhook event.",
      },
      { status: 503 },
    );
  }

  const eventData = getEventData(event);
  const messageId = extractMessageId(event);

  const olderEventId =
    extractEventId(event) ??
    buildSyntheticEventId(event, messageId, extractRecipientEmail(event));

  const eventId = request.headers.get("svix-id") || olderEventId;
  const occurredAt = extractOccurredAt(event);

  try {
    return event.type === "email.received"
      ? await receiveInboundEvent(supabaseAdmin, {
          requestDispatch,
          dispatcher,
          event,
          eventData,
          eventId,
          olderEventId,
          occurredAt,
        })
      : await applyOutboundEvent(supabaseAdmin, {
          event,
          eventData,
          messageId,
          eventId,
          olderEventId,
          occurredAt,
        });
  } catch (error) {
    if (error instanceof WebhookPersistenceError) {
      return toWebhookPersistenceResponse(error);
    }

    return unexpectedFailureResponse(event.type, messageId, error);
  }
}

export async function POST(request: NextRequest) {
  return await processResendWebhook(request, verifyResendWebhookSignature);
}
