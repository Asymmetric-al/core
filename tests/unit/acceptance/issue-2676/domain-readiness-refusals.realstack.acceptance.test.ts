import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";
import { fixtureSessionId } from "../shared/provider-session";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

type Org = {
  tenantId: string;
  userId: string;
  membershipId: string;
  siteId: string;
  operatorId: string;
  host: string;
  generation: number;
};

type Observation = {
  proof_step: string;
  passed: boolean;
  evidence?: Record<string, unknown>;
};

const PASS_REFUSALS: Observation = {
  proof_step: "refusals",
  passed: true,
  evidence: { requests: 4 },
};
const FAIL_REFUSALS: Observation = {
  proof_step: "refusals",
  passed: false,
  evidence: { requests: 4, status: 200 },
};

async function codeOf(work: Promise<unknown>): Promise<string | null> {
  try {
    await work;
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  }
}

async function waitForBlocker(
  observer: pg.Client,
  waitingPid: number,
  blockerPid: number,
) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const res = await observer.query<{ blockers: number[] | null }>(
      "select pg_blocking_pids($1) as blockers",
      [waitingPid],
    );
    if ((res.rows[0]?.blockers ?? []).includes(blockerPid)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`expected pid ${waitingPid} to wait on pid ${blockerPid}`);
}

