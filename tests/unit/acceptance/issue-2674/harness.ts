/**
 * AL-2674 (WP1 slice 1.1a) shared fixtures for the real-stack suites. They run
 * against the migrated database named by TENANT_GUARD_IT_ADMIN_DATABASE_URL
 * (a PG17 superuser URL, as in CI’s database jobs); without it they skip,
 * except in those jobs, where they fail. Every check is one transaction that is
 * always rolled back. Callers are emulated as PostgREST does it: SET LOCAL
 * ROLE plus request.jwt.claims and request.headers. The single-claim setting
 * request.jwt.claim.sub, which current PostgREST no longer sets, stays empty,
 * so the guard resolves the caller from the JSON claims setting (AL-2674 A9).
 */
import { isObject } from "../../helpers/workflow-values";
import { readColumn, readRows, readText } from "../../../fixtures/pg-results";
import { DONOR_MOVE_DEPENDENTS } from "../issue-1133/field-files";
import { fixtureSessionId } from "../shared/provider-session";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import type pg from "pg";

export const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

export { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";

export const MIG = "supabase/migrations";
export const COMMAND_LANE_MIGRATION = `${MIG}/20261117034638_command_lane_human_entry_points.sql`;
export const PLATFORM_MIGRATION = `${MIG}/20261117034650_platform_schema_marker_and_health.sql`;
export const DEFAULTS_MIGRATION = `${MIG}/20261117034926_close_default_privileges_and_demo_grants.sql`;
export const GUARD_CLI = "scripts/db/require-disposable-database.mjs";

export const read = (file: string) =>
  existsSync(file) ? readFileSync(file, "utf-8") : "";

/** The statements between a migration's `BEGIN;` and `COMMIT;` lines. */
export function migrationBody(file: string) {
  const m = /^BEGIN;$([\s\S]*)^COMMIT;$/m.exec(read(file));

  if (!m || m[1] === undefined) {
    throw new Error(`${file} must wrap its body in BEGIN; ... COMMIT;`);
  }

  return m[1];
}

const DONOR_MOVES_NEWEST_FIRST = [
  "20270357366802_al2671_validate_donor_moves.sql",
  "20270357366801_al2671_donor_account_move.sql",
];

const LATER_WORKFLOW_READERS_NEWEST_FIRST = [
  "20270357470900_al2598_reimport.sql",
  "20270357470600_al2598_run_reversal.sql",
  "20270357470500_al2594_correct_people.sql",
  "20270357470400_al2598_heavy_jobs.sql",
  "20270357470300_al2586_prepare_reversal.sql",
  "20270357470200_al2586_import_effects.sql",
  "20270357366959_al2579_bring_held_rows_in.sql",
  "20270357366958_al2575_clear_values.sql",
  "20270357366957_al2569_same_file.sql",
  "20270357366956_al2584_results.sql",
  ...DONOR_MOVES_NEWEST_FIRST,
  "20270357366752_al2575_replace_values.sql",
  "20270357366753_al2579_held_review.sql",
  "20270357366751_al2579_held_expiry.sql",
  "20270357366750_al2575_fill_or_ignore.sql",
  "20270357366749_al2565_manage_mappings.sql",
  "20270357366748_al2565_remembered_mappings.sql",
  "20270357366747_al2565_value_choices.sql",
  "20270357366746_al2566_discard_drafts.sql",
  "20270357366745_al2580_rename_import.sql",
  "20270357366744_al2576_resume.sql",
  "20270357366743_al2576_suspended_organization.sql",
  "20270357366742_al2566_two_people.sql",
  "20270357366741_al620_shared_mailbox_import.sql",
  "20270357366714_al2580_one_summary.sql",
  "20270357366713_al2566_follow_only.sql",
  "20270357366712_al2543_long_files.sql",
  "20270357366711_al2569_review_and_filing.sql",
  "20270357366710_al2543_import_rights.sql",
  "20270357366709_al2567_plan_edits.sql",
  "20270357366680_al3339_inbound_staff_recovery.sql",
  "20270357366679_al3339_inbound_dispatch_order.sql",
  "20270357366678_al2564_xlsx_files.sql",
  "20270357366677_al2576_every_end.sql",
]
  .toSorted()
  .toReversed();

const undoAndRedo = (newestFirst: readonly string[]) => ({
  back: newestFirst
    .map((file) => migrationBody(`supabase/migrations/rollback_${file}`))
    .join("\n"),
  forward: newestFirst
    .toReversed()
    .map((file) => migrationBody(`supabase/migrations/${file}`))
    .join("\n"),
});

const swapImportRights = (from: string, to: string) => `
  DO $swap$
  BEGIN
    IF pg_catalog.to_regprocedure('authz.${from}(uuid)') IS NOT NULL THEN
      ALTER FUNCTION authz.assignment_capabilities(uuid) RENAME TO ${to};
      ALTER FUNCTION authz.${from}(uuid) RENAME TO assignment_capabilities;
    END IF;
  END
  $swap$;`;

const beneathImportRights = (sql: string) =>
  [
    swapImportRights("before_import_test", "import_test_wrapper"),
    sql,
    swapImportRights("import_test_wrapper", "before_import_test"),
  ].join("\n");

const isAfterDonorMoves = (file: string) =>
  DONOR_MOVE_DEPENDENTS.every((dependent) => file > dependent);

const dependentSteps = undoAndRedo(DONOR_MOVE_DEPENDENTS.toReversed());

const withDonorMoveDependents = (newestFirst: readonly string[]) => {
  const newer = undoAndRedo(newestFirst.filter(isAfterDonorMoves));

  const older = undoAndRedo(
    newestFirst.filter((file) => !isAfterDonorMoves(file)),
  );

  return {
    back: [
      newer.back,
      beneathImportRights(dependentSteps.back),
      older.back,
    ].join("\n"),
    forward: [
      older.forward,
      beneathImportRights(dependentSteps.forward),
      newer.forward,
    ].join("\n"),
  };
};

export const afterDonorMoves = withDonorMoveDependents(
  LATER_WORKFLOW_READERS_NEWEST_FIRST.filter(isAfterDonorMoves),
);

export const donorMoves = undoAndRedo(DONOR_MOVES_NEWEST_FIRST);

export const laterWorkflowReaders = withDonorMoveDependents(
  LATER_WORKFLOW_READERS_NEWEST_FIRST,
);

export function stepsAfter(file: string, through?: string) {
  const place = LATER_WORKFLOW_READERS_NEWEST_FIRST.indexOf(file);

  if (place === -1) {
    throw new Error(`${file} is not in the order of the import steps`);
  }

  const start =
    through === undefined
      ? 0
      : LATER_WORKFLOW_READERS_NEWEST_FIRST.indexOf(through);

  if (start === -1 || start > place) {
    throw new Error(
      "The last installed step must be at or after the requested one",
    );
  }

  const steps = LATER_WORKFLOW_READERS_NEWEST_FIRST.slice(start, place);

  const isPastDonorMoves =
    isAfterDonorMoves(file) ||
    (through !== undefined && !isAfterDonorMoves(through));

  return isPastDonorMoves ? undoAndRedo(steps) : withDonorMoveDependents(steps);
}

/** A migration's `DO $$` block whose first line is `-- post-assert: <tag>`, verbatim. */
export function postAssert(file: string, tag: string) {
  const start = read(file).indexOf(`DO $$\n-- post-assert: ${tag}\n`);

  if (start === -1) {
    throw new Error(`${file} has no post-assert "${tag}"`);
  }

  const end = read(file).indexOf("$$;", start + "DO $$".length);

  return read(file).slice(start, end + "$$;".length);
}

/**
 * Fixture ids. TA, TB tenants. U1: one live staff/finance row in TA (m1).
 * U2: two live rows in TA (m2a staff/development, m2b donor), one inactive row
 * in TA (m2c missionary) and one live row in TB (m2d donor). U3: a donor in
 * TB only (m3).
 */
export function fixtureIds() {
  const id: Record<string, string> & { TA: string; U1: string; U3: string } = {
    TA: randomUUID(),
    TB: randomUUID(),
    U1: randomUUID(),
    U2: randomUUID(),
    U3: randomUUID(),
    m1: randomUUID(),
    m2a: randomUUID(),
    m2b: randomUUID(),
    m2c: randomUUID(),
    m2d: randomUUID(),
    m3: randomUUID(),
  };

  return id;
}

export function fixtureSql(id: Record<string, string>) {
  const q = (k: string) => `'${id[k]}'`;

  const rows: [string, string, string, string, string | null, boolean][] = [
    ["m1", "U1", "TA", "staff", "finance", true],
    ["m2a", "U2", "TA", "staff", "development", true],
    ["m2b", "U2", "TA", "donor", null, true],
    ["m2c", "U2", "TA", "missionary", null, false],
    ["m2d", "U2", "TB", "donor", null, true],
    ["m3", "U3", "TB", "donor", null, true],
  ];

  // Since AL-2675 the sign-up trigger also gives each new login a donor
  // membership in the demo tenant; the fixture removes it so each user holds
  // exactly the rows below.
  return `insert into public.tenants (id, name, slug) values (${q("TA")}, 'acc2674 A', 'acc2674-' || ${q("TA")}), (${q("TB")}, 'acc2674 B', 'acc2674-' || ${q("TB")});
    insert into auth.users (id) values (${q("U1")}), (${q("U2")}), (${q("U3")});
    delete from authz.memberships where user_id in (${q("U1")}, ${q("U2")}, ${q("U3")});
    insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active) values ${rows
      .map(
        ([m, u, t, role, staff, live]) =>
          `(${q(m)}, ${q(u)}, ${q(t)}, '${role}', ${staff ? `'${staff}'` : "null"}, ${live})`,
      )
      .join(", ")};`;
}

export type Outcome = {
  rows: ReturnType<typeof readRows>;
  code: string | null;
  message: string;
};

export type Caller = {
  /** Fixture key of the JWT subject, or null for no session. */
  sub?: string | null;
  /** Authenticator assurance level claim, e.g. aal2. */
  aal?: string;
  /** Request headers as PostgREST sets them (lowercased names). */
  headers?: Record<string, string>;
};

/** Runs one statement as `role` for `caller`, inside a savepoint that is always rolled back. */
export function asRole(db: pg.Client, id: Record<string, string>) {
  return async (
    role: string,
    caller: Caller,
    sql: string,
  ): Promise<Outcome> => {
    await db.query("savepoint acc2674");

    try {
      const sessionId = await fixtureSessionId(
        db,
        role,
        caller.sub ? id[caller.sub] : null,
        caller.headers?.["x-asym-tenant"],
      );

      await db.query(`set local role ${role}`);
      const sub = caller.sub ? id[caller.sub] : "";

      const claims = caller.sub
        ? JSON.stringify({
            session_id: sessionId,
            sub,
            role,
            ...(caller.aal ? { aal: caller.aal } : undefined),
          })
        : "";

      await db.query(
        `select set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true)`,
        [claims, caller.headers ? JSON.stringify(caller.headers) : ""],
      );
      const r = await db.query(sql);

      return {
        rows: readRows(r.rows),
        code: null,
        message: "",
      };
    } catch (error) {
      const code = isObject(error) && "code" in error ? error.code : undefined;

      const message =
        isObject(error) && "message" in error ? error.message : undefined;

      return {
        rows: [],
        code: code === null || code === undefined ? "?" : readText(code),
        message:
          message === null || message === undefined
            ? String(error)
            : readText(message),
      };
    } finally {
      await db.query("rollback to savepoint acc2674");
    }
  };
}

/** A call of `fn` (regprocedure text) with a typed NULL for every argument. */
export async function nullCall(db: pg.Client, fn: string) {
  const r = await db.query(
    `select coalesce(string_agg('NULL::' || format_type(t, NULL), ', ' order by o), '') a
       from unnest((select proargtypes::oid[] from pg_proc where oid = $1::regprocedure)) with ordinality u(t, o)`,
    [fn],
  );

  const name = fn.slice(0, fn.indexOf("("));

  return `select ${name}(${readText(readColumn(r.rows[0], "a"))})`;
}
