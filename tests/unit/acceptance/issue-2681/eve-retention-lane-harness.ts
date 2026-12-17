import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";

import { laneOrg } from "./notification-lane-harness";
import type { LaneOrg } from "./notification-lane-harness";
import { readRow, readRows } from "./postgres-result";

export {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  laneAdmin,
  laneOrg,
  serviceClient,
  untilLockWait,
  type LaneOrg,
} from "./notification-lane-harness";

const DAY = 86_400;

export async function retentionOrg(
  db: pg.Client,
  label: string,
): Promise<LaneOrg> {
  const org = await laneOrg(db, label, null);
  await db.query("UPDATE public.profiles SET tenant_id = $2 WHERE id = $1", [
    org.profile,
    org.tenant,
  ]);
  await db.query(
    `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
     VALUES ($1, $2, 'donor', true)
     ON CONFLICT DO NOTHING`,
    [org.profile, org.tenant],
  );

  return org;
}

export type DueOptions = { expiresIn?: number; createdIn?: number };

export async function auditEvent(
  db: pg.Client,
  tenant: string | null,
  options: DueOptions = {},
): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.eve_audit_events
       (id, tenant_id, actor_id, identity_mode, initiator_type, initiator_id,
        policy_id, policy_status, action, result, evidence_summary,
        change_summary, decision_summary, created_at, expires_at)
     VALUES ($1, $2, 'service:retention-lane', 'service', 'schedule', 'retention-lane',
        'retention-lane-v1', 'ready', 'retention_lane.fixture', 'succeeded', '{}', '{}',
        'Retention lane fixture.',
        now() + make_interval(secs => $3::double precision),
        now() + make_interval(secs => $4::double precision))`,
    [id, tenant, options.createdIn ?? -200 * DAY, options.expiresIn ?? -DAY],
  );

  return id;
}

export async function runSummary(
  db: pg.Client,
  initiator: string | null,
  options: DueOptions = {},
): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.eve_run_summaries
       (id, action, governance_decision, decision_reason, status,
        initiated_by_profile_id, created_at, updated_at, expires_at)
     VALUES ($1, 'retention_lane.fixture', 'allowed', 'governance_allowed', 'completed', $2,
        now() + make_interval(secs => $3::double precision),
        now() + make_interval(secs => $3::double precision),
        now() + make_interval(secs => $4::double precision))`,
    [id, initiator, options.createdIn ?? -200 * DAY, options.expiresIn ?? -DAY],
  );

  return id;
}

export type ArtifactOptions = {
  status?: "upload_pending" | "available" | "delete_pending" | "expired";
  expiresIn?: number;
  deletionStartedIn?: number | null;
};

export async function replayArtifact(
  db: pg.Client,
  org: { tenant: string; profile: string },
  options: ArtifactOptions = {},
): Promise<string> {
  const id = randomUUID();
  const status = options.status ?? "available";
  await db.query(
    `INSERT INTO public.eve_replay_artifacts
       (id, tenant_id, owner_profile_id, artifact_kind, storage_path,
        redacted_summary, status, expires_at, uploaded_at, deletion_started_at)
     VALUES ($1, $2, $3, 'replay', $7,
        'Retention lane fixture.', $4,
        now() + make_interval(secs => $5::double precision),
        CASE WHEN $4 = 'available' THEN now() - interval '200 days' END,
        CASE WHEN $6::double precision IS NULL THEN NULL
             ELSE now() + make_interval(secs => $6::double precision) END)`,
    [
      id,
      org.tenant,
      org.profile,
      status,
      options.expiresIn ?? -DAY,
      options.deletionStartedIn ?? null,
      `${org.tenant}/${org.profile}/${id}.json`,
    ],
  );

  return id;
}

