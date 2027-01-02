import { z } from "zod";
import { readRows, readText } from "../issue-2681/postgres-result";
import { expect, it, describe, test } from "vitest";
import { Client } from "pg";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { fixtureIds, fixtureSql } from "../issue-2675/harness";
import { createProviderSession } from "../shared/provider-session";
import {
  isLoopbackDatabaseUrl,
  spawnPsql,
} from "../../../../scripts/lib/psql.mjs";

const GUARDED_COMMANDS = [
  "activate_domain",
  "allow_agent_connection",
  "approve_native_books",
  "begin_accounting_connection",
  "begin_payment_account_onboarding",
  "cancel_domain_verification",
  "change_membership_role",
  "confirm_accounting_policy",
  "create_site",
  "decide_accounting_donor_terms",
  "decide_accounting_placed_gifts",
  "decide_identity_access",
  "designate_home",
  "erase_person",
  "invite_member",
  "invite_worker",
  "make_agent",
  "revoke_membership",
  "revoke_membership_invitation",
  "set_account_brand",
  "set_agent_rights",
  "set_assignment_legal_entity",
  "set_card_fee_setting",
  "set_legal_entity_tax_id",
  "set_legal_entity_tax_time_zone",
  "set_missionary_gift_statement",
  "set_own_member_care",
  "set_security_clearance_role",
  "set_site_identity",
  "set_site_status",
  "start_domain_verification",
  "start_identity_emergency",
  "start_sealed_care_emergency",
  "touch_domain_verification_check",
];

