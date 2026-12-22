import { z } from "zod";

import { staffRefusalError } from "../../identity/staff-refusal";
import { commandClient } from "../../posts/command-client";
import type { CommandRefusal } from "../../posts/command-client";
import { ApiHttpError } from "../../shared/api-http-error";
import { loginEmails } from "../../shared/queries";
import { readAllPages } from "../../shared/read-all-pages";
import { listTenantMembers } from "../../shared/tenant-members";
import {
  EVE_ENGINEERING_FINDING_SEVERITIES,
  EVE_ENGINEERING_MONITOR_TYPES,
} from "../engineering-monitors/types";
import { EveOrganizationMismatchError } from "./organization-mismatch-error";
import { fillEveNotificationChannelDefaults } from "./registry";
import { EveNotificationReportRefusalError } from "./report-refusal-error";
import { EVE_NOTIFICATION_CHANNELS, EVE_NOTIFICATION_STATUSES } from "./types";
import type {
  EveNotificationAdminView,
  EveNotificationChannelConfig,
  EveNotificationEnvelope,
  EveNotificationRecipient,
  EveNotificationRecord,
} from "./types";

import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { rpcArgs, toJsonObject } from "@asym/database/types";
import type { Json } from "@asym/database/types";

export {
  EveNotificationReportRefusalError,
  EveNotificationReportRefusalError as EveNotificationReportRefusal,
} from "./report-refusal-error";

const channelRowSchema = z.object({
  tenant_id: z.guid(),
  channel: z.enum(EVE_NOTIFICATION_CHANNELS),
  enabled: z.boolean(),
  paused: z.boolean(),
  minimum_severity: z.enum(EVE_ENGINEERING_FINDING_SEVERITIES),
  rich_detail_enabled: z.boolean(),
  destination_key: z.string(),
  dedupe_window_seconds: z.number().int().positive(),
  max_attempts: z.number().int().positive(),
  retry_base_seconds: z.number().int().positive(),
  policy_version: z.number().int().positive(),
});

const envelopeSchema = z.object({
  version: z.literal("eve-notification-v1"),
  eventId: z.uuid(),
  eventType: z.enum(EVE_ENGINEERING_MONITOR_TYPES),
  severity: z.enum(EVE_ENGINEERING_FINDING_SEVERITIES),
  sourceKind: z.literal("engineering_monitor"),
  sourceId: z.string(),
  targetId: z.string(),
  occurredAt: z.string(),
  decisionSummary: z.string(),
  safeReference: z.string().optional(),
  allowedDetails: z.record(
    z.string(),
    z.union([z.string(), z.number(), z.array(z.string())]),
  ),
  policyVersion: z.number().int().positive(),
  redactionVersion: z.literal("eve-notification-redaction-v1"),
  expiresAt: z.string(),
});

const recordRowSchema = z.object({
  id: z.uuid(),
  tenant_id: z.guid(),
  channel: z.enum(EVE_NOTIFICATION_CHANNELS),
  destination_class: z.string(),
  recipient_profile_id: z.uuid().nullable(),
  safe_envelope: envelopeSchema,
  dedupe_key: z.string(),
  idempotency_key: z.string(),
  status: z.enum(EVE_NOTIFICATION_STATUSES),
  attempt_count: z.number().int().nonnegative(),
  next_attempt_at: z.string(),
  delivery_expires_at: z.string(),
  provider_message_id: z.string().nullable(),
  provider_response_class: z.string().nullable(),
  last_error_code: z.string().nullable(),
  lease_token: z.uuid().nullable().optional(),
});

type ChannelRow = z.infer<typeof channelRowSchema>;

type RecordRow = z.infer<typeof recordRowSchema>;

function toChannel(value: ChannelRow): EveNotificationChannelConfig {
  return {
    tenantId: value.tenant_id,
    channel: value.channel,
    enabled: value.enabled,
    paused: value.paused,
    minimumSeverity: value.minimum_severity,
    richDetailEnabled: value.rich_detail_enabled,
    destinationKey: value.destination_key,
    dedupeWindowSeconds: value.dedupe_window_seconds,
    maxAttempts: value.max_attempts,
    retryBaseSeconds: value.retry_base_seconds,
    policyVersion: value.policy_version,
  };
}