export async function hold(
  db: pg.Client,
  org: { tenant: string; profile: string },
  scope: "artifact" | "category" | "audit_event" | "run_summary",
  target: string,
): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.eve_retention_holds
       (id, tenant_id, hold_type, scope_type, target_id, reason, status, set_by_profile_id)
     VALUES ($1, $2, 'legal', $3, $4, 'Kept for review', 'active', $5)`,
    [id, org.tenant, scope, target, org.profile],
  );

  return id;
}

export async function rowOf(db: pg.Client, table: string, id: string) {
  const row = readRows(
    (
      await db.query(
        `SELECT to_jsonb(r) AS row FROM public.${table} AS r WHERE r.id = $1`,
        [id],
      )
    ).rows,
  )[0];

  return row === undefined ? undefined : readRow(row.row);
}

export async function lifecycleOf(db: pg.Client, targets: string[]) {
  return readRows(
    (
      await db.query(
        `SELECT tenant_id, actor_profile_id, action, target_type, target_id, detail
         FROM public.eve_retention_lifecycle_events
        WHERE target_id = ANY($1::text[])
        ORDER BY target_id, created_at, action`,
        [targets],
      )
    ).rows,
  );
}

export async function lifecycleEvent(
  db: pg.Client,
  tenant: string | null,
  action: "artifact.expired" | "hold.set" | "records.expired",
  createdIn: number,
): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.eve_retention_lifecycle_events
       (id, tenant_id, action, target_type, target_id, created_at)
     VALUES ($1, $2, $3, 'retention_lane_fixture', $5,
        now() + make_interval(secs => $4::double precision))`,
    [id, tenant, action, createdIn, id],
  );

  return id;
}

export async function unownedLifecycleCount(db: pg.Client): Promise<number> {
  return Number(
    readRow(
      (
        await db.query(
          "SELECT count(*) AS n FROM public.eve_retention_lifecycle_events WHERE tenant_id IS NULL",
        )
      ).rows[0],
    ).n,
  );
}

export async function launchManifestCiting(
  db: pg.Client,
  org: { tenant: string; profile: string },
  auditId: string,
): Promise<string> {
  const id = randomUUID();
  const hex = (seed: string) => createHash("sha256").update(seed).digest("hex");
  await db.query(
    `INSERT INTO public.eve_launch_manifests
       (id, tenant_id, status, content_hash, environment, revision, deployment_id,
        migration_version, governance_state_version, policy_version,
        model_policy_revision, eval_config_revision, generated_at, expires_at,
        document, evaluation, audit_id, created_by_profile_id, retention_expires_at)
     VALUES ($1, $2, 'completed', $3, 'preview', $4, 'retention-lane', '20261223010000_retention_lane',
        1, 1, $5, $6, now(), now() + interval '1 hour',
        '{"schemaVersion":"eve-launch-manifest-v1"}'::jsonb,
        '{"ready":false,"blockers":[]}'::jsonb, $7, $8, now() + interval '365 days')`,
    [
      id,
      org.tenant,
      hex(`content-${id}`),
      hex(`revision-${id}`).slice(0, 40),
      hex(`model-${id}`),
      hex(`eval-${id}`),
      auditId,
      org.profile,
    ],
  );

  return id;
}

export type MonitorFinding = { finding: string; monitor: string; run: string };

