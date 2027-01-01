import {
  EMPTY_SUPPORT_CONTACT_REF,
  supportAutomationRuleSchema,
  supportBusinessHoursSchema,
  supportConversationSchema,
  supportLabelSchema,
  supportMacroSchema,
  supportMessageSchema,
  supportSavedViewSchema,
} from "@asym/database/collections/support-hub.schema";
import {
  rpcArgs,
  toJson,
  toJsonArray,
  toJsonObject,
} from "@asym/database/types";
import type { Json, Tables, TablesUpdate } from "@asym/database/types";
import { foldForSearch } from "@asym/lib/search-text";
import { z } from "zod";

import {
  READ_ALL_PAGE_SIZE,
  readAllAfterId,
  readAllPages,
} from "../../../shared/read-all-pages";
import { assignConversation } from "../assignment";
import { SupportCannedResponseError } from "../canned-response-error";
import { supportCommandPorts } from "../conflict";
import {
  getSupportHubRequestSessionClient,
  getSupportHubRequestTenantId,
} from "../request-context";
import { macroActionSchema } from "../schemas";
import { SupportHubDbError } from "./db-error";
import {
  SUPPORT_CONVERSATION_WINDOW_LIMIT,
  UNASSIGNED_CONVERSATION_PAGE_SIZE,
} from "./types";
import { readWindowAssignments } from "./window-labels";

import type {
  AddPrivateNoteInput,
  AssignConversationInput,
  SaveAutomationRuleInput,
  SaveBusinessHoursInput,
  SaveCannedResponseInput,
  SaveInboxSettingsInput,
  SaveLabelInput,
  SaveMacroInput,
  SaveNotificationPreferencesInput,
  SaveSavedViewInput,
  SaveSignatureInput,
  SaveSlaPolicyInput,
  SaveTeamInput,
  SendReplyInput,
  SetConversationPriorityInput,
  SetConversationStatusInput,
  SnoozeConversationInput,
  SupportConversationCounts,
  SupportConversationFilter,
  SupportHubAdapter,
  ToggleConversationLabelInput,
  UnassignedSupportConversationFilter,
  UnassignedSupportConversationPage,
  UnsnoozeConversationInput,
} from "./types";
import type { AssignmentPage, LabelAssignment } from "./window-labels";
import type { RequestSessionClient } from "../../../shared/request-session-client";
import type {
  SupportAssignee,
  SupportAutomationRule,
  SupportBusinessHours,
  SupportCannedResponse,
  SupportConversation,
  SupportInbox,
  SupportInboxSettings,
  SupportLabel,
  SupportMacro,
  SupportMessage,
  SupportMessageAttachment,
  SupportMove,
  SupportNotificationPreferences,
  SupportSavedView,
  SupportSignature,
  SupportSlaPolicy,
  SupportTeam,
} from "@asym/database/collections/support-hub.schema";

type SessionSupabaseClient = RequestSessionClient;

type DbErrorLike = { message?: string; code?: string } | null | undefined;

type AttachmentRow = Pick<
  Tables<"support_message_attachments">,
  "id" | "filename" | "content_type" | "size_bytes" | "url"
>;

const supportMacroRunResultSchema = z.object({
  macroId: z.string(),
  conversationId: z.string(),
  outcomes: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      action: macroActionSchema,
      status: z.enum(["ok", "skipped", "failed"]),
      message: z.string(),
    }),
  ),
  ok: z.boolean(),
});

const partialContactRefSchema = z.object({
  contactId: z.string().nullable().optional(),
  donorId: z.string().nullable().optional(),
  giftId: z.string().nullable().optional(),
  contributionId: z.string().nullable().optional(),
  missionaryId: z.string().nullable().optional(),
  crmPersonId: z.string().nullable().optional(),
  churchId: z.string().nullable().optional(),
});

const messageBodySchema: z.ZodType<SupportMessage["body"]> = z.object({
  json: z
    .unknown()
    .optional()
    .transform((value) => value ?? null),
  html: z
    .string()
    .nullable()
    .optional()
    .transform((value) => value ?? ""),
  text: z
    .string()
    .nullable()
    .optional()
    .transform((value) => value ?? ""),
});

const inboundAttachmentStatusSchema = z
  .enum(["none", "pending", "retrying", "failed", "available"])
  .nullable();

const commandAttachmentRowSchema: z.ZodType<AttachmentRow> = z.object({
  id: z.string(),
  filename: z.string(),
  content_type: z.string(),
  size_bytes: z.number(),
  url: z.string().nullable(),
});

const nonNullJsonSchema: z.ZodType<NonNullable<Json>> = z
  .json()
  .transform((value, ctx): NonNullable<Json> => {
    if (value === null) {
      ctx.addIssue({
        code: "custom",
        message: "Expected non-null JSON value.",
      });

      return z.NEVER;
    }

    return value;
  });

const commandMessageRowSchema: z.ZodType<Tables<"support_messages">> = z.object(
  {
    id: z.string(),
    tenant_id: z.string(),
    conversation_id: z.string(),
    type: z.string(),
    direction: z.string(),
    is_private: z.boolean(),
    delivery_state: z.string(),
    author: nonNullJsonSchema,
    body: nonNullJsonSchema,
    email_headers: z.json(),
    outbound_send_log_id: z.string().nullable(),
    inbound_email_id: z.string().nullable(),
    posted_at: z.string(),
    created_at: z.string(),
    updated_at: z.string(),
  },
);

const commandMessagePayloadSchema = z.object({
  message: commandMessageRowSchema,
  attachments: z.array(commandAttachmentRowSchema).optional().default([]),
});

interface TenantSnapshot {
  labels: Map<string, SupportLabel>;
  agents: Map<string, SupportAssignee>;
  teams: Map<string, SupportTeam>;
}

function client(): SessionSupabaseClient {
  const supabase = getSupportHubRequestSessionClient();

  if (!supabase) {
    throw new Error("SUPPORT_HUB_SESSION_REQUIRED");
  }

  return supabase;
}

function tenantId(): string {
  const scopedTenantId = getSupportHubRequestTenantId();

  if (!scopedTenantId) {
    throw new Error("SUPPORT_HUB_TENANT_REQUIRED");
  }

  return scopedTenantId;
}

function tenantScope() {
  const scope = tenantId();
  const supabase = client();

  return { scope, supabase };
}

function nowIso(): string {
  return new Date().toISOString();
}

