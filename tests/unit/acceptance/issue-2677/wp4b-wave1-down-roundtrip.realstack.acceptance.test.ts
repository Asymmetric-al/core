import { readFileSync } from "node:fs";

import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";

const PR1_MIGRATION =
  "supabase/migrations/20270134010000_wp4b_pr1_mc_reads.sql";
const PR2_MIGRATION =
  "supabase/migrations/20270135010000_wp4b_pr2_support_hub.sql";
const WAVE3_MIGRATION =
  "supabase/migrations/20270144010000_wp4b_wave3_settings_ops.sql";

async function wave3PolicyName(db: pg.Client) {
  const result = await db.query<{ polname: string }>(
    `SELECT polname FROM pg_policy
      WHERE polrelid = 'public.workflow_dispatch_requests'::regclass
        AND polname IN ('member_invitation_dispatch_insert', 'tenant_guard_dispatch_insert_allowlist')`,
  );
  return result.rows.map((row) => row.polname);
}

function extractDownSql(filePath: string) {
  const raw = readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/);
  const start = lines.findIndex((line) =>
    /^--\s*(?:--\s*)?Down\s+begins\b/i.test(line.trimStart()),
  );
  const end = lines.findIndex(
    (line, index) =>
      index > start && /^--\s*(?:--\s*)?Down\s+ends\b/i.test(line.trimStart()),
  );
  if (start < 0 || end < 0) {
    throw new Error(`Could not locate Down block in ${filePath}`);
  }
  return lines
    .slice(start + 1, end)
    .map((line) => line.replace(/^\s*--\s?/, ""))
    .filter(
      (line) =>
        !/^\s*(?:BEGIN|COMMIT)\s*;\s*$/i.test(line) &&
        !/^\s*SELECT\s+(?:pg_catalog\.)?pg_notify\(/i.test(line),
    )
    .join("\n");
}

function extractUpBodySql(filePath: string) {
  const raw = readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/);
  const beginIndex = lines.findIndex((line) => /^\s*BEGIN\s*;\s*$/i.test(line));
  let commitIndex = -1;
  for (let i = lines.length - 1; i > beginIndex; i -= 1) {
    if (/^\s*COMMIT\s*;\s*$/i.test(lines[i]!)) {
      commitIndex = i;
      break;
    }
  }
  if (beginIndex < 0 || commitIndex < 0) {
    throw new Error(`Could not locate BEGIN/COMMIT body in ${filePath}`);
  }
  return lines.slice(beginIndex + 1, commitIndex).join("\n");
}

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrate database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

function dropBracketProblems(downSql: string) {
  let inRole = false;
  const problems: string[] = [];
  for (const stmt of downSql.split(";")) {
    if (/\bSET\s+LOCAL\s+ROLE\s+tenant_guard\b/i.test(stmt)) inRole = true;
    if (/\bRESET\s+ROLE\b/i.test(stmt)) inRole = false;
    const match =
      /\bDROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?(tenant_guard\.\w+)/i.exec(stmt);
    if (match && !inRole) problems.push(`unbracketed DROP ${match[1]!}`);
  }
  if (!downSql.includes("SET LOCAL ROLE tenant_guard;"))
    problems.push("no SET LOCAL ROLE tenant_guard");
  if (!downSql.includes("RESET ROLE;")) problems.push("no RESET ROLE");
  return problems;
}

function createBracketProblems(downSql: string) {
  return [
    "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
    "SET LOCAL ROLE tenant_guard;",
    "RESET ROLE;",
    "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
  ]
    .filter((statement) => !downSql.includes(statement))
    .map((statement) => `missing ${statement}`);
}

