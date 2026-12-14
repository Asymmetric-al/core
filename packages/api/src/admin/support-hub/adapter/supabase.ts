import { EMPTY_SUPPORT_CONTACT_REF } from "@asym/database/collections/support-hub.schema";
import {
  rpcArgs,
  toJson,
  toJsonArray,
  toJsonObject,
} from "@asym/database/types";
import type { TablesInsert, TablesUpdate } from "@asym/database/types";
import { z } from "zod";

import { SupportCannedResponseError } from "../canned-response-error";
import {
  getSupportHubRequestSessionClient,
  getSupportHubRequestTenantId,
} from "../request-context";
import { macroActionSchema } from "../schemas";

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
  SupportConversationFilter,
  SupportHubAdapter,
  ToggleAutomationRuleInput,
  ToggleConversationLabelInput,
  UnsnoozeConversationInput,
} from "./types";
import type { RequestSessionClient } from "../../../shared/request-session-client";
import type {
  SupportAssignee,
  SupportAutomationRule,
  SupportBusinessHours,
  SupportCannedResponse,
  SupportConversation,
  SupportEmailHeaders,
  SupportInbox,
  SupportInboxSettings,
  SupportLabel,
  SupportMacro,
  SupportMessage,
  SupportMessageAttachment,
  SupportNotificationPreferences,
  SupportParticipant,
  SupportSavedView,
  SupportSignature,
  SupportSlaPolicy,
  SupportTeam,
} from "@asym/database/collections/support-hub.schema";

type JsonRecord = Record<string, unknown>;

type SupabaseRow = JsonRecord;

type SessionSupabaseClient = RequestSessionClient;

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

interface TenantSnapshot {
  labels: Map<string, SupportLabel>;
  agents: Map<string, SupportAssignee>;
  teams: Map<string, SupportTeam>;
}

class SupportHubDbError extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "SupportHubDbError";
    this.code = code;
  }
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

function nowIso(): string {
  return new Date().toISOString();
}