function toRecord(value: RecordRow): EveNotificationRecord {
  return {
    id: value.id,
    tenantId: value.tenant_id,
    channel: value.channel,
    destinationClass: value.destination_class,
    recipientProfileId: value.recipient_profile_id ?? undefined,
    envelope: value.safe_envelope,
    dedupeKey: value.dedupe_key,
    idempotencyKey: value.idempotency_key,
    status: value.status,
    attemptCount: value.attempt_count,
    nextAttemptAt: value.next_attempt_at,
    deliveryExpiresAt: value.delivery_expires_at,
    providerMessageId: value.provider_message_id ?? undefined,
    providerResponseClass: value.provider_response_class ?? undefined,
    lastErrorCode: value.last_error_code ?? undefined,
    leaseToken: value.lease_token ?? undefined,
  };
}

export async function loadEveNotificationChannels(input: {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId: string;
}): Promise<EveNotificationChannelConfig[]> {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve notification store client is unavailable.");
  }

  const { data, error } = await client
    .from("eve_notification_channel_configs")
    .select("*")
    .eq("tenant_id", input.tenantId)
    .order("channel");

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []).map((row) => toChannel(channelRowSchema.parse(row)));
}

const workerNotificationContextSchema = z.union([
  z.object({
    outcome: z.literal("unknown_anchor"),
    notification_id: z.uuid(),
  }),
  z.object({
    tenant_id: z.guid(),
    notification_id: z.uuid(),
    channel: z.enum(EVE_NOTIFICATION_CHANNELS),
    channel_config: channelRowSchema.nullable(),
  }),
]);

export async function loadEveNotificationWorkerContext(input: {
  supabaseAdmin: AdminSupabaseClient;
  notificationId: string;
}): Promise<{
  tenantId: string;
  channel: EveNotificationChannelConfig["channel"];
  channelConfig: EveNotificationChannelConfig | null;
} | null> {
  const { data, error } = await commandClient(input.supabaseAdmin).rpc(
    "read_eve_notification_worker_context",
    { p_notification_id: input.notificationId },
  );

  if (error) {
    throw new Error(error.message);
  }

  const parsed = workerNotificationContextSchema.parse(data);

  if ("outcome" in parsed) {
    return null;
  }

  return {
    tenantId: parsed.tenant_id,
    channel: parsed.channel,
    channelConfig: parsed.channel_config
      ? toChannel(parsed.channel_config)
      : null,
  };
}

const directoryMemberSchema = z.object({
  profile_id: z.uuid(),
  email: z.string().nullable(),
  display_name: z.string().nullable(),
  role: z.string(),
  is_tenant_admin: z.boolean(),
});

