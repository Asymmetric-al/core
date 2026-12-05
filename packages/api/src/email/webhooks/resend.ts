import { createHash, randomUUID } from "node:crypto";

import { getAdminClient } from "@asym/database/supabase/admin";
import { verifyResendWebhookSignature } from "@asym/email";
import {
  type ResendInboundEventData,
  type ResendWebhookEnvelope,
  type ResendWebhookHeaders,
} from "@asym/email/types";
import { serverEnv } from "@asym/env";
import { type NextRequest, NextResponse } from "next/server";

import { EMAIL_INBOUND_PROCESS_EVENT } from "../../workflows/events";
import { requestWorkflowDispatch } from "../../workflows/ledger";
import { extractEmailAddress, withoutAddress } from "../address";
import { MAIL_RECORD_MARK, mailClient } from "../gateway";

type JsonRecord = Record<string, unknown>;
type AdminSupabaseClient = NonNullable<
  ReturnType<typeof getAdminClient>["client"]
>;

type TenantResolutionWarningCode =
  | "tenant_resolution_unresolved"
  | "tenant_resolution_ambiguous"
  | "tenant_resolution_unproved"
  | "tenant_resolution_dependency_unavailable";

interface TenantResolutionResult {
  tenantId: string | null;
  warningCode?: TenantResolutionWarningCode;
  warning?: string;
  retryable?: boolean;
  candidateTenantIds?: string[];
  matchedDomains?: string[];
}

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
  constructor(
    readonly operation: string,
    readonly context: JsonRecord,
    readonly causeError: SupabaseErrorLike,
  ) {
    super(
      causeError.message || `Failed to persist Resend webhook ${operation}`,
    );
    this.name = "WebhookPersistenceError";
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
  error: unknown,
) {
  console.error("Unexpected Resend webhook handling failure", {
    operation: "webhook",
    eventType,
    messageId,
    sqlstate: asString((error as { code?: unknown } | null)?.code),
    message: withoutAddress(
      error instanceof Error ? error.message : String(error),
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
function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((entry) => asString(entry))
    .filter((entry): entry is string => Boolean(entry));
}

export function getHeaderValue(
  headers: unknown,
  names: readonly string[],
): string | null {
  const normalizedNames = new Set(names.map((name) => name.toLowerCase()));

  if (Array.isArray(headers)) {
    for (const entry of headers) {
      if (!isJsonRecord(entry)) continue;
      const name = asString(entry.name)?.toLowerCase();
      if (!name || !normalizedNames.has(name)) continue;
      const value = asString(entry.value);
      if (value) return value;
    }
    return null;
  }

  if (!isJsonRecord(headers)) {
    return null;
  }

  for (const [key, value] of Object.entries(headers)) {
    if (!normalizedNames.has(key.toLowerCase())) continue;
    const stringValue = asString(value);
    if (stringValue) return stringValue;
  }

  return null;
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase();
}

function extractDomainFromEmail(value: unknown): string | null {
  const email = extractEmailAddress(value);
  if (!email) {
    return null;
  }

  const domain = email.split("@")[1];
  return domain ? normalizeToken(domain) : null;
}

function collectInboundRecipients(eventData: JsonRecord): string[] {
  const merged = [
    ...asStringArray(eventData.to),
    ...asStringArray(eventData.cc),
    ...asStringArray(eventData.bcc),
  ];

  const uniqueRecipients = new Set<string>();
  for (const recipient of merged) {
    const normalizedRecipient = extractEmailAddress(recipient);
    if (normalizedRecipient) {
      uniqueRecipients.add(normalizedRecipient);
    }
  }

  return Array.from(uniqueRecipients);
}

function collectRecipientDomains(recipients: string[]): string[] {
  const uniqueDomains = new Set<string>();
  for (const recipient of recipients) {
    const domain = extractDomainFromEmail(recipient);
    if (domain) {
      uniqueDomains.add(domain);
    }
  }

  return Array.from(uniqueDomains);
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
  const data = event.data as Partial<ResendInboundEventData>;
  if (!data || typeof data !== "object") {
    return null;
  }

  if (typeof data.email_id === "string" && data.email_id.length > 0) {
    return data.email_id;
  }

  return null;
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
  return asStringArray([eventData.email]);
}

async function applyEvent(
  supabaseAdmin: AdminSupabaseClient,
  event: JsonRecord,
  context: JsonRecord,
): Promise<JsonRecord> {
  const { data, error } = await mailClient(supabaseAdmin).rpc(
    "mail_delivery_apply_event",
    { p_event: event },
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
  const answer = await applyEvent(
    supabaseAdmin,
    {
      message_id: messageId,
      type: event.type,
      occurred_at: input.occurredAt,
      event_id: input.eventId,
      legacy_event_id: input.olderEventId,
      recipients: eventRecipients(eventData),
      ...(event.type === "email.failed" && isJsonRecord(eventData.failed)
        ? { failure_reason: asString(eventData.failed.reason) }
        : {}),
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
    },
    context,
  );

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

async function resolveTenantIdFromInboundRecipients(
  supabaseAdmin: AdminSupabaseClient,
  recipients: string[],
): Promise<TenantResolutionResult> {
  const recipientDomains = collectRecipientDomains(recipients);
  if (recipientDomains.length === 0) {
    return {
      tenantId: null,
      warningCode: "tenant_resolution_unresolved",
      warning:
        "Inbound event did not include a resolvable recipient domain for tenant lookup.",
    };
  }

  const matchedDomains = new Set<string>();
  const matchedTenantIds = new Set<string>();
  const unprovedTenantIds = new Set<string>();

  for (const domain of recipientDomains) {
    const { data, error } = await supabaseAdmin
      .from("tenant_email_settings")
      .select("tenant_id, default_from_email, inbound_domain_proven")
      .eq("is_connected", true)
      .ilike("default_from_email", `%@${domain}`);

    if (error) {
      return {
        tenantId: null,
        warningCode: "tenant_resolution_dependency_unavailable",
        warning:
          "Unable to resolve tenant because tenant_email_settings lookup failed.",
        retryable: true,
        matchedDomains: Array.from(matchedDomains),
      };
    }

    if (!data || data.length === 0) {
      continue;
    }

    for (const row of data) {
      const senderDomain = extractDomainFromEmail(row.default_from_email);
      if (senderDomain !== domain) {
        continue;
      }

      const tenantId = asString(row.tenant_id);
      if (!tenantId) {
        continue;
      }

      matchedDomains.add(domain);
      if (asString(row.inbound_domain_proven)?.toLowerCase() === domain) {
        matchedTenantIds.add(tenantId);
      } else {
        unprovedTenantIds.add(tenantId);
      }
    }
  }

  const resolvedTenantIds = Array.from(matchedTenantIds);
  const resolvedDomains = Array.from(matchedDomains);

  if (resolvedTenantIds.length === 1) {
    return {
      tenantId: resolvedTenantIds[0] ?? null,
      matchedDomains: resolvedDomains,
    };
  }

  if (resolvedTenantIds.length > 1) {
    return {
      tenantId: null,
      warningCode: "tenant_resolution_ambiguous",
      warning:
        "Inbound recipients matched multiple connected tenants. Tenant resolution is ambiguous.",
      candidateTenantIds: resolvedTenantIds,
      matchedDomains: resolvedDomains,
    };
  }

  if (unprovedTenantIds.size > 0) {
    return {
      tenantId: null,
      warningCode: "tenant_resolution_unproved",
      warning:
        "Inbound recipients matched only connected tenants that have not proved the domain.",
      matchedDomains: resolvedDomains,
    };
  }

  return {
    tenantId: null,
    warningCode: "tenant_resolution_unresolved",
    warning:
      "No connected tenant matched the inbound recipient domains for this event.",
    matchedDomains: resolvedDomains,
  };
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
    return holdInbound(supabaseAdmin, input, null, null);
  }
  const tenantResolution = await resolveTenantIdFromInboundRecipients(
    supabaseAdmin,
    collectInboundRecipients(eventData),
  );

  if (tenantResolution.retryable) {
    return NextResponse.json(
      {
        accepted: false,
        eventType: event.type,
        code: tenantResolution.warningCode,
        error: tenantResolution.warning,
      },
      { status: 503 },
    );
  }

  const tenantId = tenantResolution.tenantId;
  if (!tenantId) {
    const cause =
      tenantResolution.warningCode === "tenant_resolution_ambiguous"
        ? "inbound_many_organizations"
        : tenantResolution.warningCode === "tenant_resolution_unproved"
          ? "inbound_domain_unproved"
          : "inbound_no_organization";
    return holdInbound(supabaseAdmin, input, emailId, cause);
  }

  const context = { eventType: event.type, emailId, tenantId };
  const { data, error } = await mailClient(supabaseAdmin).rpc(
    "mail_inbound_store",
    {
      p_message: {
        tenant_id: tenantId,
        resend_email_id: emailId,
        event_id: input.eventId,
        legacy_event_id: input.olderEventId,
        from_email: asString(eventData.from) ?? "unknown@example.invalid",
        subject: asString(eventData.subject),
        to_recipients: asStringArray(eventData.to),
        cc_recipients: asStringArray(eventData.cc),
        bcc_recipients: asStringArray(eventData.bcc),
        received_at: occurredAt,
        payload: eventData,
      },
    },
  );
  await assertSupabaseWrite("mail_inbound_store", { error }, context);
  const stored = isJsonRecord(data) ? data : {};

  if (stored.held === true) {
    if (stored.duplicate !== true) {
      console.warn(
        "Resend inbound email held: another organization already stored it",
        { eventType: event.type, emailId, cause: asString(stored.cause) },
      );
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

  if (!inboundRowId) {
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
    const dispatch = await requestWorkflowDispatch(
      { client: supabaseAdmin },
      {
        tenantId,
        productArea: "email",
        workflowName: EMAIL_INBOUND_PROCESS_EVENT,
        subject: { type: "email_inbound_message", id: inboundRowId },
        idempotencyKey: `inbound-email/${emailId}`,
      },
    );
    dispatchOutcome = dispatch.outcome;
  } catch {
    // Without a ledger record the handoff would be unrecoverable, so let
    // the provider retry: inbound storage is replay-safe by design.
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

export async function POST(request: NextRequest) {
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

  const verification = verifyResendWebhookSignature({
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
  if (!String(event.type).startsWith("email.")) {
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
