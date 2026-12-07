import { readFileSync } from "node:fs";
import { expect, it, describe } from "vitest";
import pg from "pg";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  isLoopbackDatabaseUrl,
  spawnPsql,
} from "../../../../scripts/lib/psql.mjs";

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

describe.skipIf(!ADMIN_URL)("staff authority in the migrated database", () => {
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
      expect(await singlyGuardedCommandNames(db)).toEqual([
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
      ]);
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
