import { randomUUID } from "node:crypto";

import { afterAll, assert, beforeAll, expect, test } from "vitest";

import {
  createTenantFixture,
  membershipIdForRole,
  removeTenantFixture,
} from "./fixtures";
import type { TenantFixture } from "./fixtures";
import {
  adminDatabase,
  claimsClient,
  claimsOfUser,
  describeLive,
} from "./live-stack";
import { loadEveEngineeringMonitorAdminView } from "../../../packages/api/src/eve/engineering-monitors/store";

import type { RequestSessionClient } from "../../../packages/api/src/shared/request-session-client";
import type pg from "pg";

async function seedMonitors(db: pg.Client, home: string, other: string) {
  await db.query(
    `insert into public.eve_engineering_monitor_configs
       (tenant_id, id, monitor_type, source_type, schedule, owner_key, repo_owner, repo_name,
        dedupe_window_seconds, freshness_window_seconds, policy_version, next_run_at, last_run_at)
     select tenant, monitor, signal, 'schedule', '*/5 * * * *', 'platform', 'Asymmetric-al', 'core',
            3600, 3600, 1, now(), released
       from (values
         ($1::uuid, 'quiet', 'ci_failure', now()),
         ($1, 'busy', 'failing_eval', null),
         ($1, 'empty', 'stale_pull_request', now()),
         ($2::uuid, 'quiet', 'ci_failure', now())
       ) as configs(tenant, monitor, signal, released)`,
    [home, other],
  );

  const [lower, higher, oldest] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ].sort();

  await db.query(
    `with runs(id, tenant, monitor, status, findings, tick) as (
       values
         ($3::uuid, $1::uuid, 'quiet', 'succeeded', 7, 0),
         ($4::uuid, $1, 'quiet', 'blocked', 0, 1),
         ($5::uuid, $1, 'quiet', 'failed', 3, 1),
         (gen_random_uuid(), $2::uuid, 'quiet', 'succeeded', 99, 60)
       union all
       select gen_random_uuid(), $1, 'busy', case when n = 52 then 'running' else 'suppressed' end, 0, n
         from generate_series(2, 52) n
     ), sessions as (
       insert into public.eve_session_ownership
         (session_id, tenant_id, owner_actor_id, identity_mode, initiator_type, initiator_id)
       select 'schedule:' || id, tenant, 'service:eve-monitor-scheduler', 'service', 'schedule', monitor
         from runs returning session_id
     )
     insert into public.eve_engineering_monitor_runs
       (id, tenant_id, monitor_id, session_id, policy_version, status, finding_count, started_at, completed_at)
     select id, tenant, monitor, session_id, 1, status, findings,
            now() - (60 - tick) * interval '5 minutes',
            case when status <> 'running' then now() - (60 - tick) * interval '5 minutes' end
       from runs join sessions on session_id = 'schedule:' || id`,
    [home, other, oldest, lower, higher],
  );
}

describeLive("Eve engineering monitor last runs (ISM-54)", (stack) => {
  let db: pg.Client;
  let home: TenantFixture;
  let other: TenantFixture;
  let operator: RequestSessionClient;
  let withoutSecondFactor: RequestSessionClient;

  beforeAll(async () => {
    db = await adminDatabase(stack);
    home = await createTenantFixture(db, "A");
    other = await createTenantFixture(db, "B");

    const assignment = await membershipIdForRole(
      db,
      home.userId,
      home.tenantId,
      "staff",
    );

    await db.query(
      "update authz.memberships set is_tenant_admin = true where id = $1",
      [assignment],
    );
    await db.query(
      "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'api-contract', 'Eve monitor fixture')",
      [home.userId],
    );
    await seedMonitors(db, home.tenantId, other.tenantId);

    const headers = {
      "x-asym-tenant": home.tenantId,
      "x-asym-assignment": assignment,
    };

    const claims = await claimsOfUser(db, home.userId);
    operator = claimsClient(stack, { ...claims, aal: "aal2" }, headers);
    withoutSecondFactor = claimsClient(stack, claims, headers);
  });

  afterAll(async () => {
    if (db === undefined) {
      return;
    }

    const problems: string[] = [];

    try {
      for (const fixture of [home, other]) {
        if (fixture === undefined) {
          continue;
        }

        await db.query(
          "delete from public.eve_engineering_monitor_runs where tenant_id = $1",
          [fixture.tenantId],
        );
        await db.query(
          "delete from public.eve_session_ownership where tenant_id = $1",
          [fixture.tenantId],
        );
        await db.query(
          "delete from public.eve_engineering_monitor_configs where tenant_id = $1",
          [fixture.tenantId],
        );
        await db.query(
          "delete from authz.platform_operators where user_id = $1",
          [fixture.userId],
        );
        problems.push(...(await removeTenantFixture(db, fixture)));
      }
    } finally {
      await db.end();
    }

    assert.deepEqual(problems, [], "fixture cleanup");
  });

  test("retains a quiet monitor's latest run after 51 newer runs elsewhere and keeps a monitor with no runs", async () => {
    const view = await loadEveEngineeringMonitorAdminView({
      sessionClient: operator,
      tenantId: home.tenantId,
    });

    expect(view.recentRuns).toHaveLength(50);
    expect(view.recentRuns.every((run) => run.monitorId === "busy")).toBe(true);
    expect(view.configs.map(({ id, lastRun }) => [id, lastRun])).toEqual([
      ["quiet", { status: "failed", findingCount: 3 }],
      ["busy", { status: "running", findingCount: 0 }],
      ["empty", null],
    ]);
  });

  test("answers a findings offset past the end with an empty page and the true total", async () => {
    await expect(
      loadEveEngineeringMonitorAdminView({
        findingsOffset: 50,
        sessionClient: operator,
        tenantId: home.tenantId,
      }),
    ).resolves.toMatchObject({
      findings: [],
      findingsOffset: 50,
      findingsTotal: 0,
    });
  });

  test("row security denies another tenant's matching monitor and a session without a second factor", async () => {
    const empty = {
      configs: [],
      findings: [],
      findingsOffset: 0,
      findingsTotal: 0,
      recentRuns: [],
    };

    await expect(
      loadEveEngineeringMonitorAdminView({
        sessionClient: operator,
        tenantId: other.tenantId,
      }),
    ).resolves.toEqual(empty);
    await expect(
      loadEveEngineeringMonitorAdminView({
        sessionClient: withoutSecondFactor,
        tenantId: home.tenantId,
      }),
    ).resolves.toEqual(empty);
  });
});
