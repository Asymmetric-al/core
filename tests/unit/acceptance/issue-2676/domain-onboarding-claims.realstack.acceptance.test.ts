import { fixtureSessionId } from "../shared/provider-session";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  test,
} from "vitest";

import { Replay } from "../issue-2674/privileges-harness";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import {
  checkMigrationOrder,
  listSourceMigrations,
} from "../../../../scripts/release/migration-heads.mjs";

import { verifyDomainProbe } from "../../../../packages/auth/domain-probe";
import { lookUpVerifiedNameSurfaces } from "../../../../packages/auth/verified-name";
import type { VerifiedNameClient } from "../../../../packages/auth/verified-name";
import { executeAdminActivateDomain } from "../../../../packages/api/src/domains/admin-routes";
import {
  RESERVED_DOMAIN_SUFFIXES,
  validateDomainHostForOnboarding,
} from "../../../../packages/api/src/domains/host-validator";
import type { DomainRpcClient } from "../../../../packages/api/src/domains/contract";
import type { DomainOnboardingPorts } from "../../../../packages/api/src/domains/ports";
import type { DomainWorkerRpcClient } from "../../../../packages/api/src/identity/domains";
import { parseOperationsNames } from "../../../../packages/env/src/operations-names";
import { resolveAsAnon, snapshot } from "./site-fixture";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";
import type { Caller } from "../issue-2675/harness";
import {
  readColumn,
  readInteger,
  readRequiredRow,
  readRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";
import { readMembershipIds } from "./membership-ids";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

function makeChallenge() {
  const hex = randomBytes(32).toString("hex");
  const token = `asym-verify=${hex}`;
  const digest = createHash("sha256").update(token, "utf-8").digest("hex");

  return { token, digestLiteral: `'\\x${digest}'::bytea` };
}

const ROLLBACK_FILE_REL =
  "supabase/migrations/rollback_20261201040000_n5_1_domain_onboarding.sql";

function readRollbackBodySql(): string {
  const filePath = path.resolve(process.cwd(), ROLLBACK_FILE_REL);
  const raw = readFileSync(filePath, "utf-8");
  const beginIdx = raw.indexOf("\nBEGIN;\n");
  const commitIdx = raw.lastIndexOf("\nCOMMIT;");

  if (beginIdx === -1 || commitIdx === -1) {
    throw new Error(`Missing BEGIN/COMMIT transaction in ${ROLLBACK_FILE_REL}`);
  }

  return raw.slice(beginIdx + "\nBEGIN;\n".length, commitIdx);
}

async function runPsqlFileWithDeadline(options: {
  databaseUrl: string;
  filePath: string;
  label: string;
  withOnErrorStopFlag?: boolean;
  timeoutMs?: number;
}): Promise<{ status: number; stdout: string; stderr: string }> {
  const { connection, env } = psqlConnection(options.databaseUrl);
  const timeoutMs = options.timeoutMs ?? 20_000;

  const args = [
    connection,
    "-X",
    ...(options.withOnErrorStopFlag === false ? [] : ["-v", "ON_ERROR_STOP=1"]),
    "-f",
    options.filePath,
  ];

  return await new Promise((resolve, reject) => {
    const child = spawn("psql", args, {
      cwd: process.cwd(),
      env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    child.stdout?.setEncoding("utf-8");
    child.stderr?.setEncoding("utf-8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const timer = setTimeout(() => {
      if (settled) {
        return;
      }

      settled = true;

      if (child.pid === undefined) {
        child.kill("SIGKILL");
      } else {
        try {
          process.kill(child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }

      reject(
        new Error(
          `psql timed out after ${timeoutMs}ms while waiting for ${options.label} (${path.basename(options.filePath)}): stderr=${stderr.trim()}`,
        ),
      );
    }, timeoutMs);

    child.on("error", (error) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      reject(
        new Error(
          `psql failed to start for ${options.label}: ${error.message}`,
        ),
      );
    });
    child.on("close", (code, signal) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      resolve({
        status: code ?? (signal ? 1 : 0),
        stdout,
        stderr,
      });
    });
  });
}

describe.skipIf(!ADMIN_URL)(
  "N5 PR 1 domain onboarding claims and proofs",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = readMembershipIds(fixtureIds());

    for (const key of [
      "UBADM",
      "mBAdm",
      "UOP",
      "siteA",
      "siteA2",
      "siteB",
      "homeA",
      "homeB",
    ]) {
      id[key] = randomUUID();
    }

    const ADM: Caller = {
      sub: "UADM",
      headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mAdm },
    };

    const DEV: Caller = {
      sub: "UDEV",
      headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mDev },
    };

    const BADM: Caller = {
      sub: "UBADM",
      headers: { "x-asym-tenant": id.TB, "x-asym-assignment": id.mBAdm! },
    };

    const OP2: Caller = { sub: "UOP", aal: "aal2" };
    const OP1: Caller = { sub: "UOP", aal: "aal1" };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function runAs(role: string, who: Caller, sql: string, keep = false) {
      await db.query("savepoint n5_call");

      try {
        const sessionId = await fixtureSessionId(
          db,
          role,
          who.sub ? id[who.sub] : null,
          who.headers?.["x-asym-tenant"],
        );

        await db.query(`set local role ${role}`);

        const claims = who.sub
          ? JSON.stringify({
              session_id: sessionId,
              sub: id[who.sub],
              role,
              ...(who.aal ? { aal: who.aal } : {}),
            })
          : "";

        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true)`,
          [claims, who.headers ? JSON.stringify(who.headers) : ""],
        );
        const result = await db.query(sql);
        await db.query("reset role");
        await db.query("select set_config('app.current_tenant_id', '', true)");

        if (keep) {
          await db.query("release savepoint n5_call");
        } else {
          await db.query("rollback to savepoint n5_call");
        }

        return {
          rows: result.rows as Record<string, unknown>[],
          code: null as string | null,
          message: "",
        };
      } catch (error) {
        await db.query("rollback to savepoint n5_call");
        const err = error as { code?: string; message?: string };

        return {
          rows: [] as Record<string, unknown>[],
          code: err.code ?? "?",
          message: err.message ?? String(error),
        };
      }
    }

    async function fixture(runCase: () => Promise<void>) {
      await db.query("begin");

      try {
        await db.query(fixtureSql(id));
        await db.query("insert into auth.users(id) values ($1),($2)", [
          id.UBADM,
          id.UOP,
        ]);
        await db.query(
          "delete from authz.memberships where user_id in ($1,$2)",
          [id.UBADM, id.UOP],
        );
        await db.query(
          "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_tenant_admin,is_active) values ($1,$2,$3,'staff','development',true,true)",
          [id.mBAdm, id.UBADM, id.TB],
        );
        await db.query(
          "insert into authz.platform_operators(user_id,added_by,reason) values ($1,'n5-1 fixture','n5-1 fixture')",
          [id.UOP],
        );
        await db.query(
          "insert into public.sites(id,tenant_id,name,is_default) values ($1,$2,'Default A',true),($3,$2,'Second A',false),($4,$5,'Default B',true)",
          [id.siteA, id.TA, id.siteA2, id.siteB, id.TB],
        );
        await db.query(
          "insert into public.donor_portal_hosts(id,tenant_id) values ($1,$2),($3,$4)",
          [id.homeA, id.TA, id.homeB, id.TB],
        );
        await db.query(
          "insert into public.donor_account_brands(tenant_id,display_name) values ($1,'Brand A'),($2,'Brand B')",
          [id.TA, id.TB],
        );
        await db.query("set constraints all immediate");

        await runCase();
      } finally {
        await db.query("rollback");
      }
    }

    it("keeps TXT attempts tenant-private, supports concurrent cross-tenant attempts, resume, supersede, cancel and expiry", () =>
      fixture(async () => {
        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'claims fixture A'),($2,'claims fixture B')",
          [id.TA, id.TB],
        );
        const sharedHost = `shared-${id.TA.slice(0, 8)}.hope-missions.org`;

        const startA = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${sharedHost}','${id.siteA}',array['website']::text[],'production') as result`,
          true,
        );

        expect(startA.code, startA.message).toBeNull();

        const resA = startA.rows[0]!.result as {
          resumed: boolean;
          attempt: Record<string, unknown>;
        };

        expect(resA.resumed).toBe(false);
        expect(resA.attempt.host).toBe(sharedHost);
        expect(resA.attempt.expected_project).toBe("donor");
        expect(resA.attempt.challenge_record_name).toBe(
          `_asym-verify.${sharedHost}`,
        );
        expect(resA.attempt.attempt_status).toBe("pending");
        const createdMs = Date.parse(String(resA.attempt.created_at));
        const expiresMs = Date.parse(String(resA.attempt.expires_at));
        expect(expiresMs - createdMs).toBe(7 * 24 * 60 * 60 * 1000);

        const startB = await runAs(
          "authenticated",
          BADM,
          `select public.start_domain_verification('${id.TB}','${sharedHost}','${id.siteB}',array['website']::text[],'production') as result`,
          true,
        );

        expect(startB.code, startB.message).toBeNull();

        const resB = startB.rows[0]!.result as {
          resumed: boolean;
          attempt: Record<string, unknown>;
        };

        expect(resB.resumed).toBe(false);
        expect(resB.attempt.id).not.toBe(resA.attempt.id);

        const claimedCount = await db.query(
          "select count(*)::int as n from public.site_domains where host = $1",
          [sharedHost],
        );

        expect(readInteger(readColumn(claimedCount.rows[0], "n"))).toBe(0);

        const readA = await runAs(
          "authenticated",
          ADM,
          `select public.read_tenant_domain_onboarding('${id.TA}') as result`,
        );

        expect(readA.code, readA.message).toBeNull();

        const onboardingA = readA.rows[0]!.result as {
          attempts: Record<string, unknown>[];
        };

        expect(onboardingA.attempts.map((a) => a.id)).toEqual([
          resA.attempt.id,
        ]);

        const crossRead = await runAs(
          "authenticated",
          ADM,
          `select public.read_tenant_domain_onboarding('${id.TB}') as result`,
        );

        expect(crossRead.code).toBe("42501");

        const crossCancel = await runAs(
          "authenticated",
          ADM,
          `select public.cancel_domain_verification('${id.TA}','${resB.attempt.id}') as result`,
        );

        expect(crossCancel.code).toBe("P0002");

        const resumeA = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${sharedHost}','${id.siteA}',array['website']::text[],'production') as result`,
          true,
        );

        expect(resumeA.code, resumeA.message).toBeNull();

        const resumedA = resumeA.rows[0]!.result as {
          resumed: boolean;
          attempt: Record<string, unknown>;
        };

        expect(resumedA.resumed).toBe(true);
        expect(resumedA.attempt.id).toBe(resA.attempt.id);
        expect(resumedA.attempt.challenge_token).toBe(
          resA.attempt.challenge_token,
        );

        const secondSiteA = readRowId(
          (
            await db.query(
              "insert into public.sites(id,tenant_id,name) values (gen_random_uuid(),$1,'Second A') returning id",
              [id.TA],
            )
          ).rows[0],
        );

        const supersedeA = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${sharedHost}','${secondSiteA}',array['website']::text[],'production') as result`,
          true,
        );

        expect(supersedeA.code, supersedeA.message).toBeNull();

        const supersededRes = supersedeA.rows[0]!.result as {
          resumed: boolean;
          attempt: Record<string, unknown>;
        };

        expect(supersededRes.resumed).toBe(false);
        expect(supersededRes.attempt.id).not.toBe(resA.attempt.id);

        const oldAttempt = await db.query(
          "select attempt_status, challenge_token from public.site_domain_verification_attempts where id = $1",
          [resA.attempt.id],
        );

        expect(oldAttempt.rows[0]).toEqual({
          attempt_status: "superseded",
          challenge_token: null,
        });

        const cancelA = await runAs(
          "authenticated",
          ADM,
          `select public.cancel_domain_verification('${id.TA}','${supersededRes.attempt.id}') as result`,
          true,
        );

        expect(cancelA.code, cancelA.message).toBeNull();
        expect(readColumn(cancelA.rows[0], "result", "attempt_status")).toBe(
          "cancelled",
        );

        const claimCancelled = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${supersededRes.attempt.id}', now(), '{"source":"test"}'::jsonb) as result`,
        );

        expect(claimCancelled.code).toBe("55000");

        await db.query(
          "update public.site_domain_verification_attempts set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where id = $1",
          [resB.attempt.id],
        );

        const claimExpired = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${resB.attempt.id}', now(), '{"source":"test"}'::jsonb) as result`,
        );

        expect(claimExpired.code).toBe("55000");
      }));

    it("refuses reserved, invalid and owner-listed operations hosts before any write", () =>
      fixture(async () => {
        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'reserved host fixture')",
          [id.TA],
        );
        await db.query(
          "insert into private.reserved_domain_hosts(host,reason) values ('ops-custom.hope-missions.org','operations host fixture')",
        );
        const before = await snapshot(db, [id.TA]);

        const refusedHosts = [
          "asymmetric.al",
          "sub.asymmetric.al",
          "foo.vercel.app",
          "x.supabase.co",
          "demo.localhost",
          "a.example",
          "a.invalid",
          "a.test",
          "a.local",
          "a.internal",
          "a.arpa",
          "127.0.0.1",
          "*.ministry.org",
          "https://hope-missions.org",
          "hope-missions.org:443",
          "UPPER.hope-missions.org",
          "ops-custom.hope-missions.org",
          "sub.ops-custom.hope-missions.org",
        ];

        for (const badHost of refusedHosts) {
          const human = await runAs(
            "authenticated",
            ADM,
            `select public.start_domain_verification('${id.TA}','${badHost}','${id.siteA}',array['website']::text[],'production') as result`,
          );

          expect(human.code, `human ${badHost}: ${human.message}`).toBe(
            "22023",
          );

          const op = await runAs(
            "authenticated",
            OP2,
            `select public.start_first_domain_verification('${id.TA}','${badHost}','${id.siteA}',array['website']::text[],'production','initial setup') as result`,
          );

          expect(op.code, `operator ${badHost}: ${op.message}`).toBe("22023");
        }

        await expect(snapshot(db, [id.TA])).resolves.toEqual(before);

        const attempts = await db.query(
          "select count(*)::int as n from public.site_domain_verification_attempts where tenant_id = $1",
          [id.TA],
        );

        expect(readInteger(readColumn(attempts.rows[0], "n"))).toBe(0);
      }));

    it("keeps site_domains and its sequence owner-only, locks worker RPCs to service_role, and takes no host or tenant args on worker wrappers", () =>
      fixture(async () => {
        const writePrivs = await db.query(
          `select role_name, privilege
           from unnest(array['public','anon','authenticated','service_role','tenant_guard']) role_name
           cross join unnest(array['INSERT','UPDATE','DELETE','TRUNCATE']) privilege
          where has_table_privilege(role_name,'public.site_domains',privilege)
             or (privilege in ('INSERT','UPDATE') and has_any_column_privilege(role_name,'public.site_domains',privilege))`,
        );

        expect(writePrivs.rows).toEqual([]);

        const seqPrivs = await db.query(
          `select role_name, privilege
           from unnest(array['public','anon','authenticated','service_role','tenant_guard']) role_name
           cross join unnest(array['USAGE','SELECT','UPDATE']) privilege
          where has_sequence_privilege(role_name,'public.site_domains_generation_seq',privilege)`,
        );

        expect(seqPrivs.rows).toEqual([]);

        for (const role of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ]) {
          const setval = await runAs(
            role,
            role === "authenticated" ? ADM : {},
            "select setval('public.site_domains_generation_seq', 999999)",
          );

          expect(setval.code, `${role} setval`).toBe("42501");

          const ins = await runAs(
            role,
            role === "authenticated" ? ADM : {},
            `insert into public.site_domains(host,tenant_id,site_id,surfaces,expected_project,control_proved_at) values ('forged.hope-missions.org','${id.TA}','${id.siteA}',array['website'],'donor',now())`,
          );

          expect(ins.code, `${role} insert site_domains`).toBe("42501");
        }

        for (const role of ["anon", "authenticated"]) {
          const claimCall = await runAs(
            role,
            role === "authenticated" ? ADM : {},
            `select public.claim_verified_domain('${randomUUID()}', now(), '{}'::jsonb)`,
          );

          expect(claimCall.code, `${role} claim_verified_domain`).toBe("42501");

          const proofCall = await runAs(
            role,
            role === "authenticated" ? ADM : {},
            `select public.record_domain_check(1, now(), 'human', '${id.UADM}', '${id.mAdm}', '[{"proof_step":"routing","passed":true,"evidence":{}}]'::jsonb)`,
          );

          expect(proofCall.code, `${role} record_domain_check`).toBe("42501");
        }

        const wrapperArgs = await db.query(
          `select p.proname, pg_get_function_identity_arguments(p.oid) as args
           from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public'
            and p.proname in ('claim_verified_domain','record_domain_check')
          order by 1`,
        );

        expect(wrapperArgs.rows).toEqual([
          {
            proname: "claim_verified_domain",
            args: "p_attempt_id uuid, p_observed_at timestamp with time zone, p_evidence jsonb",
          },
          {
            proname: "record_domain_check",
            args: "p_generation bigint, p_observed_at timestamp with time zone, p_observed_by_kind text, p_observed_by uuid, p_observed_assignment_id uuid, p_observations jsonb",
          },
        ]);

        for (const row of wrapperArgs.rows) {
          expect(String(row.args).toLowerCase()).not.toContain("tenant");
          expect(String(row.args).toLowerCase()).not.toContain("host");
        }

        const nonOperator = await runAs(
          "authenticated",
          ADM,
          `select public.read_operator_domain_onboarding('${id.TA}')`,
        );

        expect(nonOperator.code).toBe("42501");

        const aal1Operator = await runAs(
          "authenticated",
          OP1,
          `select public.read_operator_domain_onboarding('${id.TA}')`,
        );

        expect(aal1Operator.code).toBe("42501");

        const nonSitesStaff = await runAs(
          "authenticated",
          DEV,
          `select public.read_tenant_domain_onboarding('${id.TA}')`,
        );

        expect(nonSitesStaff.code).toBe("42501");
      }));

    it("completes the fresh provisioned-tenant journey from empty lookup through proofs 1-6, a refused first-home designation, mail check and activation of a website-only name", () =>
      fixture(async () => {
        const slug = `fresh-${id.TA.slice(0, 8)}`;

        const provision = await runAs(
          "authenticated",
          OP2,
          `select public.provision_tenant('key-${slug}','Fresh Ministry','${slug}','first-admin@hope-missions.org','development','new org setup') as result`,
          true,
        );

        expect(provision.code, provision.message).toBeNull();
        const provisioned = provision.rows[0]!.result as { tenant_id: string };
        const freshTenant = provisioned.tenant_id;

        const defaultSiteRow = await db.query(
          "select id, primary_domain from public.sites where tenant_id = $1 and is_default",
          [freshTenant],
        );

        const freshSite = readRowId(defaultSiteRow.rows[0]);
        expect(readColumn(defaultSiteRow.rows[0], "primary_domain")).toBeNull();

        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'fresh tenant journey open'),($2,'TA open for cross-tenant attach P0002 check')",
          [freshTenant, id.TA],
        );

        const primaryHost = `ministry-${id.TA.slice(0, 8)}.hope-missions.org`;
        const secondaryHost = `www.ministry-${id.TA.slice(0, 8)}.hope-missions.org`;
        await expect(resolveAsAnon(db, primaryHost)).resolves.toEqual([]);

        const blankReason = await runAs(
          "authenticated",
          OP2,
          `select public.start_first_domain_verification('${freshTenant}','${primaryHost}','${freshSite}',array['website']::text[],'production','   \u200B  ') as result`,
        );

        expect(blankReason.code).toBe("22023");

        const opStart = await runAs(
          "authenticated",
          OP2,
          `select public.start_first_domain_verification('${freshTenant}','${primaryHost}','${freshSite}',array['website']::text[],'production','First home domain setup') as result`,
          true,
        );

        expect(opStart.code, opStart.message).toBeNull();

        const attempt1 = (
          opStart.rows[0]!.result as { attempt: Record<string, unknown> }
        ).attempt;

        const backdatedClaim = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${attempt1.id}', '${attempt1.created_at}'::timestamptz - interval '1 minute', '{}'::jsonb) as result`,
        );

        expect(backdatedClaim.code).toBe("23514");

        const claim1 = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${attempt1.id}', now(), '{"txt":"matched"}'::jsonb) as result`,
          true,
        );

        expect(claim1.code, claim1.message).toBeNull();

        const claim1Body = claim1.rows[0]!.result as {
          claimed: boolean;
          domain: {
            host: string;
            generation: number;
            state: string;
            claim_attempt_id: string;
            control_proved_at: string;
          };
        };

        expect(claim1Body.claimed).toBe(true);
        expect(claim1Body.domain.state).toBe("claimed");
        expect(claim1Body.domain.claim_attempt_id).toBe(attempt1.id);
        const gen1 = claim1Body.domain.generation;

        const replayClaim = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${attempt1.id}', now(), '{}'::jsonb) as result`,
        );

        expect(replayClaim.code).toBe("55000");

        const skipRouting = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen1},now(),'operator','${id.UOP}',null,'[{"proof_step":"routing","passed":true,"evidence":{}}]'::jsonb)`,
        );

        expect(skipRouting.code).toBe("23514");

        const wrongTenantAttach = await runAs(
          "authenticated",
          OP2,
          `select public.record_domain_attachment('${id.TA}','${primaryHost}','wrong tenant')`,
        );

        expect(wrongTenantAttach.code).toBe("P0002");

        const attach1 = await runAs(
          "authenticated",
          OP2,
          `select public.record_domain_attachment('${freshTenant}','${primaryHost}','Attached manually to donor project') as result`,
          true,
        );

        expect(attach1.code, attach1.message).toBeNull();

        const attachedRow = attach1.rows[0]!.result as {
          attached_at: string;
          attached_by: string;
        };

        expect(attachedRow.attached_by).toBe(id.UOP);

        const repeatAttach = await runAs(
          "authenticated",
          OP2,
          `select public.record_domain_attachment('${freshTenant}','${primaryHost}','repeat')`,
        );

        expect(repeatAttach.code).toBe("55000");

        const backdatedRouting = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen1},'${attachedRow.attached_at}'::timestamptz - interval '1 second','operator','${id.UOP}',null,'[{"proof_step":"routing","passed":true,"evidence":{}}]'::jsonb)`,
        );

        expect(backdatedRouting.code).toBe("23514");

        const skipHttps = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen1},now(),'operator','${id.UOP}',null,'[{"proof_step":"https","passed":true,"evidence":{}}]'::jsonb)`,
        );

        expect(skipHttps.code).toBe("23514");

        const p3 = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen1},null,'operator','${id.UOP}',null,'[{"proof_step":"routing","passed":true,"evidence":{"attachmentSource":"operator_recorded"}}]'::jsonb) as result`,
          true,
        );

        expect(p3.code, p3.message).toBeNull();

        const p4 = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen1},null,'operator','${id.UOP}',null,'[{"proof_step":"https","passed":true,"evidence":{"tls":"valid"}}]'::jsonb) as result`,
          true,
        );

        expect(p4.code, p4.message).toBeNull();

        const homeBeforeReady = await runAs(
          "authenticated",
          OP2,
          `select public.designate_first_home('${freshTenant}','${primaryHost}','too early')`,
        );

        expect(homeBeforeReady.code).toBe("42501");

        const p5 = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen1},null,'operator','${id.UOP}',null,'[{"proof_step":"refusals","passed":true,"evidence":{"probe":"ok"}}]'::jsonb) as result`,
          true,
        );

        expect(p5.code, p5.message).toBeNull();
        expect(
          (p5.rows[0]!.result as { domain: { state: string } }).domain.state,
        ).toBe("ready");

        const recheckBackdated = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen1},'${attachedRow.attached_at}'::timestamptz - interval '1 second','operator','${id.UOP}',null,'[{"proof_step":"routing","passed":true,"evidence":{}}]'::jsonb)`,
        );

        expect(recheckBackdated.code).toBe("23514");

        const firstHome = await runAs(
          "authenticated",
          OP2,
          `select public.designate_first_home('${freshTenant}','${primaryHost}','Initial tenant home') as result`,
        );

        expect(firstHome.code).toBe("42501");
        expect(
          readColumn(
            (
              await db.query(
                "select primary_domain from public.donor_portal_hosts where tenant_id = $1",
                [freshTenant],
              )
            ).rows[0],
            "primary_domain",
          ),
        ).toBeNull();

        await expect(resolveAsAnon(db, primaryHost)).resolves.toMatchObject([
          {
            tenant_id: freshTenant,
            site_id: freshSite,
            generation: String(gen1),
            surfaces: ["website"],
            state: "ready",
            is_home: false,
          },
        ]);

        const realFrontClient: VerifiedNameClient = {
          rpc: (_fn, args) => ({
            abortSignal: async () => {
              const rows = await resolveAsAnon(db, args.p_host);

              return {
                data: rows.map((row) => ({
                  ...row,
                  generation: Number(row.generation),
                })),
                error: null,
              };
            },
          }),
        };

        const readyAdmission = await lookUpVerifiedNameSurfaces(
          primaryHost,
          ["website", "donor_account", "staff", "missionary"],
          realFrontClient,
        );

        expect(readyAdmission).toMatchObject({
          kind: "resolved",
          decisions: {
            website: { kind: "refused", reason: "not_ready" },
            donor_account: { kind: "refused" },
            staff: { kind: "refused" },
            missionary: { kind: "refused" },
          },
        });

        const freshAdmin = randomUUID();
        const freshAdminMembership = randomUUID();
        id.UFRESH = freshAdmin;
        await db.query("insert into auth.users(id) values ($1)", [freshAdmin]);
        await db.query("delete from authz.memberships where user_id = $1", [
          freshAdmin,
        ]);
        await db.query(
          "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_tenant_admin,is_active) values ($1,$2,$3,'staff','development',true,true)",
          [freshAdminMembership, freshAdmin, freshTenant],
        );

        const FRESH_ADM: Caller = {
          sub: "UFRESH",
          headers: {
            "x-asym-tenant": freshTenant,
            "x-asym-assignment": freshAdminMembership,
          },
        };

        const journeyProbeKey = randomBytes(32).toString("hex").slice(0, 32);

        const journeyEnv = {
          FRONT_STAMP_KEY: journeyProbeKey,
          OPERATIONS_NAMES: "ops.asymmetric.al",
        };

        const journeyAdminClient: DomainRpcClient = {
          rpc: async (fn, args = {}) => {
            if (fn === "read_tenant_domain_onboarding") {
              const res = await runAs(
                "authenticated",
                FRESH_ADM,
                `select public.read_tenant_domain_onboarding('${String(args.p_tenant_id)}') as result`,
              );

              return res.code
                ? {
                    data: null,
                    error: { code: res.code, message: res.message },
                  }
                : { data: readColumn(res.rows[0], "result"), error: null };
            }

            if (fn === "activate_domain") {
              const res = await runAs(
                "authenticated",
                FRESH_ADM,
                `select public.activate_domain('${String(args.p_tenant_id)}','${String(args.p_host)}') as result`,
                true,
              );

              return res.code
                ? {
                    data: null,
                    error: { code: res.code, message: res.message },
                  }
                : { data: readColumn(res.rows[0], "result"), error: null };
            }

            throw new Error(`unexpected admin rpc: ${fn}`);
          },
        };

        const journeyWorkerClient: DomainWorkerRpcClient = {
          rpc: async (fn, args = {}) => {
            if (fn === "issue_domain_check_start") {
              const res = await runAs(
                "service_role",
                {},
                "select to_jsonb(public.issue_domain_check_start()) #>> '{}' as result",
                true,
              );

              return res.code
                ? {
                    data: null,
                    error: { code: res.code, message: res.message },
                  }
                : { data: readColumn(res.rows[0], "result"), error: null };
            }

            if (fn === "record_domain_check") {
              const observedSql =
                args.p_observed_at === null || args.p_observed_at === undefined
                  ? "null"
                  : `'${String(args.p_observed_at)}'::timestamptz`;

              const assignSql =
                args.p_observed_assignment_id === null ||
                args.p_observed_assignment_id === undefined
                  ? "null"
                  : `'${String(args.p_observed_assignment_id)}'::uuid`;

              const obsJson = JSON.stringify(
                args.p_observations ?? [],
              ).replaceAll("'", "''");

              const res = await runAs(
                "service_role",
                {},
                `select public.record_domain_check(${Number(args.p_generation)},${observedSql},'${String(args.p_observed_by_kind)}','${String(args.p_observed_by)}',${assignSql},'${obsJson}'::jsonb) as result`,
                true,
              );

              return res.code
                ? {
                    data: null,
                    error: { code: res.code, message: res.message },
                  }
                : { data: readColumn(res.rows[0], "result"), error: null };
            }

            throw new Error(`unexpected worker rpc: ${fn}`);
          },
        };

        const journeyTxtByRecord = new Map<string, string[]>([
          [
            `_asym-verify.${primaryHost}`,
            [String(attempt1.challenge_token ?? "")],
          ],
        ]);

        const journeyPorts: DomainOnboardingPorts = {
          dns: {
            resolveTxt: async (recordName) =>
              journeyTxtByRecord.get(recordName) ?? [],
            resolveAddress: async () => ({
              a: ["76.76.21.21"],
              aaaa: [],
              cname: [],
            }),
          },
          projectReadback: {
            readAttachment: async () => ({
              kind: "manual_operator_record",
            }),
          },
          probeTransport: {
            fetchSignedProbe: async ({ host, probeHeader }) => {
              const verified = await verifyDomainProbe({
                host,
                target: "front",
                header: probeHeader,
                keys: { key: journeyProbeKey },
              });

              return {
                ok: true,
                status: verified.ok ? 200 : 404,
                digest: verified.ok ? verified.digest : null,
                tlsValid: true,
                tlsHostMatched: true,
              };
            },
            probeRefusal: async () => ({
              kind: "answered",
              status: 404,
              cacheControl: "no-store",
              setCookieCount: 0,
              location: null,
            }),
          },
          authMail: {
            isTenantMailReady: async (tenantId) => {
              const res = await db.query(
                `select 1 from public.tenant_email_settings
                  where tenant_id = $1 and is_connected and domain_authenticated
                    and resend_api_key_encrypted is not null and btrim(coalesce(default_from_email, '')) <> ''`,
                [tenantId],
              );

              return res.rows.length > 0;
            },
          },
        };

        const activateNoMailRoute = await executeAdminActivateDomain({
          auth: {
            tenantId: freshTenant,
            userId: freshAdmin,
            assignmentId: freshAdminMembership,
          },
          host: primaryHost,
          client: journeyAdminClient,
          ports: journeyPorts,
          env: journeyEnv,
          requestId: "journey-no-mail",
          workerClient: journeyWorkerClient,
        });

        expect(activateNoMailRoute.status).toBe(409);
        expect((await activateNoMailRoute.json()).code).toBe(
          "MAIL_SENDER_NOT_READY",
        );

        const activateNoMailDirect = await runAs(
          "authenticated",
          FRESH_ADM,
          `select public.activate_domain('${freshTenant}','${primaryHost}')`,
        );

        expect(activateNoMailDirect.code).toBe("55000");

        await db.query(
          `insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email,default_from_name)
         values ($1,true,true,'encrypted-key','noreply@hope-missions.org','Fresh Ministry')`,
          [freshTenant],
        );

        const activateRouteRes = await executeAdminActivateDomain({
          auth: {
            tenantId: freshTenant,
            userId: freshAdmin,
            assignmentId: freshAdminMembership,
          },
          host: primaryHost,
          client: journeyAdminClient,
          ports: journeyPorts,
          env: journeyEnv,
          requestId: "journey-activate-primary",
          workerClient: journeyWorkerClient,
        });

        expect(activateRouteRes.status).toBe(200);

        const activated = (await activateRouteRes.json()) as {
          domain: { state: string; activation_proved_by: string };
          bound_site_primary: boolean;
        };

        expect(activated.domain.state).toBe("active");
        expect(activated.domain.activation_proved_by).toBe(freshAdmin);
        expect(activated.bound_site_primary).toBe(true);

        const boundSite = await db.query(
          "select primary_domain from public.sites where id = $1",
          [freshSite],
        );

        expect(readColumn(boundSite.rows[0], "primary_domain")).toBe(
          primaryHost,
        );

        await expect(resolveAsAnon(db, primaryHost)).resolves.toMatchObject([
          {
            tenant_id: freshTenant,
            site_id: freshSite,
            state: "active",
            is_home: false,
          },
        ]);

        const activeAdmission = await lookUpVerifiedNameSurfaces(
          primaryHost,
          ["website", "donor_account", "staff", "missionary"],
          realFrontClient,
        );

        expect(activeAdmission).toMatchObject({
          kind: "resolved",
          decisions: {
            website: {
              kind: "admitted",
              tenantId: freshTenant,
              generation: Number(gen1),
            },
            donor_account: { kind: "refused" },
            staff: { kind: "refused" },
            missionary: { kind: "refused" },
          },
        });

        const start2 = await runAs(
          "authenticated",
          FRESH_ADM,
          `select public.start_domain_verification('${freshTenant}','${secondaryHost}','${freshSite}',array['website']::text[],'production') as result`,
          true,
        );

        expect(start2.code, start2.message).toBeNull();

        const attempt2 = (
          start2.rows[0]!.result as { attempt: Record<string, unknown> }
        ).attempt;

        journeyTxtByRecord.set(`_asym-verify.${secondaryHost}`, [
          String(attempt2.challenge_token ?? ""),
        ]);

        const claim2 = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${attempt2.id}', now(), '{}'::jsonb) as result`,
          true,
        );

        const gen2 = readInteger(
          readColumn(claim2.rows[0], "result", "domain", "generation"),
        );

        const att2 = await runAs(
          "authenticated",
          OP2,
          `select public.record_domain_attachment('${freshTenant}','${secondaryHost}','Attach www') as result`,
          true,
        );

        expect(att2.code, att2.message).toBeNull();

        const rec2 = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen2},null,'human','${freshAdmin}','${freshAdminMembership}','[{"proof_step":"routing","passed":true,"evidence":{}},{"proof_step":"https","passed":true,"evidence":{}},{"proof_step":"refusals","passed":true,"evidence":{}}]'::jsonb)`,
          true,
        );

        expect(rec2.code, rec2.message).toBeNull();

        const activate2Res = await executeAdminActivateDomain({
          auth: {
            tenantId: freshTenant,
            userId: freshAdmin,
            assignmentId: freshAdminMembership,
          },
          host: secondaryHost,
          client: journeyAdminClient,
          ports: journeyPorts,
          env: journeyEnv,
          requestId: "journey-activate-secondary",
          workerClient: journeyWorkerClient,
        });

        expect(activate2Res.status).toBe(200);
        expect(
          ((await activate2Res.json()) as { bound_site_primary: boolean })
            .bound_site_primary,
        ).toBe(false);

        const siteAfterSecond = await db.query(
          "select primary_domain from public.sites where id = $1",
          [freshSite],
        );

        expect(readColumn(siteAfterSecond.rows[0], "primary_domain")).toBe(
          primaryHost,
        );

        const evidenceRows = await db.query(
          "select proof_step, evidence from public.site_domain_proof_evidence where tenant_id = $1 and host = $2 order by observed_at, created_at, ctid",
          [freshTenant, primaryHost],
        );

        expect(
          evidenceRows.rows.map((r) => readColumn(r, "proof_step")),
        ).toEqual([
          "control",
          "attachment",
          "routing",
          "https",
          "refusals",
          "control",
          "routing",
          "https",
          "refusals",
          "activation",
        ]);
        expect(
          evidenceRows.rows[evidenceRows.rows.length - 1].evidence,
        ).toMatchObject({
          source: "database_verified",
          freshness_window_seconds: 600,
          mail_ready: true,
        });
      }));

    it("R1: documented Downs of 20261201040000 and 20261201040100 refuse with 55000 while a claimed name, attempt, or proof row exists", () =>
      fixture(async () => {
        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'R1 down guard open')",
          [id.TA],
        );
        const host = `down-guard-${id.TA.slice(0, 8)}.hope-missions.org`;

        const started = await runAs(
          "authenticated",
          OP2,
          `select public.start_first_domain_verification('${id.TA}','${host}','${id.siteA}',array['website']::text[],'production','R1 down guard test') as result`,
          true,
        );

        expect(started.code, started.message).toBeNull();

        const attemptId = readText(
          readColumn(started.rows[0], "result", "attempt", "id"),
        );

        const claimed = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${attemptId}', null, '{"r1":true}'::jsonb) as result`,
          true,
        );

        expect(claimed.code, claimed.message).toBeNull();
        expect((claimed.rows[0]!.result as { claimed: boolean }).claimed).toBe(
          true,
        );

        const downSql = readRollbackBodySql();

        await db.query("savepoint r1_down_check");

        let downErr: {
          code?: string;
          message?: string;
          detail?: string;
        } | null = null;

        try {
          await db.query(downSql);
        } catch (error) {
          downErr = error as {
            code?: string;
            message?: string;
            detail?: string;
          };
        } finally {
          await db.query("rollback to savepoint r1_down_check");
        }

        expect(downErr?.code, "way-back Down must refuse with 55000").toBe(
          "55000",
        );
        expect(
          `${downErr?.message ?? ""} ${downErr?.detail ?? ""}`,
          "way-back Down names tables",
        ).toMatch(
          /site_domain_proof_evidence|site_domain_verification_attempts|site_domains/,
        );

        const stillPresent = await db.query(
          `select d.claim_attempt_id,
                  (select count(*)::int from public.site_domain_proof_evidence where tenant_id = $1 and host = $2) as proof_count,
                  (select count(*)::int from public.site_domain_verification_attempts where tenant_id = $1 and id = $3) as attempt_count
             from public.site_domains as d
            where d.tenant_id = $1 and d.host = $2`,
          [id.TA, host, attemptId],
        );

        expect(stillPresent.rows[0]).toEqual({
          claim_attempt_id: attemptId,
          proof_count: 1,
          attempt_count: 1,
        });
      }));

    it("R2: tenant domain onboarding is closed by default in every admin command and human claim, isolated per organization, and stops the next act when closed again", () =>
      fixture(async () => {
        const hostA = `r2-a-${id.TA.slice(0, 8)}.hope-missions.org`;
        const hostA2 = `r2-a2-${id.TA.slice(0, 8)}.hope-missions.org`;
        const hostB = `r2-b-${id.TB.slice(0, 8)}.hope-missions.org`;

        const readClosed = await runAs(
          "authenticated",
          ADM,
          `select public.read_tenant_domain_onboarding('${id.TA}') as result`,
        );

        expect(readClosed.code, readClosed.message).toBeNull();
        expect(
          (readClosed.rows[0]!.result as { onboarding_enabled?: boolean })
            .onboarding_enabled,
        ).toBe(false);

        const closedStart = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${hostA}','${id.siteA}',array['website']::text[],'production')`,
        );

        expect(closedStart.code).toBe("42501");

        const readyHost = `r2-ready-${id.TA.slice(0, 8)}.hope-missions.org`;
        await db.query(
          `insert into public.site_domains(host,tenant_id,site_id,surfaces,expected_project,control_proved_at,attached_at,routing_proved_at,https_proved_at,sign_in_ready_at)
           values ($1,$2,$3,array['website']::text[],'donor',now(),now(),now(),now(),now())`,
          [readyHost, id.TA, id.siteA],
        );
        await db.query(
          `insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email)
           values ($1,true,true,'enc','noreply@hope-missions.org')`,
          [id.TA],
        );

        const closedHome = await runAs(
          "authenticated",
          ADM,
          `select public.designate_home('${id.TA}','${readyHost}')`,
        );

        expect(closedHome.code).toBe("42501");

        const closedActivate = await runAs(
          "authenticated",
          ADM,
          `select public.activate_domain('${id.TA}','${readyHost}')`,
        );

        expect(closedActivate.code).toBe("42501");

        await db.query(
          `insert into private.domain_onboarding_enabled_tenants(tenant_id, reason) values ($1, 'R2 test open for A')`,
          [id.TA],
        );

        const readOpenA = await runAs(
          "authenticated",
          ADM,
          `select public.read_tenant_domain_onboarding('${id.TA}') as result`,
        );

        expect(readOpenA.code, readOpenA.message).toBeNull();
        expect(
          (readOpenA.rows[0]!.result as { onboarding_enabled?: boolean })
            .onboarding_enabled,
        ).toBe(true);

        const startOpenA = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${hostA}','${id.siteA}',array['website']::text[],'production') as result`,
          true,
        );

        expect(startOpenA.code, startOpenA.message).toBeNull();

        const attemptAId = readText(
          readColumn(startOpenA.rows[0], "result", "attempt", "id"),
        );

        const touchOpenA = await runAs(
          "authenticated",
          ADM,
          `select public.touch_domain_verification_check('${id.TA}','${attemptAId}') as result`,
          true,
        );

        expect(touchOpenA.code, touchOpenA.message).toBeNull();

        const readClosedB = await runAs(
          "authenticated",
          BADM,
          `select public.read_tenant_domain_onboarding('${id.TB}') as result`,
        );

        expect(readClosedB.code, readClosedB.message).toBeNull();
        expect(
          (readClosedB.rows[0]!.result as { onboarding_enabled?: boolean })
            .onboarding_enabled,
        ).toBe(false);

        const startClosedB = await runAs(
          "authenticated",
          BADM,
          `select public.start_domain_verification('${id.TB}','${hostB}','${id.siteB}',array['website']::text[],'production')`,
        );

        expect(startClosedB.code).toBe("42501");

        await db.query(
          `delete from private.domain_onboarding_enabled_tenants where tenant_id = $1`,
          [id.TA],
        );

        const touchAfterClose = await runAs(
          "authenticated",
          ADM,
          `select public.touch_domain_verification_check('${id.TA}','${attemptAId}')`,
        );

        expect(touchAfterClose.code).toBe("42501");

        const claimAfterClose = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${attemptAId}', null, '{}'::jsonb)`,
        );

        expect(claimAfterClose.code).toBe("42501");

        const startAfterClose = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${hostA2}','${id.siteA}',array['website']::text[],'production')`,
        );

        expect(startAfterClose.code).toBe("42501");

        const opHost = `r2-op-${id.TB.slice(0, 8)}.hope-missions.org`;

        const opStartClosed = await runAs(
          "authenticated",
          OP2,
          `select public.start_first_domain_verification('${id.TB}','${opHost}','${id.siteB}',array['website']::text[],'production','Operator also gated while closed') as result`,
        );

        expect(opStartClosed.code).toBe("42501");
      }));

    it("R3: refuses forged caller time and evidence on activate_domain, refuses stale proofs older than 10 minutes, and refuses future-dated observations at recording", () =>
      fixture(async () => {
        await db.query(
          `insert into private.domain_onboarding_enabled_tenants(tenant_id, reason) values ($1, 'R3 test open')`,
          [id.TA],
        );
        const host = `r3-fresh-${id.TA.slice(0, 8)}.hope-missions.org`;

        const started = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${host}','${id.siteA}',array['website']::text[],'production') as result`,
          true,
        );

        expect(started.code, started.message).toBeNull();

        const attemptId = readText(
          readColumn(started.rows[0], "result", "attempt", "id"),
        );

        const futureClaim = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${attemptId}', now() + interval '5 minutes', '{"forged":true}'::jsonb)`,
        );

        expect(futureClaim.code).toBe("23514");

        const claimed = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${attemptId}', null, '{"matched":true}'::jsonb) as result`,
          true,
        );

        expect(claimed.code, claimed.message).toBeNull();

        const gen = readInteger(
          readColumn(claimed.rows[0], "result", "domain", "generation"),
        );

        const attached = await runAs(
          "authenticated",
          OP2,
          `select public.record_domain_attachment('${id.TA}','${host}','R3 manual attach') as result`,
          true,
        );

        expect(attached.code, attached.message).toBeNull();

        const futureProof = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen}, now() + interval '5 minutes','human','${id.UADM}','${id.mAdm}','[{"proof_step":"routing","passed":true,"evidence":{}}]'::jsonb)`,
        );

        expect(futureProof.code).toBe("23514");

        const initialRec = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen}, null,'human','${id.UADM}','${id.mAdm}','[{"proof_step":"routing","passed":true,"evidence":{"step":"routing"}},{"proof_step":"https","passed":true,"evidence":{"step":"https"}},{"proof_step":"refusals","passed":true,"evidence":{"step":"refusals"}}]'::jsonb) as result`,
          true,
        );

        expect(initialRec.code, initialRec.message).toBeNull();

        await db.query(
          `insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email)
           values ($1,true,true,'enc','noreply@hope-missions.org')`,
          [id.TA],
        );

        const forgedFourArg = await runAs(
          "authenticated",
          ADM,
          `select public.activate_domain('${id.TA}','${host}', now() + interval '1 year', '{"liveProofsRechecked":true}'::jsonb)`,
        );

        expect(forgedFourArg.code).toBe("42883");

        await db.query(
          `update public.site_domains
              set control_proved_at = now() - interval '13 minutes',
                  attached_at = now() - interval '12 minutes'
            where tenant_id = $1 and host = $2`,
          [id.TA, host],
        );
        await db.query(
          `update public.site_domain_proof_evidence
              set observed_at = case
                when proof_step = 'attachment' then now() - interval '12 minutes'
                else now() - interval '11 minutes'
              end
            where tenant_id = $1 and host = $2 and generation = $3
              and proof_step in ('attachment', 'routing', 'https', 'sign_in_ready')`,
          [id.TA, host, gen],
        );

        const staleActivate = await runAs(
          "authenticated",
          ADM,
          `select public.activate_domain('${id.TA}','${host}')`,
        );

        expect(staleActivate.code).toBe("23514");
        expect(staleActivate.message ?? "").toMatch(/10 minutes|fresh/i);

        const domainStillReady = await db.query(
          "select state from public.site_domains where tenant_id = $1 and host = $2",
          [id.TA, host],
        );

        expect(readColumn(domainStillReady.rows[0], "state")).toBe("ready");

        const recheckRec = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen}, null,'human','${id.UADM}','${id.mAdm}','[{"proof_step":"routing","passed":true,"evidence":{"rechecked":true}},{"proof_step":"https","passed":true,"evidence":{"rechecked":true}},{"proof_step":"refusals","passed":true,"evidence":{"rechecked":true}}]'::jsonb) as result`,
          true,
        );

        expect(recheckRec.code, recheckRec.message).toBeNull();

        const freshActivate = await runAs(
          "authenticated",
          ADM,
          `select public.activate_domain('${id.TA}','${host}') as result`,
          true,
        );

        expect(freshActivate.code, freshActivate.message).toBeNull();
        expect(
          (freshActivate.rows[0]!.result as { domain: { state: string } })
            .domain.state,
        ).toBe("active");

        const actEvidence = await db.query(
          `select evidence from public.site_domain_proof_evidence
            where tenant_id = $1 and host = $2 and generation = $3 and proof_step = 'activation'`,
          [id.TA, host, gen],
        );

        expect(readColumn(actEvidence.rows[0], "evidence")).toMatchObject({
          source: "database_verified",
          freshness_window_seconds: 600,
          mail_ready: true,
        });
      }));

    it("R4: fresh database refuses every platform suffix and OPERATIONS_NAMES entry without fixture inserts, matching the app validator", () =>
      fixture(async () => {
        await db.query(
          `insert into private.domain_onboarding_enabled_tenants(tenant_id, reason) values ($1, 'R4 test open')`,
          [id.TA],
        );

        const seededRows = await db.query(
          "select host, block_descendants from private.reserved_domain_hosts order by host",
        );

        const seededSuffixes = seededRows.rows
          .filter((row) => readColumn(row, "block_descendants") === true)
          .map((row) => String(row.host));

        expect(seededSuffixes).toEqual([...RESERVED_DOMAIN_SUFFIXES].sort());
        expect(seededSuffixes).toContain("asymmetrical.org");

        const envOpsHosts = parseOperationsNames(
          process.env.OPERATIONS_NAMES,
        ).names.map((entry) => entry.replace(/:\d+$/, ""));

        const hostsToCheck = new Set<string>([
          "admin.asymmetric.al",
          "development-admin.asymmetric.al",
          "ops.asymmetric.al",
          "asymmetrical.org",
          "sub.asymmetrical.org",
          "core-admin.vercel.app",
        ]);

        for (const suffix of RESERVED_DOMAIN_SUFFIXES) {
          hostsToCheck.add(`sub.${suffix}`);

          if (suffix.includes(".")) {
            hostsToCheck.add(suffix);
          }
        }

        for (const opsHost of envOpsHosts) {
          if (opsHost.includes(".")) {
            hostsToCheck.add(opsHost);
            hostsToCheck.add(`sub.${opsHost}`);
          }
        }

        for (const host of hostsToCheck) {
          const appCheck = validateDomainHostForOnboarding(host, process.env);
          assert.isFalse(appCheck.ok, `app validator must refuse ${host}`);
          expect(appCheck.code, host).toBe("RESERVED_HOST");

          const sqlCheck = await runAs(
            "authenticated",
            ADM,
            `select public.start_domain_verification('${id.TA}','${host}','${id.siteA}',array['website']::text[],'production')`,
          );

          expect(sqlCheck.code, `SQL must refuse ${host} with 22023`).toBe(
            "22023",
          );
        }
      }));

    it("R7: expired attempts report expired with null challenge_token, and operator reads expose challenge_token only for active operator-started first-home attempts", () =>
      fixture(async () => {
        await db.query(
          `insert into private.domain_onboarding_enabled_tenants(tenant_id, reason) values ($1, 'R7 test open')`,
          [id.TA],
        );
        const humanHost = `r7-human-${id.TA.slice(0, 8)}.hope-missions.org`;
        const opHost = `r7-op-${id.TA.slice(0, 8)}.hope-missions.org`;

        const humanStart = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${humanHost}','${id.siteA}',array['website']::text[],'production') as result`,
          true,
        );

        expect(humanStart.code, humanStart.message).toBeNull();

        const humanAttemptId = readText(
          readColumn(humanStart.rows[0], "result", "attempt", "id"),
        );

        const opStart = await runAs(
          "authenticated",
          OP2,
          `select public.start_first_domain_verification('${id.TA}','${opHost}','${id.siteA}',array['website']::text[],'production','R7 first home') as result`,
          true,
        );

        expect(opStart.code, opStart.message).toBeNull();

        const opAttemptObj = (
          opStart.rows[0]!.result as {
            attempt: { id: string; challenge_token: string };
          }
        ).attempt;

        const opAttemptId = opAttemptObj.id;

        const opReadLive = await runAs(
          "authenticated",
          OP2,
          `select public.read_operator_domain_onboarding('${id.TA}') as result`,
        );

        expect(opReadLive.code, opReadLive.message).toBeNull();

        const opAttemptsLive = (
          opReadLive.rows[0]!.result as {
            attempts: {
              id: string;
              attempt_status: string;
              challenge_token: string | null;
            }[];
          }
        ).attempts;

        const humanInOp = opAttemptsLive.find((a) => a.id === humanAttemptId);
        const opInOp = opAttemptsLive.find((a) => a.id === opAttemptId);
        expect(humanInOp?.challenge_token).toBeNull();
        expect(opInOp?.challenge_token).toBe(opAttemptObj.challenge_token);

        await db.query(
          `update public.site_domain_verification_attempts
              set created_at = now() - interval '8 days',
                  expires_at = now() - interval '1 minute'
            where id in ($1, $2)`,
          [humanAttemptId, opAttemptId],
        );

        const tenantReadExpired = await runAs(
          "authenticated",
          ADM,
          `select public.read_tenant_domain_onboarding('${id.TA}') as result`,
        );

        expect(tenantReadExpired.code, tenantReadExpired.message).toBeNull();

        const tenantExpired = (
          tenantReadExpired.rows[0]!.result as {
            attempts: {
              id: string;
              attempt_status: string;
              challenge_token: string | null;
            }[];
          }
        ).attempts.find((a) => a.id === humanAttemptId);

        expect(tenantExpired).toMatchObject({
          id: humanAttemptId,
          attempt_status: "expired",
          challenge_token: null,
        });

        const opReadExpired = await runAs(
          "authenticated",
          OP2,
          `select public.read_operator_domain_onboarding('${id.TA}') as result`,
        );

        expect(opReadExpired.code, opReadExpired.message).toBeNull();

        const opExpired = (
          opReadExpired.rows[0]!.result as {
            attempts: {
              id: string;
              attempt_status: string;
              challenge_token: string | null;
            }[];
          }
        ).attempts.find((a) => a.id === opAttemptId);

        expect(opExpired).toMatchObject({
          id: opAttemptId,
          attempt_status: "expired",
          challenge_token: null,
        });
      }));

    it("A1: database generates challenge tokens internally; caller-supplied signatures do not exist and two tenants get distinct tokens", () =>
      fixture(async () => {
        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'A1 open A'),($2,'A1 open B')",
          [id.TA, id.TB],
        );
        const host = `a1-db-token-${id.TA.slice(0, 8)}.hope-missions.org`;
        const chosen = makeChallenge();

        const oldAdminCall = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${host}','${id.siteA}',array['website']::text[],'production','${chosen.token}',${chosen.digestLiteral})`,
        );

        expect(oldAdminCall.code).toBe("42883");

        const oldOpCall = await runAs(
          "authenticated",
          OP2,
          `select public.start_first_domain_verification('${id.TA}','${host}','${id.siteA}',array['website']::text[],'production','${chosen.token}',${chosen.digestLiteral},'A1 old op sig')`,
        );

        expect(oldOpCall.code).toBe("42883");

        const startA = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${host}','${id.siteA}',array['website']::text[],'production') as result`,
          true,
        );

        expect(startA.code, startA.message).toBeNull();

        const attemptA = (
          startA.rows[0]!.result as {
            attempt: { id: string; challenge_token: string };
          }
        ).attempt;

        expect(attemptA.challenge_token).toMatch(/^asym-verify=[0-9a-f]{64}$/);
        expect(attemptA.challenge_token).not.toBe(chosen.token);

        const startB = await runAs(
          "authenticated",
          BADM,
          `select public.start_domain_verification('${id.TB}','${host}','${id.siteB}',array['website']::text[],'production') as result`,
          true,
        );

        expect(startB.code, startB.message).toBeNull();

        const attemptB = (
          startB.rows[0]!.result as {
            attempt: { id: string; challenge_token: string };
          }
        ).attempt;

        expect(attemptB.challenge_token).toMatch(/^asym-verify=[0-9a-f]{64}$/);
        expect(attemptB.challenge_token).not.toBe(attemptA.challenge_token);

        const hashes = await db.query(
          "select id, encode(challenge_sha256, 'hex') as sha from public.site_domain_verification_attempts where id in ($1, $2)",
          [attemptA.id, attemptB.id],
        );

        const byId = Object.fromEntries(
          hashes.rows.map((r) => [
            String(readColumn(r, "id")),
            String(readColumn(r, "sha")),
          ]),
        );

        const shaA = createHash("sha256")
          .update(attemptA.challenge_token, "utf-8")
          .digest("hex");

        const shaB = createHash("sha256")
          .update(attemptB.challenge_token, "utf-8")
          .digest("hex");

        expect(byId[attemptA.id]).toBe(shaA);
        expect(byId[attemptB.id]).toBe(shaB);
        expect(shaA).not.toBe(shaB);

        const opHost = `a1-op-${id.TA.slice(0, 8)}.hope-missions.org`;

        const opStart = await runAs(
          "authenticated",
          OP2,
          `select public.start_first_domain_verification('${id.TA}','${opHost}','${id.siteA}',array['website']::text[],'production','A1 op db token') as result`,
          true,
        );

        expect(opStart.code, opStart.message).toBeNull();

        const opAttempt = (
          opStart.rows[0]!.result as { attempt: { challenge_token: string } }
        ).attempt;

        expect(opAttempt.challenge_token).toMatch(/^asym-verify=[0-9a-f]{64}$/);
      }));

    it("A2: activation requires fresh control proof within 10 minutes on an unexpired 7-day attempt", () =>
      fixture(async () => {
        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'A2 open')",
          [id.TA],
        );
        const host = `a2-control-${id.TA.slice(0, 8)}.hope-missions.org`;

        const started = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${host}','${id.siteA}',array['website']::text[],'production') as result`,
          true,
        );

        expect(started.code, started.message).toBeNull();

        const attemptId = readText(
          readColumn(started.rows[0], "result", "attempt", "id"),
        );

        const claimed = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${attemptId}', null, '{"matched":true}'::jsonb) as result`,
          true,
        );

        expect(claimed.code, claimed.message).toBeNull();

        const gen = readInteger(
          readColumn(claimed.rows[0], "result", "domain", "generation"),
        );

        const attached = await runAs(
          "authenticated",
          OP2,
          `select public.record_domain_attachment('${id.TA}','${host}','A2 attach') as result`,
          true,
        );

        expect(attached.code, attached.message).toBeNull();

        await db.query(
          `insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email)
           values ($1,true,true,'enc','noreply@hope-missions.org')`,
          [id.TA],
        );

        const initialCheck = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen}, null, 'human', '${id.UADM}', '${id.mAdm}',
             '[{"proof_step":"routing","passed":true,"evidence":{"aCount":1}},{"proof_step":"https","passed":true,"evidence":{"tlsValid":true}},{"proof_step":"refusals","passed":true,"evidence":{"requests":4}}]'::jsonb) as result`,
          true,
        );

        expect(initialCheck.code, initialCheck.message).toBeNull();

        await db.query(
          `update public.site_domain_proof_evidence
              set observed_at = now() - interval '11 minutes'
            where tenant_id = $1 and host = $2 and generation = $3 and proof_step = 'control'`,
          [id.TA, host, gen],
        );

        const staleControlActivate = await runAs(
          "authenticated",
          ADM,
          `select public.activate_domain('${id.TA}','${host}')`,
        );

        expect(staleControlActivate.code).toBe("23514");
        expect(staleControlActivate.message ?? "").toMatch(/10 minutes|fresh/i);

        await db.query(
          `update public.site_domain_verification_attempts
              set created_at = now() - interval '8 days',
                  expires_at = now() - interval '1 minute'
            where id = $1`,
          [attemptId],
        );

        const expiredAttemptControlRecheck = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen}, null, 'human', '${id.UADM}', '${id.mAdm}',
             '[{"proof_step":"control","passed":true,"evidence":{"matched":true}}]'::jsonb)`,
        );

        expect(expiredAttemptControlRecheck.code).toBe("23514");

        const expiredAttemptActivate = await runAs(
          "authenticated",
          ADM,
          `select public.activate_domain('${id.TA}','${host}')`,
        );

        expect(expiredAttemptActivate.code).toBe("23514");

        await db.query(
          `update public.site_domain_verification_attempts
              set created_at = now() - interval '1 day',
                  expires_at = now() + interval '6 days'
            where id = $1`,
          [attemptId],
        );

        const freshControlCheck = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen}, null, 'human', '${id.UADM}', '${id.mAdm}',
             '[{"proof_step":"control","passed":true,"evidence":{"matched":true}},{"proof_step":"routing","passed":true,"evidence":{"aCount":1}},{"proof_step":"https","passed":true,"evidence":{"tlsValid":true}},{"proof_step":"refusals","passed":true,"evidence":{"requests":4}}]'::jsonb) as result`,
          true,
        );

        expect(freshControlCheck.code, freshControlCheck.message).toBeNull();

        const okActivate = await runAs(
          "authenticated",
          ADM,
          `select public.activate_domain('${id.TA}','${host}') as result`,
          true,
        );

        expect(okActivate.code, okActivate.message).toBeNull();
        expect(
          (okActivate.rows[0]!.result as { domain: { state: string } }).domain
            .state,
        ).toBe("active");

        const actRow = await db.query(
          `select evidence from public.site_domain_proof_evidence
            where tenant_id = $1 and host = $2 and generation = $3 and proof_step = 'activation'`,
          [id.TA, host, gen],
        );

        expect(readColumn(actRow.rows[0], "evidence")).toMatchObject({
          source: "database_verified",
          freshness_window_seconds: 600,
          mail_ready: true,
        });
        expect(
          readColumn(actRow.rows[0], "evidence", "control_observed_at"),
        ).toBeTruthy();
      }));

    it("A3: no operator command discloses a tenant-started challenge token or a post-home operator challenge token", () =>
      fixture(async () => {
        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'A3 open')",
          [id.TA],
        );
        const tenantHost = `a3-tenant-${id.TA.slice(0, 8)}.hope-missions.org`;

        const started = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${tenantHost}','${id.siteA}',array['website']::text[],'production') as result`,
          true,
        );

        expect(started.code, started.message).toBeNull();

        const tenantAttempt = (
          started.rows[0]!.result as {
            attempt: { id: string; challenge_token: string };
          }
        ).attempt;

        const opTouchTenant = await runAs(
          "authenticated",
          OP2,
          `select public.touch_operator_domain_verification_check('${id.TA}','${tenantAttempt.id}') as result`,
          true,
        );

        expect(opTouchTenant.code, opTouchTenant.message).toBeNull();

        const touchedPayload = readRow(
          readColumn(opTouchTenant.rows[0], "result"),
        );

        expect(touchedPayload.challenge_token).toBeNull();
        expect(touchedPayload.challenge_sha256).toBeUndefined();

        const opResumeTenant = await runAs(
          "authenticated",
          OP2,
          `select public.start_first_domain_verification('${id.TA}','${tenantHost}','${id.siteA}',array['website']::text[],'production','A3 attempt to resume tenant attempt') as result`,
        );

        expect(opResumeTenant.code).toBe("55000");

        const opHost1 = `a3-op1-${id.TA.slice(0, 8)}.hope-missions.org`;
        const opHost2 = `a3-op2-${id.TA.slice(0, 8)}.hope-missions.org`;

        const opStart1 = await runAs(
          "authenticated",
          OP2,
          `select public.start_first_domain_verification('${id.TA}','${opHost1}','${id.siteA}',array['website']::text[],'production','A3 op host 1') as result`,
          true,
        );

        expect(opStart1.code, opStart1.message).toBeNull();

        const opAttempt1 = (
          opStart1.rows[0]!.result as {
            attempt: { id: string; challenge_token: string };
          }
        ).attempt;

        expect(opAttempt1.challenge_token).toMatch(
          /^asym-verify=[0-9a-f]{64}$/,
        );

        const opStart2 = await runAs(
          "authenticated",
          OP2,
          `select public.start_first_domain_verification('${id.TA}','${opHost2}','${id.siteA}',array['website']::text[],'production','A3 op host 2') as result`,
          true,
        );

        expect(opStart2.code, opStart2.message).toBeNull();

        const opAttempt2 = (
          opStart2.rows[0]!.result as {
            attempt: { id: string; challenge_token: string };
          }
        ).attempt;

        await db.query(
          `insert into public.site_domains(host,tenant_id,site_id,surfaces,expected_project,control_proved_at,attached_at,routing_proved_at,https_proved_at,sign_in_ready_at)
           values ($1,$2,$3,array['website']::text[],'donor',now(),now(),now(),now(),now())`,
          [opHost1, id.TA, id.siteA],
        );
        await db.query(
          `update public.donor_portal_hosts set primary_domain = $1 where tenant_id = $2`,
          [opHost1, id.TA],
        );

        const opTouchAfterHome = await runAs(
          "authenticated",
          OP2,
          `select public.touch_operator_domain_verification_check('${id.TA}','${opAttempt2.id}') as result`,
          true,
        );

        expect(opTouchAfterHome.code, opTouchAfterHome.message).toBeNull();
        expect(
          readColumn(opTouchAfterHome.rows[0], "result", "challenge_token"),
        ).toBeNull();
      }));

    it("A5: onboarding gate covers every actor including platform operators and operator-lane worker writes", () =>
      fixture(async () => {
        const opHost = `a5-op-${id.TB.slice(0, 8)}.hope-missions.org`;

        const opReadClosed = await runAs(
          "authenticated",
          OP2,
          `select public.read_operator_domain_onboarding('${id.TB}') as result`,
        );

        expect(opReadClosed.code, opReadClosed.message).toBeNull();
        expect(
          (opReadClosed.rows[0]!.result as { onboarding_enabled?: boolean })
            .onboarding_enabled,
        ).toBe(false);

        const opStartClosed = await runAs(
          "authenticated",
          OP2,
          `select public.start_first_domain_verification('${id.TB}','${opHost}','${id.siteB}',array['website']::text[],'production','A5 closed start')`,
        );

        expect(opStartClosed.code).toBe("42501");

        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'A5 open B temporarily')",
          [id.TB],
        );

        const opStartOpen = await runAs(
          "authenticated",
          OP2,
          `select public.start_first_domain_verification('${id.TB}','${opHost}','${id.siteB}',array['website']::text[],'production','A5 open start') as result`,
          true,
        );

        expect(opStartOpen.code, opStartOpen.message).toBeNull();

        const opAttemptId = readText(
          readColumn(opStartOpen.rows[0], "result", "attempt", "id"),
        );

        await db.query(
          "delete from private.domain_onboarding_enabled_tenants where tenant_id = $1",
          [id.TB],
        );

        const opTouchClosed = await runAs(
          "authenticated",
          OP2,
          `select public.touch_operator_domain_verification_check('${id.TB}','${opAttemptId}')`,
        );

        expect(opTouchClosed.code).toBe("42501");

        const opClaimClosed = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${opAttemptId}', null, '{}'::jsonb)`,
        );

        expect(opClaimClosed.code).toBe("42501");

        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'A5 reopen B to claim')",
          [id.TB],
        );

        const opClaimOpen = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${opAttemptId}', null, '{}'::jsonb) as result`,
          true,
        );

        expect(opClaimOpen.code, opClaimOpen.message).toBeNull();

        const opGen = readInteger(
          readColumn(opClaimOpen.rows[0], "result", "domain", "generation"),
        );

        await db.query(
          "delete from private.domain_onboarding_enabled_tenants where tenant_id = $1",
          [id.TB],
        );

        const opAttachClosed = await runAs(
          "authenticated",
          OP2,
          `select public.record_domain_attachment('${id.TB}','${opHost}','A5 attach while closed')`,
        );

        expect(opAttachClosed.code).toBe("42501");

        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'A5 reopen B to attach')",
          [id.TB],
        );

        const opAttachOpen = await runAs(
          "authenticated",
          OP2,
          `select public.record_domain_attachment('${id.TB}','${opHost}','A5 attach open') as result`,
          true,
        );

        expect(opAttachOpen.code, opAttachOpen.message).toBeNull();

        await db.query(
          "delete from private.domain_onboarding_enabled_tenants where tenant_id = $1",
          [id.TB],
        );

        const opProofClosed = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${opGen}, null, 'operator', '${id.UOP}', null,
             '[{"proof_step":"routing","passed":true,"evidence":{"aCount":1}}]'::jsonb)`,
        );

        expect(opProofClosed.code).toBe("42501");

        await db.query(
          `update public.site_domains
              set routing_proved_at = now(), https_proved_at = now(), sign_in_ready_at = now()
            where tenant_id = $1 and host = $2`,
          [id.TB, opHost],
        );

        const opFirstHomeClosed = await runAs(
          "authenticated",
          OP2,
          `select public.designate_first_home('${id.TB}','${opHost}','A5 first home closed')`,
        );

        expect(opFirstHomeClosed.code).toBe("42501");
      }));

    it("A9: SQL refuses invalid xn-- labels and public-suffix-only names while admitting valid IDNA A-labels and registrable multi-label domains", () =>
      fixture(async () => {
        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'A9 open')",
          [id.TA],
        );

        for (const badHost of [
          "xn--a.ministry.org",
          "xn--.ministry.org",
          "xn--abc-.ministry.org",
          "xn--999999999999999999.ministry.org",
          "xn--ascii-only.ministry.org",
          "co.uk",
          "org.uk",
          "com.au",
          "github.io",
        ]) {
          const res = await runAs(
            "authenticated",
            ADM,
            `select public.start_domain_verification('${id.TA}','${badHost}','${id.siteA}',array['website']::text[],'production')`,
          );

          expect(res.code, `SQL must refuse ${badHost} with 22023`).toBe(
            "22023",
          );
        }

        for (const goodHost of [
          "xn--bcher-kva.org",
          "xn--e1afmkfd.org",
          `a9-${id.TA.slice(0, 8)}.co.uk`,
          `a9-${id.TA.slice(0, 8)}.org.au`,
        ]) {
          const res = await runAs(
            "authenticated",
            ADM,
            `select public.start_domain_verification('${id.TA}','${goodHost}','${id.siteA}',array['website']::text[],'production') as result`,
          );

          expect(
            res.code,
            `SQL must accept ${goodHost}: ${res.message}`,
          ).toBeNull();
        }
      }));

    it("A8: SQL rejects environments outside production and preview so DB and readers share one list", () =>
      fixture(async () => {
        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'A8 open')",
          [id.TA],
        );

        for (const badEnv of ["development", "local", "staging"]) {
          const host = `a8-${badEnv}-${id.TA.slice(0, 8)}.hope-missions.org`;

          const res = await runAs(
            "authenticated",
            ADM,
            `select public.start_domain_verification('${id.TA}','${host}','${id.siteA}',array['website']::text[],'${badEnv}')`,
          );

          expect(res.code, `SQL must refuse env ${badEnv} with 22023`).toBe(
            "22023",
          );
        }

        for (const goodEnv of ["production", "preview"]) {
          const host = `a8-${goodEnv}-${id.TA.slice(0, 8)}.hope-missions.org`;

          const res = await runAs(
            "authenticated",
            ADM,
            `select public.start_domain_verification('${id.TA}','${host}','${id.siteA}',array['website']::text[],'${goodEnv}') as result`,
          );

          expect(
            res.code,
            `SQL must accept env ${goodEnv}: ${res.message}`,
          ).toBeNull();
        }
      }));

    it("A6: failed observations are recorded, invalidate earlier passing proofs, and record_domain_check writes one check atomically", () =>
      fixture(async () => {
        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'A6 open')",
          [id.TA],
        );
        const host = `a6-atomic-${id.TA.slice(0, 8)}.hope-missions.org`;

        const started = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${host}','${id.siteA}',array['website']::text[],'production') as result`,
          true,
        );

        expect(started.code, started.message).toBeNull();

        const attemptId = readText(
          readColumn(started.rows[0], "result", "attempt", "id"),
        );

        const claimed = await runAs(
          "service_role",
          {},
          `select public.claim_verified_domain('${attemptId}', null, '{"matched":true}'::jsonb) as result`,
          true,
        );

        expect(claimed.code, claimed.message).toBeNull();

        const gen = readInteger(
          readColumn(claimed.rows[0], "result", "domain", "generation"),
        );

        const attached = await runAs(
          "authenticated",
          OP2,
          `select public.record_domain_attachment('${id.TA}','${host}','A6 attach') as result`,
          true,
        );

        expect(attached.code, attached.message).toBeNull();

        await db.query(
          `insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email)
           values ($1,true,true,'enc','noreply@hope-missions.org')`,
          [id.TA],
        );

        const passBatch = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen}, null, 'human', '${id.UADM}', '${id.mAdm}',
             '[{"proof_step":"routing","passed":true,"evidence":{"aCount":1}},{"proof_step":"https","passed":true,"evidence":{"tlsValid":true}},{"proof_step":"refusals","passed":true,"evidence":{"requests":4}}]'::jsonb) as result`,
          true,
        );

        expect(passBatch.code, passBatch.message).toBeNull();

        const beforeBadBatch = await db.query(
          "select count(*)::int as c from public.site_domain_proof_evidence where tenant_id = $1 and host = $2 and generation = $3",
          [id.TA, host, gen],
        );

        const badBatch = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen}, null, 'human', '${id.UADM}', '${id.mAdm}',
             '[{"proof_step":"routing","passed":true,"evidence":{"shouldRollback":true}},{"proof_step":"not_a_real_step","passed":true,"evidence":{}}]'::jsonb)`,
        );

        expect(badBatch.code).toBe("22023");

        const afterBadBatch = await db.query(
          "select count(*)::int as c from public.site_domain_proof_evidence where tenant_id = $1 and host = $2 and generation = $3",
          [id.TA, host, gen],
        );

        expect(readInteger(readColumn(afterBadBatch.rows[0], "c"))).toBe(
          readInteger(readColumn(beforeBadBatch.rows[0], "c")),
        );

        const failedRouting = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen}, null, 'human', '${id.UADM}', '${id.mAdm}',
             '[{"proof_step":"routing","passed":false,"evidence":{"code":"DNS_NOT_POINTING"}}]'::jsonb) as result`,
          true,
        );

        expect(failedRouting.code, failedRouting.message).toBeNull();

        const failedRow = await db.query(
          `select passed, evidence from public.site_domain_proof_evidence
            where tenant_id = $1 and host = $2 and generation = $3 and proof_step = 'routing'
            order by observed_at desc, created_at desc, ctid desc limit 1`,
          [id.TA, host, gen],
        );

        expect(failedRow.rows[0]).toMatchObject({
          passed: false,
          evidence: { code: "DNS_NOT_POINTING" },
        });

        const domainAfterFail = await db.query(
          "select state, routing_proved_at from public.site_domains where tenant_id = $1 and host = $2",
          [id.TA, host],
        );

        expect(
          readColumn(domainAfterFail.rows[0], "routing_proved_at"),
        ).toBeNull();
        expect(readColumn(domainAfterFail.rows[0], "state")).toBe("claimed");

        const activateAfterFail = await runAs(
          "authenticated",
          ADM,
          `select public.activate_domain('${id.TA}','${host}')`,
        );

        expect(activateAfterFail.code).toBe("23514");

        const recoverBatch = await runAs(
          "service_role",
          {},
          `select public.record_domain_check(${gen}, null, 'human', '${id.UADM}', '${id.mAdm}',
             '[{"proof_step":"control","passed":true,"evidence":{"matched":true}},{"proof_step":"routing","passed":true,"evidence":{"aCount":1}},{"proof_step":"https","passed":true,"evidence":{"tlsValid":true}},{"proof_step":"refusals","passed":true,"evidence":{"requests":4}}]'::jsonb) as result`,
          true,
        );

        expect(recoverBatch.code, recoverBatch.message).toBeNull();

        const activateAfterRecover = await runAs(
          "authenticated",
          ADM,
          `select public.activate_domain('${id.TA}','${host}') as result`,
          true,
        );

        expect(
          activateAfterRecover.code,
          activateAfterRecover.message,
        ).toBeNull();
        expect(
          (
            activateAfterRecover.rows[0]!.result as {
              domain: { state: string };
            }
          ).domain.state,
        ).toBe("active");
      }));

    it("A11: single-transaction way-back locks onboarding and reserved-host tables NOWAIT and refuses 55000 when owner-added reserved hosts or only an unclaimed attempt exist", () =>
      fixture(async () => {
        const downSql = readRollbackBodySql();

        expect(downSql).toMatch(
          /LOCK TABLE public\.site_domain_verification_attempts IN ACCESS EXCLUSIVE MODE NOWAIT/i,
        );
        expect(downSql).toMatch(
          /LOCK TABLE public\.site_domain_proof_evidence IN ACCESS EXCLUSIVE MODE NOWAIT/i,
        );
        expect(downSql).toMatch(
          /LOCK TABLE private\.reserved_domain_hosts IN ACCESS EXCLUSIVE MODE NOWAIT/i,
        );

        const customReserved = `a11-ops-${id.TA.slice(0, 8)}.hope-missions.org`;
        await db.query(
          "insert into private.reserved_domain_hosts(host, reason) values ($1, 'Owner added manual reservation')",
          [customReserved],
        );

        await db.query("savepoint a11_down_check");

        let downErr: {
          code?: string;
          message?: string;
          detail?: string;
        } | null = null;

        try {
          await db.query(downSql);
        } catch (error) {
          downErr = error as {
            code?: string;
            message?: string;
            detail?: string;
          };
        } finally {
          await db.query("rollback to savepoint a11_down_check");
        }

        expect(downErr?.code, "way-back Down must refuse 55000").toBe("55000");
        expect(`${downErr?.message ?? ""} ${downErr?.detail ?? ""}`).toMatch(
          /reserved_domain_hosts/,
        );

        const preserved = await db.query(
          "select host from private.reserved_domain_hosts where host = $1",
          [customReserved],
        );

        expect(preserved.rows).toHaveLength(1);

        await db.query(
          "delete from private.reserved_domain_hosts where host = $1",
          [customReserved],
        );
        const unclaimedHost = `b9-unclaimed-${id.TA.slice(0, 8)}.hope-missions.org`;
        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'B9 T20 open')",
          [id.TA],
        );

        const unclaimedStart = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${unclaimedHost}','${id.siteA}',array['website']::text[],'production') as result`,
          true,
        );

        expect(unclaimedStart.code, unclaimedStart.message).toBeNull();
        await db.query(
          "delete from private.domain_onboarding_enabled_tenants where tenant_id = $1",
          [id.TA],
        );

        await db.query("savepoint b9_unclaimed_down");

        let err: { code?: string; message?: string; detail?: string } | null =
          null;

        try {
          await db.query(downSql);
        } catch (error) {
          err = error as { code?: string; message?: string; detail?: string };
        } finally {
          await db.query("rollback to savepoint b9_unclaimed_down");
        }

        expect(
          err?.code,
          "way-back Down must refuse 55000 when only an unclaimed attempt exists",
        ).toBe("55000");
        expect(`${err?.message ?? ""} ${err?.detail ?? ""}`).toMatch(
          /site_domain_verification_attempts/,
        );
      }));

    it("B6(T15): SQL onboarding commands refuse hosts over 240 characters so _asym-verify.<host> always fits 253", () =>
      fixture(async () => {
        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'B6 T15 open')",
          [id.TA],
        );
        const label60 = "a".repeat(60);
        const host240 = `${label60}.${label60}.${label60}.${"b".repeat(53)}.org`;
        const host241 = `${label60}.${label60}.${label60}.${"b".repeat(54)}.org`;
        expect(host240).toHaveLength(240);
        expect(host241).toHaveLength(241);

        const refused = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${host241}','${id.siteA}',array['website']::text[],'production')`,
        );

        expect(refused.code).toBe("22023");

        const accepted = await runAs(
          "authenticated",
          ADM,
          `select public.start_domain_verification('${id.TA}','${host240}','${id.siteA}',array['website']::text[],'production') as result`,
        );

        expect(accepted.code, accepted.message).toBeNull();
      }));

    const sharedDomainCommands = async () =>
      (
        await db.query(
          "select oid::regprocedure::text as signature, prosrc as body from pg_proc where pronamespace='tenant_guard'::regnamespace and (proname like '%domain%' or proname='designate_home') order by 1",
        )
      ).rows;

    it("G2: executable single-transaction way-back file refuses before changing anything on reserved-host/attempt/claim/later-version, removes both ledger versions, restores pre-N5 state and ACL sets, and lets both Ups reapply cleanly", async () => {
      const originalCommands = await sharedDomainCommands();
      const rehearsal = new Replay(ADMIN_URL, false);
      onTestFinished(async () => {
        await rehearsal.close();
      });
      await rehearsal.build();
      const db = await rehearsal.db();

      const rollbackFile = path.resolve(
        process.cwd(),
        "supabase/migrations/rollback_20261201040000_n5_1_domain_onboarding.sql",
      );

      const tablesUpFile = path.resolve(
        process.cwd(),
        "supabase/migrations/20261201040000_n5_1_domain_onboarding_tables.sql",
      );

      const commandsUpFile = path.resolve(
        process.cwd(),
        "supabase/migrations/20261201040100_n5_1_domain_onboarding_commands.sql",
      );

      expect(existsSync(rollbackFile), rollbackFile).toBe(true);
      const rollbackSource = readFileSync(rollbackFile, "utf-8");
      expect(rollbackSource).toMatch(/^\\set ON_ERROR_STOP on\b/m);
      expect(rollbackSource).toMatch(/no release.*preview rebuild/i);
      expect(rollbackSource).toMatch(/never pasted/i);
      const commitMatch = /^COMMIT;\s*$/m.exec(rollbackSource);
      expect(commitMatch, "missing COMMIT; in rollback file").not.toBeNull();
      const beforeCommit = rollbackSource.slice(0, commitMatch!.index);

      const afterCommit = rollbackSource
        .slice(commitMatch!.index + commitMatch![0].length)
        .trim();

      expect(
        afterCommit,
        "P3: rollback file must execute nothing after COMMIT;",
      ).toBe("");
      expect(
        beforeCommit,
        "P3: PostgREST schema reload must run inside the same transaction before COMMIT;",
      ).toMatch(
        /NOTIFY\s+pgrst\s*,\s*'reload schema'|pg_notify\s*\(\s*'pgrst'\s*,\s*'reload schema'\s*\)/i,
      );

      const runPsqlFile = (
        filePath: string,
        label: string,
        withOnErrorStopFlag = true,
      ) =>
        runPsqlFileWithDeadline({
          databaseUrl: rehearsal.url,
          filePath,
          label,
          withOnErrorStopFlag,
          timeoutMs: 25_000,
        });

      const n5Functions = [
        "public.start_domain_verification(uuid,text,uuid,text[],text)",
        "public.cancel_domain_verification(uuid,uuid)",
        "public.touch_domain_verification_check(uuid,uuid)",
        "public.read_tenant_domain_onboarding(uuid)",
        "public.activate_domain(uuid,text)",
        "public.start_first_domain_verification(uuid,text,uuid,text[],text,text)",
        "public.touch_operator_domain_verification_check(uuid,uuid)",
        "public.record_domain_attachment(uuid,text,text)",
        "public.designate_first_home(uuid,text,text)",
        "public.read_operator_domain_onboarding(uuid)",
        "public.claim_verified_domain(uuid,timestamptz,jsonb)",
        "public.record_domain_check(bigint,timestamptz,text,uuid,uuid,jsonb)",
        "tenant_guard.start_domain_verification(uuid,text,uuid,text[],text)",
        "tenant_guard.cancel_domain_verification(uuid,uuid)",
        "tenant_guard.touch_domain_verification_check(uuid,uuid)",
        "tenant_guard.read_tenant_domain_onboarding(uuid)",
        "tenant_guard.activate_domain(uuid,text)",
        "tenant_guard.claim_verified_domain(uuid,uuid,timestamptz,jsonb)",
        "tenant_guard.record_domain_check(uuid,bigint,timestamptz,text,uuid,uuid,jsonb)",
        "platform.start_first_domain_verification(uuid,text,uuid,text[],text,text)",
        "platform.touch_operator_domain_verification_check(uuid,uuid)",
        "platform.record_domain_attachment(uuid,text,text)",
        "platform.designate_first_home(uuid,text,text)",
        "platform.read_operator_domain_onboarding(uuid)",
        "private.activate_site_domain(uuid,text,uuid,uuid)",
        "private.record_site_domain_check(uuid,bigint,timestamptz,text,uuid,uuid,jsonb)",
        "private.claim_site_domain(uuid,uuid,timestamptz,jsonb)",
        "private.is_domain_onboarding_enabled(uuid)",
        "private.is_reserved_domain_host(text)",
        "private.validate_domain_host(text)",
      ];

      const readFunctionSet = async (signatures: readonly string[]) => {
        const res = await db.query<{
          sig: string;
          owner: string | null;
          acl: string[] | null;
        }>(
          `select s.sig,
                  pg_catalog.pg_get_userbyid(p.proowner) as owner,
                  case when p.oid is null then null else (
                    select coalesce(array_agg(x::text order by x::text), array[]::text[])
                      from unnest(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) as x
                  ) end as acl
             from unnest($1::text[]) as s(sig)
             left join pg_catalog.pg_proc as p
               on p.oid = pg_catalog.to_regprocedure(s.sig)
            order by s.sig`,
          [signatures],
        );

        return res.rows;
      };

      const readTableAclSet = async (rel: string) => {
        const res = await db.query<{ acl: string[] }>(
          `select coalesce(array_agg(x::text order by x::text), array[]::text[]) as acl
             from pg_catalog.pg_class as c,
                  unnest(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) as x
            where c.oid = pg_catalog.to_regclass($1)`,
          [rel],
        );

        return res.rows[0]?.acl ?? [];
      };

      const readFieldPolicySet = async () => {
        const res = await db.query<{ row_key: string }>(
          `select record_type || ':' || field_key || ':' || surface || ':' || visible::text || ':' || editable::text || ':' || exportable::text || ':' || sensitivity_category::text as row_key
             from public.field_policies
            where tenant_id is null
              and (
                record_type in ('site_domain_verification_attempts', 'site_domain_proof_evidence')
                or (record_type = 'site_domains' and field_key = 'claim_attempt_id')
              )
            order by 1`,
        );

        return res.rows.map((r) => r.row_key);
      };

      const ledgerExists = readRequiredRow(
        (
          await db.query<{ present: boolean }>(
            "select pg_catalog.to_regclass('supabase_migrations.schema_migrations') is not null as present",
          )
        ).rows[0],
      ).present;

      let createdLedger = false;
      let originalLedgerRows: string[] = [];
      let tornDown = false;
      const customReserved = `g2-down-${randomUUID().slice(0, 8)}.hope-missions.org`;
      const tempTenant = randomUUID();
      const overrideTenant = randomUUID();
      const tempUser = randomUUID();
      const tempSite = randomUUID();
      const tempHost = `g2-att-${tempTenant.slice(0, 8)}.hope-missions.org`;
      const p5SentinelVersion = "20240101000000";
      const p5SentinelName = "p5_ledger_sentinel";
      const p5SentinelStatements = ["SELECT 1", "SELECT 2"];
      let seededP5Sentinel = false;

      try {
        if (ledgerExists) {
          const inserted = await db.query<{ version: string }>(
            `insert into supabase_migrations.schema_migrations (version, statements, name)
             values ($1, $2::text[], $3)
             on conflict (version) do nothing
             returning version`,
            [p5SentinelVersion, p5SentinelStatements, p5SentinelName],
          );

          seededP5Sentinel = inserted.rows.length > 0;
        }

        try {
          if (!ledgerExists) {
            await db.query("create schema if not exists supabase_migrations");
            await db.query(
              "create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text)",
            );
            createdLedger = true;
          }

          originalLedgerRows = (
            await db.query<{ row_json: string }>(
              "select pg_catalog.to_jsonb(sm)::text as row_json from supabase_migrations.schema_migrations as sm order by sm.version",
            )
          ).rows.map((r) => r.row_json);

          const sourceVersions = listSourceMigrations({
            root: process.cwd(),
          }).supabase;

          const appliedUpToN5 = sourceVersions.filter(
            (v) => v <= "20261201040100",
          );

          await db.query("delete from supabase_migrations.schema_migrations");
          await db.query(
            "insert into supabase_migrations.schema_migrations (version) select v from unnest($1::text[]) as v on conflict do nothing",
            [appliedUpToN5],
          );

          await db.query(
            "insert into supabase_migrations.schema_migrations (version) values ('20991231000000') on conflict do nothing",
          );

          const laterRefusal = await runPsqlFile(
            rollbackFile,
            "later-version refusal",
            false,
          );

          expect(laterRefusal.status).not.toBe(0);
          expect(laterRefusal.stderr).toMatch(
            /n5_1_domain_onboarding_down_refused/,
          );
          await db.query(
            "delete from supabase_migrations.schema_migrations where version = '20991231000000'",
          );

          await db.query(
            "insert into private.reserved_domain_hosts (host, reason) values ($1, 'G2 owner reservation')",
            [customReserved],
          );

          const reservedRefusal = await runPsqlFile(
            rollbackFile,
            "owner-added reserved-host refusal",
            false,
          );

          expect(reservedRefusal.status).not.toBe(0);
          expect(reservedRefusal.stderr).toMatch(
            /n5_1_domain_onboarding_down_refused/,
          );
          expect(reservedRefusal.stderr).toMatch(/reserved_domain_hosts/);
          const afterReservedRefusalFns = await readFunctionSet(n5Functions);
          expect(afterReservedRefusalFns.every((r) => r.owner !== null)).toBe(
            true,
          );

          const ledgerAfterRefusal = (
            await db.query<{ version: string }>(
              "select version from supabase_migrations.schema_migrations where version in ('20261201040000', '20261201040100') order by version",
            )
          ).rows.map((r) => r.version);

          expect(ledgerAfterRefusal).toEqual([
            "20261201040000",
            "20261201040100",
          ]);
          await db.query(
            "delete from private.reserved_domain_hosts where host = $1",
            [customReserved],
          );

          await db.query(
            "insert into public.tenants (id, name, slug, status) values ($1, 'G2 Temp', $2, 'active')",
            [tempTenant, `g2-temp-${tempTenant.slice(0, 8)}`],
          );
          await db.query("insert into auth.users (id) values ($1)", [tempUser]);
          await db.query(
            "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Default', true, 'active')",
            [tempSite, tempTenant],
          );
          const token = `asym-verify=${"a".repeat(64)}`;
          await db.query(
            `insert into public.site_domain_verification_attempts
            (tenant_id, environment, host, site_id, surfaces, challenge_record_name, challenge_token, challenge_sha256, started_by_kind, started_by, expires_at)
           values ($1, 'production', $2, $3, array['website']::text[], '_asym-verify.' || $2, $4, pg_catalog.sha256(pg_catalog.convert_to($4, 'UTF8')), 'operator', $5, now() + interval '7 days')`,
            [tempTenant, tempHost, tempSite, token, tempUser],
          );

          const attemptRefusal = await runPsqlFile(
            rollbackFile,
            "unclaimed-attempt refusal",
            false,
          );

          expect(attemptRefusal.status).not.toBe(0);
          expect(attemptRefusal.stderr).toMatch(
            /n5_1_domain_onboarding_down_refused/,
          );
          expect(attemptRefusal.stderr).toMatch(
            /site_domain_verification_attempts/,
          );
          await db.query(
            "delete from public.site_domain_verification_attempts where tenant_id = $1",
            [tempTenant],
          );
          await db.query("delete from public.sites where id = $1", [tempSite]);
          await db.query("delete from public.tenants where id = $1", [
            tempTenant,
          ]);
          await db.query("delete from auth.users where id = $1", [tempUser]);

          const beforeFns = await readFunctionSet([
            ...n5Functions,
            "tenant_guard.designate_home(uuid,text)",
          ]);

          const beforeSiteDomainsAcl = await readTableAclSet(
            "public.site_domains",
          );

          const beforePolicies = await readFieldPolicySet();

          await db.query(
            "insert into public.tenants (id, name, slug, status) values ($1, 'P4 Policy Org', $2, 'active')",
            [overrideTenant, `p4-org-${overrideTenant.slice(0, 8)}`],
          );
          await db.query(
            `insert into public.field_policies (record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category)
           values
             ('site_domains', 'claim_attempt_id', 'mission_control', $1, false, false, false, 'internal'),
             ('site_domain_verification_attempts', 'host', 'mission_control', $1, false, false, false, 'internal')`,
            [overrideTenant],
          );

          const reloadPayloads: string[] = [];

          const onPgrstNotify = (msg: {
            channel: string;
            payload?: string;
          }) => {
            if (msg.channel === "pgrst" && msg.payload) {
              reloadPayloads.push(msg.payload);
            }
          };

          db.on("notification", onPgrstNotify);
          await db.query("listen pgrst");
          let fullDown: { status: number; stdout: string; stderr: string };

          try {
            fullDown = await runPsqlFile(rollbackFile, "full way-back", true);
            await db.query("select 1");
          } finally {
            await db.query("unlisten pgrst");
            db.off("notification", onPgrstNotify);
          }

          expect(fullDown.status, fullDown.stderr).toBe(0);
          expect(reloadPayloads).toContain("reload schema");
          tornDown = true;

          const downFns = await readFunctionSet(n5Functions);
          expect(downFns.every((r) => r.owner === null)).toBe(true);

          const restoredHome = (
            await db.query<{
              owner: string;
              prosrc: string;
              acl: string[];
            }>(
              `select pg_catalog.pg_get_userbyid(p.proowner) as owner,
                    p.prosrc,
                    (select coalesce(array_agg(x::text order by x::text), array[]::text[])
                       from unnest(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) as x) as acl
               from pg_catalog.pg_proc as p
              where p.oid = pg_catalog.to_regprocedure('tenant_guard.designate_home(uuid,text)')`,
            )
          ).rows[0]!;

          expect(restoredHome.owner).toBe("tenant_guard");
          expect(restoredHome.prosrc).not.toContain(
            "is_domain_onboarding_enabled",
          );
          expect(restoredHome.acl).toEqual([
            "authenticated=X/tenant_guard",
            "tenant_guard=X/tenant_guard",
          ]);
          await expect(readFieldPolicySet()).resolves.toEqual([]);

          const survivingTenantOverrides = (
            await db.query<{ key: string }>(
              `select record_type || ':' || field_key || ':' || surface as key
               from public.field_policies
              where tenant_id = $1
              order by 1`,
              [overrideTenant],
            )
          ).rows.map((r) => r.key);

          expect(
            survivingTenantOverrides,
            "P4: tenant-owned field_policies overrides must survive the Down",
          ).toEqual([
            "site_domain_verification_attempts:host:mission_control",
            "site_domains:claim_attempt_id:mission_control",
          ]);

          const remainingTables = readRequiredRow(
            (
              await db.query<{ present: boolean }>(
                `select (
               pg_catalog.to_regclass('public.site_domain_verification_attempts') is not null
               or pg_catalog.to_regclass('public.site_domain_proof_evidence') is not null
               or pg_catalog.to_regclass('private.reserved_domain_hosts') is not null
               or pg_catalog.to_regclass('private.domain_onboarding_enabled_tenants') is not null
             ) as present`,
              )
            ).rows[0],
          ).present;

          expect(remainingTables).toBe(false);

          const appliedAfterDown = (
            await db.query<{ version: string }>(
              "select version from supabase_migrations.schema_migrations order by version",
            )
          ).rows.map((r) => r.version);

          expect(appliedAfterDown).not.toContain("20261201040000");
          expect(appliedAfterDown).not.toContain("20261201040100");

          const order = checkMigrationOrder({
            ledger: "supabase",
            source: sourceVersions,
            applied: appliedAfterDown,
          });

          expect(order.ok, order.reason).toBe(true);
          expect(order.pending).toContain("20261201040000");
          expect(order.pending).toContain("20261201040100");

          const reappliedT = await runPsqlFile(
            tablesUpFile,
            "re-apply tables Up",
            true,
          );

          expect(reappliedT.status, reappliedT.stderr).toBe(0);

          const reappliedC = await runPsqlFile(
            commandsUpFile,
            "re-apply commands Up",
            true,
          );

          expect(reappliedC.status, reappliedC.stderr).toBe(0);
          tornDown = false;

          const afterFns = await readFunctionSet([
            ...n5Functions,
            "tenant_guard.designate_home(uuid,text)",
          ]);

          expect(afterFns).toEqual(beforeFns);
          await expect(readTableAclSet("public.site_domains")).resolves.toEqual(
            beforeSiteDomainsAcl,
          );
          await expect(readFieldPolicySet()).resolves.toEqual(beforePolicies);
        } finally {
          const cleanupErrors: string[] = [];

          const recordCleanup = async (
            step: string,
            fn: () => Promise<unknown>,
          ) => {
            try {
              await fn();
            } catch (error) {
              cleanupErrors.push(
                `${step}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          };

          if (tornDown) {
            await recordCleanup("reapply 20261201040000", async () => {
              const r = await runPsqlFile(
                tablesUpFile,
                "cleanup reapply tables Up",
                true,
              );

              if (r.status !== 0) {
                throw new Error(r.stderr);
              }
            });
            await recordCleanup("reapply 20261201040100", async () => {
              const r = await runPsqlFile(
                commandsUpFile,
                "cleanup reapply commands Up",
                true,
              );

              if (r.status !== 0) {
                throw new Error(r.stderr);
              }
            });
          }

          await recordCleanup("delete custom reserved host", async () => {
            const exists = (
              await db.query<{ present: boolean }>(
                "select pg_catalog.to_regclass('private.reserved_domain_hosts') is not null as present",
              )
            ).rows[0]?.present;

            if (exists) {
              await db.query(
                "delete from private.reserved_domain_hosts where host = $1",
                [customReserved],
              );
            }
          });
          await recordCleanup("delete temp attempt", async () => {
            const exists = (
              await db.query<{ present: boolean }>(
                "select pg_catalog.to_regclass('public.site_domain_verification_attempts') is not null as present",
              )
            ).rows[0]?.present;

            if (exists) {
              await db.query(
                "delete from public.site_domain_verification_attempts where tenant_id = $1",
                [tempTenant],
              );
            }
          });
          await recordCleanup("delete temp site", () =>
            db.query("delete from public.sites where id = $1", [tempSite]),
          );
          await recordCleanup("delete temp tenant", () =>
            db.query("delete from public.tenants where id = $1", [tempTenant]),
          );
          await recordCleanup("delete P4 tenant field_policies overrides", () =>
            db.query("delete from public.field_policies where tenant_id = $1", [
              overrideTenant,
            ]),
          );
          await recordCleanup("delete P4 override tenant", () =>
            db.query("delete from public.tenants where id = $1", [
              overrideTenant,
            ]),
          );
          await recordCleanup("delete temp user", () =>
            db.query("delete from auth.users where id = $1", [tempUser]),
          );

          if (createdLedger) {
            await recordCleanup("drop temp ledger", () =>
              db.query(
                "drop table if exists supabase_migrations.schema_migrations",
              ),
            );
          } else {
            await recordCleanup("restore ledger", async () => {
              await db.query(
                "delete from supabase_migrations.schema_migrations",
              );

              if (originalLedgerRows.length > 0) {
                await db.query(
                  `insert into supabase_migrations.schema_migrations
                   select (pg_catalog.jsonb_populate_record(null::supabase_migrations.schema_migrations, raw::jsonb)).*
                     from unnest($1::text[]) as raw
                   on conflict (version) do nothing`,
                  [originalLedgerRows],
                );
              }
            });
          }

          if (cleanupErrors.length > 0) {
            throw new Error(
              `G2 way-back cleanup failed: ${cleanupErrors.join("; ")}`,
            );
          }
        }

        if (seededP5Sentinel) {
          const restored = (
            await db.query<{
              version: string;
              name: string | null;
              statements: string[] | null;
            }>(
              "select version, name, statements from supabase_migrations.schema_migrations where version = $1",
              [p5SentinelVersion],
            )
          ).rows[0];

          expect(
            restored,
            "P5: way-back test must restore whole schema_migrations rows including name and statements",
          ).toEqual({
            version: p5SentinelVersion,
            name: p5SentinelName,
            statements: p5SentinelStatements,
          });
        }
      } finally {
        if (seededP5Sentinel) {
          await db.query(
            "delete from supabase_migrations.schema_migrations where version = $1",
            [p5SentinelVersion],
          );
        }
      }

      await expect(sharedDomainCommands()).resolves.toEqual(originalCommands);
    }, 180_000);
  },
);