describe("WP4b Wave 1 (#3128 and #3129) Down ownership brackets", () => {
  it("20270135010000 (#3129) Down wraps every tenant_guard.* DROP inside SET LOCAL ROLE tenant_guard ... RESET ROLE", () => {
    expect(dropBracketProblems(extractDownSql(PR2_MIGRATION))).toEqual([]);
  });

  it("20270134010000 (#3128) Down replaces tenant_guard.create_crm_note inside SET LOCAL ROLE tenant_guard ... RESET ROLE", () => {
    expect(createBracketProblems(extractDownSql(PR1_MIGRATION))).toEqual([]);
  });

  it("D-18 (AL-2671 lane A3, item 15): the two bracket checks read the statements' order, not only that each is present", () => {
    const drop =
      "DROP FUNCTION IF EXISTS tenant_guard.support_send_reply(uuid);";
    expect(
      dropBracketProblems(
        ["RESET ROLE;", "SET LOCAL ROLE tenant_guard;", drop].join("\n"),
      ),
    ).not.toEqual([]);
    expect(
      dropBracketProblems(
        [
          "SET LOCAL ROLE tenant_guard;",
          drop,
          "RESET ROLE;",
          "SET LOCAL ROLE tenant_guard;",
        ].join("\n"),
      ),
    ).not.toEqual([]);
    expect(
      dropBracketProblems(
        ["SET LOCAL ROLE tenant_guard;", drop, "RESET ROLE;"].join("\n"),
      ),
    ).toEqual([]);
    const replace =
      "CREATE OR REPLACE FUNCTION tenant_guard.create_crm_note(p uuid) RETURNS void LANGUAGE sql AS $$ SELECT 1; $$;";
    expect(
      createBracketProblems(
        [
          "SET LOCAL ROLE tenant_guard;",
          replace,
          "RESET ROLE;",
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
        ].join("\n"),
      ),
    ).not.toEqual([]);
    expect(
      createBracketProblems(
        [
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "SET LOCAL ROLE tenant_guard;",
          "RESET ROLE;",
          replace,
          "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
        ].join("\n"),
      ),
    ).not.toEqual([]);
    expect(
      createBracketProblems(
        [
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "SET LOCAL ROLE tenant_guard;",
          replace,
          "RESET ROLE;",
          "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});

describe.skipIf(!ADMIN_URL)(
  "WP4b Wave 1 (#3128 and #3129) real-stack Down and re-apply round-trip",
  () => {
    let db: pg.Client;

    beforeEach(async () => {
      db = new pg.Client({ connectionString: ADMIN_URL });
      await db.connect();
      await db.query("BEGIN");
    });

    afterEach(async () => {
      try {
        await db.query("ROLLBACK");
      } finally {
        await db.end();
      }
    });

    it("executes 20270135010000 (#3129) Down cleanly under SET LOCAL ROLE tenant_guard and re-applies cleanly", async () => {
      const downSql = extractDownSql(PR2_MIGRATION);
      const upSql = extractUpBodySql(PR2_MIGRATION);

      await db.query(extractDownSql(WAVE3_MIGRATION));
      expect(await wave3PolicyName(db)).toEqual([
        "member_invitation_dispatch_insert",
      ]);
      await db.query(downSql);

      const afterDown = await db.query(
        `SELECT
           (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = 'tenant_guard'
               AND (p.proname LIKE 'support_%' OR p.proname LIKE 'inbound_email_%')) AS tg_fns,
           (SELECT count(*)::int FROM public.field_policies
             WHERE record_type = 'support_hub_report_buckets' AND tenant_id IS NULL) AS fp_rows,
           pg_catalog.to_regprocedure('public.support_member_names(uuid,uuid[])') IS NULL AS reader_dropped,
           pg_catalog.has_schema_privilege('tenant_guard', 'tenant_guard', 'CREATE') AS has_create`,
      );
      expect(afterDown.rows[0]).toEqual({
        tg_fns: 0,
        fp_rows: 0,
        reader_dropped: true,
        has_create: false,
      });

      await db.query(upSql);

      const afterReapply = await db.query(
        `SELECT
           (SELECT count(*)::int FROM pg_proc p
              JOIN pg_namespace n ON n.oid = p.pronamespace
              JOIN pg_roles r ON r.oid = p.proowner
             WHERE n.nspname = 'tenant_guard'
               AND r.rolname = 'tenant_guard'
               AND (p.proname LIKE 'support_%' OR p.proname LIKE 'inbound_email_%')) AS tg_fns,
           (SELECT count(*)::int FROM public.field_policies
             WHERE record_type = 'support_hub_report_buckets' AND tenant_id IS NULL) AS fp_rows,
           pg_catalog.to_regprocedure('public.support_member_names(uuid,uuid[])') IS NOT NULL AS reader_restored`,
      );
      expect(afterReapply.rows[0]).toEqual({
        tg_fns: 18,
        fp_rows: 30,
        reader_restored: true,
      });

      await db.query(extractUpBodySql(WAVE3_MIGRATION));
      expect(await wave3PolicyName(db)).toEqual([
        "tenant_guard_dispatch_insert_allowlist",
      ]);
    });

    it("executes 20270134010000 (#3128) Down cleanly under SET LOCAL ROLE tenant_guard and re-applies cleanly", async () => {
      const downSql = extractDownSql(PR1_MIGRATION);
      const upSql = extractUpBodySql(PR1_MIGRATION);

      await db.query(downSql);

      const afterDown = await db.query(
        `SELECT
           pg_catalog.to_regprocedure('public.current_tenant_shell()') IS NULL AS shell_dropped,
           pg_catalog.to_regprocedure('public.admin_missionary_directory_rows(integer,integer)') IS NULL AS dir_dropped,
           pg_catalog.to_regprocedure('public.staff_post_authors(uuid[])') IS NULL AS authors_dropped,
           EXISTS (
             SELECT 1 FROM pg_policy
              WHERE polrelid = 'public.crm_notes'::regclass
                AND polname = 'crm_notes_tenant_insert'
           ) AS insert_policy_restored,
           (SELECT r.rolname FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
             WHERE p.oid = 'tenant_guard.create_crm_note(uuid,uuid,text,text,text,text,text,text,uuid)'::regprocedure) AS note_owner,
           pg_catalog.has_schema_privilege('tenant_guard', 'tenant_guard', 'CREATE') AS has_create`,
      );
      expect(afterDown.rows[0]).toEqual({
        shell_dropped: true,
        dir_dropped: true,
        authors_dropped: true,
        insert_policy_restored: true,
        note_owner: "tenant_guard",
        has_create: false,
      });

      await db.query(upSql);

      const afterReapply = await db.query(
        `SELECT
           pg_catalog.to_regprocedure('public.current_tenant_shell()') IS NOT NULL AS shell_restored,
           pg_catalog.to_regprocedure('public.admin_missionary_directory_rows(integer,integer)') IS NOT NULL AS dir_restored,
           pg_catalog.to_regprocedure('public.staff_post_authors(uuid[])') IS NOT NULL AS authors_restored,
           NOT EXISTS (
             SELECT 1 FROM pg_policy
              WHERE polrelid = 'public.crm_notes'::regclass
                AND polname = 'crm_notes_tenant_insert'
           ) AS insert_policy_removed,
           (SELECT r.rolname FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
             WHERE p.oid = 'tenant_guard.create_crm_note(uuid,uuid,text,text,text,text,text,text,uuid)'::regprocedure) AS note_owner`,
      );
      expect(afterReapply.rows[0]).toEqual({
        shell_restored: true,
        dir_restored: true,
        authors_restored: true,
        insert_policy_removed: true,
        note_owner: "tenant_guard",
      });
    });

    it("executes stacked Wave 3 Down -> #3129 Down -> #3128 Down -> #3128 Up -> #3129 Up -> Wave 3 Up round-trip cleanly inside one rolled-back transaction", async () => {
      await db.query(extractDownSql(WAVE3_MIGRATION));
      await db.query(extractDownSql(PR2_MIGRATION));
      await db.query(extractDownSql(PR1_MIGRATION));
      await db.query(extractUpBodySql(PR1_MIGRATION));
      await db.query(extractUpBodySql(PR2_MIGRATION));
      await db.query(extractUpBodySql(WAVE3_MIGRATION));
      expect(await wave3PolicyName(db)).toEqual([
        "tenant_guard_dispatch_insert_allowlist",
      ]);

      const check = await db.query(
        `SELECT
           pg_catalog.to_regprocedure('public.current_tenant_shell()') IS NOT NULL AS pr1_ok,
           pg_catalog.to_regprocedure('tenant_guard.support_send_reply(uuid,text,text,jsonb,text,text,jsonb)') IS NOT NULL AS pr2_ok,
           pg_catalog.to_regprocedure('tenant_guard.inbound_email_route_to_support_hub(uuid,uuid,text,text,text,text[],text[],text[],text,text,text,text[],text,text,timestamptz)') IS NOT NULL AS pr2_worker_ok`,
      );
      expect(check.rows[0]).toEqual({
        pr1_ok: true,
        pr2_ok: true,
        pr2_worker_ok: true,
      });
    });
  },
);
