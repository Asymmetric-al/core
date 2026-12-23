import { readFailure } from "./wp8a-rest1-harness";
import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";
import { readInteger, readRow, readRows } from "./postgres-result";

export { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

export { serviceClient } from "./wp8b-3-p3-harness";

export type LaneOrg = { tenant: string; profile: string; users?: string[] };

export type ChannelOptions = {
  enabled?: boolean;
  paused?: boolean;
  maxAttempts?: number;
  retryBaseSeconds?: number;
  policyVersion?: number;
};

export async function laneOrg(
  db: pg.Client,
  label: string,
  channel: ChannelOptions | null = {},
): Promise<LaneOrg> {
  const tenant = randomUUID();
  const profile = randomUUID();
  await db.query(
    "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, $2, $1::uuid::text)",
    [tenant, `Notification lane ${label}`],
  );
  await db.query("INSERT INTO auth.users (id) VALUES ($1)", [profile]);
  await db.query(
    `INSERT INTO public.profiles (id, user_id, tenant_id, email)
     VALUES ($1, $1, $2, $3) ON CONFLICT (id) DO NOTHING`,
    [profile, tenant, `lane-${tenant.slice(0, 8)}@example.test`],
  );

  if (channel) {
    await db.query(
      `INSERT INTO public.eve_notification_channel_configs
         (tenant_id, channel, enabled, paused, minimum_severity, rich_detail_enabled,
          destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds,
          policy_version)
       VALUES ($1, 'discord', $2, $3, 'low', false, 'discord:ops-primary', 3600, $4, $5, $6)`,
      [
        tenant,
        channel.enabled ?? true,
        channel.paused ?? false,
        channel.maxAttempts ?? 3,
        channel.retryBaseSeconds ?? 60,
        channel.policyVersion ?? 7,
      ],
    );
  }

  return { tenant, profile };
}

export type RecordOptions = {
  status?: string;
  attemptCount?: number;
  nextIn?: number;
  deliveryIn?: number;
  createdIn?: number;
  retentionIn?: number;
  leaseToken?: string | null;
  leaseIn?: number;
  channel?: "discord" | "email";
  recipientProfileId?: string;
  severity?: "low" | "medium" | "high" | "critical";
};

export function laneEnvelope(id: string, severity = "high") {
  const at = new Date().toISOString();

  return {
    version: "eve-notification-v1",
    eventId: id,
    eventType: "ci_failure",
    severity,
    sourceKind: "engineering_monitor",
    sourceId: "monitor:ci_failure",
    targetId: "workflow:42",
    occurredAt: at,
    decisionSummary: "The current CI revision failed deterministic checks.",
    allowedDetails: {},
    policyVersion: 7,
    redactionVersion: "eve-notification-redaction-v1",
    expiresAt: at,
  };
}

export async function laneRecord(
  db: pg.Client,
  tenant: string,
  options: RecordOptions = {},
): Promise<string> {
  const id = randomUUID();
  const lease = options.leaseToken ?? null;
  const channel = options.channel ?? "discord";
  await db.query(
    `INSERT INTO public.eve_notification_records
       (id, tenant_id, channel, destination_class, safe_envelope, dedupe_key,
        idempotency_key, status, attempt_count, next_attempt_at,
        delivery_expires_at, lease_token, lease_expires_at,
        retention_category, retention_expires_at, created_at,
        recipient_profile_id)
     VALUES ($1, $2, $14, $15, $3::jsonb, $4, $5, $6, $7,
        now() + make_interval(secs => $8::double precision),
        now() + make_interval(secs => $9::double precision),
        $10::uuid,
        CASE WHEN $10::uuid IS NULL THEN NULL
             ELSE now() + make_interval(secs => $11::double precision) END,
        'notification_record',
        now() + make_interval(secs => $12::double precision),
        now() + make_interval(secs => $13::double precision),
        $16::uuid)`,
    [
      id,
      tenant,
      JSON.stringify(laneEnvelope(id, options.severity)),
      createHash("sha256").update(id).digest("hex"),
      `eve-notification/${id}`,
      options.status ?? "pending",
      options.attemptCount ?? 0,
      options.nextIn ?? -60,
      options.deliveryIn ?? 3600,
      lease,
      options.leaseIn ?? 120,
      options.retentionIn ?? 180 * 86_400,
      options.createdIn ?? -120,
      channel,
      channel === "discord"
        ? "discord:ops-primary"
        : `platform-owner:${options.recipientProfileId}`,
      options.recipientProfileId ?? null,
    ],
  );

  return id;
}

export async function laneRow(db: pg.Client, id: string) {
  const row = readRows(
    (
      await db.query(
        "SELECT to_jsonb(r) AS row FROM public.eve_notification_records AS r WHERE r.id = $1",
        [id],
      )
    ).rows,
  )[0];

  return row === undefined ? undefined : readRow(row.row);
}

export async function laneAttempts(db: pg.Client, id: string) {
  return (
    await db.query<{
      tenant_id: string;
      attempt_number: number;
      status: string;
    }>(
      "SELECT tenant_id, attempt_number, status FROM public.eve_notification_attempts WHERE notification_id = $1 ORDER BY attempt_number",
      [id],
    )
  ).rows;
}

export type RoleAnswer = {
  rows: ReturnType<typeof readRows>;
  error: { code?: string; message: string } | null;
};

export async function asRole(
  db: pg.Client,
  role: "service_role" | "anon" | "authenticated",
  sql: string,
  params: unknown[] = [],
): Promise<RoleAnswer> {
  await db.query("BEGIN");

  try {
    await db.query(`SET LOCAL ROLE ${role}`);
    const rows = readRows((await db.query(sql, params)).rows);
    await db.query("COMMIT");

    return { rows, error: null };
  } catch (error) {
    await db.query("ROLLBACK");
    const e = readFailure(error);

    return {
      rows: [],
      error: { code: e.code, message: e.message ?? String(error) },
    };
  }
}

export async function pauseLaneOrgs(db: pg.Client, orgs: LaneOrg[]) {
  await db.query(
    "UPDATE public.eve_notification_channel_configs SET paused = true WHERE tenant_id = ANY($1::uuid[])",
    [orgs.map((org) => org.tenant)],
  );
}

export async function laneChannel(
  db: pg.Client,
  tenant: string,
  channel: "discord" | "email",
  options: ChannelOptions = {},
) {
  await db.query(
    `INSERT INTO public.eve_notification_channel_configs
       (tenant_id, channel, enabled, paused, minimum_severity, rich_detail_enabled,
        destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds,
        policy_version)
     VALUES ($1, $2, $3, $4, 'low', false, $5, 3600, $6, $7, $8)
     ON CONFLICT (tenant_id, channel) DO UPDATE
       SET enabled = EXCLUDED.enabled, paused = EXCLUDED.paused,
           max_attempts = EXCLUDED.max_attempts,
           retry_base_seconds = EXCLUDED.retry_base_seconds,
           policy_version = EXCLUDED.policy_version`,
    [
      tenant,
      channel,
      options.enabled ?? true,
      options.paused ?? false,
      channel === "discord" ? "discord:ops-primary" : "platform-owners",
      options.maxAttempts ?? 3,
      options.retryBaseSeconds ?? 60,
      options.policyVersion ?? 7,
    ],
  );
}

export async function laneSender(
  db: pg.Client,
  tenant: string,
  sender: { fromEmail: string; fromName: string; sealedKey: string },
) {
  await db.query(
    `INSERT INTO public.tenant_email_settings
       (tenant_id, is_connected, default_from_email, default_from_name, resend_api_key_encrypted)
     VALUES ($1, true, $2, $3, $4)`,
    [tenant, sender.fromEmail, sender.fromName, sender.sealedKey],
  );
}

export async function untilLockWait(
  db: pg.Client,
  fn: string,
  settled: () => boolean,
): Promise<boolean> {
  for (let i = 0; i < 200 && !settled(); i += 1) {
    const { rows } = await db.query(
      `SELECT count(*)::int AS n FROM pg_catalog.pg_stat_activity
        WHERE wait_event_type = 'Lock' AND query ILIKE $1`,
      [`%${fn}%`],
    );

    if (readInteger(readRow(rows[0]).n) > 0) {
      return true;
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }

  return false;
}

export type LaneAdmin = { profile: string; email: string };

export async function laneAdmin(
  db: pg.Client,
  org: LaneOrg,
  label: string,
): Promise<LaneAdmin> {
  const profile = randomUUID();
  const email = `lane-admin-${label.toLowerCase()}-${profile.slice(0, 8)}@example.test`;
  await db.query(
    `INSERT INTO auth.users (id, email, raw_app_meta_data)
     VALUES ($1, $2, jsonb_build_object('tenant_id', $3::text))`,
    [profile, email, org.tenant],
  );
  await db.query(
    `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active)
     VALUES ($1, $2, 'staff', 'development', true, true)`,
    [profile, org.tenant],
  );
  await db.query(
    "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'acceptance', 'Notification lane fixture')",
    [profile],
  );
  await db.query(
    "UPDATE public.profiles SET email = $2, full_name = $3 WHERE id = $1",
    [profile, email, `Lane admin ${label}`],
  );
  await db.query(
    `INSERT INTO public.eve_notification_recipient_configs
       (tenant_id, profile_id, enabled, opted_out)
     VALUES ($1, $2, true, false)`,
    [org.tenant, profile],
  );
  org.users = [...(org.users ?? []), profile];

  return { profile, email };
}

export async function removeLaneOrgs(db: pg.Client, orgs: LaneOrg[]) {
  const tenants = orgs.map((org) => org.tenant);
  const users = orgs.flatMap((org) => [org.profile, ...(org.users ?? [])]);
  await db.query("BEGIN");

  try {
    await db.query("SET LOCAL session_replication_role = replica");

    for (const table of [
      "communication_event_relations",
      "communication_events",
      "eve_notification_attempts",
      "eve_notification_records",
      "eve_notification_recipient_configs",
      "eve_notification_channel_configs",
      "eve_retention_holds",
      "eve_retention_lifecycle_events",
      "eve_session_ownership",
      "eve_policy_decisions",
      "eve_budget_usage_windows",
      "eve_audit_events",
      "email_send_logs",
      "audit_logs",
      "tenant_email_settings",
    ]) {
      await db.query(
        `DELETE FROM public.${table} WHERE tenant_id = ANY($1::uuid[])`,
        [tenants],
      );
    }

    await db.query(
      "DELETE FROM authz.platform_operators WHERE user_id = ANY($1::uuid[])",
      [users],
    );
    await db.query(
      "DELETE FROM authz.memberships WHERE user_id = ANY($1::uuid[])",
      [users],
    );
    await db.query(
      "DELETE FROM public.profiles WHERE user_id = ANY($1::uuid[]) OR id = ANY($1::uuid[])",
      [users],
    );
    await db.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
      users,
    ]);
    await db.query("DELETE FROM public.tenants WHERE id = ANY($1::uuid[])", [
      tenants,
    ]);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}