export async function finding(
  db: pg.Client,
  org: { tenant: string },
): Promise<MonitorFinding> {
  const monitor = `retention-lane-${org.tenant.slice(0, 8)}`;
  const session = `retention-lane-session-${randomUUID()}`;
  const run = randomUUID();
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.eve_engineering_monitor_configs
       (tenant_id, id, monitor_type, source_type, schedule, owner_key, repo_owner, repo_name,
        dedupe_window_seconds, freshness_window_seconds, policy_version, next_run_at)
     VALUES ($1, $2, 'ci_failure', 'schedule', '*/5 * * * *', 'platform', 'Asymmetric-al', 'core',
        3600, 3600, 7, now() + interval '1 day')
     ON CONFLICT (tenant_id, id) DO NOTHING`,
    [org.tenant, monitor],
  );
  await db.query(
    `INSERT INTO public.eve_session_ownership
       (session_id, tenant_id, owner_actor_id, identity_mode, initiator_type, initiator_id)
     VALUES ($1, $2, 'service:eve-monitor-scheduler', 'service', 'schedule', $3)`,
    [session, org.tenant, monitor],
  );
  await db.query(
    `INSERT INTO public.eve_engineering_monitor_runs
       (id, tenant_id, monitor_id, session_id, policy_version, status, started_at, completed_at)
     VALUES ($1, $2, $3, $4, 7, 'succeeded', now(), now())`,
    [run, org.tenant, monitor, session],
  );
  await db.query(
    `INSERT INTO public.eve_engineering_findings
       (id, tenant_id, monitor_id, run_id, signal_type, target_id, target_revision,
        first_observed_at, last_observed_at, severity, status, dedupe_key, policy_version,
        safe_evidence, decision_summary)
     VALUES ($1, $2, $3, $4, 'ci_failure', 'workflow:42', 'abc123', now(), now(), 'high', 'open',
        $5, 7, '{"repository":"Asymmetric-al/core"}'::jsonb,
        'The current CI revision failed deterministic checks.')`,
    [
      id,
      org.tenant,
      monitor,
      run,
      createHash("sha256").update(id).digest("hex"),
    ],
  );

  return { finding: id, monitor, run };
}

export async function recipient(
  db: pg.Client,
  org: { tenant: string; profile: string },
): Promise<void> {
  await db.query("BEGIN");

  try {
    await db.query("SET LOCAL session_replication_role = replica");
    await db.query(
      `INSERT INTO public.eve_notification_recipient_configs
         (tenant_id, profile_id, enabled, opted_out)
       VALUES ($1, $2, true, false) ON CONFLICT (tenant_id, profile_id) DO NOTHING`,
      [org.tenant, org.profile],
    );
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export function envelopeFor(findingId: string) {
  const at = new Date().toISOString();

  return {
    version: "eve-notification-v1",
    eventId: findingId,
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
    expiresAt: new Date(Date.now() + 6 * 3_600_000).toISOString(),
  };
}

export function dedupeFor(seed: string) {
  return createHash("sha256").update(seed).digest("hex");
}

export async function removeRetentionOrgs(
  db: pg.Client,
  orgs: { tenant: string; profile: string; users?: string[] }[],
  extra: {
    auditEvents?: string[];
    runSummaries?: string[];
    lifecycleEvents?: string[];
  } = {},
) {
  const tenants = orgs.map((org) => org.tenant);
  const profiles = orgs.flatMap((org) => [org.profile, ...(org.users ?? [])]);
  await db.query("BEGIN");

  try {
    await db.query("SET LOCAL session_replication_role = replica");
    await db.query(
      "DELETE FROM public.eve_audit_events WHERE id = ANY($1::uuid[]) OR tenant_id = ANY($2::uuid[])",
      [extra.auditEvents ?? [], tenants],
    );
    await db.query(
      "DELETE FROM public.eve_run_summaries WHERE id = ANY($1::uuid[]) OR initiated_by_profile_id = ANY($2::uuid[])",
      [extra.runSummaries ?? [], profiles],
    );
    await db.query(
      "DELETE FROM public.eve_retention_lifecycle_events WHERE id = ANY($1::uuid[])",
      [extra.lifecycleEvents ?? []],
    );

    for (const table of [
      "eve_launch_records",
      "eve_launch_reviews",
      "eve_launch_manifests",
      "eve_notification_attempts",
      "eve_notification_records",
      "eve_notification_channel_configs",
      "eve_notification_recipient_configs",
      "eve_engineering_findings",
      "eve_engineering_monitor_runs",
      "eve_engineering_monitor_configs",
      "eve_session_ownership",
      "eve_replay_artifacts",
      "eve_retention_holds",
      "eve_retention_lifecycle_events",
      "profiles",
    ]) {
      await db.query(
        `DELETE FROM public.${table} WHERE tenant_id = ANY($1::uuid[])`,
        [tenants],
      );
    }

    await db.query(
      "DELETE FROM authz.platform_operators WHERE user_id = ANY($1::uuid[])",
      [profiles],
    );
    await db.query(
      "DELETE FROM authz.memberships WHERE user_id = ANY($1::uuid[])",
      [profiles],
    );
    await db.query(
      "DELETE FROM public.profiles WHERE user_id = ANY($1::uuid[]) OR id = ANY($1::uuid[])",
      [profiles],
    );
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