export async function listEveNotificationRecipients(input: {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId: string;
}): Promise<EveNotificationRecipient[]> {
  const { sessionClient, supabaseAdmin } = input;

  if (sessionClient) {
    const [directoryRows, preferences] = await Promise.all([
      readAllPages((from, to) =>
        sessionClient
          .rpc("tenant_member_directory", { p_tenant_id: input.tenantId })
          .eq("role", "staff")
          .eq("is_tenant_admin", true)
          .order("membership_id", { ascending: true })
          .range(from, to),
      ),
      readAllPages((from, to) =>
        sessionClient
          .from("eve_notification_recipient_configs")
          .select("profile_id, enabled, opted_out")
          .eq("tenant_id", input.tenantId)
          .order("profile_id")
          .range(from, to),
      ),
    ]);

    const preferenceMap = new Map(
      z
        .array(
          z.object({
            profile_id: z.uuid(),
            enabled: z.boolean(),
            opted_out: z.boolean(),
          }),
        )
        .parse(preferences)
        .map((value) => [value.profile_id, value]),
    );

    const emailValidator = z.email();
    const seen = new Set<string>();
    const results: EveNotificationRecipient[] = [];

    for (const member of z.array(directoryMemberSchema).parse(directoryRows)) {
      if (
        member.role !== "staff" ||
        !member.is_tenant_admin ||
        !member.email ||
        seen.has(member.profile_id)
      ) {
        continue;
      }

      const parsedEmail = emailValidator.safeParse(member.email);

      if (!parsedEmail.success) {
        continue;
      }

      seen.add(member.profile_id);
      const preference = preferenceMap.get(member.profile_id);
      results.push({
        tenantId: input.tenantId,
        profileId: member.profile_id,
        email: parsedEmail.data,
        displayName: member.display_name ?? undefined,
        role: "tenant_admin" as const,
        enabled: preference?.enabled ?? false,
        optedOut: preference?.opted_out ?? true,
      });
    }

    return results;
  }

  if (!supabaseAdmin) {
    throw new Error("Eve notification store client is unavailable.");
  }

  // AL-2675 (NR-68): the eligible recipients are the tenant's live
  // administrators, by membership; the AL-2675 backfill made each
  // super_admin profile one in its own tenant, so configured recipients keep
  // receiving. Platform owners as such are WP2c's operator list. The read
  // asks for the flagged staff rows and reads them to the end (council round
  // 1 on WP2a, F7).
  const administrators = (
    await listTenantMembers(supabaseAdmin, input.tenantId, {
      role: "staff",
      tenantAdmin: true,
    })
  ).filter((member) => member.role === "staff" && member.isTenantAdmin);

  const adminIds = [...new Set(administrators.map((m) => m.profileId))];

  const loginByProfile = new Map(
    administrators.map((member) => [member.profileId, member.userId]),
  );

  const [profiles, emails, preferences] = await Promise.all([
    adminIds.length > 0
      ? supabaseAdmin
          .from("profiles")
          .select("id, display_name, full_name")
          .in("id", adminIds)
      : Promise.resolve({ data: [], error: null }),
    loginEmails(supabaseAdmin, input.tenantId, loginByProfile.values()),
    // Read to the end (AL-2675 WP2c): the recipient PATCH is open to platform
    // operators, and its trigger admits every live administrator of the
    // tenant, so the rows are no longer a handful (council round 2 on WP2a,
    // R2, asked for this when WP2c opened them). After 10,000 non-empty pages
    // the shared reader fails rather than returning a partial recipient list.
    readAllPages((from, to) =>
      supabaseAdmin
        .from("eve_notification_recipient_configs")
        .select("profile_id, enabled, opted_out")
        .eq("tenant_id", input.tenantId)
        .order("profile_id")
        .range(from, to),
    ),
  ]);

  if (profiles.error) {
    throw new Error(profiles.error.message);
  }

  const preferenceMap = new Map(
    z
      .array(
        z.object({
          profile_id: z.uuid(),
          enabled: z.boolean(),
          opted_out: z.boolean(),
        }),
      )
      .parse(preferences)
      .map((value) => [value.profile_id, value]),
  );

  return z
    .array(
      z.object({
        id: z.uuid(),
        email: z.email(),
        display_name: z.string().nullable(),
        full_name: z.string().nullable(),
      }),
    )
    .parse(
      (profiles.data ?? []).flatMap((profile) => {
        const email = emails.get(loginByProfile.get(profile.id) ?? "");

        return email ? [{ ...profile, email }] : [];
      }),
    )
    .map((profile) => {
      const preference = preferenceMap.get(profile.id);

      return {
        tenantId: input.tenantId,
        profileId: profile.id,
        email: profile.email,
        displayName: profile.display_name ?? profile.full_name ?? undefined,
        role: "tenant_admin" as const,
        enabled: preference?.enabled ?? false,
        optedOut: preference?.opted_out ?? true,
      };
    });
}

function settingRefusal(error: CommandRefusal | null): never {
  const message = error?.message ?? "eve_notification_setting_failed";
  const refusal = error ? staffRefusalError(error) : null;

  if (refusal) {
    throw refusal;
  }

  if (error?.code === "42501" || error?.code === "22004") {
    throw new ApiHttpError(403, "You cannot manage Eve notifications here.");
  }

  if (
    error?.code === "P0002" ||
    message.includes("missing_eve_notification_recipient")
  ) {
    throw new ApiHttpError(
      404,
      "Notification recipient is not a tenant administrator of this tenant.",
    );
  }

  if (
    error?.code === "22023" ||
    error?.code === "23514" ||
    message.includes("violates check")
  ) {
    throw new ApiHttpError(400, "The notification setting is invalid.");
  }

  throw new Error(message);
}

