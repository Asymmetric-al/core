import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";

export { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
export { serviceClient } from "./wp8b-3-p3-harness";

export type LaneOrg = { tenant: string; profile: string };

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
};

export function laneEnvelope(id: string) {
  const at = new Date().toISOString();
  return {
    version: "eve-notification-v1",
    eventId: id,
    eventType: "ci_failure",
    severity: "high",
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
  await db.query(
    `INSERT INTO public.eve_notification_records
       (id, tenant_id, channel, destination_class, safe_envelope, dedupe_key,
        idempotency_key, status, attempt_count, next_attempt_at,
        delivery_expires_at, lease_token, lease_expires_at,
        retention_category, retention_expires_at, created_at)
     VALUES ($1, $2, 'discord', 'discord:ops-primary', $3::jsonb, $4, $5, $6, $7,
        now() + make_interval(secs => $8::double precision),
        now() + make_interval(secs => $9::double precision),
        $10::uuid,
        CASE WHEN $10::uuid IS NULL THEN NULL
             ELSE now() + make_interval(secs => $11::double precision) END,
        'notification_record',
        now() + make_interval(secs => $12::double precision),
        now() + make_interval(secs => $13::double precision))`,
    [
      id,
      tenant,
      JSON.stringify(laneEnvelope(id)),
      createHash("sha256").update(id).digest("hex"),
      `eve-notification/${id}`,
      options.status ?? "pending",
      options.attemptCount ?? 0,
      options.nextIn ?? -60,
      options.deliveryIn ?? 3_600,
      lease,
      options.leaseIn ?? 120,
      options.retentionIn ?? 180 * 86_400,
      options.createdIn ?? -120,
    ],
  );
  return id;
}

export async function laneRow(db: pg.Client, id: string) {
  return (
    await db.query(
      "SELECT to_jsonb(r) AS row FROM public.eve_notification_records AS r WHERE r.id = $1",
      [id],
    )
  ).rows[0]?.row as Record<string, unknown> | undefined;
}

export async function laneAttempts(db: pg.Client, id: string) {
  return (
    await db.query(
      "SELECT tenant_id, attempt_number, status FROM public.eve_notification_attempts WHERE notification_id = $1 ORDER BY attempt_number",
      [id],
    )
  ).rows as Array<{
    tenant_id: string;
    attempt_number: number;
    status: string;
  }>;
}

export type RoleAnswer = {
  rows: Array<Record<string, unknown>>;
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
    const result = await db.query(sql, params);
    await db.query("COMMIT");
    return { rows: result.rows, error: null };
  } catch (error) {
    await db.query("ROLLBACK");
    const e = error as { code?: string; message?: string };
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

export async function removeLaneOrgs(db: pg.Client, orgs: LaneOrg[]) {
  const tenants = orgs.map((org) => org.tenant);
  const profiles = orgs.map((org) => org.profile);
  await db.query("BEGIN");
  try {
    await db.query("SET LOCAL session_replication_role = replica");
    for (const table of [
      "eve_notification_attempts",
      "eve_notification_records",
      "eve_notification_channel_configs",
      "eve_retention_holds",
      "eve_retention_lifecycle_events",
      "profiles",
    ]) {
      await db.query(
        `DELETE FROM public.${table} WHERE tenant_id = ANY($1::uuid[])`,
        [tenants],
      );
    }
    await db.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
      profiles,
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