const PRE_ADMISSION_TENANT_WRAPPERS = [
  "admin_workflow_run_summaries",
  "admit_worker_restricted_photo",
  "create_care_private_note",
  "create_care_thread_post",
  "log_care_activity",
  "set_manual_attention_flag",
  "upsert_care_goal",
  "upsert_care_requirement",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

async function singlyGuardedCommandNames(db: Client): Promise<string[]> {
  const res =
    await db.query(`select proname from pg_proc where pronamespace='tenant_guard'::regnamespace
        group by proname having count(*)=1 and bool_and(prosrc ~* 'BEGIN[[:space:]]+v_ctx[[:space:]]*:=[[:space:]]*tenant_guard[.]begin_human_command[(][^;]+;[[:space:]]*PERFORM[[:space:]]+private[.]require_fresh_staff_proof[(]')
        order by proname`);

  return readRows(res.rows).map((row) => readText(row.proname));
}

async function preAdmissionTenantWrapperNames(db: Client): Promise<string[]> {
  const res =
    await db.query(`select p.proname from pg_proc p where p.pronamespace='public'::regnamespace
        and position('authz.current_tenant_id()' in lower(p.prosrc)) > 0
        and exists(select from pg_proc c where c.pronamespace='tenant_guard'::regnamespace
          and c.prosrc ilike '%tenant_guard.begin_human_command(%'
          and strpos(lower(p.prosrc),'tenant_guard.'||c.proname||'(') > strpos(lower(p.prosrc),'authz.current_tenant_id()'))
        order by p.proname`);

  return readRows(res.rows).map((row) => readText(row.proname));
}

type Answer = {
  rows: ReturnType<typeof readRows>;
  code?: string;
  hint?: string;
};

async function callAs(
  db: Client,
  role: "authenticated" | "tenant_guard",
  claims: { sub: string; session_id: string },
  headers: Record<string, string>,
  sql: string,
): Promise<Answer> {
  await db.query("savepoint n6_gate_caller");

  try {
    await db.query(
      `select set_config('request.jwt.claims', $1, true),
              set_config('request.jwt.claim.sub', '', true),
              set_config('request.headers', $2, true)`,
      [JSON.stringify({ ...claims, role }), JSON.stringify(headers)],
    );
    await db.query(`set local role ${role}`);

    return { rows: readRows((await db.query(sql)).rows) };
  } catch (error) {
    const e = z
      .object({ code: z.string().optional(), hint: z.string().optional() })
      .parse(error);

    return { rows: [], code: e.code, hint: e.hint };
  } finally {
    await db.query("rollback to savepoint n6_gate_caller");
  }
}

describe.skipIf(!ADMIN_URL)("staff authority in the migrated database", () => {
  it("leaves every guarded command owned by tenant_guard, and tenant_guard without CREATE on its own schema", async () => {
    expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
    const db = new Client({ connectionString: ADMIN_URL });
    await db.connect();

    try {
      const schema = await db.query(
        "select has_schema_privilege('tenant_guard', 'tenant_guard', 'CREATE') as can_create",
      );

      expect(schema.rows).toEqual([{ can_create: false }]);

      const owners = await db.query(
        `select proname, pg_get_userbyid(proowner) as owner, prosecdef
           from pg_proc
          where pronamespace = 'tenant_guard'::regnamespace and proname = any($1::text[])
          order by proname`,
        [GUARDED_COMMANDS],
      );

      expect(owners.rows).toEqual(
        GUARDED_COMMANDS.map((proname) => ({
          proname,
          owner: "tenant_guard",
          prosecdef: true,
        })),
      );
    } finally {
      await db.end();
    }
  });

  it.each([
    {
      entry: "tenant_guard.begin_human_command(uuid,text)",
      expired: { rows: [], code: "42501", hint: "SESSION_EXPIRED" },
      role: "tenant_guard" as const,
      sql: (tenant: string) =>
        `select (tenant_guard.begin_human_command('${tenant}', 'people.manage_members')).assignment_id as assignment`,
    },
    {
      entry: "authz.request_assignment()",
      expired: { rows: [{ assignment: null }] },
      role: "authenticated" as const,
      sql: () =>
        "select membership_id as assignment from authz.request_assignment()",
    },
  ])(
    "$entry returns staff authority on a fresh provider session and none once the session is 12 hours 1 minute old",
    async ({ entry, role, sql, expired }) => {
      expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
      const db = new Client({ connectionString: ADMIN_URL });
      const id = fixtureIds();
      await db.connect();
      await db.query("begin");

      try {
        await db.query(fixtureSql(id));

        const session = await createProviderSession(
          db,
          readText(id.UADM),
          id.TA,
        );

        const ask = () =>
          callAs(
            db,
            role,
            { sub: readText(id.UADM), session_id: session },
            {
              "x-asym-tenant": readText(id.TA),
              "x-asym-assignment": readText(id.mAdm),
            },
            sql(readText(id.TA)),
          );

        const fresh = await ask();
        expect(fresh.code, entry).toBeUndefined();
        expect(fresh.rows, entry).toEqual([{ assignment: id.mAdm }]);

        await db.query(
          "update auth.sessions set created_at = now() - interval '12 hours 1 minute' where id = $1",
          [session],
        );
        const aged = await ask();

        expect(aged, entry).toEqual(expired);
      } finally {
        await db.query("rollback");
        await db.end();
      }
    },
  );

  it("requires fresh proof immediately after admission in exactly the guarded commands", async () => {
    expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
    const db = new Client({ connectionString: ADMIN_URL });
    await db.connect();

    try {
      await expect(singlyGuardedCommandNames(db)).resolves.toEqual(
        GUARDED_COMMANDS,
      );
    } finally {
      await db.end();
    }
  });

  it("detects an additional overload of a guarded command", async () => {
    expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
    const db = new Client({ connectionString: ADMIN_URL });
    await db.connect();

    try {
      await db.query("BEGIN");
      await db.query(
        "CREATE FUNCTION tenant_guard.create_site() RETURNS boolean LANGUAGE sql AS 'SELECT false'",
      );
      await expect(singlyGuardedCommandNames(db)).resolves.not.toContain(
        "create_site",
      );
    } finally {
      await db.query("ROLLBACK");
      await db.end();
    }
  });

  it("keeps only the approved public wrappers that read current_tenant_id before command admission", async () => {
    expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
    const db = new Client({ connectionString: ADMIN_URL });
    await db.connect();

    try {
      await expect(preAdmissionTenantWrapperNames(db)).resolves.toEqual(
        PRE_ADMISSION_TENANT_WRAPPERS,
      );

      await db.query("BEGIN");

      try {
        await db.query(`
          CREATE FUNCTION public._n6_gate_pre_admission_probe() RETURNS void
          LANGUAGE plpgsql AS $$
          DECLARE
            v_tenant uuid := authz.current_tenant_id();
          BEGIN
            PERFORM tenant_guard.create_site(v_tenant, 'probe', 'probe');
          END;
          $$
        `);
        await expect(preAdmissionTenantWrapperNames(db)).resolves.toContain(
          "_n6_gate_pre_admission_probe",
        );
      } finally {
        await db.query("ROLLBACK");
      }
    } finally {
      await db.end();
    }
  });

  it("expires staff access to the directory, invitations and Storage while preserving donor folders", () => {
    expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);

    const result = spawnPsql({
      databaseUrl: ADMIN_URL,
      cwd: process.cwd(),
      input: undefined,
      args: [
        "-Xq",
        "-v",
        "ON_ERROR_STOP=1",
        "-f",
        "tests/integration/supabase/staff-membership-reads.sql",
      ],
    });

    expect(result.status, result.stderr?.toString()).toBe(0);
  });

  it("enforces lifetime, idle time, provider sign-out and organization/session-bound proof", () => {
    expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);

    const result = spawnPsql({
      databaseUrl: ADMIN_URL,
      cwd: process.cwd(),
      input: undefined,
      args: [
        "-Xq",
        "-v",
        "ON_ERROR_STOP=1",
        "-f",
        "tests/integration/supabase/staff-database-gate.sql",
      ],
    });

    expect(result.status, result.stderr?.toString()).toBe(0);
  });
});
