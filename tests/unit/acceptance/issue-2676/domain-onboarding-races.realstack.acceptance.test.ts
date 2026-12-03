import { fixtureSessionId } from "../shared/provider-session";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import { VERIFIED_NAME_TIMEOUT_MS } from "../../../../packages/auth/verified-name";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

async function waitForBlocker(
  observer: pg.Client,
  waitingPid: number,
  blockerPid: number,
  settled: () => boolean,
  pending: Promise<unknown>,
) {
  const deadline = Date.now() + 10_000;
  while (!settled() && Date.now() < deadline) {
    const res = await observer.query<{ blockers: number[] | null }>(
      "select pg_blocking_pids($1) as blockers",
      [waitingPid],
    );
    const blockers = res.rows[0]?.blockers ?? [];
    if (blockers.includes(blockerPid)) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        pending,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 25);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(
    `expected pid ${waitingPid} to be blocked by pid ${blockerPid}`,
  );
}

interface OrgSeed {
  tenantId: string;
  userId: string;
  membershipId: string;
  siteId: string;
  homeId: string;
}

describe.skipIf(!ADMIN_URL)(
  "N5 PR 1 domain onboarding two-session concurrency races",
  () => {
    const s1 = new pg.Client({ connectionString: ADMIN_URL });
    const s2 = new pg.Client({ connectionString: ADMIN_URL });
    const observer = new pg.Client({ connectionString: ADMIN_URL });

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

    afterAll(async () => {
      await s1.end();
      await s2.end();
      await observer.end();
    });

    async function createOrg(label: string): Promise<OrgSeed> {
      const org: OrgSeed = {
        tenantId: randomUUID(),
        userId: randomUUID(),
        membershipId: randomUUID(),
        siteId: randomUUID(),
        homeId: randomUUID(),
      };
      await observer.query("begin");
      try {
        await observer.query(
          "insert into public.tenants(id,name,slug,status) values ($1,$2,$3,'active')",
          [
            org.tenantId,
            `Race ${label}`,
            `race-${label}-${org.tenantId.slice(0, 8)}`,
          ],
        );
        await observer.query("insert into auth.users(id) values ($1)", [
          org.userId,
        ]);
        await observer.query("delete from authz.memberships where user_id=$1", [
          org.userId,
        ]);
        await observer.query(
          "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_tenant_admin,is_active) values ($1,$2,$3,'staff','development',true,true)",
          [org.membershipId, org.userId, org.tenantId],
        );
        await observer.query(
          "insert into public.sites(id,tenant_id,name,is_default) values ($1,$2,$3,true)",
          [org.siteId, org.tenantId, `Default ${label}`],
        );
        await observer.query(
          "insert into public.donor_portal_hosts(id,tenant_id) values ($1,$2)",
          [org.homeId, org.tenantId],
        );
        await observer.query(
          "insert into public.donor_account_brands(tenant_id,display_name) values ($1,$2)",
          [org.tenantId, `Brand ${label}`],
        );
        await observer.query("commit");
      } catch (error) {
        await observer.query("rollback").catch(() => {});
        throw error;
      }
      return org;
    }

    async function createOperator(): Promise<string> {
      const opId = randomUUID();
      await observer.query("begin");
      try {
        await observer.query("insert into auth.users(id) values ($1)", [opId]);
        await observer.query("delete from authz.memberships where user_id=$1", [
          opId,
        ]);
        await observer.query(
          "insert into authz.platform_operators(user_id,added_by,reason) values ($1,'race fixture','race fixture')",
          [opId],
        );
        await observer.query("commit");
      } catch (error) {
        await observer.query("rollback").catch(() => {});
        throw error;
      }
      return opId;
    }

    async function cleanup(orgs: OrgSeed[], operators: string[]) {
      await Promise.allSettled([
        s1.query("rollback"),
        s2.query("rollback"),
        observer.query("rollback"),
      ]);
      const tenants = orgs.map((o) => o.tenantId);
      const users = [...orgs.map((o) => o.userId), ...operators];
      await observer.query("begin");
      try {
        if (tenants.length > 0) {
          await observer.query(
            "update public.sites set primary_domain = null where tenant_id = any($1::uuid[])",
            [tenants],
          );
          await observer.query(
            "update public.donor_portal_hosts set primary_domain = null where tenant_id = any($1::uuid[])",
            [tenants],
          );
          for (const table of [
            "private.domain_onboarding_enabled_tenants",
            "public.site_domain_proof_evidence",
            "public.site_domains",
            "public.site_domain_verification_attempts",
          ]) {
            const exists = await observer.query(
              "select to_regclass($1) as oid",
              [table],
            );
            if (exists.rows[0]?.oid) {
              await observer.query(
                `delete from ${table} where tenant_id = any($1::uuid[])`,
                [tenants],
              );
            }
          }
          await observer.query(
            "delete from public.tenant_email_settings where tenant_id = any($1::uuid[])",
            [tenants],
          );
          await observer.query(
            "delete from public.audit_logs where tenant_id = any($1::uuid[])",
            [tenants],
          );
          await observer.query(
            "delete from public.donor_account_brands where tenant_id = any($1::uuid[])",
            [tenants],
          );
          await observer.query(
            "delete from public.donor_portal_hosts where tenant_id = any($1::uuid[])",
            [tenants],
          );
          await observer.query(
            "delete from public.sites where tenant_id = any($1::uuid[])",
            [tenants],
          );
        }
        if (users.length > 0) {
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
        }
        if (tenants.length > 0) {
          await observer.query(
            "delete from private.staff_session_proofs where tenant_id=any($1::uuid[])",
            [tenants],
          );
          await observer.query(
            "delete from public.tenants where id = any($1::uuid[])",
            [tenants],
          );
        }
        if (users.length > 0) {
          await observer.query(
            "delete from auth.users where id = any($1::uuid[])",
            [users],
          );
        }
        await observer.query("commit");
      } catch (error) {
        await observer.query("rollback").catch(() => {});
        throw error;
      }
    }

    async function setCallerSession(
      client: pg.Client,
      role: string,
      opts: {
        sub?: string;
        aal?: string;
        headers?: Record<string, string>;
      },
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

    it("serializes two concurrent claims on one host so one wins with generation and audit while the loser receives neutral refusal and writes nothing", async () => {
      const orgA = await createOrg("a");
      const orgB = await createOrg("b");
      const op1 = await createOperator();
      const op2 = await createOperator();
      const raceHost = `race-${orgA.tenantId.slice(0, 8)}.hope-missions.org`;

      try {
        await observer.query("begin");
        await observer.query(
          `insert into private.domain_onboarding_enabled_tenants(tenant_id, reason)
           values ($1, 'race a'), ($2, 'race b')`,
          [orgA.tenantId, orgB.tenantId],
        );
        await observer.query("commit");

        await s1.query("begin");
        await setCallerSession(s1, "authenticated", { sub: op1, aal: "aal2" });
        const attemptA = (
          (
            await s1.query(
              `select public.start_first_domain_verification('${orgA.tenantId}','${raceHost}','${orgA.siteId}',array['website','donor_account','staff','missionary']::text[],'production','op1 race') as result`,
            )
          ).rows[0]!.result as { attempt: { id: string } }
        ).attempt.id;
        await s1.query("commit");

        await s2.query("begin");
        await setCallerSession(s2, "authenticated", { sub: op2, aal: "aal2" });
        const attemptB = (
          (
            await s2.query(
              `select public.start_first_domain_verification('${orgB.tenantId}','${raceHost}','${orgB.siteId}',array['website','donor_account','staff','missionary']::text[],'production','op2 race') as result`,
            )
          ).rows[0]!.result as { attempt: { id: string } }
        ).attempt.id;
        await s2.query("commit");

        await s1.query("begin");
        await setCallerSession(s1, "service_role", {});
        const winRes = (
          await s1.query(
            `select public.claim_verified_domain('${attemptA}', now(), '{"winner":"A"}'::jsonb) as result`,
          )
        ).rows[0]!.result as {
          claimed: boolean;
          domain: {
            tenant_id: string;
            generation: number;
            claim_attempt_id: string;
          };
        };
        expect(winRes.claimed).toBe(true);
        expect(winRes.domain.tenant_id).toBe(orgA.tenantId);
        expect(winRes.domain.claim_attempt_id).toBe(attemptA);

        await s2.query("begin");
        await setCallerSession(s2, "service_role", {});
        let s2Done = false;
        let s2Outcome: Record<string, unknown> | undefined;
        let s2Err: unknown;
        const s2Pending = s2
          .query(
            `select public.claim_verified_domain('${attemptB}', now(), '{"loser":"B"}'::jsonb) as result`,
          )
          .then(
            (r) => {
              s2Done = true;
              s2Outcome = r.rows[0]!.result as Record<string, unknown>;
            },
            (e: unknown) => {
              s2Done = true;
              s2Err = e;
            },
          );

        await waitForBlocker(observer, pid2, pid1, () => s2Done, s2Pending);
        await s1.query("commit");
        await s2Pending;
        if (s2Err) throw s2Err;
        await s2.query("commit");

        expect(s2Outcome).toEqual({
          claimed: false,
          code: "DOMAIN_UNAVAILABLE",
          tenant_id: orgB.tenantId,
        });

        const stored = await observer.query(
          "select tenant_id, claim_attempt_id from public.site_domains where host = $1",
          [raceHost],
        );
        expect(stored.rows).toEqual([
          { tenant_id: orgA.tenantId, claim_attempt_id: attemptA },
        ]);

        const attemptBAfter = await observer.query(
          "select attempt_status, consumed_at from public.site_domain_verification_attempts where id = $1",
          [attemptB],
        );
        expect(attemptBAfter.rows[0]).toEqual({
          attempt_status: "pending",
          consumed_at: null,
        });

        const auditsB = await observer.query(
          "select count(*)::int as n from public.audit_logs where tenant_id = $1 and action = 'site_domain_claimed'",
          [orgB.tenantId],
        );
        expect(auditsB.rows[0]!.n).toBe(0);
      } finally {
        await cleanup([orgA, orgB], [op1, op2]);
      }
    });

    it("refuses a claim with 42501 and leaves the challenge unconsumed when starter loses sites.manage, operator is removed, or tenant is suspended concurrently", async () => {
      const orgDemote = await createOrg("demote");
      const orgSuspend = await createOrg("suspend");
      const orgOp = await createOrg("oprm");
      const op = await createOperator();

      try {
        await observer.query("begin");
        await observer.query(
          `insert into private.domain_onboarding_enabled_tenants(tenant_id, reason)
           values ($1, 'race demote'), ($2, 'race suspend'), ($3, 'race op')`,
          [orgDemote.tenantId, orgSuspend.tenantId, orgOp.tenantId],
        );
        await observer.query("commit");

        const makeHumanAttempt = async (org: OrgSeed, label: string) => {
          const host = `${label}-${org.tenantId.slice(0, 8)}.hope-missions.org`;
          await s1.query("begin");
          await setCallerSession(s1, "authenticated", {
            sub: org.userId,
            headers: {
              "x-asym-tenant": org.tenantId,
              "x-asym-assignment": org.membershipId,
            },
          });
          const attemptId = (
            (
              await s1.query(
                `select public.start_domain_verification('${org.tenantId}','${host}','${org.siteId}',array['website']::text[],'production') as result`,
              )
            ).rows[0]!.result as { attempt: { id: string } }
          ).attempt.id;
          await s1.query("commit");
          return { attemptId, host };
        };

        const demoteCase = await makeHumanAttempt(orgDemote, "dem");
        await s2.query("begin");
        await s2.query(
          "update authz.memberships set is_tenant_admin = false where id = $1",
          [orgDemote.membershipId],
        );
        await s1.query("begin");
        await setCallerSession(s1, "service_role", {});
        let done1 = false;
        let err1: { code?: string } | undefined;
        const pending1 = s1
          .query(
            `select public.claim_verified_domain('${demoteCase.attemptId}', now(), '{}'::jsonb)`,
          )
          .then(
            () => {
              done1 = true;
            },
            (e: { code?: string }) => {
              done1 = true;
              err1 = e;
            },
          );
        await waitForBlocker(observer, pid1, pid2, () => done1, pending1);
        await s2.query("commit");
        await pending1;
        await s1.query("rollback").catch(() => {});
        expect(err1?.code).toBe("42501");

        const demoteDomains = await observer.query(
          "select count(*)::int as n from public.site_domains where host = $1",
          [demoteCase.host],
        );
        expect(demoteDomains.rows[0]!.n).toBe(0);
        const demoteAttempt = await observer.query(
          "select attempt_status, consumed_at from public.site_domain_verification_attempts where id = $1",
          [demoteCase.attemptId],
        );
        expect(demoteAttempt.rows[0]).toEqual({
          attempt_status: "pending",
          consumed_at: null,
        });

        const suspendCase = await makeHumanAttempt(orgSuspend, "sus");
        await s2.query("begin");
        await s2.query(
          "update public.tenants set status = 'suspended' where id = $1",
          [orgSuspend.tenantId],
        );
        await s1.query("begin");
        await setCallerSession(s1, "service_role", {});
        let done2 = false;
        let err2: { code?: string } | undefined;
        const pending2 = s1
          .query(
            `select public.claim_verified_domain('${suspendCase.attemptId}', now(), '{}'::jsonb)`,
          )
          .then(
            () => {
              done2 = true;
            },
            (e: { code?: string }) => {
              done2 = true;
              err2 = e;
            },
          );
        await waitForBlocker(observer, pid1, pid2, () => done2, pending2);
        await s2.query("commit");
        await pending2;
        await s1.query("rollback").catch(() => {});
        expect(err2?.code).toBe("42501");
        expect(
          (
            await observer.query(
              "select count(*)::int as n from public.site_domains where host = $1",
              [suspendCase.host],
            )
          ).rows[0]!.n,
        ).toBe(0);
        expect(
          (
            await observer.query(
              "select attempt_status, consumed_at from public.site_domain_verification_attempts where id = $1",
              [suspendCase.attemptId],
            )
          ).rows[0],
        ).toEqual({ attempt_status: "pending", consumed_at: null });

        const opHost = `oprm-${orgOp.tenantId.slice(0, 8)}.hope-missions.org`;
        await s1.query("begin");
        await setCallerSession(s1, "authenticated", { sub: op, aal: "aal2" });
        const opAttemptId = (
          (
            await s1.query(
              `select public.start_first_domain_verification('${orgOp.tenantId}','${opHost}','${orgOp.siteId}',array['website','donor_account','staff','missionary']::text[],'production','op removal race') as result`,
            )
          ).rows[0]!.result as { attempt: { id: string } }
        ).attempt.id;
        await s1.query("commit");

        await s2.query("begin");
        await s2.query(
          "delete from authz.platform_operators where user_id = $1",
          [op],
        );
        await s1.query("begin");
        await setCallerSession(s1, "service_role", {});
        let done3 = false;
        let err3: { code?: string } | undefined;
        const pending3 = s1
          .query(
            `select public.claim_verified_domain('${opAttemptId}', now(), '{}'::jsonb)`,
          )
          .then(
            () => {
              done3 = true;
            },
            (e: { code?: string }) => {
              done3 = true;
              err3 = e;
            },
          );
        await waitForBlocker(observer, pid1, pid2, () => done3, pending3);
        await s2.query("commit");
        await pending3;
        await s1.query("rollback").catch(() => {});
        expect(err3?.code).toBe("42501");
        expect(
          (
            await observer.query(
              "select count(*)::int as n from public.site_domains where host = $1",
              [opHost],
            )
          ).rows[0]!.n,
        ).toBe(0);
        expect(
          (
            await observer.query(
              "select attempt_status, consumed_at from public.site_domain_verification_attempts where id = $1",
              [opAttemptId],
            )
          ).rows[0],
        ).toEqual({ attempt_status: "pending", consumed_at: null });
      } finally {
        await cleanup([orgDemote, orgSuspend, orgOp], [op]);
      }
    });

    it("refuses human and operator commands with 42501 under concurrent capability revocation, tenant suspension, or operator removal", async () => {
      const orgH1 = await createOrg("h1");
      const orgH2 = await createOrg("h2");
      const orgH3 = await createOrg("h3");
      const orgOp1 = await createOrg("op1");
      const orgOp2 = await createOrg("op2");
      const op1 = await createOperator();
      const op2 = await createOperator();

      try {
        const readyHost1 = `ready1-${orgH1.tenantId.slice(0, 8)}.hope-missions.org`;
        const readyHost2 = `ready2-${orgH2.tenantId.slice(0, 8)}.hope-missions.org`;
        const claimedOpHost = `att-${orgOp1.tenantId.slice(0, 8)}.hope-missions.org`;
        const readyOpHost = `fh-${orgOp2.tenantId.slice(0, 8)}.hope-missions.org`;

        await observer.query("begin");
        await observer.query(
          `insert into private.domain_onboarding_enabled_tenants(tenant_id, reason)
           values ($1, 'race h1'), ($2, 'race h2'), ($3, 'race h3'), ($4, 'race op1'), ($5, 'race op2')`,
          [
            orgH1.tenantId,
            orgH2.tenantId,
            orgH3.tenantId,
            orgOp1.tenantId,
            orgOp2.tenantId,
          ],
        );
        await observer.query(
          `insert into public.site_domains(host,tenant_id,site_id,surfaces,expected_project,control_proved_at,attached_at,routing_proved_at,https_proved_at,sign_in_ready_at)
           values ($1,$2,$3,array['website','donor_account','staff','missionary']::text[],'donor',now(),now(),now(),now(),now()),
                  ($4,$5,$6,array['website','donor_account','staff','missionary']::text[],'donor',now(),now(),now(),now(),now()),
                  ($7,$8,$9,array['website','donor_account','staff','missionary']::text[],'donor',now(),now(),now(),now(),now())`,
          [
            readyHost1,
            orgH1.tenantId,
            orgH1.siteId,
            readyHost2,
            orgH2.tenantId,
            orgH2.siteId,
            readyOpHost,
            orgOp2.tenantId,
            orgOp2.siteId,
          ],
        );
        await observer.query(
          `insert into public.site_domains(host,tenant_id,site_id,surfaces,expected_project,control_proved_at)
           values ($1,$2,$3,array['website']::text[],'donor',now())`,
          [claimedOpHost, orgOp1.tenantId, orgOp1.siteId],
        );
        await observer.query(
          `insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email)
           values ($1,true,true,'enc','noreply@hope-missions.org')`,
          [orgH1.tenantId],
        );
        const h1Gen = (
          await observer.query(
            "select generation from public.site_domains where tenant_id = $1 and host = $2",
            [orgH1.tenantId, readyHost1],
          )
        ).rows[0]!.generation as number;
        await observer.query(
          `insert into public.site_domain_proof_evidence(tenant_id,host,generation,proof_step,observed_at,observed_by,evidence)
           values ($1,$2,$3,'routing',now(),$4,'{}'::jsonb),
                  ($1,$2,$3,'https',now(),$4,'{}'::jsonb),
                  ($1,$2,$3,'sign_in_ready',now(),$4,'{}'::jsonb)`,
          [orgH1.tenantId, readyHost1, h1Gen, orgH1.userId],
        );
        await observer.query("commit");

        await s2.query("begin");
        await s2.query(
          "update authz.memberships set is_tenant_admin = false where id = $1",
          [orgH1.membershipId],
        );
        await s1.query("begin");
        await setCallerSession(s1, "authenticated", {
          sub: orgH1.userId,
          headers: {
            "x-asym-tenant": orgH1.tenantId,
            "x-asym-assignment": orgH1.membershipId,
          },
        });
        let doneAct = false;
        let errAct: { code?: string } | undefined;
        const pAct = s1
          .query(
            `select public.activate_domain('${orgH1.tenantId}','${readyHost1}')`,
          )
          .then(
            () => {
              doneAct = true;
            },
            (e: { code?: string }) => {
              doneAct = true;
              errAct = e;
            },
          );
        await waitForBlocker(observer, pid1, pid2, () => doneAct, pAct);
        await s2.query("commit");
        await pAct;
        await s1.query("rollback").catch(() => {});
        expect(errAct?.code).toBe("42501");
        expect(
          (
            await observer.query(
              "select state from public.site_domains where host = $1",
              [readyHost1],
            )
          ).rows[0]!.state,
        ).toBe("ready");

        await s2.query("begin");
        await s2.query(
          "update public.tenants set status = 'suspended' where id = $1",
          [orgH2.tenantId],
        );
        await s1.query("begin");
        await setCallerSession(s1, "authenticated", {
          sub: orgH2.userId,
          headers: {
            "x-asym-tenant": orgH2.tenantId,
            "x-asym-assignment": orgH2.membershipId,
          },
        });
        let doneHome = false;
        let errHome: { code?: string } | undefined;
        const pHome = s1
          .query(
            `select public.designate_home('${orgH2.tenantId}','${readyHost2}')`,
          )
          .then(
            () => {
              doneHome = true;
            },
            (e: { code?: string }) => {
              doneHome = true;
              errHome = e;
            },
          );
        await waitForBlocker(observer, pid1, pid2, () => doneHome, pHome);
        await s2.query("commit");
        await pHome;
        await s1.query("rollback").catch(() => {});
        expect(errHome?.code).toBe("42501");
        expect(
          (
            await observer.query(
              "select primary_domain from public.donor_portal_hosts where tenant_id = $1",
              [orgH2.tenantId],
            )
          ).rows[0]!.primary_domain,
        ).toBeNull();

        await s2.query("begin");
        await s2.query(
          "update authz.memberships set is_tenant_admin = false where id = $1",
          [orgH3.membershipId],
        );
        await s1.query("begin");
        await setCallerSession(s1, "authenticated", {
          sub: orgH3.userId,
          headers: {
            "x-asym-tenant": orgH3.tenantId,
            "x-asym-assignment": orgH3.membershipId,
          },
        });
        let doneStart = false;
        let errStart: { code?: string } | undefined;
        const pStart = s1
          .query(
            `select public.start_domain_verification('${orgH3.tenantId}','new-${orgH3.tenantId.slice(0, 8)}.hope-missions.org','${orgH3.siteId}',array['website']::text[],'production')`,
          )
          .then(
            () => {
              doneStart = true;
            },
            (e: { code?: string }) => {
              doneStart = true;
              errStart = e;
            },
          );
        await waitForBlocker(observer, pid1, pid2, () => doneStart, pStart);
        await s2.query("commit");
        await pStart;
        await s1.query("rollback").catch(() => {});
        expect(errStart?.code).toBe("42501");
        expect(
          (
            await observer.query(
              "select count(*)::int as n from public.site_domain_verification_attempts where tenant_id = $1",
              [orgH3.tenantId],
            )
          ).rows[0]!.n,
        ).toBe(0);

        await s2.query("begin");
        await s2.query(
          "delete from authz.platform_operators where user_id = $1",
          [op1],
        );
        await s1.query("begin");
        await setCallerSession(s1, "authenticated", { sub: op1, aal: "aal2" });
        let doneAtt = false;
        let errAtt: { code?: string } | undefined;
        const pAtt = s1
          .query(
            `select public.record_domain_attachment('${orgOp1.tenantId}','${claimedOpHost}','race attach')`,
          )
          .then(
            () => {
              doneAtt = true;
            },
            (e: { code?: string }) => {
              doneAtt = true;
              errAtt = e;
            },
          );
        await waitForBlocker(observer, pid1, pid2, () => doneAtt, pAtt);
        await s2.query("commit");
        await pAtt;
        await s1.query("rollback").catch(() => {});
        expect(errAtt?.code).toBe("42501");
        expect(
          (
            await observer.query(
              "select attached_at from public.site_domains where host = $1",
              [claimedOpHost],
            )
          ).rows[0]!.attached_at,
        ).toBeNull();

        await s2.query("begin");
        await s2.query(
          "delete from authz.platform_operators where user_id = $1",
          [op2],
        );
        await s1.query("begin");
        await setCallerSession(s1, "authenticated", { sub: op2, aal: "aal2" });
        let doneFh = false;
        let errFh: { code?: string } | undefined;
        const pFh = s1
          .query(
            `select public.designate_first_home('${orgOp2.tenantId}','${readyOpHost}','race first home')`,
          )
          .then(
            () => {
              doneFh = true;
            },
            (e: { code?: string }) => {
              doneFh = true;
              errFh = e;
            },
          );
        await waitForBlocker(observer, pid1, pid2, () => doneFh, pFh);
        await s2.query("commit");
        await pFh;
        await s1.query("rollback").catch(() => {});
        expect(errFh?.code).toBe("42501");
        expect(
          (
            await observer.query(
              "select primary_domain from public.donor_portal_hosts where tenant_id = $1",
              [orgOp2.tenantId],
            )
          ).rows[0]!.primary_domain,
        ).toBeNull();
      } finally {
        await cleanup([orgH1, orgH2, orgH3, orgOp1, orgOp2], [op1, op2]);
      }
    });

    it("R8: runs claim race and authority/suspension/operator-removal races in the reverse lock-acquisition order (B wins claim; command locks before revoker)", async () => {
      const orgA = await createOrg("r8a");
      const orgB = await createOrg("r8b");
      const orgRev = await createOrg("r8rev");
      const orgSus = await createOrg("r8sus");
      const orgOp = await createOrg("r8op");
      const op1 = await createOperator();
      const op2 = await createOperator();
      const opRev = await createOperator();

      try {
        await observer.query("begin");
        await observer.query(
          `insert into private.domain_onboarding_enabled_tenants(tenant_id, reason)
           values ($1, 'r8 a'), ($2, 'r8 b'), ($3, 'r8 op')`,
          [orgA.tenantId, orgB.tenantId, orgOp.tenantId],
        );
        await observer.query("commit");

        const raceHost = `r8-rev-${orgB.tenantId.slice(0, 8)}.hope-missions.org`;

        await s1.query("begin");
        await setCallerSession(s1, "authenticated", { sub: op1, aal: "aal2" });
        const attemptA = (
          (
            await s1.query(
              `select public.start_first_domain_verification('${orgA.tenantId}','${raceHost}','${orgA.siteId}',array['website','donor_account','staff','missionary']::text[],'production','r8 op1') as result`,
            )
          ).rows[0]!.result as { attempt: { id: string } }
        ).attempt.id;
        await s1.query("commit");

        await s2.query("begin");
        await setCallerSession(s2, "authenticated", { sub: op2, aal: "aal2" });
        const attemptB = (
          (
            await s2.query(
              `select public.start_first_domain_verification('${orgB.tenantId}','${raceHost}','${orgB.siteId}',array['website','donor_account','staff','missionary']::text[],'production','r8 op2') as result`,
            )
          ).rows[0]!.result as { attempt: { id: string } }
        ).attempt.id;
        await s2.query("commit");

        await s2.query("begin");
        await setCallerSession(s2, "service_role", {});
        const winB = (
          await s2.query(
            `select public.claim_verified_domain('${attemptB}', null, '{"winner":"B"}'::jsonb) as result`,
          )
        ).rows[0]!.result as {
          claimed: boolean;
          domain: { tenant_id: string };
        };
        expect(winB.claimed).toBe(true);
        expect(winB.domain.tenant_id).toBe(orgB.tenantId);

        await s1.query("begin");
        await setCallerSession(s1, "service_role", {});
        let s1Done = false;
        let s1Outcome: Record<string, unknown> | undefined;
        let s1Err: unknown;
        const s1Pending = s1
          .query(
            `select public.claim_verified_domain('${attemptA}', null, '{"loser":"A"}'::jsonb) as result`,
          )
          .then(
            (r) => {
              s1Done = true;
              s1Outcome = r.rows[0]!.result as Record<string, unknown>;
            },
            (e: unknown) => {
              s1Done = true;
              s1Err = e;
            },
          );
        await waitForBlocker(observer, pid1, pid2, () => s1Done, s1Pending);
        await s2.query("commit");
        await s1Pending;
        if (s1Err) throw s1Err;
        await s1.query("commit");
        expect(s1Outcome).toEqual({
          claimed: false,
          code: "DOMAIN_UNAVAILABLE",
          tenant_id: orgA.tenantId,
        });

        await observer.query("begin");
        await observer.query(
          `insert into private.domain_onboarding_enabled_tenants(tenant_id, reason)
           values ($1, 'r8 rev'), ($2, 'r8 sus')`,
          [orgRev.tenantId, orgSus.tenantId],
        );
        await observer.query("commit");

        const revHost = `r8-dem-${orgRev.tenantId.slice(0, 8)}.hope-missions.org`;
        await s1.query("begin");
        await setCallerSession(s1, "authenticated", {
          sub: orgRev.userId,
          headers: {
            "x-asym-tenant": orgRev.tenantId,
            "x-asym-assignment": orgRev.membershipId,
          },
        });
        const revAttemptId = (
          (
            await s1.query(
              `select public.start_domain_verification('${orgRev.tenantId}','${revHost}','${orgRev.siteId}',array['website']::text[],'production') as result`,
            )
          ).rows[0]!.result as { attempt: { id: string } }
        ).attempt.id;
        await s1.query("commit");

        await s1.query("begin");
        await setCallerSession(s1, "service_role", {});
        const revClaim = (
          await s1.query(
            `select public.claim_verified_domain('${revAttemptId}', null, '{}'::jsonb) as result`,
          )
        ).rows[0]!.result as { claimed: boolean };
        expect(revClaim.claimed).toBe(true);

        await s2.query("begin");
        let demoteDone = false;
        let demoteErr: unknown;
        const demotePending = s2
          .query(
            "update authz.memberships set is_tenant_admin = false where id = $1",
            [orgRev.membershipId],
          )
          .then(
            () => {
              demoteDone = true;
            },
            (e: unknown) => {
              demoteDone = true;
              demoteErr = e;
            },
          );
        await waitForBlocker(
          observer,
          pid2,
          pid1,
          () => demoteDone,
          demotePending,
        );
        await s1.query("commit");
        await demotePending;
        if (demoteErr) throw demoteErr;
        await s2.query("commit");

        const susHost = `r8-sus-${orgSus.tenantId.slice(0, 8)}.hope-missions.org`;
        await s1.query("begin");
        await setCallerSession(s1, "authenticated", {
          sub: orgSus.userId,
          headers: {
            "x-asym-tenant": orgSus.tenantId,
            "x-asym-assignment": orgSus.membershipId,
          },
        });
        const susAttemptId = (
          (
            await s1.query(
              `select public.start_domain_verification('${orgSus.tenantId}','${susHost}','${orgSus.siteId}',array['website']::text[],'production') as result`,
            )
          ).rows[0]!.result as { attempt: { id: string } }
        ).attempt.id;
        await s1.query("commit");

        await s1.query("begin");
        await setCallerSession(s1, "service_role", {});
        const susClaim = (
          await s1.query(
            `select public.claim_verified_domain('${susAttemptId}', null, '{}'::jsonb) as result`,
          )
        ).rows[0]!.result as { claimed: boolean };
        expect(susClaim.claimed).toBe(true);

        await s2.query("begin");
        let suspendDone = false;
        let suspendErr: unknown;
        const suspendPending = s2
          .query(
            "update public.tenants set status = 'suspended' where id = $1",
            [orgSus.tenantId],
          )
          .then(
            () => {
              suspendDone = true;
            },
            (e: unknown) => {
              suspendDone = true;
              suspendErr = e;
            },
          );
        await waitForBlocker(
          observer,
          pid2,
          pid1,
          () => suspendDone,
          suspendPending,
        );
        await s1.query("commit");
        await suspendPending;
        if (suspendErr) throw suspendErr;
        await s2.query("commit");

        const opHost = `r8-op-${orgOp.tenantId.slice(0, 8)}.hope-missions.org`;
        await observer.query("begin");
        await observer.query(
          `insert into public.site_domains(host,tenant_id,site_id,surfaces,expected_project,control_proved_at)
           values ($1,$2,$3,array['website','donor_account','staff','missionary']::text[],'donor',now())`,
          [opHost, orgOp.tenantId, orgOp.siteId],
        );
        await observer.query("commit");

        await s1.query("begin");
        await setCallerSession(s1, "authenticated", {
          sub: opRev,
          aal: "aal2",
        });
        await s1.query(
          `select public.record_domain_attachment('${orgOp.tenantId}','${opHost}','r8 command-first attach')`,
        );

        await s2.query("begin");
        let opDelDone = false;
        let opDelErr: unknown;
        const opDelPending = s2
          .query("delete from authz.platform_operators where user_id = $1", [
            opRev,
          ])
          .then(
            () => {
              opDelDone = true;
            },
            (e: unknown) => {
              opDelDone = true;
              opDelErr = e;
            },
          );
        await waitForBlocker(
          observer,
          pid2,
          pid1,
          () => opDelDone,
          opDelPending,
        );
        await s1.query("commit");
        await opDelPending;
        if (opDelErr) throw opDelErr;
        await s2.query("commit");

        await s1.query("begin");
        await setCallerSession(s1, "authenticated", {
          sub: opRev,
          aal: "aal2",
        });
        let postDelCode: string | undefined;
        try {
          await s1.query(
            `select public.designate_first_home('${orgOp.tenantId}','${opHost}','after operator removal')`,
          );
        } catch (e) {
          postDelCode = (e as { code?: string }).code;
        }
        await s1.query("rollback");
        expect(postDelCode).toBe("42501");
      } finally {
        await cleanup([orgA, orgB, orgRev, orgSus, orgOp], [op1, op2, opRev]);
      }
    });

    it("B4: activate_domain reads clock_timestamp() after acquiring locks so proofs expiring during lock wait are refused", async () => {
      const org = await createOrg("b4-clock");
      const op = await createOperator();
      const host = `b4-clock-${org.tenantId.slice(0, 8)}.hope-missions.org`;

      try {
        await observer.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'B4 clock test')",
          [org.tenantId],
        );
        await observer.query(
          `insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email)
           values ($1,true,true,'enc','noreply@hope-missions.org')`,
          [org.tenantId],
        );

        await s1.query("begin");
        await setCallerSession(s1, "authenticated", {
          sub: org.userId,
          headers: {
            "x-asym-tenant": org.tenantId,
            "x-asym-assignment": org.membershipId,
          },
        });
        const started = await s1.query(
          `select public.start_domain_verification('${org.tenantId}','${host}','${org.siteId}',array['website','donor_account','staff','missionary']::text[],'production') as result`,
        );
        await s1.query("commit");
        const attemptId = (
          started.rows[0]!.result as { attempt: { id: string } }
        ).attempt.id;

        await s1.query("begin");
        await setCallerSession(s1, "service_role", {});
        const claimed = await s1.query(
          `select public.claim_verified_domain('${attemptId}', null, '{"b4":true}'::jsonb) as result`,
        );
        await s1.query("commit");
        const gen = (
          claimed.rows[0]!.result as { domain: { generation: number } }
        ).domain.generation;

        await s1.query("begin");
        await setCallerSession(s1, "authenticated", {
          sub: op,
          aal: "aal2",
        });
        await s1.query(
          `select public.record_domain_attachment('${org.tenantId}','${host}','B4 attach')`,
        );
        await s1.query("commit");

        await s1.query("begin");
        await setCallerSession(s1, "service_role", {});
        await s1.query(
          `select public.record_domain_check(${gen}, null, 'human', '${org.userId}', '${org.membershipId}',
             '[{"proof_step":"control","passed":true,"evidence":{"matched":true}},{"proof_step":"routing","passed":true,"evidence":{"aCount":1}},{"proof_step":"https","passed":true,"evidence":{"tlsValid":true}},{"proof_step":"sign_in_ready","passed":true,"evidence":{"staffLoginChecked":false}}]'::jsonb)`,
        );
        await s1.query("commit");

        await observer.query(
          `update public.site_domains
              set control_proved_at = clock_timestamp() - interval '9 minutes 59 seconds',
                  attached_at = clock_timestamp() - interval '9 minutes 58 seconds',
                  routing_proved_at = clock_timestamp() - interval '9 minutes 58 seconds',
                  https_proved_at = clock_timestamp() - interval '9 minutes 58 seconds',
                  sign_in_ready_at = clock_timestamp() - interval '9 minutes 58 seconds'
            where tenant_id = $1 and host = $2`,
          [org.tenantId, host],
        );
        await observer.query(
          `update public.site_domain_proof_evidence
              set observed_at = case
                when proof_step = 'control' then clock_timestamp() - interval '9 minutes 59 seconds'
                else clock_timestamp() - interval '9 minutes 58 seconds'
              end
            where tenant_id = $1 and host = $2 and generation = $3`,
          [org.tenantId, host, gen],
        );

        await s2.query("begin");
        await s2.query(
          "select 1 from public.site_domains where tenant_id = $1 and host = $2 for update",
          [org.tenantId, host],
        );

        await s1.query("begin");
        await setCallerSession(s1, "authenticated", {
          sub: org.userId,
          headers: {
            "x-asym-tenant": org.tenantId,
            "x-asym-assignment": org.membershipId,
          },
        });
        let actDone = false;
        let actErr: { code?: string; message?: string } | null = null;
        const actPending = s1
          .query(`select public.activate_domain('${org.tenantId}','${host}')`)
          .then(
            () => {
              actDone = true;
            },
            (e: unknown) => {
              actDone = true;
              actErr = e as { code?: string; message?: string };
            },
          );

        await waitForBlocker(observer, pid1, pid2, () => actDone, actPending);
        await s2.query("select pg_sleep(2.5)");
        await s2.query("commit");
        await actPending;
        await s1.query("rollback").catch(() => {});

        expect(actErr?.code).toBe("23514");
        expect(actErr?.message ?? "").toMatch(/10 minutes|fresh/i);
      } finally {
        await cleanup([org], [op]);
      }
    });

    it("G2: Up tables migration and way-back file acquire all locks NOWAIT so a live reader of site_domains completes without blocking", async () => {
      const extractLockBlock = (relPath: string): string => {
        const sql = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
        const match = /DO \$locks\$[\s\S]*?\$locks\$;/.exec(sql);
        expect(
          match,
          `missing DO $locks$ NOWAIT block in ${relPath}`,
        ).not.toBeNull();
        return match![0];
      };

      const tablesLockBlock = extractLockBlock(
        "supabase/migrations/20261201040000_n5_1_domain_onboarding_tables.sql",
      );
      const commandsLockBlock = extractLockBlock(
        "supabase/migrations/20261201040100_n5_1_domain_onboarding_commands.sql",
      );
      const rollbackLockBlock = extractLockBlock(
        "supabase/migrations/rollback_20261201040000_n5_1_domain_onboarding.sql",
      );

      expect(tablesLockBlock).toContain("NOWAIT");
      expect(commandsLockBlock).toContain("NOWAIT");
      expect(rollbackLockBlock).toContain("NOWAIT");

      const waitForRetryObservation = async (
        label: string,
        expectedNoticePrefix: string,
        settled: () => boolean,
        pending: Promise<unknown>,
      ) => {
        const observedNotices: string[] = [];
        const onNotice = (msg: { message?: string }) => {
          if (msg.message?.startsWith(expectedNoticePrefix)) {
            observedNotices.push(msg.message);
          }
        };
        s2.on("notice", onNotice);
        try {
          const deadline = Date.now() + 10_000;
          while (!settled() && Date.now() < deadline) {
            if (observedNotices.length > 0) {
              const locks = await observer.query<{
                relation: string;
                mode: string;
                granted: boolean;
              }>(
                `select c.relname as relation, l.mode, l.granted
                   from pg_catalog.pg_locks as l
                   join pg_catalog.pg_class as c on c.oid = l.relation
                  where l.pid = $1
                    and c.oid = 'public.site_domains'::regclass`,
                [pid2],
              );
              expect(
                locks.rows,
                `${label} must hold and queue zero locks on site_domains while retrying`,
              ).toEqual([]);
              return;
            }
            const activity = await observer.query<{
              wait_event: string | null;
              state: string | null;
            }>(
              "select wait_event, state from pg_catalog.pg_stat_activity where pid = $1",
              [pid2],
            );
            if (activity.rows[0]?.wait_event === "PgSleep") {
              const locks = await observer.query<{
                relation: string;
                mode: string;
                granted: boolean;
              }>(
                `select c.relname as relation, l.mode, l.granted
                   from pg_catalog.pg_locks as l
                   join pg_catalog.pg_class as c on c.oid = l.relation
                  where l.pid = $1
                    and c.oid = 'public.site_domains'::regclass`,
                [pid2],
              );
              expect(
                locks.rows,
                `${label} must hold and queue zero locks on site_domains while sleeping between NOWAIT retries`,
              ).toEqual([]);
              return;
            }
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([
                pending,
                new Promise<void>((resolve) => {
                  timer = setTimeout(resolve, 25);
                }),
              ]);
            } finally {
              clearTimeout(timer);
            }
          }
          throw new Error(
            `${label} never observed NOWAIT retry notice (${expectedNoticePrefix}) or PgSleep contention on pid ${pid2}`,
          );
        } finally {
          s2.off("notice", onNotice);
        }
      };

      try {
        for (const [label, lockBlock, noticePrefix] of [
          [
            "tables Up",
            tablesLockBlock,
            "n5_1_domain_onboarding_tables_lock_retry",
          ],
          [
            "way-back Down",
            rollbackLockBlock,
            "n5_1_domain_onboarding_down_lock_retry",
          ],
        ] as const) {
          await s1.query("begin");
          await s1.query(
            "select * from public.resolve_verified_host('g2-reader-check.hope-missions.org')",
          );

          await s2.query("begin");
          let s2Done = false;
          let s2Err: unknown;
          const s2Pending = s2.query(lockBlock).then(
            () => {
              s2Done = true;
            },
            (e: unknown) => {
              s2Done = true;
              s2Err = e;
            },
          );

          await waitForRetryObservation(
            label,
            noticePrefix,
            () => s2Done,
            s2Pending,
          );
          expect(
            s2Done,
            `${label} must retry while s1 holds site_domains`,
          ).toBe(false);

          const concurrentRead = await observer.query(
            "select * from public.resolve_verified_host('g2-observer-check.hope-missions.org')",
          );
          expect(concurrentRead.rows).toEqual([]);

          const readerSecondQuery = await s1.query(
            "select * from public.resolve_verified_host('g2-reader-second.hope-missions.org')",
          );
          expect(readerSecondQuery.rows).toEqual([]);
          await s1.query("commit");

          await s2Pending;
          if (s2Err) throw s2Err;
          await s2.query("rollback");
        }

        await s1.query("begin");
        await s1.query(
          "lock table public.field_policies in access exclusive mode",
        );

        await s2.query("begin");
        let waitDone = false;
        let waitErr: unknown;
        const waitPending = s2.query(tablesLockBlock).then(
          () => {
            waitDone = true;
          },
          (e: unknown) => {
            waitDone = true;
            waitErr = e;
          },
        );

        await waitForRetryObservation(
          "tables Up blocked on field_policies",
          "n5_1_domain_onboarding_tables_lock_retry",
          () => waitDone,
          waitPending,
        );
        expect(waitDone).toBe(false);

        const siteDomainsReadWhileWaiting = await observer.query(
          "select * from public.resolve_verified_host('g2-no-hold-while-wait.hope-missions.org')",
        );
        expect(siteDomainsReadWhileWaiting.rows).toEqual([]);

        await s1.query("commit");
        await waitPending;
        if (waitErr) throw waitErr;
        await s2.query("rollback");
      } finally {
        const cleanupResults = await Promise.allSettled([
          s1.query("rollback"),
          s2.query("rollback"),
          observer.query("rollback"),
        ]);
        const rejected = cleanupResults
          .filter((r): r is PromiseRejectedResult => r.status === "rejected")
          .map((r) => String(r.reason));
        if (rejected.length > 0) {
          throw new Error(`G2 race cleanup failed: ${rejected.join("; ")}`);
        }
      }
    });

    it("P2: after its lock block, the Down waits shorter than the resolver timeout (2s < 3s) and fails whole on a contended schema GRANT", async () => {
      const rollbackFile = path.resolve(
        process.cwd(),
        "supabase/migrations/rollback_20261201040000_n5_1_domain_onboarding.sql",
      );
      const rollbackSql = readFileSync(rollbackFile, "utf8");
      const afterLockIdx = rollbackSql.indexOf("$locks$;");
      expect(afterLockIdx).toBeGreaterThan(-1);
      const afterLocks = rollbackSql.slice(afterLockIdx + "$locks$;".length);
      const timeoutMatch =
        /SET\s+LOCAL\s+lock_timeout\s*=\s*'(\d+)(ms|s)'\s*;/i.exec(afterLocks);
      expect(
        timeoutMatch,
        "rollback file must set a shorter SET LOCAL lock_timeout after the $locks$ block",
      ).not.toBeNull();
      const timeoutMs =
        Number(timeoutMatch![1]) *
        (timeoutMatch![2]!.toLowerCase() === "s" ? 1000 : 1);
      expect(timeoutMs).toBeLessThan(VERIFIED_NAME_TIMEOUT_MS);

      const { connection, env } = psqlConnection(ADMIN_URL);
      const runRollbackWithDeadline = (
        hardLimitMs: number,
      ): Promise<{
        status: number;
        stderr: string;
        elapsedMs: number;
      }> =>
        new Promise((resolve, reject) => {
          const startedAt = Date.now();
          const child = spawn(
            "psql",
            [connection, "-X", "-v", "ON_ERROR_STOP=1", "-f", rollbackFile],
            {
              cwd: process.cwd(),
              env,
              shell: false,
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          let stderr = "";
          let settled = false;
          child.stderr?.setEncoding("utf8");
          child.stderr?.on("data", (chunk: string) => {
            stderr += chunk;
          });
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            if (child.pid !== undefined) {
              try {
                process.kill(child.pid, "SIGKILL");
              } catch {
                void 0;
              }
            }
            reject(
              new Error(
                `P2 rollback psql timed out after ${hardLimitMs}ms waiting for lock timeout; stderr: ${stderr}`,
              ),
            );
          }, hardLimitMs);
          child.on("error", (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err);
          });
          child.on("close", (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({
              status: code ?? 1,
              stderr,
              elapsedMs: Date.now() - startedAt,
            });
          });
        });

      const hasLedger = (
        await observer.query<{ present: boolean }>(
          "select pg_catalog.to_regclass('supabase_migrations.schema_migrations') is not null as present",
        )
      ).rows[0]!.present;
      let savedLaterRows: string[] = [];

      try {
        if (hasLedger) {
          savedLaterRows = (
            await observer.query<{ row_json: string }>(
              "select pg_catalog.to_jsonb(sm)::text as row_json from supabase_migrations.schema_migrations as sm where sm.version > '20261201040100' order by sm.version",
            )
          ).rows.map((r) => r.row_json);
          if (savedLaterRows.length > 0) {
            await observer.query(
              "delete from supabase_migrations.schema_migrations where version > '20261201040100'",
            );
          }
        }

        await s1.query("begin");
        await s1.query("grant usage on schema tenant_guard to authenticated");

        const outcome = await runRollbackWithDeadline(12_000);
        expect(outcome.status).not.toBe(0);
        expect(outcome.stderr).toMatch(
          /canceling statement due to lock timeout/i,
        );
        expect(outcome.elapsedMs).toBeLessThan(4_000);

        await s1.query("rollback");

        const stillIntact = (
          await observer.query<{ ok: boolean }>(
            `select pg_catalog.to_regprocedure('public.activate_domain(uuid,text)') is not null
                and pg_catalog.to_regclass('public.site_domain_verification_attempts') is not null as ok`,
          )
        ).rows[0]!.ok;
        expect(stillIntact).toBe(true);
      } finally {
        const errors: string[] = [];
        try {
          await s1.query("rollback");
        } catch (err) {
          errors.push(`s1 rollback: ${String(err)}`);
        }
        if (savedLaterRows.length > 0) {
          try {
            await observer.query(
              `insert into supabase_migrations.schema_migrations
               select (pg_catalog.jsonb_populate_record(null::supabase_migrations.schema_migrations, raw::jsonb)).*
                 from unnest($1::text[]) as raw
               on conflict (version) do nothing`,
              [savedLaterRows],
            );
          } catch (err) {
            errors.push(`restore later ledger rows: ${String(err)}`);
          }
        }
        if (errors.length > 0) {
          throw new Error(`P2 race cleanup failed: ${errors.join("; ")}`);
        }
      }
    });
  },
);