export async function setEveNotificationRecipient(input: {
  enabled: boolean;
  optedOut: boolean;
  profileId: string;
  requestId: string;
  sessionClient: RequestSessionClient;
}): Promise<void> {
  const { error } = await commandClient(input.sessionClient).rpc(
    "set_eve_notification_recipient",
    {
      p_profile_id: input.profileId,
      p_enabled: input.enabled,
      p_opted_out: input.optedOut,
      p_request_id: input.requestId,
    },
  );

  if (error) {
    settingRefusal(error);
  }
}

export async function updateEveNotificationChannel(input: {
  channel: EveNotificationChannelConfig["channel"];
  enabled?: boolean;
  minimumSeverity?: EveNotificationChannelConfig["minimumSeverity"];
  paused?: boolean;
  requestId: string;
  richDetailEnabled?: boolean;
  sessionClient: RequestSessionClient;
}): Promise<void> {
  const { error } = await commandClient(input.sessionClient).rpc(
    "set_eve_notification_channel",
    rpcArgs("set_eve_notification_channel", {
      p_channel: input.channel,
      p_enabled: input.enabled ?? null,
      p_paused: input.paused ?? null,
      p_minimum_severity: input.minimumSeverity ?? null,
      p_rich_detail_enabled: input.richDetailEnabled ?? null,
      p_request_id: input.requestId,
    }),
  );

  if (error) {
    settingRefusal(error);
  }
}

const findingAnchorSchema = z.object({
  outcome: z.literal("unknown_anchor"),
  finding_id: z.string().min(1),
});

const ensureAnswerSchema = z.union([
  findingAnchorSchema,
  z.object({ tenant_id: z.string(), finding_id: z.string() }),
]);

const enqueueAnswerSchema = z.union([
  findingAnchorSchema,
  z.object({
    tenant_id: z.string(),
    finding_id: z.string(),
    notification_id: z.string(),
    created: z.boolean(),
  }),
]);

export async function ensureEveNotificationChannelsForFinding(input: {
  findingId: string;
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
}): Promise<void> {
  const { data, error } = await input.supabaseAdmin.rpc(
    "ensure_eve_notification_channels",
    { p_finding_id: input.findingId },
  );

  if (error) {
    throw new Error(error.message);
  }

  const answer = ensureAnswerSchema.parse(data);

  if ("outcome" in answer) {
    throw new Error("Notification finding is gone.");
  }

  if (
    answer.tenant_id !== input.tenantId ||
    answer.finding_id !== input.findingId
  ) {
    throw new Error("Notification channels answered for another organization.");
  }
}

export async function enqueueEveNotificationRecord(input: {
  channel: EveNotificationChannelConfig["channel"];
  dedupeKey: string;
  deliverySeconds: number;
  destinationClass: string;
  envelope: EveNotificationEnvelope;
  findingId: string;
  idempotencyKey: string;
  recipientProfileId?: string;
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
}): Promise<{ created: boolean; notificationId: string }> {
  const { data, error } = await input.supabaseAdmin.rpc(
    "enqueue_eve_notification_record",
    rpcArgs("enqueue_eve_notification_record", {
      p_finding_id: input.findingId,
      p_channel: input.channel,
      p_destination_class: input.destinationClass,
      p_recipient_profile_id: input.recipientProfileId ?? null,
      p_envelope: toJsonObject(input.envelope),
      p_dedupe_key: input.dedupeKey,
      p_idempotency_key: input.idempotencyKey,
      p_delivery_seconds: input.deliverySeconds,
    }),
  );

  if (error) {
    throw new Error(error.message);
  }

  const answer = enqueueAnswerSchema.parse(data);

  if ("outcome" in answer) {
    throw new Error("Notification finding is gone.");
  }

  if (
    answer.tenant_id !== input.tenantId ||
    answer.finding_id !== input.findingId
  ) {
    throw new Error("Notification enqueue answered for another organization.");
  }

  return { created: answer.created, notificationId: answer.notification_id };
}

const anchorListSchema = z.array(
  z.object({ id: z.string().min(1), tenant_id: z.string().min(1) }),
);

const unknownAnchorSchema = z.object({
  outcome: z.literal("unknown_anchor"),
  notification_id: z.string().min(1),
});

const echoSchema = z.object({
  tenant_id: z.string().min(1),
  notification_id: z.string().min(1),
});