function genId(prefix: string): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }

  return `${prefix}-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

function iso(value: string | null | undefined): string {
  if (value && value.length > 0) {
    return new Date(value).toISOString();
  }

  return nowIso();
}

function nullableIso(value: string | null | undefined): string | null {
  return value && value.length > 0 ? new Date(value).toISOString() : null;
}

function assertDb(error: DbErrorLike, operation: string): void {
  if (!error) {
    return;
  }

  if (
    error.code === "23505" &&
    error.message?.includes(
      "support_canned_responses_tenant_owner_short_code_uq",
    )
  ) {
    throw new SupportCannedResponseError(
      "This shortcode is already in use.",
      409,
    );
  }

  throw new SupportHubDbError(
    `${operation}: ${error.message ?? error.code ?? "failed"}`,
    error.code,
  );
}

async function readList<TRow>(
  query: PromiseLike<{ data: TRow[] | null; error: DbErrorLike }>,
  operation: string,
): Promise<TRow[]> {
  const { data, error } = await query;
  assertDb(error, operation);

  if (!Array.isArray(data)) {
    throw new SupportHubDbError(`${operation}: missing rows`);
  }

  return data;
}

async function readEveryRow<TRow>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: TRow[] | null; error: DbErrorLike }>,
  operation: string,
): Promise<TRow[]> {
  return await readAllPages(async (from, to) => ({
    data: await readList(page(from, to), operation),
    error: null,
  }));
}

async function readSingle<TData>(
  query: PromiseLike<{ data: TData; error: DbErrorLike }>,
  operation: string,
): Promise<NonNullable<TData>> {
  const { data, error } = await query;
  assertDb(error, operation);

  if (data === null || data === undefined) {
    throw new SupportHubDbError(`${operation}: missing row`);
  }

  return data;
}

async function readOptionalRow<TRow>(
  query: PromiseLike<{ data: TRow[] | null; error: DbErrorLike }>,
  operation: string,
): Promise<TRow | null> {
  const rows = await readList(query, operation);

  if (rows.length > 1) {
    throw new SupportHubDbError(`${operation}: unexpected row count`);
  }

  return rows[0] ?? null;
}

async function runDelete(
  query: PromiseLike<{ error: DbErrorLike }>,
  operation: string,
): Promise<void> {
  const { error } = await query;
  assertDb(error, operation);
}

function toLabel(row: Tables<"support_labels">): SupportLabel {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    slug: row.slug,
    tone: supportLabelSchema.shape.tone.parse(row.tone),
    description: row.description,
  };
}

function toAgent(row: Tables<"support_agents">): SupportAssignee {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    avatarUrl: row.avatar_url,
    title: row.title,
  };
}

function toTeam(row: Tables<"support_teams">): SupportTeam {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    initials: row.initials,
  };
}

function toInbox(row: Tables<"support_inboxes">): SupportInbox {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    channel: "email",
    inboundAddress: row.inbound_address,
    fromAddress: row.from_address,
    fromName: row.from_name,
    replyToAddress: row.reply_to_address,
    description: row.description,
    isDefault: row.is_default,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toBusinessHours(
  row: Tables<"support_business_hours">,
): SupportBusinessHours {
  const weeklySchedule =
    supportBusinessHoursSchema.shape.weeklySchedule.safeParse(
      row.weekly_schedule,
    );

  const holidays = supportBusinessHoursSchema.shape.holidays.safeParse(
    row.holidays,
  );

  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    timezone: row.timezone,
    weeklySchedule: weeklySchedule.success ? weeklySchedule.data : [],
    holidays: holidays.success ? holidays.data : [],
    isDefault: row.is_default,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toSlaPolicy(row: Tables<"support_sla_policies">): SupportSlaPolicy {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    description: row.description,
    firstResponseMinutes: row.first_response_minutes,
    nextResponseMinutes: row.next_response_minutes,
    resolutionMinutes: row.resolution_minutes,
    businessHoursId: row.business_hours_id,
    isDefault: row.is_default,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toSignature(row: Tables<"support_signatures">): SupportSignature {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    ownerAgentId: row.owner_agent_id,
    name: row.name,
    bodyText: row.body_text,
    bodyHtml: row.body_html,
    isDefault: row.is_default,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toInboxSettings(
  row: Tables<"support_inbox_settings">,
): SupportInboxSettings {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    inboxId: row.inbox_id,
    defaultSignatureId: row.default_signature_id,
    defaultSlaPolicyId: row.default_sla_policy_id,
    defaultBusinessHoursId: row.default_business_hours_id,
    roundRobinEnabled: row.round_robin_enabled,
    autoResolveAfterDays: row.auto_resolve_after_days,
    showContactSidecar: row.show_contact_sidecar,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toMacro(row: Tables<"support_macros">): SupportMacro {
  const actions = supportMacroSchema.shape.actions.safeParse(row.actions);

  return {
    id: row.id,
    tenantId: row.tenant_id,
    ownerAgentId: row.owner_agent_id,
    name: row.name,
    description: row.description,
    actions: actions.success ? actions.data : [],
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toCannedResponse(
  row: Tables<"support_canned_responses">,
): SupportCannedResponse {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    ownerAgentId: row.owner_agent_id,
    shortCode: row.short_code,
    title: row.title,
    bodyText: row.body_text,
    bodyHtml: row.body_html,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toSavedView(row: Tables<"support_saved_views">): SupportSavedView {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    ownerAgentId: row.owner_agent_id,
    name: row.name,
    slug: row.slug,
    scope: supportSavedViewSchema.shape.scope.parse(row.scope),
    filter: supportSavedViewSchema.shape.filter.parse(row.filter),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toAutomationRule(
  row: Tables<"support_automation_rules">,
): SupportAutomationRule {
  const conditions = supportAutomationRuleSchema.shape.conditions.safeParse(
    row.conditions,
  );

  const actions = supportAutomationRuleSchema.shape.actions.safeParse(
    row.actions,
  );

  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    description: row.description,
    enabled: row.enabled,
    trigger: supportAutomationRuleSchema.shape.trigger.parse(row.trigger),
    conditions: conditions.success ? conditions.data : [],
    actions: actions.success ? actions.data : [],
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toNotificationPreferences(
  row: Tables<"support_notification_preferences">,
): SupportNotificationPreferences {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    agentId: row.agent_id,
    emailMentions: row.email_mentions,
    emailAssignments: row.email_assignments,
    emailDailyDigest: row.email_daily_digest,
    inAppMentions: row.in_app_mentions,
    inAppAssignments: row.in_app_assignments,
    inAppSlaWarnings: row.in_app_sla_warnings,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function tenantDirectories(options?: {
  onLabelPage: (received: number) => void;
  signal: AbortSignal;
}) {
  const { scope, supabase } = tenantScope();

  const request = <T extends { abortSignal: (signal: AbortSignal) => T }>(
    query: T,
  ) => {
    options?.signal.throwIfAborted();

    return options ? query.abortSignal(options.signal) : query;
  };

  return {
    labels: readEveryRow((from, to) => {
      options?.onLabelPage(from);

      return request(
        supabase
          .from("support_labels")
          .select("*")
          .eq("tenant_id", scope)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to),
      );
    }, "support_labels.select"),
    agents: readEveryRow(
      (from, to) =>
        request(
          supabase
            .from("support_agents")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        ),
      "support_agents.select",
    ),
    teams: readEveryRow(
      (from, to) =>
        request(
          supabase
            .from("support_teams")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        ),
      "support_teams.select",
    ),
  };
}

async function tenantSnapshot(
  directories = tenantDirectories(),
): Promise<TenantSnapshot> {
  const [labelRows, agentRows, teamRows] = await Promise.all([
    directories.labels,
    directories.agents,
    directories.teams,
  ]);

  return {
    labels: new Map(labelRows.map((row) => [row.id, toLabel(row)])),
    agents: new Map(agentRows.map((row) => [row.id, toAgent(row)])),
    teams: new Map(teamRows.map((row) => [row.id, toTeam(row)])),
  };
}

function groupConversationLabels(
  joins: readonly LabelAssignment[],
  labelMap: ReadonlyMap<string, SupportLabel>,
) {
  const byConversation = new Map<string, SupportLabel[]>();

  for (const join of joins) {
    const label = labelMap.get(join.label_id);

    if (!label) {
      continue;
    }

    const current = byConversation.get(join.conversation_id) ?? [];

    if (current.includes(label)) {
      continue;
    }

    current.push(label);
    byConversation.set(join.conversation_id, current);
  }

  return byConversation;
}

async function loadConversationContext() {
  const { scope, supabase } = tenantScope();

  const [snapshot, joins] = await Promise.all([
    tenantSnapshot(),
    readEveryRow(
      (from, to) =>
        supabase
          .from("support_conversation_labels")
          .select("*")
          .eq("tenant_id", scope)
          .order("created_at", { ascending: true })
          .order("conversation_id", { ascending: true })
          .order("label_id", { ascending: true })
          .range(from, to),
      "support_conversation_labels.select",
    ),
  ]);

  return {
    snapshot,
    labelsById: groupConversationLabels(joins, snapshot.labels),
  };
}

function normalizeConversationSubject(
  value: string | null | undefined,
): string {
  const subject = (value ?? "").trim();

  return subject.length > 0 ? subject : "(no subject)";
}

function toContactRef(value: Json | null): SupportConversation["contact"] {
  if (value === null) {
    return null;
  }

  const parsed = partialContactRefSchema.safeParse(value);

  return parsed.success
    ? { ...EMPTY_SUPPORT_CONTACT_REF, ...parsed.data }
    : { ...EMPTY_SUPPORT_CONTACT_REF };
}

const UNREADABLE_SENDER = "unknown@example.invalid";

const readableSender = (value: string | null) =>
  value?.toLowerCase() === UNREADABLE_SENDER ? null : value;

function toConversation(
  row: Tables<"support_conversations">,
  snapshot: TenantSnapshot,
  labels: SupportLabel[],
): SupportConversation {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    inboxId: row.inbox_id,
    subject: normalizeConversationSubject(row.subject),
    status: supportConversationSchema.shape.status.parse(row.status),
    priority: supportConversationSchema.shape.priority.parse(row.priority),
    channel: supportConversationSchema.shape.channel.parse(row.channel),
    assignee: row.assignee_agent_id
      ? (snapshot.agents.get(row.assignee_agent_id) ?? null)
      : null,
    team: row.team_id ? (snapshot.teams.get(row.team_id) ?? null) : null,
    externalContactEmail: readableSender(row.external_contact_email),
    externalContactName: row.external_contact_name,
    requestCallback: row.request_callback,
    requestReceivedAt: nullableIso(row.request_received_at),
    requestReceivedOn: row.request_received_on,
    contact: toContactRef(row.contact_ref),
    labels,
    unreadCount: row.unread_count,
    messageCount: row.message_count,
    firstMessageAt: nullableIso(row.first_message_at),
    lastMessageAt: nullableIso(row.last_message_at),
    lastCustomerMessageAt: nullableIso(row.last_customer_message_at),
    lastMessageDirection:
      supportConversationSchema.shape.lastMessageDirection.parse(
        row.last_message_direction,
      ),
    firstRespondedAt: nullableIso(row.first_responded_at),
    firstResponseDueAt: nullableIso(row.first_response_due_at),
    nextResponseDueAt: nullableIso(row.next_response_due_at),
    resolvedAt: nullableIso(row.resolved_at),
    snoozedUntil: nullableIso(row.snoozed_until),
    escalatedAt: nullableIso(row.escalated_at),
    boardOrder: row.board_order,
    slaPolicyId: row.sla_policy_id,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

const DETAIL_FILTER_BUDGET = 5500;
const ENCODED_COMMA_LENGTH = 3;

function detailIdBatches(ids: readonly string[]) {
  const [single] = ids;

  if (ids.length === 1 && single !== undefined) {
    return single.length <= DETAIL_FILTER_BUDGET &&
      new URLSearchParams({ id: single }).toString().length <=
        DETAIL_FILTER_BUDGET
      ? [ids]
      : null;
  }

  const batches: string[][] = [];
  let batch: string[] = [];
  let remaining = DETAIL_FILTER_BUDGET;

  for (const id of ids) {
    if (!/^[\w.-]{1,256}$/.test(id)) {
      return null;
    }

    const size = id.length + ENCODED_COMMA_LENGTH;

    if (size > remaining) {
      batches.push(batch);
      batch = [];
      remaining = DETAIL_FILTER_BUDGET;
    }

    batch.push(id);
    remaining -= size;
  }

  batches.push(batch);

  return batches;
}

type DetailTable = "support_agents" | "support_teams" | "support_labels";

function readDetailRows<T extends DetailTable>(
  table: T,
  ids: readonly string[],
): Promise<{ rows: Tables<T>[]; fullDirectory: boolean }>;
async function readDetailRows(table: DetailTable, ids: readonly string[]) {
  if (ids.length === 0) {
    return { rows: [], fullDirectory: false };
  }

  const { scope, supabase } = tenantScope();
  const select = () => supabase.from(table).select("*").eq("tenant_id", scope);
  const operation = `${table}.select`;
  const batches = detailIdBatches(ids);

  if (!batches) {
    const rows = await readEveryRow(
      (from, to) => select().order("id").range(from, to),
      operation,
    );

    return { rows, fullDirectory: true };
  }

  const readBatch = (batch: readonly string[]) =>
    readAllPages(async (from, to) => {
      if (from >= batch.length) {
        return { data: [], error: null };
      }

      const query =
        batch.length === 1 && batch[0] !== undefined
          ? select().eq("id", batch[0])
          : select().in("id", batch);

      const data = await readList(query.order("id").range(from, to), operation);

      return { data, error: null };
    });

  const pages = [];

  for (let i = 0; i < batches.length; i += 2) {
    const pair = await Promise.all(batches.slice(i, i + 2).map(readBatch));
    pages.push(...pair);
  }

  return { rows: pages.flat(), fullDirectory: false };
}

async function readDetailLabels(conversationId: string) {
  const { scope, supabase } = tenantScope();
  const ids = new Set<string>();
  const labels = new Map<string, SupportLabel>();
  let pending: string[] | null = [];

  await readAllPages(async (from, to) => {
    const [data, batch] = await Promise.all([
      readList(
        supabase
          .from("support_conversation_labels")
          .select("label_id")
          .eq("tenant_id", scope)
          .eq("conversation_id", conversationId)
          .order("created_at")
          .order("label_id")
          .range(from, to),
        "support_conversation_labels.select",
      ),
      pending && readDetailRows("support_labels", pending),
    ]);

    if (batch) {
      for (const label of batch.rows) {
        labels.set(label.id, toLabel(label));
      }

      pending = batch.fullDirectory ? null : [];
    }

    for (const { label_id: id } of data) {
      if (!ids.has(id)) {
        ids.add(id);
        pending?.push(id);
      }
    }

    return { data, error: null };
  });

  return { ids, labels };
}

async function hydrateConversation(
  row: Tables<"support_conversations"> | null,
): Promise<SupportConversation | null> {
  if (!row) {
    return null;
  }

  const [agents, teams, { ids, labels }] = await Promise.all([
    readDetailRows(
      "support_agents",
      row.assignee_agent_id ? [row.assignee_agent_id] : [],
    ),
    readDetailRows("support_teams", row.team_id ? [row.team_id] : []),
    readDetailLabels(row.id),
  ]);

  const snapshot = {
    labels,
    agents: new Map(agents.rows.map((agent) => [agent.id, toAgent(agent)])),
    teams: new Map(teams.rows.map((team) => [team.id, toTeam(team)])),
  };

  const orderedLabels = [...ids].flatMap((id) => labels.get(id) ?? []);

  return toConversation(row, snapshot, orderedLabels);
}

function assertConversationFound(row: { id: string } | null): asserts row {
  if (!row) {
    throw new SupportHubDbError("Conversation not found.", "P0002");
  }
}

async function assertLabelInsert(
  error: DbErrorLike,
  conversationId: string,
): Promise<void> {
  if (
    error?.code === "23503" &&
    error.message?.includes('"support_conversation_labels_conversation_fk"')
  ) {
    const { scope, supabase } = tenantScope();

    const { data: rows, error: lookupError } = await supabase
      .from("support_conversations")
      .select("id")
      .eq("tenant_id", scope)
      .eq("id", conversationId);

    if (!lookupError && Array.isArray(rows)) {
      assertConversationFound(rows[0] ?? null);
    }
  }

  assertDb(error, "support_conversation_labels.insert");
}

async function getConversationOrThrow(
  id: string,
): Promise<SupportConversation> {
  const conversation = await supabaseSupportHubAdapter.conversations.get(id);

  assertConversationFound(conversation);

  return conversation;
}

type InboundAttachments = Pick<
  SupportMessage,
  "inboundAttachmentStatus" | "inboundAttachmentCount"
>;

function toAuthor(value: Json): SupportMessage["author"] {
  const author = supportMessageSchema.shape.author.parse(value);

  return {
    ...author,
    name: readableSender(author.name) ?? "No sender named",
    email: readableSender(author.email),
  };
}

function toMessage(
  row: Tables<"support_messages">,
  attachments: SupportMessageAttachment[],
  inbound?: InboundAttachments,
): SupportMessage {
  const parsedBody = messageBodySchema.safeParse(row.body);

  return {
    id: row.id,
    tenantId: row.tenant_id,
    conversationId: row.conversation_id,
    type: supportMessageSchema.shape.type.parse(row.type),
    direction: supportMessageSchema.shape.direction.parse(row.direction),
    isPrivate: row.is_private,
    deliveryState: supportMessageSchema.shape.deliveryState.parse(
      row.delivery_state,
    ),
    author: toAuthor(row.author),
    body: parsedBody.success
      ? parsedBody.data
      : { json: null, html: "", text: "" },
    attachments,
    emailHeaders:
      row.email_headers === null
        ? null
        : supportMessageSchema.shape.emailHeaders.parse(row.email_headers),
    outboundSendLogId: row.outbound_send_log_id,
    inboundEmailId: row.inbound_email_id,
    inboundAttachmentStatus: inbound?.inboundAttachmentStatus ?? null,
    inboundAttachmentCount: inbound?.inboundAttachmentCount ?? null,
    postedAt: iso(row.posted_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toAttachment(row: AttachmentRow): SupportMessageAttachment {
  return {
    id: row.id,
    filename: row.filename,
    contentType: row.content_type,
    sizeBytes: row.size_bytes,
    url: row.url,
  };
}

export function toCommandMessage(payload: Json): SupportMessage {
  const parsed = commandMessagePayloadSchema.safeParse(payload);

  if (!parsed.success) {
    throw new SupportHubDbError(
      "support_command_message returned an invalid payload.",
    );
  }

  return toMessage(
    parsed.data.message,
    parsed.data.attachments.map(toAttachment),
  );
}

type ConversationCountQuery = ReturnType<typeof conversationCountQuery>;

function conversationCountQuery() {
  const { scope, supabase } = tenantScope();

  return supabase
    .from("support_conversations")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", scope);
}

async function readCount(
  query: PromiseLike<{ count: number | null; error: DbErrorLike }>,
  operation: string,
): Promise<number> {
  const { count, error } = await query;
  assertDb(error, operation);

  if (count === null || !Number.isSafeInteger(count) || count < 0) {
    throw new SupportHubDbError(`${operation}: missing count`);
  }

  return count;
}

async function countConversations(): Promise<SupportConversationCounts> {
  const count = (
    narrow: (query: ConversationCountQuery) => ConversationCountQuery,
    bucket: string,
  ) =>
    readCount(
      narrow(conversationCountQuery()),
      `support_conversations.count.${bucket}`,
    );

  const [total, open, pending, snoozed, resolved, escalated, unassigned] =
    await Promise.all([
      count((query) => query, "total"),
      count((query) => query.eq("status", "open"), "open"),
      count((query) => query.eq("status", "pending"), "pending"),
      count((query) => query.eq("status", "snoozed"), "snoozed"),
      count((query) => query.eq("status", "resolved"), "resolved"),
      count((query) => query.not("escalated_at", "is", null), "escalated"),
      count(
        (query) =>
          query.is("assignee_agent_id", null).neq("status", "resolved"),
        "unassigned",
      ),
    ]);

  return { total, open, pending, snoozed, resolved, escalated, unassigned };
}

async function updateConversationById(
  id: string,
  patch: TablesUpdate<"support_conversations">,
): Promise<void> {
  const { scope, supabase } = tenantScope();

  const updated = await readOptionalRow(
    supabase
      .from("support_conversations")
      .update({ ...patch, updated_at: nowIso() })
      .eq("tenant_id", scope)
      .eq("id", id)
      .select("id"),
    "support_conversations.update",
  );

  assertConversationFound(updated);
}

async function truncatedWindowData(rows: readonly { id: string }[]) {
  const { scope, supabase } = tenantScope();
  const controller = new AbortController();

  const read = async (page: AssignmentPage) => {
    controller.signal.throwIfAborted();

    const { from, to, ids, count, probe, since } = page;
    const table = supabase.from("support_conversation_labels");

    const selection =
      ids || count || probe
        ? table.select(
            "conversation_id,label_id",
            count ? { count: "exact" } : undefined,
          )
        : table.select("created_at,conversation_id,label_id");

    let query = selection.eq("tenant_id", scope);

    if (ids) {
      query = query.in("conversation_id", ids);
    }

    if (since) {
      query = query.gte("created_at", since);
    }

    if (!probe) {
      query = query.order("created_at");
    }

    const result = await query
      .order("conversation_id")
      .order("label_id")
      .range(from, to)
      .abortSignal(controller.signal);

    const operation = "support_conversation_labels.select";
    assertDb(result.error, operation);

    if (!Array.isArray(result.data)) {
      throw new SupportHubDbError(`${operation}: missing rows`);
    }

    return { data: result.data, count: result.count };
  };

  let labelsRead = 0;
  let onLabelPage: ((received: number) => void) | undefined;

  const directories = tenantDirectories({
    signal: controller.signal,
    onLabelPage(received) {
      labelsRead = received;
      onLabelPage?.(received);
    },
  });

  const labelsAllowBatches = async (fits: (count: number) => boolean) => {
    if (!fits(labelsRead)) {
      return false;
    }

    const overBudget = new Promise<false>((resolve) => {
      onLabelPage = (received) => {
        if (!fits(received)) {
          resolve(false);
        }
      };
    });

    try {
      return await Promise.race([
        overBudget,
        directories.labels.then((labels) => fits(labels.length)),
      ]);
    } finally {
      onLabelPage = undefined;
    }
  };

  try {
    const [snapshot, assignments] = await Promise.all([
      tenantSnapshot(directories),
      readWindowAssignments(rows, read, labelsAllowBatches),
    ]);

    return {
      snapshot,
      labelsById: groupConversationLabels(assignments, snapshot.labels),
    };
  } catch (error) {
    controller.abort();

    throw error;
  }
}

const moveMetadata = z.object({
  sourceInboxId: z.string(),
  destinationInboxId: z.string(),
  reason: z.string().min(1),
  marker: z.enum(["moved_from", "moved_to"]),
});

export async function listSupportMoves(
  filter: { conversationId: string } | { inboxId: string },
): Promise<SupportMove[]> {
  const { scope, supabase } = tenantScope();
  const departure = "inboxId" in filter;

  const rows = await readEveryRow((from, to) => {
    const query = supabase
      .from("support_audit_log")
      .select(
        "id,conversation_id,created_at,metadata,support_conversations!inner(id)",
      )
      .eq("tenant_id", scope);

    const activity = departure
      ? query
          .eq("verb", "conversation_moved_out")
          .eq("metadata->>sourceInboxId", filter.inboxId)
      : query
          .eq("verb", "conversation_moved")
          .eq("conversation_id", filter.conversationId);

    return activity.order("created_at").order("id").range(from, to);
  }, "support_audit_log.select");

  if (!rows.length) {
    return [];
  }

  const inboxes = await readEveryRow(
    (from, to) =>
      supabase
        .from("support_inboxes")
        .select("id,name")
        .eq("tenant_id", scope)
        .order("id")
        .range(from, to),
    "support_inboxes.select",
  );

  const names = new Map(inboxes.map((inbox) => [inbox.id, inbox.name]));

  return rows.flatMap((row) => {
    const move = moveMetadata.safeParse(row.metadata);

    if (!move.success || !row.conversation_id) {
      return [];
    }

    const matches = departure
      ? move.data.marker === "moved_to" &&
        move.data.sourceInboxId === filter.inboxId
      : move.data.marker === "moved_from" &&
        row.conversation_id === filter.conversationId;

    if (!matches) {
      return [];
    }

    const source = names.get(move.data.sourceInboxId);
    const destination = names.get(move.data.destinationInboxId);

    if (!source || !destination) {
      return [];
    }

    return [
      {
        id: row.id,
        conversationId: row.conversation_id,
        source,
        destination,
        reason: move.data.reason,
        postedAt: iso(row.created_at),
      },
    ];
  });
}

function storedConversations(filter: SupportConversationFilter) {
  const { scope, supabase } = tenantScope();

  let query = supabase
    .from("support_conversations")
    .select("*")
    .eq("tenant_id", scope);

  if (filter.inboxId) {
    query = query.eq("inbox_id", filter.inboxId);
  }

  if (filter.status && filter.status !== "all") {
    query = query.eq("status", filter.status);
  }

  if (filter.assigneeAgentId !== undefined) {
    query =
      filter.assigneeAgentId === null
        ? query.is("assignee_agent_id", null)
        : query.eq("assignee_agent_id", filter.assigneeAgentId);
  }

  return query;
}

async function readUnfinishedOf(
  agentId: string,
  filter: SupportConversationFilter,
) {
  return await readAllAfterId(async (afterId, pageSize) => {
    const query = storedConversations(filter)
      .eq("assignee_agent_id", agentId)
      .neq("status", "resolved");

    return {
      data: await readList(
        (afterId === null ? query : query.gt("id", afterId))
          .order("id", { ascending: true })
          .limit(pageSize),
        "support_conversations.select",
      ),
      error: null,
    };
  });
}

function matchesSearchAndLabels(
  conversation: SupportConversation,
  filter: SupportConversationFilter,
) {
  if (filter.q && filter.q.trim().length > 0) {
    const needle = foldForSearch(filter.q);

    const haystack = [
      conversation.subject,
      conversation.externalContactName ?? "",
      conversation.externalContactEmail ?? "",
      conversation.requestCallback ?? "",
    ].join(" ");

    if (!foldForSearch(haystack).includes(needle)) {
      return false;
    }
  }

  if (filter.labelSlugs && filter.labelSlugs.length > 0) {
    const slugs = new Set(conversation.labels.map((label) => label.slug));

    return filter.labelSlugs.every((slug) => slugs.has(slug));
  }

  return true;
}

async function listUnassigned(
  filter: UnassignedSupportConversationFilter,
): Promise<UnassignedSupportConversationPage> {
  const { scope, supabase } = tenantScope();
  const operation = "unassigned_support_conversations";

  const [answer] = await readList(
    supabase.rpc(operation, {
      p_tenant_id: scope,
      p_status: filter.status,
      p_inbox_id: filter.inboxId,
      p_label_slugs: filter.labelSlugs,
      p_term: filter.term,
      p_after_updated_at: filter.after?.updatedAt ?? null,
      p_after_id: filter.after?.id ?? null,
      p_limit: UNASSIGNED_CONVERSATION_PAGE_SIZE + 1,
    }),
    operation,
  );

  if (!answer) {
    throw new SupportHubDbError(`${operation}: missing answer`);
  }

  const snapshot: TenantSnapshot = {
    labels: new Map(answer.labels.map((row) => [row.id, toLabel(row)])),
    agents: new Map(),
    teams: new Map(answer.teams.map((row) => [row.id, toTeam(row)])),
  };

  const labelsById = groupConversationLabels(
    answer.conversation_labels,
    snapshot.labels,
  );

  const page = answer.conversations.slice(0, UNASSIGNED_CONVERSATION_PAGE_SIZE);
  const last = page.at(-1);

  return {
    conversations: page.map((row) =>
      toConversation(row, snapshot, labelsById.get(row.id) ?? []),
    ),
    total: answer.total,
    byStatus: {
      open: answer.open_total,
      pending: answer.pending_total,
      snoozed: answer.snoozed_total,
    },
    next:
      last && answer.conversations.length > page.length
        ? { updatedAt: last.updated_at, id: last.id }
        : null,
  };
}

export const supabaseSupportHubAdapter: SupportHubAdapter = {
  conversations: {
    count: countConversations,
    listUnassigned,
    async list(filter: SupportConversationFilter) {
      return (await supabaseSupportHubAdapter.conversations.listWindow(filter))
        .conversations;
    },
    async listWindow(filter: SupportConversationFilter, readOwnAgentId) {
      const conversationPage = (from: number, to: number) =>
        storedConversations(filter)
          .order("updated_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to);

      const rowsById = new Map<string, Tables<"support_conversations">>();
      let received = 0;

      while (received <= SUPPORT_CONVERSATION_WINDOW_LIMIT) {
        const page = await readList(
          conversationPage(
            received,
            Math.min(
              received + READ_ALL_PAGE_SIZE,
              SUPPORT_CONVERSATION_WINDOW_LIMIT + 1,
            ) - 1,
          ),
          "support_conversations.select",
        );

        if (page.length === 0) {
          break;
        }

        received += page.length;

        for (const row of page) {
          if (!rowsById.has(row.id)) {
            rowsById.set(row.id, row);
          }
        }
      }

      const rows = [...rowsById.values()].slice(
        0,
        SUPPORT_CONVERSATION_WINDOW_LIMIT,
      );

      const truncated = received > SUPPORT_CONVERSATION_WINDOW_LIMIT;

      if (truncated) {
        console.warn(
          "support-hub: support_conversations list hit row cap; results may be truncated before in-memory filters.",
        );
      }

      const ownAgentId = truncated ? await readOwnAgentId?.() : undefined;
      const shown = new Set(rows.map(({ id }) => id));

      const rowsBeyond = ownAgentId
        ? (await readUnfinishedOf(ownAgentId, filter)).filter(
            ({ id }) => !shown.has(id),
          )
        : [];

      const { snapshot, labelsById } = truncated
        ? await truncatedWindowData([...rows, ...rowsBeyond])
        : await loadConversationContext();

      const matching = (found: typeof rows) =>
        found
          .map((row) =>
            toConversation(row, snapshot, labelsById.get(row.id) ?? []),
          )
          .filter((conversation) =>
            matchesSearchAndLabels(conversation, filter),
          );

      return {
        conversations: matching(rows),
        ...(ownAgentId !== undefined && {
          restOfMine: matching(rowsBeyond).sort((left, right) =>
            right.updatedAt.localeCompare(left.updatedAt),
          ),
        }),
        truncated,
        limit: SUPPORT_CONVERSATION_WINDOW_LIMIT,
      };
    },
    async get(id) {
      const { scope, supabase } = tenantScope();

      const row = await readOptionalRow(
        supabase
          .from("support_conversations")
          .select("*")
          .eq("tenant_id", scope)
          .eq("id", id),
        "support_conversations.select",
      );

      return await hydrateConversation(row);
    },
    async listMessages(conversationId) {
      const { scope, supabase } = tenantScope();
      const pageSize = 1000;
      const messagesDesc: Tables<"support_messages">[] = [];

      for (let offset = 0; ; offset += pageSize) {
        const page = await readList(
          supabase
            .from("support_messages")
            .select("*")
            .eq("tenant_id", scope)
            .eq("conversation_id", conversationId)
            .order("posted_at", { ascending: false })
            .order("id", { ascending: false })
            .range(offset, offset + pageSize - 1),
          "support_messages.select",
        );

        messagesDesc.push(...page);

        if (page.length < pageSize) {
          break;
        }
      }

      const messages = messagesDesc.reverse();

      if (messages.length === 0) {
        return [];
      }

      const messageIds = messages.map((row) => row.id);
      const attachmentRows: Tables<"support_message_attachments">[] = [];

      for (let i = 0; i < messageIds.length; i += 100) {
        const chunk = messageIds.slice(i, i + 100);

        const chunkRows = await readEveryRow(
          (from, to) =>
            client()
              .from("support_message_attachments")
              .select("*")
              .eq("tenant_id", tenantId())
              .in("message_id", chunk)
              .order("created_at", { ascending: true })
              .order("id", { ascending: true })
              .range(from, to),
          "support_message_attachments.select",
        );

        attachmentRows.push(...chunkRows);
      }

      const attachmentsByMessage = new Map<
        string,
        SupportMessageAttachment[]
      >();

      for (const attachmentRow of attachmentRows) {
        const current =
          attachmentsByMessage.get(attachmentRow.message_id) ?? [];

        current.push(toAttachment(attachmentRow));
        attachmentsByMessage.set(attachmentRow.message_id, current);
      }

      // Inbound attachment retrieval state, surfaced per message so staff
      // see pending/retrying/failed/available without provider internals.
      const inboundEmailIdSet = new Set<string>();

      for (const row of messages) {
        if (row.inbound_email_id) {
          inboundEmailIdSet.add(row.inbound_email_id);
        }
      }

      const inboundEmailIds = [...inboundEmailIdSet];

      const attachmentsByInboundId = new Map<string, InboundAttachments>();

      for (let i = 0; i < inboundEmailIds.length; i += 100) {
        const inboundRows = await readList(
          client()
            .from("email_inbound_messages")
            .select("id, attachment_retrieval_status, attachment_count")
            .eq("tenant_id", tenantId())
            .in("id", inboundEmailIds.slice(i, i + 100)),
          "email_inbound_messages.attachment_status",
        );

        for (const inboundRow of inboundRows) {
          const parsedStatus = inboundAttachmentStatusSchema.safeParse(
            inboundRow.attachment_retrieval_status ?? null,
          );

          attachmentsByInboundId.set(inboundRow.id, {
            inboundAttachmentStatus: parsedStatus.success
              ? parsedStatus.data
              : null,
            inboundAttachmentCount: inboundRow.attachment_count,
          });
        }
      }

      return messages.map((row) =>
        toMessage(
          row,
          attachmentsByMessage.get(row.id) ?? [],
          row.inbound_email_id
            ? attachmentsByInboundId.get(row.inbound_email_id)
            : undefined,
        ),
      );
    },
    async assign(input: AssignConversationInput) {
      await assignConversation(supportCommandPorts(), input);

      return await getConversationOrThrow(input.conversationId);
    },
    async setStatus(input: SetConversationStatusInput) {
      const stamp = nowIso();

      const patch: TablesUpdate<"support_conversations"> = {
        status: input.status,
        snoozed_until:
          input.status === "snoozed" ? (input.snoozedUntil ?? null) : null,
        resolved_at: input.status === "resolved" ? stamp : null,
      };

      await updateConversationById(input.conversationId, patch);

      return await getConversationOrThrow(input.conversationId);
    },
    async setPriority(input: SetConversationPriorityInput) {
      await updateConversationById(input.conversationId, {
        priority: input.priority,
      });

      return await getConversationOrThrow(input.conversationId);
    },
    async snooze(input: SnoozeConversationInput) {
      await updateConversationById(input.conversationId, {
        status: "snoozed",
        snoozed_until: input.snoozedUntil,
      });

      return await getConversationOrThrow(input.conversationId);
    },
    async unsnooze(input: UnsnoozeConversationInput) {
      const conversation = await getConversationOrThrow(input.conversationId);
      await updateConversationById(input.conversationId, {
        status:
          conversation.status === "snoozed" ? "open" : conversation.status,
        snoozed_until: null,
      });

      return await getConversationOrThrow(input.conversationId);
    },
    async toggleLabel(input: ToggleConversationLabelInput) {
      const conversation = await getConversationOrThrow(input.conversationId);

      const has = conversation.labels.some(
        (label) => label.id === input.labelId,
      );

      let shouldHave = !has;

      if (input.mode === "add") {
        shouldHave = true;
      } else if (input.mode === "remove") {
        shouldHave = false;
      }

      if (shouldHave && !has) {
        const { error } = await client()
          .from("support_conversation_labels")
          .insert({
            tenant_id: tenantId(),
            conversation_id: input.conversationId,
            label_id: input.labelId,
          });

        await assertLabelInsert(error, input.conversationId);
      }

      if (!shouldHave && has) {
        const { error } = await client()
          .from("support_conversation_labels")
          .delete()
          .eq("tenant_id", tenantId())
          .eq("conversation_id", input.conversationId)
          .eq("label_id", input.labelId);

        assertDb(error, "support_conversation_labels.delete");
      }

      await updateConversationById(input.conversationId, {});

      return await getConversationOrThrow(input.conversationId);
    },
  },
  messages: {
    async sendReply(input: SendReplyInput) {
      const { scope, supabase } = tenantScope();

      const { data, error } = await supabase.rpc(
        "support_send_reply",
        rpcArgs("support_send_reply", {
          p_tenant_id: scope,
          p_conversation_id: input.conversationId,
          p_mode: input.mode,
          p_body_json: toJson(input.payload.json ?? null),
          p_body_html: input.payload.html,
          p_body_text: input.payload.text,
          p_attachments: toJson(input.payload.attachments ?? []),
        }),
      );

      assertDb(error, "support_send_reply");

      return toCommandMessage(data);
    },
    async addPrivateNote(input: AddPrivateNoteInput) {
      const { scope, supabase } = tenantScope();

      const { data, error } = await supabase.rpc(
        "support_add_private_note",
        rpcArgs("support_add_private_note", {
          p_tenant_id: scope,
          p_conversation_id: input.conversationId,
          p_body_text: input.bodyText,
          p_body_html: input.bodyHtml ?? null,
        }),
      );

      assertDb(error, "support_add_private_note");

      return toCommandMessage(data);
    },
  },
  labels: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_labels")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_labels.select",
      );

      return rows.map(toLabel);
    },
    async save(input: SaveLabelInput) {
      const { scope, supabase } = tenantScope();

      const row = await readSingle(
        supabase
          .from("support_labels")
          .upsert(
            {
              tenant_id: scope,
              id: input.id ?? genId("label"),
              name: input.name,
              slug: input.slug,
              tone: input.tone,
              description: input.description,
              updated_at: nowIso(),
            },
            { onConflict: "tenant_id,id" },
          )
          .select()
          .single(),
        "support_labels.upsert",
      );

      return toLabel(row);
    },
    async delete(id) {
      const { scope, supabase } = tenantScope();

      await runDelete(
        supabase
          .from("support_labels")
          .delete()
          .eq("tenant_id", scope)
          .eq("id", id),
        "support_labels.delete",
      );
    },
  },
  macros: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_macros")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_macros.select",
      );

      return rows.map(toMacro);
    },
    async save(input: SaveMacroInput) {
      const { scope, supabase } = tenantScope();

      const row = await readSingle(
        supabase
          .from("support_macros")
          .upsert(
            {
              tenant_id: scope,
              id: input.id ?? genId("macro"),
              owner_agent_id: input.ownerAgentId,
              name: input.name,
              description: input.description,
              actions: toJsonArray(input.actions),
              updated_at: nowIso(),
            },
            { onConflict: "tenant_id,id" },
          )
          .select()
          .single(),
        "support_macros.upsert",
      );

      return toMacro(row);
    },
    async delete(id) {
      const { scope, supabase } = tenantScope();

      await runDelete(
        supabase
          .from("support_macros")
          .delete()
          .eq("tenant_id", scope)
          .eq("id", id),
        "support_macros.delete",
      );
    },
    async run(input) {
      const { scope, supabase } = tenantScope();

      const { data, error } = await supabase.rpc("support_run_macro", {
        p_tenant_id: scope,
        p_conversation_id: input.conversationId,
        p_macro_id: input.macroId,
      });

      assertDb(error, "support_run_macro");
      const parsed = supportMacroRunResultSchema.safeParse(data);

      if (!parsed.success) {
        throw new Error("support_run_macro returned an unexpected payload.");
      }

      return parsed.data;
    },
  },
  cannedResponses: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_canned_responses")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_canned_responses.select",
      );

      return rows.map(toCannedResponse);
    },
    async save(input: SaveCannedResponseInput) {
      const { scope, supabase } = tenantScope();

      const row = await readSingle(
        supabase
          .from("support_canned_responses")
          .upsert(
            {
              tenant_id: scope,
              id: input.id ?? genId("canned"),
              owner_agent_id: input.ownerAgentId,
              short_code: input.shortCode,
              title: input.title,
              body_text: input.bodyText,
              body_html: input.bodyHtml ?? null,
              updated_at: nowIso(),
            },
            { onConflict: "tenant_id,id" },
          )
          .select()
          .single(),
        "support_canned_responses.upsert",
      );

      return toCannedResponse(row);
    },
    async delete(id) {
      const { scope, supabase } = tenantScope();

      await runDelete(
        supabase
          .from("support_canned_responses")
          .delete()
          .eq("tenant_id", scope)
          .eq("id", id),
        "support_canned_responses.delete",
      );
    },
  },
  savedViews: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_saved_views")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_saved_views.select",
      );

      return rows.map(toSavedView);
    },
    async save(input: SaveSavedViewInput) {
      const { scope, supabase } = tenantScope();

      const row = await readSingle(
        supabase
          .from("support_saved_views")
          .upsert(
            {
              tenant_id: scope,
              id: input.id ?? genId("view"),
              owner_agent_id: input.ownerAgentId,
              name: input.name,
              slug: input.slug,
              scope: input.scope,
              filter: toJsonObject(input.filter),
              updated_at: nowIso(),
            },
            { onConflict: "tenant_id,id" },
          )
          .select()
          .single(),
        "support_saved_views.upsert",
      );

      return toSavedView(row);
    },
    async delete(id) {
      const { scope, supabase } = tenantScope();

      await runDelete(
        supabase
          .from("support_saved_views")
          .delete()
          .eq("tenant_id", scope)
          .eq("id", id),
        "support_saved_views.delete",
      );
    },
    async updateIfOwned(input, ownerAgentId) {
      const { scope, supabase } = tenantScope();

      const rows = await readList(
        supabase
          .from("support_saved_views")
          .update({
            owner_agent_id: ownerAgentId,
            name: input.name,
            slug: input.slug,
            scope: input.scope,
            filter: toJsonObject(input.filter),
            updated_at: nowIso(),
          })
          .eq("tenant_id", scope)
          .eq("id", input.id)
          .eq("owner_agent_id", ownerAgentId)
          .eq("scope", "personal")
          .select(),
        "support_saved_views.update",
      );

      const row = rows[0];

      return row ? toSavedView(row) : null;
    },
    async deleteIfOwned(id, ownerAgentId) {
      const { scope, supabase } = tenantScope();

      const rows = await readList(
        supabase
          .from("support_saved_views")
          .delete()
          .eq("tenant_id", scope)
          .eq("id", id)
          .eq("owner_agent_id", ownerAgentId)
          .eq("scope", "personal")
          .select("id"),
        "support_saved_views.delete",
      );

      return rows.length > 0;
    },
  },
  inboxes: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_inboxes")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_inboxes.select",
      );

      return rows.map(toInbox);
    },
  },
  inboxSettings: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_inbox_settings")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_inbox_settings.select",
      );

      return rows.map(toInboxSettings);
    },
    async get(inboxId?: string | null) {
      const rows = await supabaseSupportHubAdapter.inboxSettings.list();

      if (inboxId) {
        return rows.find((row) => row.inboxId === inboxId) ?? null;
      }

      return rows[0] ?? null;
    },
    async save(input: SaveInboxSettingsInput) {
      const { scope, supabase } = tenantScope();

      const row = await readSingle(
        supabase
          .from("support_inbox_settings")
          .upsert(
            {
              tenant_id: scope,
              id: input.id,
              inbox_id: input.inboxId,
              default_signature_id: input.defaultSignatureId,
              default_sla_policy_id: input.defaultSlaPolicyId,
              default_business_hours_id: input.defaultBusinessHoursId,
              round_robin_enabled: input.roundRobinEnabled,
              auto_resolve_after_days: input.autoResolveAfterDays,
              show_contact_sidecar: input.showContactSidecar,
              updated_at: nowIso(),
            },
            { onConflict: "tenant_id,id" },
          )
          .select()
          .single(),
        "support_inbox_settings.upsert",
      );

      return toInboxSettings(row);
    },
  },
  agents: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_agents")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_agents.select",
      );

      return rows.map((row) => ({
        ...toAgent(row),
        userId: row.user_id,
      }));
    },
  },
  teams: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_teams")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_teams.select",
      );

      return rows.map(toTeam);
    },
    async save(input: SaveTeamInput) {
      const { scope, supabase } = tenantScope();

      const row = await readSingle(
        supabase
          .from("support_teams")
          .upsert(
            {
              tenant_id: scope,
              id: input.id ?? genId("team"),
              name: input.name,
              slug: input.slug,
              description: input.description,
              initials: input.initials,
              updated_at: nowIso(),
            },
            { onConflict: "tenant_id,id" },
          )
          .select()
          .single(),
        "support_teams.upsert",
      );

      return toTeam(row);
    },
    async delete(id) {
      const { scope, supabase } = tenantScope();

      await runDelete(
        supabase
          .from("support_teams")
          .delete()
          .eq("tenant_id", scope)
          .eq("id", id),
        "support_teams.delete",
      );
    },
  },
  businessHours: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_business_hours")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_business_hours.select",
      );

      return rows.map(toBusinessHours);
    },
    async save(input: SaveBusinessHoursInput) {
      const { scope, supabase } = tenantScope();

      if (input.isDefault) {
        await supabase
          .from("support_business_hours")
          .update({ is_default: false })
          .eq("tenant_id", scope);
      }

      const row = await readSingle(
        supabase
          .from("support_business_hours")
          .upsert(
            {
              tenant_id: scope,
              id: input.id ?? genId("biz-hours"),
              name: input.name,
              timezone: input.timezone,
              weekly_schedule: toJsonArray(input.weeklySchedule),
              holidays: toJsonArray(input.holidays),
              is_default: input.isDefault,
              updated_at: nowIso(),
            },
            { onConflict: "tenant_id,id" },
          )
          .select()
          .single(),
        "support_business_hours.upsert",
      );

      return toBusinessHours(row);
    },
    async delete(id) {
      const { scope, supabase } = tenantScope();

      await runDelete(
        supabase
          .from("support_business_hours")
          .delete()
          .eq("tenant_id", scope)
          .eq("id", id),
        "support_business_hours.delete",
      );
    },
  },
  slaPolicies: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_sla_policies")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_sla_policies.select",
      );

      return rows.map(toSlaPolicy);
    },
    async save(input: SaveSlaPolicyInput) {
      const { scope, supabase } = tenantScope();

      if (input.isDefault) {
        await supabase
          .from("support_sla_policies")
          .update({ is_default: false })
          .eq("tenant_id", scope);
      }

      const row = await readSingle(
        supabase
          .from("support_sla_policies")
          .upsert(
            {
              tenant_id: scope,
              id: input.id ?? genId("sla"),
              name: input.name,
              description: input.description,
              first_response_minutes: input.firstResponseMinutes,
              next_response_minutes: input.nextResponseMinutes,
              resolution_minutes: input.resolutionMinutes,
              business_hours_id: input.businessHoursId,
              is_default: input.isDefault,
              updated_at: nowIso(),
            },
            { onConflict: "tenant_id,id" },
          )
          .select()
          .single(),
        "support_sla_policies.upsert",
      );

      return toSlaPolicy(row);
    },
    async setDefault(id) {
      const { scope, supabase } = tenantScope();

      await supabase
        .from("support_sla_policies")
        .update({ is_default: false })
        .eq("tenant_id", scope);

      await readSingle(
        supabase
          .from("support_sla_policies")
          .update({ is_default: true, updated_at: nowIso() })
          .eq("tenant_id", scope)
          .eq("id", id)
          .select()
          .single(),
        "support_sla_policies.update",
      );
    },
    async delete(id) {
      const { scope, supabase } = tenantScope();

      await runDelete(
        supabase
          .from("support_sla_policies")
          .delete()
          .eq("tenant_id", scope)
          .eq("id", id),
        "support_sla_policies.delete",
      );
    },
  },
  signatures: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_signatures")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_signatures.select",
      );

      return rows.map(toSignature);
    },
    async save(input: SaveSignatureInput) {
      const { scope, supabase } = tenantScope();

      if (input.isDefault) {
        let query = supabase
          .from("support_signatures")
          .update({ is_default: false })
          .eq("tenant_id", scope);

        query = input.ownerAgentId
          ? query.eq("owner_agent_id", input.ownerAgentId)
          : query.is("owner_agent_id", null);
        await query;
      }

      const row = await readSingle(
        supabase
          .from("support_signatures")
          .upsert(
            {
              tenant_id: scope,
              id: input.id ?? genId("sig"),
              owner_agent_id: input.ownerAgentId,
              name: input.name,
              body_text: input.bodyText,
              body_html: input.bodyHtml ?? null,
              is_default: input.isDefault,
              updated_at: nowIso(),
            },
            { onConflict: "tenant_id,id" },
          )
          .select()
          .single(),
        "support_signatures.upsert",
      );

      return toSignature(row);
    },
    async setDefault(id) {
      const { scope, supabase } = tenantScope();

      const targetRow = await readOptionalRow(
        supabase
          .from("support_signatures")
          .select("*")
          .eq("tenant_id", scope)
          .eq("id", id),
        "support_signatures.select",
      );

      if (!targetRow) {
        throw new Error(`Unknown signature: ${id}`);
      }

      const target = toSignature(targetRow);

      let query = supabase
        .from("support_signatures")
        .update({ is_default: false })
        .eq("tenant_id", scope);

      query = target.ownerAgentId
        ? query.eq("owner_agent_id", target.ownerAgentId)
        : query.is("owner_agent_id", null);
      await query;

      await readSingle(
        supabase
          .from("support_signatures")
          .update({ is_default: true, updated_at: nowIso() })
          .eq("tenant_id", scope)
          .eq("id", id)
          .select()
          .single(),
        "support_signatures.update",
      );
    },
    async delete(id) {
      const { scope, supabase } = tenantScope();

      await runDelete(
        supabase
          .from("support_signatures")
          .delete()
          .eq("tenant_id", scope)
          .eq("id", id),
        "support_signatures.delete",
      );
    },
  },
  automationRules: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_automation_rules")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_automation_rules.select",
      );

      return rows.map(toAutomationRule);
    },
    async save(input: SaveAutomationRuleInput) {
      const { scope, supabase } = tenantScope();

      const row = await readSingle(
        supabase
          .from("support_automation_rules")
          .upsert(
            {
              tenant_id: scope,
              id: input.id ?? genId("automation"),
              name: input.name,
              description: input.description,
              enabled: input.enabled,
              trigger: input.trigger,
              conditions: toJsonArray(input.conditions),
              actions: toJsonArray(input.actions),
              updated_at: nowIso(),
            },
            { onConflict: "tenant_id,id" },
          )
          .select()
          .single(),
        "support_automation_rules.upsert",
      );

      return toAutomationRule(row);
    },
    async delete(id) {
      const { scope, supabase } = tenantScope();

      await runDelete(
        supabase
          .from("support_automation_rules")
          .delete()
          .eq("tenant_id", scope)
          .eq("id", id),
        "support_automation_rules.delete",
      );
    },
  },
  notificationPreferences: {
    async list() {
      const { scope, supabase } = tenantScope();

      const rows = await readEveryRow(
        (from, to) =>
          supabase
            .from("support_notification_preferences")
            .select("*")
            .eq("tenant_id", scope)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
        "support_notification_preferences.select",
      );

      return rows.map(toNotificationPreferences);
    },
    async get(agentId: string) {
      return (
        (await supabaseSupportHubAdapter.notificationPreferences.list()).find(
          (row) => row.agentId === agentId,
        ) ?? null
      );
    },
    async save(input: SaveNotificationPreferencesInput) {
      const { scope, supabase } = tenantScope();

      const existing =
        await supabaseSupportHubAdapter.notificationPreferences.get(
          input.agentId,
        );

      const row = await readSingle(
        supabase
          .from("support_notification_preferences")
          .upsert(
            {
              tenant_id: scope,
              id: existing?.id ?? genId("notif-pref"),
              agent_id: input.agentId,
              email_mentions: input.emailMentions,
              email_assignments: input.emailAssignments,
              email_daily_digest: input.emailDailyDigest,
              in_app_mentions: input.inAppMentions,
              in_app_assignments: input.inAppAssignments,
              in_app_sla_warnings: input.inAppSlaWarnings,
              updated_at: nowIso(),
            },
            { onConflict: "tenant_id,id" },
          )
          .select()
          .single(),
        "support_notification_preferences.upsert",
      );

      return toNotificationPreferences(row);
    },
  },
};
