import { readFileSync } from "node:fs";
import { expect, it, describe } from "vitest";
import pg from "pg";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { fixtureIds, fixtureSql } from "../issue-2675/harness";
import { createProviderSession } from "../shared/provider-session";
import {
  isLoopbackDatabaseUrl,
  spawnPsql,
} from "../../../../scripts/lib/psql.mjs";

const GUARDED_COMMANDS = [
  "activate_domain",
  "begin_payment_account_onboarding",
  "cancel_domain_verification",
  "change_membership_role",
  "create_site",
  "designate_home",
  "invite_member",
  "invite_worker",
  "revoke_membership",
  "revoke_membership_invitation",
  "set_account_brand",
  "set_legal_entity_tax_id",
  "set_site_identity",
  "set_site_status",
  "start_domain_verification",
  "touch_domain_verification_check",
];

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

it("replaces guarded command bodies as their owner and releases schema creation before commit", () => {
  const migration = readFileSync(
    "supabase/migrations/20261205010100_n6_staff_database_gate.sql",
    "utf8",
  );
  expect(migration).toMatch(
    /GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;\s*SET LOCAL ROLE tenant_guard;\s*DO \$guarded_commands\$/i,
  );
  expect(migration).toMatch(
    /END \$guarded_commands\$;\s*RESET ROLE;\s*REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;\s*COMMIT;/i,
  );
});

async function singlyGuardedCommandNames(db: pg.Client): Promise<string[]> {
  const res =
    await db.query(`select proname from pg_proc where pronamespace='tenant_guard'::regnamespace
        group by proname having count(*)=1 and bool_and(prosrc ~* 'BEGIN[[:space:]]+v_ctx[[:space:]]*:=[[:space:]]*tenant_guard[.]begin_human_command[(][^;]+;[[:space:]]*PERFORM[[:space:]]+private[.]require_fresh_staff_proof[(]')
        order by proname`);
  return res.rows.map((row) => row.proname);
}

type Answer = { rows: Record<string, unknown>[]; code?: string; hint?: string };

async function callAs(
  db: pg.Client,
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
    return { rows: (await db.query(sql)).rows };
  } catch (error) {
    const e = error as { code?: string; hint?: string };
    return { rows: [], code: e.code, hint: e.hint };
  } finally {
    await db.query("rollback to savepoint n6_gate_caller");
  }
}

describe.skipIf(!ADMIN_URL)("staff authority in the migrated database", () => {
  it("leaves every guarded command owned by tenant_guard, and tenant_guard without CREATE on its own schema", async () => {
    expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
    const db = new pg.Client({ connectionString: ADMIN_URL });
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
      role: "tenant_guard" as const,
      sql: (tenant: string) =>
        `select (tenant_guard.begin_human_command('${tenant}', 'people.manage_members')).assignment_id as assignment`,
    },
    {
      entry: "authz.request_assignment()",
      role: "authenticated" as const,
      sql: () =>
        "select membership_id as assignment from authz.request_assignment()",
    },
  ])(
    "$entry returns staff authority on a fresh provider session and none once the session is 12 hours 1 minute old",
    async ({ entry, role, sql }) => {
      expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
      const db = new pg.Client({ connectionString: ADMIN_URL });
      const id = fixtureIds();
      await db.connect();
      await db.query("begin");
      try {
        await db.query(fixtureSql(id));
        const session = await createProviderSession(db, id.UADM!, id.TA!);
        const ask = () =>
          callAs(
            db,
            role,
            { sub: id.UADM!, session_id: session },
            { "x-asym-tenant": id.TA!, "x-asym-assignment": id.mAdm! },
            sql(id.TA!),
          );

        const fresh = await ask();
        expect(fresh.code, entry).toBeUndefined();
        expect(fresh.rows, entry).toEqual([{ assignment: id.mAdm }]);

        await db.query(
          "update auth.sessions set created_at = now() - interval '12 hours 1 minute' where id = $1",
          [session],
        );
        const aged = await ask();
        if (role === "tenant_guard") {
          expect(aged, entry).toMatchObject({
            code: "42501",
            hint: "SESSION_EXPIRED",
          });
        } else {
          expect(aged.code, entry).toBeUndefined();
          expect(aged.rows, entry).toEqual([{ assignment: null }]);
        }
      } finally {
        await db.query("rollback");
        await db.end();
      }
    },
  );

  it.each([
    [
      "tenant_guard.begin_human_command(uuid,text)",
      "private.staff_session_is_current",
    ],
    ["authz.request_assignment()", "private.staff_session_is_current"],
  ])(
    "%s checks the provider session before returning staff authority",
    async (signature, predicate) => {
      expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
      const db = new pg.Client({ connectionString: ADMIN_URL });
      await db.connect();
      try {
        const res = await db.query(
          "select pg_get_functiondef($1::regprocedure) as body",
          [signature],
        );
        expect(res.rows[0].body).toContain(predicate);
      } finally {
        await db.end();
      }
    },
  );

  it("requires fresh proof immediately after admission in exactly the guarded commands", async () => {
    expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
    const db = new pg.Client({ connectionString: ADMIN_URL });
    await db.connect();
    try {
      expect(await singlyGuardedCommandNames(db)).toEqual(GUARDED_COMMANDS);
    } finally {
      await db.end();
    }
  });

  it("detects an additional overload of a guarded command", async () => {
    expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
    const db = new pg.Client({ connectionString: ADMIN_URL });
    await db.connect();
    try {
      await db.query("BEGIN");
      await db.query(
        "CREATE FUNCTION tenant_guard.create_site() RETURNS boolean LANGUAGE sql AS 'SELECT false'",
      );
      expect(await singlyGuardedCommandNames(db)).not.toContain("create_site");
    } finally {
      await db.query("ROLLBACK");
      await db.end();
    }
  });

  it("expires staff access to the directory, invitations and Storage while preserving donor folders", () => {
    expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
    const result = spawnPsql({
      databaseUrl: ADMIN_URL,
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