describe.skipIf(!ADMIN_URL)(
  "a website name is proved ready only by its tested refusals (AL-2671 N5 part 2 PR 1b, test 8)",
  () => {
    const s1 = new pg.Client({ connectionString: ADMIN_URL });
    const s2 = new pg.Client({ connectionString: ADMIN_URL });
    const observer = new pg.Client({ connectionString: ADMIN_URL });
    const orgs: Org[] = [];
    let pid1 = 0;
    let pid2 = 0;

    beforeAll(async () => {
      await s1.connect();
      await s2.connect();
      await observer.connect();
      pid1 = Number(
        (await s1.query("select pg_backend_pid() as pid")).rows[0]!.pid,
      );
      pid2 = Number(
        (await s2.query("select pg_backend_pid() as pid")).rows[0]!.pid,
      );
    });

    beforeEach(async () => {
      await Promise.allSettled([s1.query("rollback"), s2.query("rollback")]);
    });

    afterAll(async () => {
      await Promise.allSettled([
        s1.query("rollback"),
        s2.query("rollback"),
        observer.query("rollback"),
      ]);
      const tenants = orgs.map((o) => o.tenantId);
      const users = orgs.flatMap((o) => [o.userId, o.operatorId]);
      if (tenants.length > 0) {
        await observer.query("begin");
        await observer.query(
          "update public.sites set primary_domain = null where tenant_id = any($1::uuid[])",
          [tenants],
        );
        for (const table of [
          "private.domain_onboarding_enabled_tenants",
          "public.site_domain_proof_evidence",
          "public.site_domains",
          "public.site_domain_verification_attempts",
          "public.tenant_email_settings",
          "public.audit_logs",
          "public.donor_account_brands",
          "public.donor_portal_hosts",
          "public.sites",
          "private.staff_session_proofs",
        ]) {
          await observer.query(
            `delete from ${table} where tenant_id = any($1::uuid[])`,
            [tenants],
          );
        }
        await observer.query(
          "delete from authz.platform_operators where user_id = any($1::uuid[])",
          [users],
        );
        await observer.query(
          "delete from authz.memberships where user_id = any($1::uuid[])",
          [users],
        );
        await observer.query(
          "delete from public.profiles where user_id = any($1::uuid[])",
          [users],
        );
        await observer.query(
          "delete from public.tenants where id = any($1::uuid[])",
          [tenants],
        );
        await observer.query(
          "delete from auth.users where id = any($1::uuid[])",
          [users],
        );
        await observer.query("commit");
      }
      await s1.end();
      await s2.end();
      await observer.end();
    });

    async function asCaller(
      client: pg.Client,
      role: string,
      opts: { sub?: string; aal?: string; headers?: Record<string, string> },
    ) {
      const sessionId = await fixtureSessionId(
        client,
        role,
        opts.sub,
        opts.headers?.["x-asym-tenant"],
      );
      await client.query(`set local role ${role}`);
      const claims = opts.sub
        ? JSON.stringify({
            session_id: sessionId,
            sub: opts.sub,
            role,
            ...(opts.aal ? { aal: opts.aal } : {}),
          })
        : "";
      await client.query(
        `select set_config('request.jwt.claims',$1,true),
                set_config('request.jwt.claim.sub','',true),
                set_config('request.headers',$2,true)`,
        [claims, opts.headers ? JSON.stringify(opts.headers) : ""],
      );
    }

    function asStaff(client: pg.Client, org: Org) {
      return asCaller(client, "authenticated", {
        sub: org.userId,
        headers: {
          "x-asym-tenant": org.tenantId,
          "x-asym-assignment": org.membershipId,
        },
      });
    }

    async function seedClaimedAndAttached(label: string): Promise<Org> {
      const tenantId = randomUUID();
      const org: Org = {
        tenantId,
        userId: randomUUID(),
        membershipId: randomUUID(),
        siteId: randomUUID(),
        operatorId: randomUUID(),
        host: `${label}-${tenantId.slice(0, 8)}.hope-missions.org`,
        generation: 0,
      };
      orgs.push(org);
      await observer.query("begin");
      await observer.query(
        "insert into public.tenants(id,name,slug,status) values ($1,$2,$3,'active')",
        [tenantId, `Ready ${label}`, `ready-${label}-${tenantId.slice(0, 8)}`],
      );
      await observer.query("insert into auth.users(id) values ($1),($2)", [
        org.userId,
        org.operatorId,
      ]);
      await observer.query(
        "delete from authz.memberships where user_id = any($1::uuid[])",
        [[org.userId, org.operatorId]],
      );
      await observer.query(
        "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_tenant_admin,is_active) values ($1,$2,$3,'staff','development',true,true)",
        [org.membershipId, org.userId, tenantId],
      );
      await observer.query(
        "insert into authz.platform_operators(user_id,added_by,reason) values ($1,'readiness fixture','readiness fixture')",
        [org.operatorId],
      );
      await observer.query(
        "insert into public.sites(id,tenant_id,name,is_default) values ($1,$2,$3,true)",
        [org.siteId, tenantId, `Website ${label}`],
      );
      await observer.query(
        "insert into public.donor_portal_hosts(id,tenant_id) values ($1,$2)",
        [randomUUID(), tenantId],
      );
      await observer.query(
        "insert into public.donor_account_brands(tenant_id,display_name) values ($1,$2)",
        [tenantId, `Brand ${label}`],
      );
      await observer.query(
        "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'readiness fixture')",
        [tenantId],
      );
      await observer.query(
        `insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email)
         values ($1,true,true,'enc','noreply@hope-missions.org')`,
        [tenantId],
      );
      await observer.query("commit");

      await s1.query("begin");
      await asStaff(s1, org);
      const started = await s1.query(
        "select public.start_domain_verification($1,$2,$3,array['website']::text[],'production') as result",
        [tenantId, org.host, org.siteId],
      );
      await s1.query("commit");
      const attemptId = (started.rows[0]!.result as { attempt: { id: string } })
        .attempt.id;

      await s1.query("begin");
      await asCaller(s1, "service_role", {});
      const claimed = await s1.query(
        "select public.claim_verified_domain($1, null, '{\"fixture\":true}'::jsonb) as result",
        [attemptId],
      );
      await s1.query("commit");
      org.generation = (
        claimed.rows[0]!.result as { domain: { generation: number } }
      ).domain.generation;

      await s1.query("begin");
      await asCaller(s1, "authenticated", { sub: org.operatorId, aal: "aal2" });
      await s1.query("select public.record_domain_attachment($1,$2,$3)", [
        tenantId,
        org.host,
        "readiness fixture",
      ]);
      await s1.query("commit");
      return org;
    }

    async function record(
      client: pg.Client,
      org: Org,
      observations: Observation[],
      observedAt: string | null = null,
      keepOpen = false,
    ) {
      await client.query("begin");
      try {
        await asCaller(client, "service_role", {});
        await client.query(
          "select public.record_domain_check($1,$2::timestamptz,'human',$3,$4,$5::jsonb)",
          [
            org.generation,
            observedAt,
            org.userId,
            org.membershipId,
            JSON.stringify(observations),
          ],
        );
        if (!keepOpen) await client.query("commit");
      } catch (error) {
        await client.query("rollback").catch(() => {});
        throw error;
      }
    }

    function recordThroughHttps(org: Org) {
      return record(s1, org, [
        { proof_step: "control", passed: true, evidence: { matched: true } },
        { proof_step: "routing", passed: true, evidence: { aCount: 1 } },
        { proof_step: "https", passed: true, evidence: { tlsValid: true } },
      ]);
    }

    async function activate(org: Org) {
      await s1.query("begin");
      try {
        await asStaff(s1, org);
        await s1.query("select public.activate_domain($1,$2)", [
          org.tenantId,
          org.host,
        ]);
        await s1.query("commit");
      } catch (error) {
        await s1.query("rollback").catch(() => {});
        throw error;
      }
    }

    async function domainRow(org: Org) {
      const res = await observer.query<{
        sign_in_ready_at: Date | null;
        activation_proved_at: Date | null;
        state: string;
      }>(
        "select sign_in_ready_at, activation_proved_at, state from public.site_domains where tenant_id=$1 and host=$2",
        [org.tenantId, org.host],
      );
      return res.rows[0]!;
    }

    async function clock(): Promise<string> {
      const res = await observer.query<{ at: string }>(
        "select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') as at",
      );
      return res.rows[0]!.at;
    }

    it("ordered HTTPS and passing refusals permit staff activation, and the activation evidence names the refusals observation", async () => {
      const org = await seedClaimedAndAttached("ordered");
      await recordThroughHttps(org);
      await record(s1, org, [PASS_REFUSALS]);
      expect((await domainRow(org)).state).toBe("ready");
      await activate(org);
      expect((await domainRow(org)).activation_proved_at).not.toBeNull();
      const evidence = await observer.query<{
        evidence: Record<string, unknown>;
      }>(
        "select evidence from public.site_domain_proof_evidence where tenant_id=$1 and proof_step='activation'",
        [org.tenantId],
      );
      expect(evidence.rows[0]!.evidence).toHaveProperty("refusals_observed_at");
      expect(evidence.rows[0]!.evidence).not.toHaveProperty(
        "sign_in_ready_observed_at",
      );
    });

    it("a failed refusals observation clears readiness and activation fails with 23514", async () => {
      const org = await seedClaimedAndAttached("refused");
      await recordThroughHttps(org);
      await record(s1, org, [PASS_REFUSALS]);
      await record(s1, org, [FAIL_REFUSALS]);
      expect((await domainRow(org)).sign_in_ready_at).toBeNull();
      expect(await codeOf(activate(org))).toBe("23514");
      expect((await domainRow(org)).activation_proved_at).toBeNull();
    });

    it("old login-ready evidence cannot satisfy activation, even with sign_in_ready_at set and fresh", async () => {
      const org = await seedClaimedAndAttached("legacy");
      await recordThroughHttps(org);
      await observer.query(
        `insert into public.site_domain_proof_evidence(tenant_id,host,generation,proof_step,passed,observed_at,observed_by,evidence)
         values ($1,$2,$3,'sign_in_ready',true,clock_timestamp(),$4,'{"adminProbe":true}'::jsonb)`,
        [org.tenantId, org.host, org.generation, org.userId],
      );
      await observer.query(
        "update public.site_domains set sign_in_ready_at = clock_timestamp() where tenant_id=$1 and host=$2",
        [org.tenantId, org.host],
      );
      expect(await codeOf(activate(org))).toBe("23514");
      expect((await domainRow(org)).activation_proved_at).toBeNull();
    });

    it("a new login-ready observation is no longer accepted", async () => {
      const org = await seedClaimedAndAttached("nologin");
      await recordThroughHttps(org);
      expect(
        await codeOf(
          record(s1, org, [{ proof_step: "sign_in_ready", passed: true }]),
        ),
      ).toBe("22023");
    });

    it("a refusals pass that skips HTTPS fails with 23514", async () => {
      const org = await seedClaimedAndAttached("skip");
      await record(s1, org, [
        { proof_step: "control", passed: true },
        { proof_step: "routing", passed: true },
      ]);
      expect(await codeOf(record(s1, org, [PASS_REFUSALS]))).toBe("23514");
      expect(await codeOf(activate(org))).toBe("23514");
    });

    it("backdating fails with 23514: before the HTTPS observation, beyond two minutes, or before the step's last observation", async () => {
      const org = await seedClaimedAndAttached("backdate");
      await recordThroughHttps(org);
      expect(
        await codeOf(
          record(
            s1,
            org,
            [PASS_REFUSALS],
            new Date(Date.now() - 3 * 60_000).toISOString(),
          ),
        ),
      ).toBe("23514");
      const later = await clock();
      await record(s1, org, [FAIL_REFUSALS], later);
      expect(
        await codeOf(
          record(
            s1,
            org,
            [PASS_REFUSALS],
            new Date(Date.parse(later) - 1_000).toISOString(),
          ),
        ),
      ).toBe("23514");
      expect(await codeOf(activate(org))).toBe("23514");
    });

    it("an observation time more than five seconds ahead fails with 23514, and one within five seconds is recorded, readies the name at no later than the database's time and admits activation at once", async () => {
      const org = await seedClaimedAndAttached("future");
      await recordThroughHttps(org);
      const now = Date.parse(await clock());
      expect(
        await codeOf(
          record(
            s1,
            org,
            [PASS_REFUSALS],
            new Date(now + 30_000).toISOString(),
          ),
        ),
      ).toBe("23514");
      await record(
        s1,
        org,
        [PASS_REFUSALS],
        new Date(now + 2_000).toISOString(),
      );
      const ready = await observer.query<{ ahead: boolean }>(
        "select sign_in_ready_at > clock_timestamp() as ahead from public.site_domains where tenant_id=$1 and host=$2",
        [org.tenantId, org.host],
      );
      expect(ready.rows[0]!.ahead).toBe(false);
      await activate(org);
      expect((await domainRow(org)).activation_proved_at).not.toBeNull();
    });

    it("with the app clock 4 seconds ahead, a check stamped earlier that passes after a later-stamped check failed is refused, and activation fails with 23514", async () => {
      const org = await seedClaimedAndAttached("skew");
      await recordThroughHttps(org);
      const stampA = new Date(Date.parse(await clock()) + 4_000).toISOString();
      await observer.query("select pg_sleep(1)");
      const stampB = new Date(Date.parse(await clock()) + 4_000).toISOString();
      await record(s2, org, [FAIL_REFUSALS], stampB);
      expect(await codeOf(record(s1, org, [PASS_REFUSALS], stampA))).toBe(
        "23514",
      );
      expect((await domainRow(org)).sign_in_ready_at).toBeNull();
      expect(await codeOf(activate(org))).toBe("23514");
    });

    it("a pass with the same observation time as the step's last failure is refused, so a failure wins a tie, and activation fails with 23514", async () => {
      const org = await seedClaimedAndAttached("tie");
      await recordThroughHttps(org);
      const at = await clock();
      await record(s2, org, [FAIL_REFUSALS], at);
      expect(await codeOf(record(s1, org, [PASS_REFUSALS], at))).toBe("23514");
      expect((await domainRow(org)).sign_in_ready_at).toBeNull();
      expect(await codeOf(activate(org))).toBe("23514");
    });

    it("a failure with the same observation time as the step's last pass is recorded and clears readiness, and activation fails with 23514", async () => {
      const org = await seedClaimedAndAttached("tie-fail");
      await recordThroughHttps(org);
      const at = await clock();
      await record(s1, org, [PASS_REFUSALS], at);
      await record(s2, org, [FAIL_REFUSALS], at);
      expect((await domainRow(org)).sign_in_ready_at).toBeNull();
      expect(await codeOf(activate(org))).toBe("23514");
    });

    it("an older success begun in session 1 and committed after session 2 commits a newer failure is refused, and activation fails with 23514", async () => {
      const org = await seedClaimedAndAttached("race-late");
      await recordThroughHttps(org);
      const older = await clock();
      await s1.query("begin");
      await asCaller(s1, "service_role", {});
      await record(s2, org, [FAIL_REFUSALS], await clock());
      const late = await codeOf(
        s1.query(
          "select public.record_domain_check($1,$2::timestamptz,'human',$3,$4,$5::jsonb)",
          [
            org.generation,
            older,
            org.userId,
            org.membershipId,
            JSON.stringify([PASS_REFUSALS]),
          ],
        ),
      );
      await s1.query(late ? "rollback" : "commit");
      expect(late).toBe("23514");
      expect((await domainRow(org)).sign_in_ready_at).toBeNull();
      expect(await codeOf(activate(org))).toBe("23514");
    });

    it("an older success holding the row in session 1 while session 2 waits to record a newer failure leaves the failure as the latest proof", async () => {
      const org = await seedClaimedAndAttached("race-held");
      await recordThroughHttps(org);
      const older = await clock();
      await record(s1, org, [PASS_REFUSALS], older, true);
      const newer = new Date(Date.parse(older) + 1_000).toISOString();
      await observer.query("select pg_sleep(1.1)");
      const pending = codeOf(record(s2, org, [FAIL_REFUSALS], newer));
      await waitForBlocker(observer, pid2, pid1);
      await s1.query("commit");
      expect(await pending).toBeNull();
      expect((await domainRow(org)).sign_in_ready_at).toBeNull();
      expect(await codeOf(activate(org))).toBe("23514");
    });
  },
);