const claimAnswerSchema = z.union([
  unknownAnchorSchema,
  echoSchema.extend({
    claimed: z.literal(false),
    busy: z.boolean().optional(),
  }),
  echoSchema.extend({
    claimed: z.literal(true),
    delivery_seconds_left: z.number().optional(),
    record: recordRowSchema,
  }),
]);

const reportAnswerSchema = z.union([unknownAnchorSchema, echoSchema]);

const expireAnswerSchema = z.union([
  unknownAnchorSchema,
  echoSchema.extend({ expired: z.boolean(), busy: z.boolean().optional() }),
]);

export const EVE_NOTIFICATION_EXPIRY_BUDGET_MS = 20_000;

const EVE_NOTIFICATION_EXPIRY_PAGE_MAX = 1999;

type RpcAnswer = {
  data: Json | null;
  error: { message: string; code?: string } | null;
};

export function refusesEveRun(error: { message: string; code?: string }) {
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    (error.code === "42501" && /permission denied/iu.test(error.message))
  );
}

const STALE_LEASE_SQLSTATE = "55000";

const CLAIM_LEASE_SECONDS = 120;

async function askOnceMore(
  ask: () => PromiseLike<RpcAnswer>,
  mayRepeat: () => boolean = () => true,
) {
  const first = await ask();

  return first.error && !refusesEveRun(first.error) && mayRepeat()
    ? await ask()
    : first;
}

function askClaim(
  supabaseAdmin: AdminSupabaseClient,
  notificationId: string,
): PromiseLike<RpcAnswer> {
  return supabaseAdmin.rpc("claim_eve_notification_record", {
    p_notification_id: notificationId,
    p_lease_seconds: CLAIM_LEASE_SECONDS,
  });
}

type ClaimReading =
  | { kind: "claimed"; record: EveNotificationRecord }
  | { kind: "busy" }
  | { kind: "gone" }
  | { kind: "not_due" };

function readClaim(
  data: Json | null,
  notificationId: string,
  timing: { askedAtMs: number; answeredAtMs: number },
  anchorTenantId?: string,
): ClaimReading {
  const answer = claimAnswerSchema.parse(data);

  const mismatch = new EveOrganizationMismatchError(
    "Notification claim answered for another organization.",
  );

  if ("outcome" in answer) {
    if (answer.notification_id !== notificationId) {
      throw mismatch;
    }

    return { kind: "gone" };
  }

  if (
    answer.notification_id !== notificationId ||
    (anchorTenantId !== undefined && answer.tenant_id !== anchorTenantId)
  ) {
    throw mismatch;
  }

  if (!answer.claimed) {
    return { kind: answer.busy ? "busy" : "not_due" };
  }

  const record = toRecord(answer.record);

  if (answer.tenant_id !== record.tenantId || record.id !== notificationId) {
    throw mismatch;
  }

  if (answer.delivery_seconds_left !== undefined) {
    record.deliveryWindow = {
      secondsLeft: answer.delivery_seconds_left,
      measuredFromMs: timing.askedAtMs,
      answeredAtMs: timing.answeredAtMs,
      leaseSeconds: CLAIM_LEASE_SECONDS,
    };
  }

  return { kind: "claimed", record };
}