function genId(prefix: string): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }

  return `${prefix}-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

function asJsonRecord(value: unknown): JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function asJsonArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function iso(value: unknown): string {
  if (typeof value === "string" && value.length > 0) {
    return new Date(value).toISOString();
  }

  return nowIso();
}

function nullableIso(value: unknown): string | null {
  return typeof value === "string" && value.length > 0
    ? new Date(value).toISOString()
    : null;
}

function assertDb(
  error: { message?: string; code?: string } | null | undefined,
  operation: string,
): void {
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

type SupportListTable =
  | "support_labels"
  | "support_agents"
  | "support_teams"
  | "support_conversation_labels"
  | "support_macros"
  | "support_canned_responses"
  | "support_saved_views"
  | "support_inboxes"
  | "support_inbox_settings"
  | "support_business_hours"
  | "support_sla_policies"
  | "support_signatures"
  | "support_automation_rules"
  | "support_notification_preferences";

type SupportReadTable = "support_conversations" | "support_signatures";

type SupportDeleteTable =
  | "support_labels"
  | "support_macros"
  | "support_canned_responses"
  | "support_saved_views"
  | "support_teams"
  | "support_business_hours"
  | "support_sla_policies"
  | "support_signatures"
  | "support_automation_rules";

type SupportUpsertMap = {
  support_labels: TablesInsert<"support_labels">;
  support_macros: TablesInsert<"support_macros">;
  support_canned_responses: TablesInsert<"support_canned_responses">;
  support_saved_views: TablesInsert<"support_saved_views">;
  support_inbox_settings: TablesInsert<"support_inbox_settings">;
  support_teams: TablesInsert<"support_teams">;
  support_business_hours: TablesInsert<"support_business_hours">;
  support_sla_policies: TablesInsert<"support_sla_policies">;
  support_signatures: TablesInsert<"support_signatures">;
  support_automation_rules: TablesInsert<"support_automation_rules">;
  support_notification_preferences: TablesInsert<"support_notification_preferences">;
};

type SupportUpdateMap = {
  support_conversations: TablesUpdate<"support_conversations">;
  support_sla_policies: TablesUpdate<"support_sla_policies">;
  support_signatures: TablesUpdate<"support_signatures">;
  support_automation_rules: TablesUpdate<"support_automation_rules">;
};

async function allRows(table: SupportListTable): Promise<SupabaseRow[]> {
  const scope = tenantId();

  const read = async () => {
    switch (table) {
      case "support_labels": {
        return await client()
          .from("support_labels")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_agents": {
        return await client()
          .from("support_agents")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_teams": {
        return await client()
          .from("support_teams")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_conversation_labels": {
        return await client()
          .from("support_conversation_labels")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_macros": {
        return await client()
          .from("support_macros")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_canned_responses": {
        return await client()
          .from("support_canned_responses")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_saved_views": {
        return await client()
          .from("support_saved_views")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_inboxes": {
        return await client()
          .from("support_inboxes")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_inbox_settings": {
        return await client()
          .from("support_inbox_settings")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_business_hours": {
        return await client()
          .from("support_business_hours")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_sla_policies": {
        return await client()
          .from("support_sla_policies")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_signatures": {
        return await client()
          .from("support_signatures")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_automation_rules": {
        return await client()
          .from("support_automation_rules")
          .select("*")
          .eq("tenant_id", scope);
      }

      case "support_notification_preferences": {
        return await client()
          .from("support_notification_preferences")
          .select("*")
          .eq("tenant_id", scope);
      }
    }
  };

  const { data, error } = await read();
  assertDb(error, `${table}.select`);

  return (data ?? []) as SupabaseRow[];
}

async function oneRow(
  table: SupportReadTable,
  id: string,
): Promise<SupabaseRow | null> {
  const { data, error } = await (table === "support_conversations"
    ? client()
        .from("support_conversations")
        .select("*")
        .eq("tenant_id", tenantId())
        .eq("id", id)
        .maybeSingle()
    : client()
        .from("support_signatures")
        .select("*")
        .eq("tenant_id", tenantId())
        .eq("id", id)
        .maybeSingle());

  assertDb(error, `${table}.select`);

  return (data as SupabaseRow | null) ?? null;
}

async function upsertRow<T extends keyof SupportUpsertMap>(
  table: T,
  payload: SupportUpsertMap[T],
): Promise<SupabaseRow> {
  const write = async () => {
    switch (table) {
      case "support_labels": {
        return await client()
          .from("support_labels")
          .upsert(payload as SupportUpsertMap["support_labels"], {
            onConflict: "tenant_id,id",
          })
          .select()
          .single();
      }

      case "support_macros": {
        return await client()
          .from("support_macros")
          .upsert(payload as SupportUpsertMap["support_macros"], {
            onConflict: "tenant_id,id",
          })
          .select()
          .single();
      }

      case "support_canned_responses": {
        return await client()
          .from("support_canned_responses")
          .upsert(payload as SupportUpsertMap["support_canned_responses"], {
            onConflict: "tenant_id,id",
          })
          .select()
          .single();
      }

      case "support_saved_views": {
        return await client()
          .from("support_saved_views")
          .upsert(payload as SupportUpsertMap["support_saved_views"], {
            onConflict: "tenant_id,id",
          })
          .select()
          .single();
      }

      case "support_inbox_settings": {
        return await client()
          .from("support_inbox_settings")
          .upsert(payload as SupportUpsertMap["support_inbox_settings"], {
            onConflict: "tenant_id,id",
          })
          .select()
          .single();
      }

      case "support_teams": {
        return await client()
          .from("support_teams")
          .upsert(payload as SupportUpsertMap["support_teams"], {
            onConflict: "tenant_id,id",
          })
          .select()
          .single();
      }

      case "support_business_hours": {
        return await client()
          .from("support_business_hours")
          .upsert(payload as SupportUpsertMap["support_business_hours"], {
            onConflict: "tenant_id,id",
          })
          .select()
          .single();
      }

      case "support_sla_policies": {
        return await client()
          .from("support_sla_policies")
          .upsert(payload as SupportUpsertMap["support_sla_policies"], {
            onConflict: "tenant_id,id",
          })
          .select()
          .single();
      }

      case "support_signatures": {
        return await client()
          .from("support_signatures")
          .upsert(payload as SupportUpsertMap["support_signatures"], {
            onConflict: "tenant_id,id",
          })
          .select()
          .single();
      }

      case "support_automation_rules": {
        return await client()
          .from("support_automation_rules")
          .upsert(payload as SupportUpsertMap["support_automation_rules"], {
            onConflict: "tenant_id,id",
          })
          .select()
          .single();
      }

      case "support_notification_preferences": {
        return await client()
          .from("support_notification_preferences")
          .upsert(
            payload as SupportUpsertMap["support_notification_preferences"],
            { onConflict: "tenant_id,id" },
          )
          .select()
          .single();
      }
    }
  };

  const { data, error } = await write();

  assertDb(error, `${table}.upsert`);

  return data as SupabaseRow;
}

async function updateById<T extends keyof SupportUpdateMap>(
  table: T,
  id: string,
  patch: SupportUpdateMap[T],
): Promise<SupabaseRow> {
  const stamp = nowIso();

  const write = async () => {
    switch (table) {
      case "support_conversations": {
        return await client()
          .from("support_conversations")
          .update({
            ...(patch as SupportUpdateMap["support_conversations"]),
            updated_at: stamp,
          })
          .eq("tenant_id", tenantId())
          .eq("id", id)
          .select()
          .single();
      }

      case "support_sla_policies": {
        return await client()
          .from("support_sla_policies")
          .update({
            ...(patch as SupportUpdateMap["support_sla_policies"]),
            updated_at: stamp,
          })
          .eq("tenant_id", tenantId())
          .eq("id", id)
          .select()
          .single();
      }

      case "support_signatures": {
        return await client()
          .from("support_signatures")
          .update({
            ...(patch as SupportUpdateMap["support_signatures"]),
            updated_at: stamp,
          })
          .eq("tenant_id", tenantId())
          .eq("id", id)
          .select()
          .single();
      }

      case "support_automation_rules": {
        return await client()
          .from("support_automation_rules")
          .update({
            ...(patch as SupportUpdateMap["support_automation_rules"]),
            updated_at: stamp,
          })
          .eq("tenant_id", tenantId())
          .eq("id", id)
          .select()
          .single();
      }
    }
  };

  const { data, error } = await write();

  assertDb(error, `${table}.update`);

  return data as SupabaseRow;
}

async function deleteById(
  table: SupportDeleteTable,
  id: string,
): Promise<void> {
  const remove = async () => {
    switch (table) {
      case "support_labels": {
        return await client()
          .from("support_labels")
          .delete()
          .eq("tenant_id", tenantId())
          .eq("id", id);
      }

      case "support_macros": {
        return await client()
          .from("support_macros")
          .delete()
          .eq("tenant_id", tenantId())
          .eq("id", id);
      }

      case "support_canned_responses": {
        return await client()
          .from("support_canned_responses")
          .delete()
          .eq("tenant_id", tenantId())
          .eq("id", id);
      }

      case "support_saved_views": {
        return await client()
          .from("support_saved_views")
          .delete()
          .eq("tenant_id", tenantId())
          .eq("id", id);
      }

      case "support_teams": {
        return await client()
          .from("support_teams")
          .delete()
          .eq("tenant_id", tenantId())
          .eq("id", id);
      }

      case "support_business_hours": {
        return await client()
          .from("support_business_hours")
          .delete()
          .eq("tenant_id", tenantId())
          .eq("id", id);
      }

      case "support_sla_policies": {
        return await client()
          .from("support_sla_policies")
          .delete()
          .eq("tenant_id", tenantId())
          .eq("id", id);
      }

      case "support_signatures": {
        return await client()
          .from("support_signatures")
          .delete()
          .eq("tenant_id", tenantId())
          .eq("id", id);
      }

      case "support_automation_rules": {
        return await client()
          .from("support_automation_rules")
          .delete()
          .eq("tenant_id", tenantId())
          .eq("id", id);
      }
    }
  };

  const { error } = await remove();

  assertDb(error, `${table}.delete`);
}

function toLabel(row: SupabaseRow): SupportLabel {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    name: String(row.name),
    slug: String(row.slug),
    tone: String(row.tone) as SupportLabel["tone"],
    description: asString(row.description),
  };
}

function toAgent(row: SupabaseRow): SupportAssignee {
  return {
    id: String(row.id),
    name: String(row.name),
    email: String(row.email),
    avatarUrl: asString(row.avatar_url),
    title: asString(row.title),
  };
}

function toTeam(row: SupabaseRow): SupportTeam {
  return {
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    description: asString(row.description),
    initials: String(row.initials),
  };
}

function toInbox(row: SupabaseRow): SupportInbox {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    name: String(row.name),
    channel: "email",
    inboundAddress: String(row.inbound_address),
    fromAddress: String(row.from_address),
    fromName: String(row.from_name),
    replyToAddress: asString(row.reply_to_address),
    description: asString(row.description),
    isDefault: asBoolean(row.is_default),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toBusinessHours(row: SupabaseRow): SupportBusinessHours {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    name: String(row.name),
    timezone: String(row.timezone),
    weeklySchedule: asJsonArray<SupportBusinessHours["weeklySchedule"][number]>(
      row.weekly_schedule,
    ),
    holidays: asJsonArray<SupportBusinessHours["holidays"][number]>(
      row.holidays,
    ),
    isDefault: asBoolean(row.is_default),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toSlaPolicy(row: SupabaseRow): SupportSlaPolicy {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    name: String(row.name),
    description: asString(row.description),
    firstResponseMinutes: asNumber(row.first_response_minutes),
    nextResponseMinutes: asNumber(row.next_response_minutes),
    resolutionMinutes: asNumber(row.resolution_minutes),
    businessHoursId: asString(row.business_hours_id),
    isDefault: asBoolean(row.is_default),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toSignature(row: SupabaseRow): SupportSignature {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    ownerAgentId: asString(row.owner_agent_id),
    name: String(row.name),
    bodyText: String(row.body_text),
    bodyHtml: asString(row.body_html),
    isDefault: asBoolean(row.is_default),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toInboxSettings(row: SupabaseRow): SupportInboxSettings {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    inboxId: String(row.inbox_id),
    defaultSignatureId: asString(row.default_signature_id),
    defaultSlaPolicyId: asString(row.default_sla_policy_id),
    defaultBusinessHoursId: asString(row.default_business_hours_id),
    roundRobinEnabled: asBoolean(row.round_robin_enabled),
    autoResolveAfterDays:
      typeof row.auto_resolve_after_days === "number"
        ? row.auto_resolve_after_days
        : null,
    showContactSidecar: row.show_contact_sidecar !== false,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toMacro(row: SupabaseRow): SupportMacro {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    ownerAgentId: asString(row.owner_agent_id),
    name: String(row.name),
    description: asString(row.description),
    actions: asJsonArray<SupportMacro["actions"][number]>(row.actions),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toCannedResponse(row: SupabaseRow): SupportCannedResponse {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    ownerAgentId: asString(row.owner_agent_id),
    shortCode: String(row.short_code),
    title: String(row.title),
    bodyText: String(row.body_text),
    bodyHtml: asString(row.body_html),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toSavedView(row: SupabaseRow): SupportSavedView {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    ownerAgentId: asString(row.owner_agent_id),
    name: String(row.name),
    slug: String(row.slug),
    scope: String(row.scope) as SupportSavedView["scope"],
    filter: asJsonRecord(row.filter) as SupportSavedView["filter"],
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toAutomationRule(row: SupabaseRow): SupportAutomationRule {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    name: String(row.name),
    description: asString(row.description),
    enabled: asBoolean(row.enabled),
    trigger: String(row.trigger) as SupportAutomationRule["trigger"],
    conditions: asJsonArray<SupportAutomationRule["conditions"][number]>(
      row.conditions,
    ),
    actions: asJsonArray<SupportAutomationRule["actions"][number]>(row.actions),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toNotificationPreferences(
  row: SupabaseRow,
): SupportNotificationPreferences {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    agentId: String(row.agent_id),
    emailMentions: asBoolean(row.email_mentions),
    emailAssignments: asBoolean(row.email_assignments),
    emailDailyDigest: asBoolean(row.email_daily_digest),
    inAppMentions: asBoolean(row.in_app_mentions),
    inAppAssignments: asBoolean(row.in_app_assignments),
    inAppSlaWarnings: asBoolean(row.in_app_sla_warnings),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

async function tenantSnapshot(): Promise<TenantSnapshot> {
  const [labelRows, agentRows, teamRows] = await Promise.all([
    allRows("support_labels"),
    allRows("support_agents"),
    allRows("support_teams"),
  ]);

  return {
    labels: new Map(labelRows.map((row) => [String(row.id), toLabel(row)])),
    agents: new Map(agentRows.map((row) => [String(row.id), toAgent(row)])),
    teams: new Map(teamRows.map((row) => [String(row.id), toTeam(row)])),
  };
}

async function conversationLabelsById(): Promise<Map<string, SupportLabel[]>> {
  const [joins, labels] = await Promise.all([
    allRows("support_conversation_labels"),
    allRows("support_labels"),
  ]);

  const labelMap = new Map(labels.map((row) => [String(row.id), toLabel(row)]));
  const byConversation = new Map<string, SupportLabel[]>();

  for (const join of joins) {
    const conversationId = String(join.conversation_id);
    const label = labelMap.get(String(join.label_id));

    if (!label) {
      continue;
    }

    const current = byConversation.get(conversationId) ?? [];
    current.push(label);
    byConversation.set(conversationId, current);
  }

  return byConversation;
}

function normalizeConversationSubject(value: unknown): string {
  const subject =
    typeof value === "string" ? value.trim() : String(value ?? "").trim();

  return subject.length > 0 ? subject : "(no subject)";
}

function toContactRef(value: unknown): SupportConversation["contact"] {
  if (value === null || value === undefined) {
    return null;
  }

  return {
    ...EMPTY_SUPPORT_CONTACT_REF,
    ...asJsonRecord(value),
  };
}

function toConversation(
  row: SupabaseRow,
  snapshot: TenantSnapshot,
  labels: SupportLabel[],
): SupportConversation {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    inboxId: String(row.inbox_id),
    subject: normalizeConversationSubject(row.subject),
    status: String(row.status) as SupportConversation["status"],
    priority: String(row.priority) as SupportConversation["priority"],
    channel: "email",
    assignee: row.assignee_agent_id
      ? (snapshot.agents.get(String(row.assignee_agent_id)) ?? null)
      : null,
    team: row.team_id
      ? (snapshot.teams.get(String(row.team_id)) ?? null)
      : null,
    externalContactEmail: String(row.external_contact_email),
    externalContactName: asString(row.external_contact_name),
    contact: toContactRef(row.contact_ref),
    labels,
    unreadCount: asNumber(row.unread_count),
    messageCount: asNumber(row.message_count),
    firstMessageAt: iso(row.first_message_at),
    lastMessageAt: iso(row.last_message_at),
    lastCustomerMessageAt: nullableIso(row.last_customer_message_at),
    lastMessageDirection: String(
      row.last_message_direction,
    ) as SupportConversation["lastMessageDirection"],
    firstRespondedAt: nullableIso(row.first_responded_at),
    firstResponseDueAt: nullableIso(row.first_response_due_at),
    nextResponseDueAt: nullableIso(row.next_response_due_at),
    resolvedAt: nullableIso(row.resolved_at),
    snoozedUntil: nullableIso(row.snoozed_until),
    escalatedAt: nullableIso(row.escalated_at),
    boardOrder: asNumber(row.board_order),
    slaPolicyId: asString(row.sla_policy_id),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

async function hydrateConversation(
  row: SupabaseRow | null,
): Promise<SupportConversation | null> {
  if (!row) {
    return null;
  }

  const [snapshot, labelsById] = await Promise.all([
    tenantSnapshot(),
    conversationLabelsById(),
  ]);

  return toConversation(row, snapshot, labelsById.get(String(row.id)) ?? []);
}

async function getConversationOrThrow(
  id: string,
): Promise<SupportConversation> {
  const conversation = await supabaseSupportHubAdapter.conversations.get(id);

  if (!conversation) {
    throw new Error(`Unknown conversation: ${id}`);
  }

  return conversation;
}

function toMessage(
  row: SupabaseRow,
  attachments: SupportMessageAttachment[],
  inboundAttachmentStatus: SupportMessage["inboundAttachmentStatus"] = null,
): SupportMessage {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    conversationId: String(row.conversation_id),
    type: String(row.type) as SupportMessage["type"],
    direction: String(row.direction) as SupportMessage["direction"],
    isPrivate: asBoolean(row.is_private),
    deliveryState: String(
      row.delivery_state,
    ) as SupportMessage["deliveryState"],
    author: asJsonRecord(row.author) as SupportParticipant,
    body: asJsonRecord(row.body) as SupportMessage["body"],
    attachments,
    emailHeaders:
      row.email_headers === null || row.email_headers === undefined
        ? null
        : (asJsonRecord(row.email_headers) as SupportEmailHeaders),
    outboundSendLogId: asString(row.outbound_send_log_id),
    inboundEmailId: asString(row.inbound_email_id),
    inboundAttachmentStatus,
    postedAt: iso(row.posted_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toAttachment(row: SupabaseRow): SupportMessageAttachment {
  return {
    id: String(row.id),
    filename: String(row.filename),
    contentType: String(row.content_type),
    sizeBytes: asNumber(row.size_bytes),
    url: asString(row.url),
  };
}

function toCommandMessage(payload: unknown): SupportMessage {
  const record = asJsonRecord(payload);
  const messageRow = asJsonRecord(record.message);

  const attachments = asJsonArray<SupabaseRow>(record.attachments).map(
    toAttachment,
  );

  return toMessage(messageRow, attachments);
}

export const supabaseSupportHubAdapter: SupportHubAdapter = {
  conversations: {
    async list(filter: SupportConversationFilter) {
      let query = client()
        .from("support_conversations")
        .select("*")
        .eq("tenant_id", tenantId())
        .order("updated_at", { ascending: false });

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

      const SUPPORT_CONVERSATIONS_LIST_CAP = 2000;
      const { data, error } = await query.limit(SUPPORT_CONVERSATIONS_LIST_CAP);
      assertDb(error, "support_conversations.select");
      const rows = (data ?? []) as unknown as SupabaseRow[];

      if (rows.length === SUPPORT_CONVERSATIONS_LIST_CAP) {
        console.warn(
          "support-hub: support_conversations list hit row cap; results may be truncated before in-memory filters.",
        );
      }

      const [snapshot, labelsById] = await Promise.all([
        tenantSnapshot(),
        conversationLabelsById(),
      ]);

      const conversations = rows.map((row) =>
        toConversation(row, snapshot, labelsById.get(String(row.id)) ?? []),
      );

      return conversations.filter((conversation) => {
        if (filter.q && filter.q.trim().length > 0) {
          const needle = filter.q.toLowerCase();

          const haystack = [
            conversation.subject,
            conversation.externalContactName ?? "",
            conversation.externalContactEmail,
          ]
            .join(" ")
            .toLowerCase();

          if (!haystack.includes(needle)) {
            return false;
          }
        }

        if (filter.labelSlugs && filter.labelSlugs.length > 0) {
          const slugs = new Set(conversation.labels.map((label) => label.slug));

          return filter.labelSlugs.every((slug) => slugs.has(slug));
        }

        return true;
      });
    },
    async get(id) {
      return await hydrateConversation(
        await oneRow("support_conversations", id),
      );
    },
    async listMessages(conversationId) {
      const pageSize = 1000;
      const messagesDesc: SupabaseRow[] = [];

      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await client()
          .from("support_messages")
          .select("*")
          .eq("tenant_id", tenantId())
          .eq("conversation_id", conversationId)
          .order("posted_at", { ascending: false })
          .range(offset, offset + pageSize - 1);

        assertDb(error, "support_messages.select");
        const page = (data ?? []) as unknown as SupabaseRow[];
        messagesDesc.push(...page);

        if (page.length < pageSize) {
          break;
        }
      }

      const messages = messagesDesc.reverse();

      if (messages.length === 0) {
        return [];
      }

      const messageIds = messages.map((row) => String(row.id));
      const attachmentRows: SupabaseRow[] = [];

      for (let i = 0; i < messageIds.length; i += 100) {
        const chunk = messageIds.slice(i, i + 100);

        const { data: chunkData, error: chunkError } = await client()
          .from("support_message_attachments")
          .select("*")
          .eq("tenant_id", tenantId())
          .in("message_id", chunk);

        assertDb(chunkError, "support_message_attachments.select");
        attachmentRows.push(...((chunkData ?? []) as unknown as SupabaseRow[]));
      }

      const attachmentsByMessage = new Map<
        string,
        SupportMessageAttachment[]
      >();

      for (const attachmentRow of attachmentRows) {
        const messageId = String(attachmentRow.message_id);
        const current = attachmentsByMessage.get(messageId) ?? [];
        current.push(toAttachment(attachmentRow));
        attachmentsByMessage.set(messageId, current);
      }

      // Inbound attachment retrieval state, surfaced per message so staff
      // see pending/retrying/failed/available without provider internals.
      const inboundEmailIds = [
        ...new Set(
          messages
            .map((row) => asString(row.inbound_email_id))
            .filter((value): value is string => Boolean(value)),
        ),
      ];

      const attachmentStatusByInboundId = new Map<
        string,
        SupportMessage["inboundAttachmentStatus"]
      >();

      if (inboundEmailIds.length > 0) {
        const { data: inboundRows, error: inboundError } = await client()
          .from("email_inbound_messages")
          .select("id, attachment_retrieval_status")
          .eq("tenant_id", tenantId())
          .in("id", inboundEmailIds);

        assertDb(inboundError, "email_inbound_messages.attachment_status");

        for (const inboundRow of inboundRows ?? []) {
          attachmentStatusByInboundId.set(
            String(inboundRow.id),
            (inboundRow.attachment_retrieval_status ??
              null) as SupportMessage["inboundAttachmentStatus"],
          );
        }
      }

      return messages.map((row) => {
        const inboundEmailId = asString(row.inbound_email_id);

        return toMessage(
          row,
          attachmentsByMessage.get(String(row.id)) ?? [],
          inboundEmailId
            ? (attachmentStatusByInboundId.get(inboundEmailId) ?? null)
            : null,
        );
      });
    },
    async assign(input: AssignConversationInput) {
      const patch: TablesUpdate<"support_conversations"> = {
        assignee_agent_id: input.assigneeAgentId,
      };

      if (input.teamId !== undefined) {
        patch.team_id = input.teamId;
      }

      await updateById("support_conversations", input.conversationId, patch);

      const { error } = await client()
        .from("support_assignments")
        .insert({
          tenant_id: tenantId(),
          conversation_id: input.conversationId,
          assignee_agent_id: input.assigneeAgentId,
          team_id: input.teamId ?? null,
          reason: input.reason ?? "manual",
        });

      assertDb(error, "support_assignments.insert");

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

      await updateById("support_conversations", input.conversationId, patch);

      return await getConversationOrThrow(input.conversationId);
    },
    async setPriority(input: SetConversationPriorityInput) {
      await updateById("support_conversations", input.conversationId, {
        priority: input.priority,
      });

      return await getConversationOrThrow(input.conversationId);
    },
    async snooze(input: SnoozeConversationInput) {
      await updateById("support_conversations", input.conversationId, {
        status: "snoozed",
        snoozed_until: input.snoozedUntil,
      });

      return await getConversationOrThrow(input.conversationId);
    },
    async unsnooze(input: UnsnoozeConversationInput) {
      const conversation = await getConversationOrThrow(input.conversationId);
      await updateById("support_conversations", input.conversationId, {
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

      const shouldHave =
        input.mode === "add" ? true : input.mode === "remove" ? false : !has;

      if (shouldHave && !has) {
        const { error } = await client()
          .from("support_conversation_labels")
          .insert({
            tenant_id: tenantId(),
            conversation_id: input.conversationId,
            label_id: input.labelId,
          });

        assertDb(error, "support_conversation_labels.insert");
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

      await updateById("support_conversations", input.conversationId, {});

      return await getConversationOrThrow(input.conversationId);
    },
  },
  messages: {
    async sendReply(input: SendReplyInput) {
      const { data, error } = await client().rpc(
        "support_send_reply",
        rpcArgs("support_send_reply", {
          p_tenant_id: tenantId(),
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
      const { data, error } = await client().rpc(
        "support_add_private_note",
        rpcArgs("support_add_private_note", {
          p_tenant_id: tenantId(),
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
      return (await allRows("support_labels")).map(toLabel);
    },
    async save(input: SaveLabelInput) {
      return toLabel(
        await upsertRow("support_labels", {
          tenant_id: tenantId(),
          id: input.id ?? genId("label"),
          name: input.name,
          slug: input.slug,
          tone: input.tone,
          description: input.description,
          updated_at: nowIso(),
        }),
      );
    },
    async delete(id) {
      await deleteById("support_labels", id);
    },
  },
  macros: {
    async list() {
      return (await allRows("support_macros")).map(toMacro);
    },
    async save(input: SaveMacroInput) {
      return toMacro(
        await upsertRow("support_macros", {
          tenant_id: tenantId(),
          id: input.id ?? genId("macro"),
          owner_agent_id: input.ownerAgentId,
          name: input.name,
          description: input.description,
          actions: toJsonArray(input.actions),
          updated_at: nowIso(),
        }),
      );
    },
    async delete(id) {
      await deleteById("support_macros", id);
    },
    async run(input) {
      const { data, error } = await client().rpc("support_run_macro", {
        p_tenant_id: tenantId(),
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
      return (await allRows("support_canned_responses")).map(toCannedResponse);
    },
    async save(input: SaveCannedResponseInput) {
      return toCannedResponse(
        await upsertRow("support_canned_responses", {
          tenant_id: tenantId(),
          id: input.id ?? genId("canned"),
          owner_agent_id: input.ownerAgentId,
          short_code: input.shortCode,
          title: input.title,
          body_text: input.bodyText,
          body_html: input.bodyHtml ?? null,
          updated_at: nowIso(),
        }),
      );
    },
    async delete(id) {
      await deleteById("support_canned_responses", id);
    },
  },
  savedViews: {
    async list() {
      return (await allRows("support_saved_views")).map(toSavedView);
    },
    async save(input: SaveSavedViewInput) {
      return toSavedView(
        await upsertRow("support_saved_views", {
          tenant_id: tenantId(),
          id: input.id ?? genId("view"),
          owner_agent_id: input.ownerAgentId,
          name: input.name,
          slug: input.slug,
          scope: input.scope,
          filter: toJsonObject(input.filter),
          updated_at: nowIso(),
        }),
      );
    },
    async delete(id) {
      await deleteById("support_saved_views", id);
    },
    async updateIfOwned(input, ownerAgentId) {
      const { data, error } = await client()
        .from("support_saved_views")
        .update({
          owner_agent_id: ownerAgentId,
          name: input.name,
          slug: input.slug,
          scope: input.scope,
          filter: toJsonObject(input.filter),
          updated_at: nowIso(),
        })
        .eq("tenant_id", tenantId())
        .eq("id", input.id)
        .eq("owner_agent_id", ownerAgentId)
        .eq("scope", "personal")
        .select();

      assertDb(error, "support_saved_views.update");
      const row = ((data ?? []) as unknown as SupabaseRow[])[0];

      return row ? toSavedView(row) : null;
    },
    async deleteIfOwned(id, ownerAgentId) {
      const { data, error } = await client()
        .from("support_saved_views")
        .delete()
        .eq("tenant_id", tenantId())
        .eq("id", id)
        .eq("owner_agent_id", ownerAgentId)
        .eq("scope", "personal")
        .select("id");

      assertDb(error, "support_saved_views.delete");

      return ((data ?? []) as unknown[]).length > 0;
    },
  },
  inboxes: {
    async list() {
      return (await allRows("support_inboxes")).map(toInbox);
    },
  },
  inboxSettings: {
    async list() {
      return (await allRows("support_inbox_settings")).map(toInboxSettings);
    },
    async get(inboxId?: string | null) {
      const rows = (await allRows("support_inbox_settings")).map(
        toInboxSettings,
      );

      if (inboxId) {
        return rows.find((row) => row.inboxId === inboxId) ?? null;
      }

      return rows[0] ?? null;
    },
    async save(input: SaveInboxSettingsInput) {
      return toInboxSettings(
        await upsertRow("support_inbox_settings", {
          tenant_id: tenantId(),
          id: input.id,
          inbox_id: input.inboxId,
          default_signature_id: input.defaultSignatureId,
          default_sla_policy_id: input.defaultSlaPolicyId,
          default_business_hours_id: input.defaultBusinessHoursId,
          round_robin_enabled: input.roundRobinEnabled,
          auto_resolve_after_days: input.autoResolveAfterDays,
          show_contact_sidecar: input.showContactSidecar,
          updated_at: nowIso(),
        }),
      );
    },
  },
  agents: {
    async list() {
      return (await allRows("support_agents")).map((row) => ({
        ...toAgent(row),
        userId: asString(row.user_id),
      }));
    },
  },
  teams: {
    async list() {
      return (await allRows("support_teams")).map(toTeam);
    },
    async save(input: SaveTeamInput) {
      return toTeam(
        await upsertRow("support_teams", {
          tenant_id: tenantId(),
          id: input.id ?? genId("team"),
          name: input.name,
          slug: input.slug,
          description: input.description,
          initials: input.initials,
          updated_at: nowIso(),
        }),
      );
    },
    async delete(id) {
      await deleteById("support_teams", id);
    },
  },
  businessHours: {
    async list() {
      return (await allRows("support_business_hours")).map(toBusinessHours);
    },
    async save(input: SaveBusinessHoursInput) {
      if (input.isDefault) {
        await client()
          .from("support_business_hours")
          .update({ is_default: false })
          .eq("tenant_id", tenantId());
      }

      return toBusinessHours(
        await upsertRow("support_business_hours", {
          tenant_id: tenantId(),
          id: input.id ?? genId("biz-hours"),
          name: input.name,
          timezone: input.timezone,
          weekly_schedule: toJsonArray(input.weeklySchedule),
          holidays: toJsonArray(input.holidays),
          is_default: input.isDefault,
          updated_at: nowIso(),
        }),
      );
    },
    async delete(id) {
      await deleteById("support_business_hours", id);
    },
  },
  slaPolicies: {
    async list() {
      return (await allRows("support_sla_policies")).map(toSlaPolicy);
    },
    async save(input: SaveSlaPolicyInput) {
      if (input.isDefault) {
        await client()
          .from("support_sla_policies")
          .update({ is_default: false })
          .eq("tenant_id", tenantId());
      }

      return toSlaPolicy(
        await upsertRow("support_sla_policies", {
          tenant_id: tenantId(),
          id: input.id ?? genId("sla"),
          name: input.name,
          description: input.description,
          first_response_minutes: input.firstResponseMinutes,
          next_response_minutes: input.nextResponseMinutes,
          resolution_minutes: input.resolutionMinutes,
          business_hours_id: input.businessHoursId,
          is_default: input.isDefault,
          updated_at: nowIso(),
        }),
      );
    },
    async setDefault(id) {
      await client()
        .from("support_sla_policies")
        .update({ is_default: false })
        .eq("tenant_id", tenantId());
      await updateById("support_sla_policies", id, { is_default: true });
    },
    async delete(id) {
      await deleteById("support_sla_policies", id);
    },
  },
  signatures: {
    async list() {
      return (await allRows("support_signatures")).map(toSignature);
    },
    async save(input: SaveSignatureInput) {
      if (input.isDefault) {
        let query = client()
          .from("support_signatures")
          .update({ is_default: false })
          .eq("tenant_id", tenantId());

        query = input.ownerAgentId
          ? query.eq("owner_agent_id", input.ownerAgentId)
          : query.is("owner_agent_id", null);
        await query;
      }

      return toSignature(
        await upsertRow("support_signatures", {
          tenant_id: tenantId(),
          id: input.id ?? genId("sig"),
          owner_agent_id: input.ownerAgentId,
          name: input.name,
          body_text: input.bodyText,
          body_html: input.bodyHtml ?? null,
          is_default: input.isDefault,
          updated_at: nowIso(),
        }),
      );
    },
    async setDefault(id) {
      const target = toSignature(
        (await oneRow("support_signatures", id)) ??
          (() => {
            throw new Error(`Unknown signature: ${id}`);
          })(),
      );

      let query = client()
        .from("support_signatures")
        .update({ is_default: false })
        .eq("tenant_id", tenantId());

      query = target.ownerAgentId
        ? query.eq("owner_agent_id", target.ownerAgentId)
        : query.is("owner_agent_id", null);
      await query;
      await updateById("support_signatures", id, { is_default: true });
    },
    async delete(id) {
      await deleteById("support_signatures", id);
    },
  },
  automationRules: {
    async list() {
      return (await allRows("support_automation_rules")).map(toAutomationRule);
    },
    async save(input: SaveAutomationRuleInput) {
      return toAutomationRule(
        await upsertRow("support_automation_rules", {
          tenant_id: tenantId(),
          id: input.id ?? genId("automation"),
          name: input.name,
          description: input.description,
          enabled: input.enabled,
          trigger: input.trigger,
          conditions: toJsonArray(input.conditions),
          actions: toJsonArray(input.actions),
          updated_at: nowIso(),
        }),
      );
    },
    async toggle(input: ToggleAutomationRuleInput) {
      return toAutomationRule(
        await updateById("support_automation_rules", input.id, {
          enabled: input.enabled,
        }),
      );
    },
    async delete(id) {
      await deleteById("support_automation_rules", id);
    },
  },
  notificationPreferences: {
    async list() {
      return (await allRows("support_notification_preferences")).map(
        toNotificationPreferences,
      );
    },
    async get(agentId: string) {
      return (
        (await supabaseSupportHubAdapter.notificationPreferences.list()).find(
          (row) => row.agentId === agentId,
        ) ?? null
      );
    },
    async save(input: SaveNotificationPreferencesInput) {
      const existing =
        await supabaseSupportHubAdapter.notificationPreferences.get(
          input.agentId,
        );

      return toNotificationPreferences(
        await upsertRow("support_notification_preferences", {
          tenant_id: tenantId(),
          id: existing?.id ?? genId("notif-pref"),
          agent_id: input.agentId,
          email_mentions: input.emailMentions,
          email_assignments: input.emailAssignments,
          email_daily_digest: input.emailDailyDigest,
          in_app_mentions: input.inAppMentions,
          in_app_assignments: input.inAppAssignments,
          in_app_sla_warnings: input.inAppSlaWarnings,
          updated_at: nowIso(),
        }),
      );
    },
  },
};
