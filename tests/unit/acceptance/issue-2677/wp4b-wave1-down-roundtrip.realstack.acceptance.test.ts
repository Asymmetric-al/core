import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";

import { readColumn, readText } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";
import { RECEIVING_NEWEST_FIRST } from "../issue-2681/support-address-migrations";
import { fixtureSessionId } from "../shared/provider-session";

const PR1_MIGRATION =
  "supabase/migrations/20270134010000_wp4b_pr1_mc_reads.sql";

const PR2_MIGRATION =
  "supabase/migrations/20270135010000_wp4b_pr2_support_hub.sql";

const WAVE3_MIGRATION =
  "supabase/migrations/20270144010000_wp4b_wave3_settings_ops.sql";

async function wave3PolicyName(db: Client) {
  const result = await db.query<{ polname: string }>(
    `SELECT polname FROM pg_policy
      WHERE polrelid = 'public.workflow_dispatch_requests'::regclass
        AND polname IN ('member_invitation_dispatch_insert', 'tenant_guard_dispatch_insert_allowlist')`,
  );

  return result.rows.map((row) => row.polname);
}

function extractDownSql(filePath: string) {
  const raw = readFileSync(filePath, "utf-8");
  const lines = raw.split(/\r?\n/);

  const start = lines.findIndex((line) =>
    /^--\s*(?:--\s*)?Down\s+begins\b/i.test(line.trimStart()),
  );

  const end = lines.findIndex(
    (line, index) =>
      index > start && /^--\s*(?:--\s*)?Down\s+ends\b/i.test(line.trimStart()),
  );

  if (start === -1 || end === -1) {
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

function extractTransactionBody(filePath: string) {
  const raw = readFileSync(filePath, "utf-8");
  const lines = raw.split(/\r?\n/);
  const beginIndex = lines.findIndex((line) => /^\s*BEGIN\s*;\s*$/i.test(line));

  const commitIndex = lines.findLastIndex(
    (line, index) => index > beginIndex && /^\s*COMMIT\s*;\s*$/i.test(line),
  );

  if (beginIndex === -1 || commitIndex === -1) {
    throw new Error(`Could not locate BEGIN/COMMIT body in ${filePath}`);
  }

  return lines.slice(beginIndex + 1, commitIndex).join("\n");
}

const LATER_SUPPORT_MIGRATIONS = [
  "20270357366577_al2899_support_handover.sql",
  "20270357366583_al2671_support_reply_plans.sql",
  "20270357366671_al3339_support_move_source.sql",
  "20270357366677_al2576_every_end.sql",
  "20270357366678_al2564_xlsx_files.sql",
  "20270357366679_al3339_inbound_dispatch_order.sql",
  "20270357366680_al3339_inbound_staff_recovery.sql",
  "20270357366686_al2899_case_files.sql",
  "20270357366709_al2567_plan_edits.sql",
  "20270357366710_al2543_import_rights.sql",
  "20270357366711_al2569_review_and_filing.sql",
  "20270357366712_al2543_long_files.sql",
  "20270357366713_al2566_follow_only.sql",
  "20270357366714_al2580_one_summary.sql",
  "20270357366741_al620_shared_mailbox_import.sql",
  "20270357366742_al2566_two_people.sql",
  "20270357366743_al2576_suspended_organization.sql",
  "20270357366744_al2576_resume.sql",
  "20270357366745_al2580_rename_import.sql",
  "20270357366746_al2566_discard_drafts.sql",
  "20270357366747_al2565_value_choices.sql",
  "20270357366748_al2565_remembered_mappings.sql",
  "20270357366749_al2565_manage_mappings.sql",
  "20270357366750_al2575_fill_or_ignore.sql",
  "20270357366751_al2579_held_expiry.sql",
  "20270357366752_al2575_replace_values.sql",
  "20270357366753_al2579_held_review.sql",
  "20270357366781_al1743_support_reply.sql",
  "20270357366795_al1668_support_cover.sql",
  "20270357366796_al1835_recorded_requests.sql",
  "20270357366798_al1668_unassigned_conversations.sql",
  "20270357366811_al1668_cover_refuses_first.sql",
  ...RECEIVING_NEWEST_FIRST.toReversed(),
  "20270357366904_al2584_results.sql",
  "20270357366905_al2569_same_file.sql",
  "20270357366906_al2575_clear_values.sql",
  "20270357366907_al2579_bring_held_rows_in.sql",
  "20270357470200_al2586_import_effects.sql",
  "20270357470300_al2586_prepare_reversal.sql",
  "20270357470400_al2598_heavy_jobs.sql",
  "20270357470500_al2594_correct_people.sql",
  "20270357470600_al2598_run_reversal.sql",
  "20270357470900_al2598_reimport.sql",
];

async function rollBackLaterSupport(db: Client) {
  for (const file of LATER_SUPPORT_MIGRATIONS.toReversed()) {
    await db.query(
      extractTransactionBody(`supabase/migrations/rollback_${file}`),
    );
  }

  const answer = await db.query(
    "SELECT pg_catalog.pg_get_functiondef('public.admin_workflow_run_summaries()'::regprocedure) AS definition",
  );

  return readText(readColumn(answer.rows[0], "definition"));
}

async function reapplyLaterSupport(db: Client, summary: string) {
  await db.query(summary);

  for (const file of LATER_SUPPORT_MIGRATIONS) {
    await db.query(extractTransactionBody(`supabase/migrations/${file}`));
  }
}

async function caseLogDefinition(db: Client) {
  const answer = await db.query(
    "SELECT pg_catalog.pg_get_functiondef('tenant_guard.sealed_care_case_log(uuid,uuid,timestamptz,uuid)'::regprocedure) AS definition",
  );

  return readText(readColumn(answer.rows[0], "definition"));
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrate database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

function withoutDollarBodies(sql: string) {
  return sql.replaceAll(/\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/g, " ");
}

function dropBracketProblems(downSql: string) {
  const code = withoutDollarBodies(downSql);
  const problems: string[] = [];
  let inRole = false;
  let sawSet = false;

  for (const stmt of code.split(";")) {
    if (/\bSET\s+LOCAL\s+ROLE\s+tenant_guard\b/i.test(stmt)) {
      if (inRole) {
        problems.push("SET LOCAL ROLE tenant_guard again before RESET ROLE");
      }

      inRole = true;
      sawSet = true;
      continue;
    }

    if (/\bRESET\s+ROLE\b/i.test(stmt)) {
      if (!inRole) {
        problems.push("RESET ROLE with no SET LOCAL ROLE tenant_guard open");
      }

      inRole = false;
      continue;
    }

    const match =
      /\bDROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?(tenant_guard\.\w+)/i.exec(stmt);

    if (match && !inRole) {
      problems.push(`unbracketed DROP ${match[1]}`);
    }
  }

  if (!sawSet) {
    problems.push("no SET LOCAL ROLE tenant_guard");
  }

  if (inRole) {
    problems.push("SET LOCAL ROLE tenant_guard is never reset");
  }

  return problems;
}

const CREATE_BRACKET_ORDER: [string, RegExp][] = [
  [
    "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard",
    /\bGRANT\s+CREATE\s+ON\s+SCHEMA\s+tenant_guard\s+TO\s+tenant_guard\s*;/gi,
  ],
  ["SET LOCAL ROLE tenant_guard", /\bSET\s+LOCAL\s+ROLE\s+tenant_guard\s*;/gi],
  [
    "CREATE OR REPLACE FUNCTION tenant_guard.create_crm_note",
    /\bCREATE\s+OR\s+REPLACE\s+FUNCTION\s+tenant_guard\.create_crm_note\s*\(/gi,
  ],
  ["RESET ROLE", /\bRESET\s+ROLE\s*;/gi],
  [
    "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard",
    /\bREVOKE\s+CREATE\s+ON\s+SCHEMA\s+tenant_guard\s+FROM\s+tenant_guard\s*;/gi,
  ],
];

function createBracketProblems(downSql: string) {
  const code = withoutDollarBodies(downSql);
  const problems: string[] = [];
  const positions: { label: string; index: number }[] = [];

  for (const [label, pattern] of CREATE_BRACKET_ORDER) {
    const found = [...code.matchAll(pattern)].map((match) => match.index);

    if (found.length !== 1) {
      problems.push(`${label} occurs ${found.length} times, not once`);
    }

    positions.push({ label, index: found[0] ?? -1 });
  }

  if (problems.length > 0) {
    return problems;
  }

  let previous;

  for (const position of positions) {
    if (previous !== undefined && position.index < previous.index) {
      problems.push(`${position.label} comes before ${previous.label}`);
    }

    previous = position;
  }

  return problems;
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
    let db: Client;

    beforeEach(async () => {
      db = new Client({ connectionString: ADMIN_URL });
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
      const upSql = extractTransactionBody(PR2_MIGRATION);

      const summary = await rollBackLaterSupport(db);
      await db.query(extractDownSql(WAVE3_MIGRATION));
      await expect(wave3PolicyName(db)).resolves.toEqual([
        "member_invitation_dispatch_insert",
      ]);
      await db.query(downSql);

      const afterDown = await db.query(
        `SELECT
           (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = 'tenant_guard'
               AND (p.proname LIKE 'support_%' OR p.proname LIKE 'inbound_email_%')
               AND p.proname NOT IN (
                 'inbound_email_record_routing_failure',
                 'support_retry_inbound_routing',
                 'support_conversation_was_transferred'
               )) AS tg_fns,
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
               AND (p.proname LIKE 'support_%' OR p.proname LIKE 'inbound_email_%')
               AND p.proname NOT IN (
                 'inbound_email_record_routing_failure',
                 'support_retry_inbound_routing',
                 'support_conversation_was_transferred'
               )) AS tg_fns,
           (SELECT count(*)::int FROM public.field_policies
             WHERE record_type = 'support_hub_report_buckets' AND tenant_id IS NULL) AS fp_rows,
           pg_catalog.to_regprocedure('public.support_member_names(uuid,uuid[])') IS NOT NULL AS reader_restored`,
      );

      expect(afterReapply.rows[0]).toEqual({
        tg_fns: 18,
        fp_rows: 30,
        reader_restored: true,
      });

      await db.query(extractTransactionBody(WAVE3_MIGRATION));
      await reapplyLaterSupport(db, summary);
      await expect(wave3PolicyName(db)).resolves.toEqual([
        "tenant_guard_dispatch_insert_allowlist",
      ]);
    });

    it("executes 20270134010000 (#3128) Down cleanly under SET LOCAL ROLE tenant_guard and re-applies cleanly", async () => {
      const downSql = extractDownSql(PR1_MIGRATION);
      const upSql = extractTransactionBody(PR1_MIGRATION);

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

    it("D-18 (AL-2671 lane A3, item 16): a staff caller writes a CRM note through public.create_crm_note after #3128's Down and after its Up, and may insert into public.crm_notes directly only after the Down", async () => {
      const id = fixtureIds();
      await db.query(fixtureSql(id));

      const asStaff = async (sql: string, params: unknown[]) => {
        await db.query("savepoint act");

        try {
          const sessionId = await fixtureSessionId(
            db,
            "authenticated",
            id.UDEV,
          );

          await db.query("set local role authenticated");
          await db.query(
            "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', $2, true)",
            [
              JSON.stringify({
                session_id: sessionId,
                sub: id.UDEV,
                role: "authenticated",
              }),
              JSON.stringify({
                "x-asym-tenant": id.TA,
                "x-asym-assignment": id.mDev,
              }),
            ],
          );
          await db.query(sql, params);
          await db.query("reset role");
          await db.query(
            "select set_config('request.jwt.claims', '', true), set_config('request.headers', '', true)",
          );
          await db.query("release savepoint act");

          return null;
        } catch (error) {
          await db.query("rollback to savepoint act");

          return isRecord(error) ? (error.code ?? "?") : "?";
        }
      };

      const command = (key: string) =>
        asStaff(
          "select public.create_crm_note($1, $2, 'Meeting', 'Summary', 'standard', null, null, null, $3)",
          [id.TA, key, randomUUID()],
        );

      const direct = (title: string) =>
        asStaff(
          "insert into public.crm_notes (tenant_id, title, body, visibility, author_profile_id) values ($1, $2, 'Body', 'standard', $3)",
          [id.TA, title, id.UDEV],
        );

      const notes = async (column: string, value: string) =>
        (
          await db.query<{
            tenant_id: string;
            author_profile_id: string | null;
          }>(
            `select tenant_id, author_profile_id from public.crm_notes where ${column} = $1`,
            [value],
          )
        ).rows;

      const written = [{ tenant_id: id.TA, author_profile_id: id.UDEV }];

      await db.query(extractDownSql(PR1_MIGRATION));
      const afterDownKey = randomUUID();
      await expect(command(afterDownKey)).resolves.toBeNull();
      await expect(notes("idempotency_key", afterDownKey)).resolves.toEqual(
        written,
      );
      const afterDownTitle = `Direct ${randomUUID()}`;
      await expect(direct(afterDownTitle)).resolves.toBeNull();
      await expect(notes("title", afterDownTitle)).resolves.toEqual(written);

      await db.query(extractTransactionBody(PR1_MIGRATION));
      const afterUpKey = randomUUID();
      await expect(command(afterUpKey)).resolves.toBeNull();
      await expect(notes("idempotency_key", afterUpKey)).resolves.toEqual(
        written,
      );
      const afterUpTitle = `Direct ${randomUUID()}`;
      await expect(direct(afterUpTitle)).resolves.toBe("42501");
      await expect(notes("title", afterUpTitle)).resolves.toEqual([]);
    });

    it("executes stacked Wave 3 Down -> #3129 Down -> #3128 Down -> #3128 Up -> #3129 Up -> Wave 3 Up round-trip cleanly inside one rolled-back transaction", async () => {
      const caseLog = await caseLogDefinition(db);
      const summary = await rollBackLaterSupport(db);
      await db.query(extractDownSql(WAVE3_MIGRATION));
      await db.query(extractDownSql(PR2_MIGRATION));
      await db.query(extractDownSql(PR1_MIGRATION));
      await db.query(extractTransactionBody(PR1_MIGRATION));
      await db.query(extractTransactionBody(PR2_MIGRATION));
      await db.query(extractTransactionBody(WAVE3_MIGRATION));
      await reapplyLaterSupport(db, summary);
      await expect(caseLogDefinition(db)).resolves.toBe(caseLog);
      await expect(wave3PolicyName(db)).resolves.toEqual([
        "tenant_guard_dispatch_insert_allowlist",
      ]);

      const check = await db.query(
        `SELECT
           pg_catalog.to_regprocedure('public.current_tenant_shell()') IS NOT NULL AS pr1_ok,
           pg_catalog.to_regprocedure('tenant_guard.support_send_reply(uuid,text,text,jsonb,text,text,jsonb)') IS NOT NULL AS pr2_ok,
           pg_catalog.to_regprocedure('tenant_guard.inbound_email_route_to_support_hub(uuid,uuid,text,text,text,text[],text[],text[],text,text,text,text[],text,text,timestamptz)') IS NOT NULL AS pr2_worker_ok,
           pg_catalog.to_regprocedure('tenant_guard.support_move_conversation(uuid,text,text,text,boolean,text)') IS NOT NULL AS move_guard_ok,
           pg_catalog.to_regprocedure('public.support_move_conversation(uuid,text,text,text,boolean,text)') IS NOT NULL AS move_api_ok,
           pg_catalog.to_regprocedure('tenant_guard.inbound_email_dispatch_state(uuid,uuid,uuid)') IS NOT NULL AS dispatch_ok,
           pg_catalog.to_regprocedure('public.admin_inbound_processing_issues(uuid,uuid)') IS NOT NULL AS issues_ok,
           pg_catalog.to_regprocedure('public.support_admit_reply(uuid,text,uuid,integer,text,jsonb,jsonb)') IS NOT NULL AS reply_ok,
           pg_catalog.to_regprocedure('public.support_retry_inbound_body(uuid,uuid,uuid)') IS NOT NULL AS retry_ok`,
      );

      expect(check.rows[0]).toEqual({
        pr1_ok: true,
        pr2_ok: true,
        pr2_worker_ok: true,
        move_guard_ok: true,
        move_api_ok: true,
        dispatch_ok: true,
        issues_ok: true,
        retry_ok: true,
        reply_ok: true,
      });
    });
  },
);