export async function claimEveNotificationRecord(input: {
  notificationId: string;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<EveNotificationRecord | null> {
  const askedAtMs = performance.now();

  const { data, error } = await askClaim(
    input.supabaseAdmin,
    input.notificationId,
  );

  const answeredAtMs = performance.now();

  if (error) {
    throw new Error(error.message);
  }

  const reading = readClaim(data, input.notificationId, {
    askedAtMs,
    answeredAtMs,
  });

  return reading.kind === "claimed" ? reading.record : null;
}

export type EveNotificationClaimFailure = {
  notificationId: string;
  reason: string;
};

export type EveNotificationClaimRun = {
  failed: EveNotificationClaimFailure[];
  records: EveNotificationRecord[];
  skipped: number;
  refusal?: string;
};

export async function claimDueEveNotificationRecords(input: {
  limit: number;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<EveNotificationClaimRun> {
  const { data, error } = await input.supabaseAdmin.rpc(
    "due_eve_notification_records",
    { p_limit: input.limit },
  );

  if (error) {
    throw new Error(error.message);
  }

  const run: EveNotificationClaimRun = { failed: [], records: [], skipped: 0 };

  for (const anchor of anchorListSchema.parse(data ?? [])) {
    let askedAtMs = performance.now();

    const answer = await askOnceMore(() => {
      askedAtMs = performance.now();

      return askClaim(input.supabaseAdmin, anchor.id);
    });

    const answeredAtMs = performance.now();

    if (answer.error) {
      if (refusesEveRun(answer.error)) {
        run.refusal = answer.error.message;
        break;
      }

      run.failed.push({
        notificationId: anchor.id,
        reason: answer.error.message,
      });
      continue;
    }

    try {
      const reading = readClaim(
        answer.data,
        anchor.id,
        { askedAtMs, answeredAtMs },
        anchor.tenant_id,
      );

      if (reading.kind === "claimed") {
        run.records.push(reading.record);
      } else if (reading.kind === "gone" || reading.kind === "busy") {
        run.skipped += 1;
      }
    } catch (readError) {
      if (readError instanceof EveOrganizationMismatchError) {
        run.refusal = readError.message;
        break;
      }

      run.failed.push({
        notificationId: anchor.id,
        reason:
          readError instanceof Error
            ? readError.message
            : "Notification claim answer was not readable.",
      });
    }
  }

  return run;
}

async function requireStoredOrganization(
  supabaseAdmin: AdminSupabaseClient,
  record: EveNotificationRecord,
) {
  const { data, error } = await supabaseAdmin
    .from("eve_notification_records")
    .select("tenant_id")
    .eq("id", record.id)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  if (data && data.tenant_id !== record.tenantId) {
    throw new EveNotificationReportRefusalError(
      "Notification report names another organization than its record.",
    );
  }
}

function requireReportEcho(data: Json | null, record: EveNotificationRecord) {
  const answer = reportAnswerSchema.parse(data);

  if ("outcome" in answer) {
    throw new EveNotificationReportRefusalError("stale_eve_notification_lease");
  }

  if (
    answer.tenant_id !== record.tenantId ||
    answer.notification_id !== record.id
  ) {
    throw new EveNotificationReportRefusalError(
      "Notification report answered for another organization.",
    );
  }
}

export async function expireEveNotificationRecords(input: {
  budgetMs?: number;
  limit: number;
  now?: () => number;
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
}): Promise<EveNotificationExpiryRun> {
  const useSession = Boolean(input.sessionClient);
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve notification store client is unavailable.");
  }

  const rpcClient = commandClient(client);

  const listFn = useSession
    ? "platform_eve_retention_list_expired_notifications"
    : "expired_eve_notification_records";

  const expireFn = useSession
    ? "platform_eve_retention_expire_notification"
    : "expire_eve_notification_record";

  const now = input.now ?? Date.now;
  const budgetMs = input.budgetMs ?? EVE_NOTIFICATION_EXPIRY_BUDGET_MS;
  const startedAt = now();

  const page = Math.min(
    Math.max(Math.trunc(input.limit), 1),
    EVE_NOTIFICATION_EXPIRY_PAGE_MAX,
  );

  const { data, error } = await rpcClient.rpc(listFn, { p_limit: page + 1 });

  if (error) {
    throw new Error(error.message);
  }

  const listed = anchorListSchema.parse(data ?? []);
  const anchors = listed.slice(0, page);
  let attempted = 0;
  let busy = 0;
  let refusal: string | undefined;
  const run = { expired: 0, failed: 0, skipped: 0 };
  const failures: EveNotificationClaimFailure[] = [];

  const fail = (notificationId: string, reason: string) => {
    run.failed += 1;
    failures.push({ notificationId, reason });
  };

  const mismatch = "Notification expiry answered for another organization.";

  for (const anchor of anchors) {
    if (now() - startedAt >= budgetMs) {
      break;
    }

    const answer = await askOnceMore(
      () =>
        rpcClient.rpc(expireFn, {
          p_notification_id: anchor.id,
        }),
      () => now() - startedAt < budgetMs,
    );

    attempted += 1;

    if (answer.error) {
      if (refusesEveRun(answer.error)) {
        refusal = answer.error.message;
        break;
      }

      fail(anchor.id, answer.error.message);
      continue;
    }

    const outcome = expireAnswerSchema.safeParse(answer.data);

    if (!outcome.success) {
      fail(anchor.id, "Notification expiry answer was not readable.");
      continue;
    }

    if (
      outcome.data.notification_id !== anchor.id ||
      ("tenant_id" in outcome.data &&
        outcome.data.tenant_id !== anchor.tenant_id)
    ) {
      fail(anchor.id, mismatch);
      refusal = mismatch;
      break;
    }

    if ("outcome" in outcome.data) {
      run.skipped += 1;
      continue;
    }

    if (outcome.data.busy) {
      busy += 1;
      run.skipped += 1;
      continue;
    }

    if (outcome.data.expired) {
      run.expired += 1;
    }
  }

  const result: EveNotificationExpiryRun = {
    listed: anchors.length,
    ...run,
    failures,
    remaining:
      listed.length > page ||
      attempted < anchors.length ||
      run.failed > 0 ||
      busy > 0 ||
      refusal !== undefined,
  };

  if (refusal !== undefined) {
    result.refusal = refusal;
  }

  return result;
}

export type EveNotificationExpiryRun = {
  expired: number;
  failed: number;
  failures: EveNotificationClaimFailure[];
  listed: number;
  remaining: boolean;
  skipped: number;
  refusal?: string;
};

export async function completeEveNotificationAttempt(input: {
  errorCode?: string;
  providerMessageId?: string;
  providerResponseClass: string;
  record: EveNotificationRecord;
  status: Extract<
    EveNotificationRecord["status"],
    | "cancelled"
    | "delivered"
    | "retryable_failed"
    | "suppressed"
    | "terminal_failed"
  >;
  retryDelaySeconds?: number;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<void> {
  if (!input.record.leaseToken) {
    throw new Error("Notification lease is missing.");
  }

  await requireStoredOrganization(input.supabaseAdmin, input.record);

  const { data, error } = await input.supabaseAdmin.rpc(
    "complete_eve_notification_attempt",
    rpcArgs("complete_eve_notification_attempt", {
      p_notification_id: input.record.id,
      p_lease_token: input.record.leaseToken,
      p_status: input.status,
      p_provider_message_id: input.providerMessageId ?? null,
      p_provider_response_class: input.providerResponseClass,
      p_error_code: input.errorCode ?? null,
      p_retry_delay_seconds: input.retryDelaySeconds ?? null,
    }),
  );

  if (error?.code === STALE_LEASE_SQLSTATE) {
    throw new EveNotificationReportRefusalError(error.message);
  }

  if (error) {
    throw new Error(error.message);
  }

  requireReportEcho(data, input.record);
}

export async function deferEveNotificationAttempt(input: {
  delaySeconds: number;
  providerResponseClass: string;
  record: EveNotificationRecord;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<void> {
  if (!input.record.leaseToken) {
    throw new Error("Notification lease is missing.");
  }

  await requireStoredOrganization(input.supabaseAdmin, input.record);

  const { data, error } = await input.supabaseAdmin.rpc(
    "defer_eve_notification_attempt",
    {
      p_notification_id: input.record.id,
      p_lease_token: input.record.leaseToken,
      p_delay_seconds: input.delaySeconds,
      p_provider_response_class: input.providerResponseClass,
    },
  );

  if (error) {
    throw new Error(error.message);
  }

  requireReportEcho(data, input.record);
}

export async function loadEveNotificationAdminView(input: {
  policyVersion: number;
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId: string;
}): Promise<EveNotificationAdminView> {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve notification store client is unavailable.");
  }

  const [stored, recipients, records] = await Promise.all([
    loadEveNotificationChannels(input),
    listEveNotificationRecipients(input),
    client
      .from("eve_notification_records")
      .select("*")
      .eq("tenant_id", input.tenantId)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  if (records.error) {
    throw new Error(records.error.message);
  }

  return {
    channels: fillEveNotificationChannelDefaults({
      channels: stored,
      policyVersion: input.policyVersion,
      tenantId: input.tenantId,
    }),
    recipients,
    recentNotifications: (records.data ?? []).map((row) =>
      toRecord(recordRowSchema.parse(row)),
    ),
  };
}
