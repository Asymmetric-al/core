import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import type { Json, JsonObject } from "@asym/database/types";
import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { failureSchema } from "../issue-2547/database-world";
import { countOf, finishedImport } from "../issue-2555/sweep-world";
import { readImport, turnOn } from "../issue-2557/harness";
import {
  besideManySmallImports,
  committedRows,
  forgetColumnsTogether,
  inOrder,
  knowsColumnsTogether,
  realWorld,
  removeWorld,
  withoutTriggers,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { giveImportRights } from "../issue-2543/import-rights";
import {
  finishedWithHeld,
  resumeRemaining,
  stoppedWithHeld,
} from "../issue-2579/expiry-scenarios";
import { recordIdOf } from "../issue-2561/people";
import { valueOf } from "../issue-620/harness";
import { MIG, migrationBody, stepsAfter } from "../issue-2674/harness";
import { by, created } from "./stored-effects";
import {
  addEffects,
  asPerson,
  changeImport,
  EARLIER,
  EFFECTS,
  IMPORTS,
  ITEMS,
  OUTCOMES,
  passing,
  personAt,
  preparing,
  recordOf,
  RESULTS,
  REVERSALS,
  REVERSAL_TABLES,
  seedEffects,
  STEPS,
  tagged,
  TURNS,
  withReads,
  wrote,
} from "./stored-reversals";
import type { Preparing, SeedRow, Unit } from "./stored-reversals";

type Rows = Readonly<Record<string, JsonObject>>;

interface Sample {
  readonly own: JsonObject;
  readonly start: JsonObject;
  readonly states: Rows;
  readonly deadline: string;
  readonly running: JsonObject;
  readonly confirmer: {
    readonly user: string;
    readonly profile: string;
    readonly assignment: string;
  };
}

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const MIGRATION = "20270357366973_al2586_prepare_reversal.sql";

const NAMES =
  "imports_migration_(import_reversals|reversal_items|reversal_outcomes|reversal_steps|job_turns)";

const RECORDS = NAMES.replace("|job_turns", "");
const JOB_TURNS = "imports_migration_job_turns";

const CLIENTS = ["anon", "authenticated"];

const COMMANDS = [
  "ack_reversal_notice",
  "apply_reversal_chunk",
  "confirm_import_reversal",
  "give_up_reversal",
  "interrupt_reversal",
  "prepare_import_reversal",
  "read_import_reversals",
  "read_reversal_items",
  "read_reversal_job",
  "read_reversal_notice",
  "read_reversal_page",
  "record_reversal_page",
  "resume_import_reversal",
  "start_waiting_reversal",
  "stop_import_reversal",
];

const FOR_STAFF: readonly string[] = [
  "admin_workflow_run_summaries",
  "read_data_import",
];

const QUEUE_COMMANDS: readonly (readonly [string, string])[] = [
  ["admin_workflow_run_summaries", "authenticated"],
  ["apply_reversal_chunk", "service_role"],
  ["bring_in_held_import_row", "service_role"],
  ["confirm_data_import", "authenticated"],
  ["confirm_import_reversal", "service_role"],
  ["delete_import_sweep_artifact", "service_role"],
  ["end_data_import", "authenticated"],
  ["give_up_held_review", "service_role"],
  ["give_up_import", "service_role"],
  ["give_up_reversal", "service_role"],
  ["interrupt_reversal", "service_role"],
  ["leave_out_held_import_row", "service_role"],
  ["place_import_legal_hold", "authenticated"],
  ["read_data_import", "authenticated"],
  ["read_data_imports", "authenticated"],
  ["read_held_import_rows", "service_role"],
  ["read_held_review", "service_role"],
  ["read_import_chunk", "service_role"],
  ["read_import_chunk_sources", "service_role"],
  ["read_import_job", "service_role"],
  ["read_import_reversals", "service_role"],
  ["read_import_unfiled_duplicates", "service_role"],
  ["read_reversal_job", "service_role"],
  ["read_reversal_page", "service_role"],
  ["record_import_duplicates", "service_role"],
  ["record_import_lost_fields", "service_role"],
  ["record_import_outcomes", "service_role"],
  ["record_reversal_page", "service_role"],
  ["release_import_legal_hold", "authenticated"],
  ["report_import_sweep_page", "service_role"],
  ["request_waiting_import", "service_role"],
  ["resume_data_import", "authenticated"],
  ["resume_import_reversal", "service_role"],
  ["settle_held_review", "service_role"],
  ["settle_import_stop", "service_role"],
  ["start_waiting_import", "service_role"],
  ["start_waiting_reversal", "service_role"],
  ["stop_claimed_import", "service_role"],
  ["stop_held_review", "service_role"],
  ["stop_import_job", "service_role"],
  ["stop_import_reversal", "service_role"],
  ["write_imported_person", "service_role"],
];

const SWITCHES = "public.imports_migration_switch_changes";
const LEDGER = "public.workflow_dispatch_requests";
const LEASES = "public.workflow_chunk_leases";
const HOUR = 3_600_000;
const timeOf = (value: unknown) => Date.parse(z.string().parse(value));

const refusal = (message: string, code = "23514") => ({ code, message });
const MOVE = refusal("imports: the attempt cannot change like this");
const WORK = refusal("imports: the attempt does not fit its stored work");
const UNFIT = refusal("imports: the decisions do not fit the page", "22023");
const LOST = refusal("workflow_chunk_lease_lost", "55000");
const DONE = refusal("", "00000");

const [ANA, BEN, CEM] = [personAt(1), personAt(2), personAt(3)];

const later = (milliseconds: number, from = Date.now()) =>
  new Date(from + milliseconds).toISOString();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2586: the migrate job supplies the admin database URL for preparing a reversal",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2586 an Import reversal is prepared", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  let world: RealWorld;
  let id: string;
  let revision: number;
  let prepare: Preparing;

  beforeAll(async () => {
    await db.connect();
    await db.query("begin");
    world = await realWorld(db);
    await turnOn(world);
    const done = await finishedImport(world);
    ({ id } = done);
    ({ revision } = await readImport(done, id));
    prepare = preparing(world, id);
  });

  beforeEach(async () => {
    await db.query("savepoint test");
  });

  afterEach(async () => {
    await db.query("rollback to savepoint test");
  });

  afterAll(async () => {
    await db.query("rollback");
    await db.end();
  });

  const seed = async (rows: readonly SeedRow[]) => {
    await seedEffects(db, id, rows);
  };

  const attempt = async (sql: string, values: readonly unknown[] = []) => {
    await db.query("savepoint attempt");

    try {
      await db.query(sql, [...values]);

      return DONE;
    } catch (error) {
      return failureSchema.parse(error);
    } finally {
      await db.query("rollback to savepoint attempt");
    }
  };

  const attemptOf = async (reversalId: string) => {
    const [row] = await recordOf(db, REVERSALS, "reversal_id = $1", [
      reversalId,
    ]);

    if (row === undefined) {
      throw new Error("The attempt is not stored");
    }

    return row;
  };

  const stepsOf = async (reversalId: string) =>
    (
      await recordOf(db, STEPS, "reversal_id = $1 order by t.seq", [reversalId])
    ).map(({ step, cause, result }) => [step, cause, result]);

  const itemsOf = async (reversalId: string) =>
    await recordOf(db, ITEMS, "reversal_id = $1 order by t.item_no", [
      reversalId,
    ]);

  const storedCount = async () => {
    const counts = await Promise.all(
      REVERSAL_TABLES.map(
        async (table) => await countOf(db, table, "import_id = $1", [id]),
      ),
    );

    return counts.reduce((sum, count) => sum + count, 0);
  };

  const switchReversal = async (isOn: boolean) => {
    await db.query(
      `insert into ${SWITCHES} (tenant_id, environment, target, revision, was_on, is_on, checked_gates, operator_id, retention_class)
       select $1, private.imports_environment(), 'import_reversal', 1 + count(*), not $2::boolean, $2, '{}', $3, 'run_evidence'
         from ${SWITCHES} where tenant_id = $1 and target = 'import_reversal'`,
      [world.A, isOn, world.operatorId],
    );
  };

  describe("the five records", () => {
    it("are open to the guard alone", async () => {
      const { rows } = await db.query(
        `select c.relname as name, c.relrowsecurity and c.relforcerowsecurity as forced,
                (select jsonb_agg(jsonb_build_array(p.polname, p.polcmd, p.polroles::regrole[]::text,
                                    pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid)))
                   from pg_policy p where p.polrelid = c.oid) as policies,
                (select jsonb_object_agg(g.grantee, g.rights) from (
                   select case a.grantee when 0 then 'public' else a.grantee::regrole::text end as grantee,
                          string_agg(a.privilege_type, ', ' order by a.privilege_type) as rights
                     from aclexplode(c.relacl) a where a.grantee <> c.relowner group by 1) g) as grants
           from pg_class c where c.oid = any ($1::regclass[]) order by 1`,
        [REVERSAL_TABLES],
      );

      const own =
        "(tenant_id = ( SELECT tenant_guard.current_tenant_id() AS current_tenant_id))";

      expect(rows).toEqual(
        [
          ["imports_migration_import_reversals", "INSERT, SELECT, UPDATE"],
          ["imports_migration_job_turns", "INSERT, SELECT, UPDATE"],
          ["imports_migration_reversal_items", "INSERT, SELECT"],
          ["imports_migration_reversal_outcomes", "INSERT, SELECT"],
          ["imports_migration_reversal_steps", "INSERT, SELECT"],
        ].map(([name, rights]) => ({
          name,
          forced: true,
          policies: [
            ["tenant_guard_isolation", "*", "{tenant_guard}", own, own],
          ],
          grants: { tenant_guard: rights },
        })),
      );
      await expect(
        valueOf(
          db,
          `select coalesce(jsonb_agg(r.name), '[]') as value from unnest($1::text[]) r (name)
            where has_sequence_privilege(r.name, pg_get_serial_sequence($2, 'seq'), 'usage, select, update')`,
          [[...CLIENTS, "service_role", "tenant_guard"], STEPS],
        ),
      ).resolves.toEqual([]);

      for (const list of [
        "rls-deny-by-default-exceptions",
        "tenant-policy-exceptions",
        "definer-caller-check-exceptions",
      ]) {
        expect(readFileSync(`docs/security/${list}.json`, "utf-8")).not.toMatch(
          new RegExp(NAMES),
        );
      }
    });

    const reach = async (names: string) => {
      await db.query("set local search_path = ''");

      const { rows } = await db.query(
        `with recursive reach (oid, name) as (
           select p.oid, p.oid::regproc::text from pg_proc p where p.prosrc ~ $2
           union
           select p.oid, p.oid::regproc::text from reach r
             join pg_proc p on p.prosrc ~ ('\\m' || replace(r.name, '.', '\\.') || '\\M')
         )
         select r.name, (select coalesce(jsonb_agg(c.name order by c.name), '[]') from unnest($1::text[]) c (name)
                          where has_function_privilege(c.name, r.oid, 'execute')) as open_to
           from reach r where exists (
             select from unnest($1::text[]) c (name) where has_function_privilege(c.name, r.oid, 'execute'))
          order by 1`,
        [[...CLIENTS, "service_role"], names],
      );

      return z
        .array(z.object({ name: z.string(), open_to: z.array(z.string()) }))
        .parse(rows);
    };

    const bothSchemas = (commands: readonly (readonly [string, string])[]) =>
      ["public", "tenant_guard"].flatMap((schema) =>
        commands.map(([name, caller]) => ({
          name: `${schema}.${name}`,
          open_to: [caller],
        })),
      );

    it("share only their turns with the queue of heavy jobs", async () => {
      await expect(reach(JOB_TURNS)).resolves.toEqual(
        [
          ...bothSchemas(QUEUE_COMMANDS),
          {
            name: "tenant_guard.list_import_legal_holds",
            open_to: ["authenticated"],
          },
        ].toSorted((left, right) => left.name.localeCompare(right.name)),
      );
    });

    it("are reached by the server's reversal functions, and by a signed-in caller only for the history of an import and the list of background jobs", async () => {
      await expect(reach(RECORDS)).resolves.toEqual(
        bothSchemas(
          [...COMMANDS, ...FOR_STAFF, "request_waiting_import"]
            .toSorted((left, right) => left.localeCompare(right))
            .map(
              (name) =>
                [
                  name,
                  FOR_STAFF.includes(name) ? "authenticated" : "service_role",
                ] as const,
            ),
        ),
      );
      await expect(
        valueOf(
          db,
          `select to_jsonb(count(*)) as value from pg_depend d
            where d.classid = 'pg_rewrite'::regclass and d.refobjid = any ($1::regclass[])`,
          [REVERSAL_TABLES],
        ),
      ).resolves.toBe(0);
    });

    it("have no place for a value, a name or a note of the ministry", async () => {
      await expect(
        valueOf(
          db,
          `select jsonb_object_agg(k.name, k.words) as value from (
             select c.relname as name, jsonb_agg(a.attname order by a.attname) as words
               from pg_attribute a join pg_class c on c.oid = a.attrelid
              where c.oid = any ($1::regclass[]) and a.attnum > 0 and not a.attisdropped
                and a.atttypid <> all ('{uuid,bigint,integer,smallint,boolean,timestamptz}'::regtype[])
              group by 1) k`,
          [REVERSAL_TABLES],
        ),
      ).resolves.toEqual({
        imports_migration_import_reversals: [
          "abandon_code",
          "cause",
          "environment",
          "retention_class",
          "state",
        ],
        imports_migration_job_turns: [
          "environment",
          "kind",
          "release_code",
          "retention_class",
        ],
        imports_migration_reversal_items: [
          "action",
          "bucket",
          "environment",
          "family",
          "reason",
          "retention_class",
        ],
        imports_migration_reversal_outcomes: [
          "code",
          "environment",
          "retention_class",
        ],
        imports_migration_reversal_steps: [
          "cause",
          "environment",
          "result",
          "retention_class",
          "step",
        ],
      });
    });

    it("stay closed on every surface", async () => {
      const { rows } = await db.query(
        `select c.relname || '.' || a.attname as name
           from pg_attribute a join pg_class c on c.oid = a.attrelid
           left join public.field_policies f
             on f.tenant_id is null and f.record_type = c.relname and f.field_key = a.attname
          where c.oid = any ($1::regclass[]) and a.attnum > 0 and not a.attisdropped
          group by 1 having count(f.surface) <> 5 or bool_or(f.visible or f.editable or f.exportable) is not false`,
        [REVERSAL_TABLES],
      );

      expect(rows).toEqual([]);
    });

    it("cannot be deleted, and only the header and a turn can change", async () => {
      const frozen = [ITEMS, RESULTS, STEPS].map(
        (table) => `update ${table} set import_id = import_id`,
      );

      await seed([{ row: 2, effects: [wrote(ANA, "city")] }]);
      await prepare.publish(revision);
      await db.query(
        `insert into ${TURNS} (tenant_id, environment, import_id, job_id, turn_no, kind, generation, first_chunk,
           actor_profile, confirmed_user, queued_at, retention_class)
         select tenant_id, environment, import_id, reversal_id, 1, 'import_reversal', 2, 1, prepare_profile,
                prepared_by, now(), 'run_evidence' from ${REVERSALS} where import_id = $1`,
        [id],
      );
      await withoutTriggers(db, [RESULTS], async () => {
        await db.query(
          `insert into ${RESULTS} (tenant_id, environment, import_id, reversal_id, item_no, generation, chunk,
             actor_id, happened_at, code, retention_class)
           select tenant_id, environment, import_id, reversal_id, item_no, 2, 1, gen_random_uuid(), now(), 'edited',
                  'run_evidence' from ${ITEMS} where import_id = $1`,
          [id],
        );
      });

      for (const sql of [
        ...frozen,
        ...REVERSAL_TABLES.map((table) => `delete from ${table}`),
        `truncate ${REVERSAL_TABLES.join(", ")}`,
      ]) {
        await expect(attempt(sql), sql).resolves.toEqual(
          refusal("posted_fact_immutable"),
        );
      }
    });
  });

  const sample = async (): Promise<Sample> => {
    const staff = world.staffOf(world.A);

    const own = {
      tenant_id: world.A,
      environment: await valueOf(
        db,
        "select to_jsonb(private.imports_environment()) as value",
      ),
      import_id: id,
      reversal_id: randomUUID(),
      retention_class: "run_evidence",
    };

    const counts = Object.fromEntries(
      [
        "total",
        "effects",
        "ready",
        "owner_count",
        "stays",
        "restores",
        "empties",
        "removals",
        "people",
        "households",
        "trashes",
        "revisions",
        "work_rank",
        "work_no",
        "examined",
        "applied",
        "skipped",
      ].map((key) => [key, 0]),
    );

    const deadline = z
      .string()
      .parse(
        await valueOf(
          db,
          `select to_jsonb(reversal_deadline) as value from ${IMPORTS} where id = $1`,
          [id],
        ),
      );

    const person = randomUUID();

    const start: JsonObject = {
      ...own,
      ...counts,
      state: "preparing",
      version: 1,
      source_revision: revision,
      through_write: 0,
      prepared_by: staff.user,
      prepare_profile: person,
      prepare_assignment: staff.assignment ?? "",
      acting_user: staff.user,
      acting_profile: person,
      acting_assignment: staff.assignment ?? "",
      generation: 1,
      next_chunk: 1,
      requested_at: later(-5 * HOUR),
      last_progress_at: later(-5 * HOUR),
    };

    const confirmer = {
      user: randomUUID(),
      profile: randomUUID(),
      assignment: randomUUID(),
    };

    const prepared = {
      state: "prepared",
      prepared_at: later(-4 * HOUR),
      expires_at: later(20 * HOUR),
      next_chunk: 2,
      last_progress_at: later(-4 * HOUR),
    };

    const running = {
      ...prepared,
      state: "running",
      confirmed_at: later(-3 * HOUR),
      confirmed_by: confirmer.user,
      confirm_profile: confirmer.profile,
      confirm_assignment: confirmer.assignment,
      acting_user: confirmer.user,
      acting_profile: confirmer.profile,
      acting_assignment: confirmer.assignment,
      generation: 2,
      next_chunk: 1,
      last_progress_at: later(-3 * HOUR),
    };

    const stopping = {
      ...running,
      state: "stopping",
      stopped_by: confirmer.user,
      stop_requested_at: later(-2 * HOUR),
      cause: "asked",
    };

    const states = {
      preparing: {},
      abandoned: { abandoned_at: later(-HOUR), abandon_code: "superseded" },
      prepared,
      expired: { ...prepared, state: "expired", cause: "expired" },
      running,
      stopping,
      stopped: { ...stopping, state: "stopped", stopped_at: later(-HOUR) },
      failed: {
        ...running,
        state: "failed",
        failed_at: later(-HOUR),
        cause: "repeated_failure",
      },
      finished: {
        ...running,
        state: "finished",
        finished_at: later(-HOUR),
      },
      finished_left: {
        ...running,
        state: "finished_left",
        finished_at: later(-HOUR),
      },
    } satisfies Rows;

    return { own, start, states, deadline, running, confirmer };
  };

  const inserting = (table: string, row: JsonObject): [string, [string]] => {
    const names = Object.keys(row).join(", ");

    return [
      `insert into ${table} (${names}) select ${names} from jsonb_populate_record(null::${table}, $1::jsonb)`,
      [JSON.stringify(row)],
    ];
  };

  const unguarded = async (table: string, row: JsonObject) => {
    await withoutTriggers(db, [table], async () => {
      await db.query(...inserting(table, row));
    });
  };

  const checked = async (table: string, row: JsonObject) => {
    await db.query("savepoint checked");
    await db.query(`alter table ${table} disable trigger user`);

    try {
      await db.query(...inserting(table, row));

      return "accepted";
    } catch (error) {
      return z
        .object({
          constraint: z.string().optional(),
          code: z.string(),
          detail: z.string().optional(),
        })
        .transform(
          ({ constraint, code, detail }) =>
            detail?.match(/is not present in table "(.*)"/)?.[1] ??
            constraint ??
            code,
        )
        .parse(error)
        .replace(
          /^imports_migration_(import_reversals_|reversal_items_|reversal_outcomes_|reversal_steps_|job_turns_)?/,
          "",
        );
    } finally {
      await db.query("rollback to savepoint checked");
    }
  };

  const ZERO = "00000000-0000-0000-0000-000000000000";
  const LEFT = { stays: 1, total: 1, effects: 1 };

  const asAnotherOrganization = async <T>(ask: () => Promise<T>) => {
    await db.query("select set_config('app.current_tenant_id', '', true)");
    const answer = await ask();
    await db.query("select set_config('app.current_tenant_id', '', true)");

    return answer;
  };

  describe("what an attempt may look like", () => {
    it("accepts one row for each state", async () => {
      const { start, states } = await sample();

      for (const [name, state] of Object.entries(states)) {
        const left = name === "finished_left" ? LEFT : {};
        await expect(
          checked(REVERSALS, { ...start, ...state, ...left }),
          name,
        ).resolves.toBe("accepted");
      }
    });

    it("refuses every broken pair, sum and state", async () => {
      const { start, states } = await sample();

      const broken: [string, JsonObject, string][] = [
        ["preparing", { reversal_id: ZERO }, "reversal_id_check"],
        [
          "preparing",
          { prepared_by: ZERO, acting_user: ZERO },
          "acting_user_check",
        ],
        ["preparing", { environment: "test" }, "environment_check"],
        ["running", { state: "done" }, "state_check"],
        [
          "preparing",
          { retention_class: "run_staging" },
          "retention_class_check",
        ],
        ["preparing", { tenant_id: null }, "23502"],
        ["preparing", { version: 0 }, "version_check"],
        ["preparing", { through_write: -1 }, "through_write_check"],
        ["preparing", { total: 1, effects: 1 }, "sums_check"],
        ["preparing", { total: 1, stays: 1 }, "sums_check"],
        ["preparing", { empties: 1 }, "sums_check"],
        ["preparing", { total: 1, effects: 1, ready: 1 }, "sums_check"],
        ["preparing", { abandoned_at: later(0) }, "abandoned_check"],
        ["preparing", { abandon_code: "superseded" }, "abandoned_check"],
        [
          "preparing",
          { abandoned_at: later(0), abandon_code: "tired" },
          "abandon_code_check",
        ],
        [
          "prepared",
          { abandoned_at: later(0), abandon_code: "superseded" },
          "abandoned_check",
        ],
        [
          "preparing",
          { prepared_at: later(0), expires_at: later(HOUR) },
          "prepared_check",
        ],
        ["prepared", { expires_at: null }, "prepared_check"],
        ["prepared", { prepared_at: null, expires_at: null }, "prepared_check"],
        ["prepared", { expires_at: later(-9 * HOUR) }, "prepared_check"],
        ["prepared", { confirmed_at: later(0) }, "confirmed_check"],
        ["running", { confirmed_by: null }, "confirmed_check"],
        ["running", { confirm_profile: null }, "confirmed_check"],
        ["running", { confirm_assignment: null }, "confirmed_check"],
        ["running", { generation: 1 }, "confirmed_check"],
        ["running", { confirmed_at: later(21 * HOUR) }, "confirmed_check"],
        ["prepared", { generation: 2 }, "confirmed_check"],
        ["prepared", { work_no: 1 }, "work_check"],
        ["prepared", { acting_user: randomUUID() }, "work_check"],
        ["running", { work_rank: 4 }, "work_rank_check"],
        ["running", { examined: 1, applied: 1 }, "sums_check"],
        [
          "running",
          { total: 1, effects: 1, ready: 1, restores: 1, examined: 1 },
          "sums_check",
        ],
        ["running", { cause: "asked" }, "interruption_check"],
        ["running", { stopped_by: randomUUID() }, "interruption_check"],
        ["stopping", { stop_requested_at: null }, "interruption_check"],
        ["stopping", { stopped_at: later(0) }, "interruption_check"],
        ["stopping", { cause: null }, "interruption_check"],
        ["stopped", { stopped_at: null }, "interruption_check"],
        ["stopped", { stopped_at: later(-4 * HOUR) }, "interruption_check"],
        ["failed", { failed_at: null }, "interruption_check"],
        ["failed", { cause: "expired" }, "interruption_check"],
        ["expired", { cause: "asked" }, "interruption_check"],
        ["expired", { cause: "tired" }, "cause_check"],
        ["finished", { finished_at: null }, "finished_check"],
        ["finished", { stays: 1, total: 1, effects: 1 }, "finished_check"],
        ["finished_left", {}, "finished_check"],
        [
          "finished",
          { total: 1, effects: 1, ready: 1, restores: 1 },
          "finished_check",
        ],
        [
          "finished",
          { notice_accepted_at: later(-9 * HOUR) },
          "finished_check",
        ],
        ["running", { notice_accepted_at: later(0) }, "finished_check"],
      ];

      for (const [state, change, constraint] of broken) {
        await expect(
          checked(REVERSALS, { ...start, ...states[state], ...change }),
          `${state} ${JSON.stringify(change)}`,
        ).resolves.toBe(constraint);
      }
    });

    it("keeps one open attempt and one confirmed attempt for an import", async () => {
      const { start, states } = await sample();
      const again = { reversal_id: randomUUID() };

      const pairs: [string, string, string][] = [
        ["preparing", "prepared", "open_idx"],
        ["prepared", "preparing", "open_idx"],
        ["running", "stopped", "confirmed_idx"],
        ["finished", "running", "confirmed_idx"],
        ["abandoned", "preparing", "accepted"],
        ["expired", "prepared", "accepted"],
        ["expired", "running", "accepted"],
      ];

      for (const [first, second, answer] of pairs) {
        await db.query("savepoint pair");
        await unguarded(REVERSALS, { ...start, ...states[first] });
        await expect(
          checked(REVERSALS, { ...start, ...states[second], ...again }),
          `${first}, ${second}`,
        ).resolves.toBe(answer);
        await db.query("rollback to savepoint pair");
      }
    });

    it("refuses an item, an outcome, a step and a turn that say too little or too much", async () => {
      await seed([{ row: 2, effects: [wrote(ANA, "city")] }]);
      const { own, start, states } = await sample();
      const { reversal_id: reversal, ...scope } = own;
      await unguarded(REVERSALS, { ...start, ...states.running });

      const item: JsonObject = {
        ...own,
        item_no: 1,
        page_key: randomUUID(),
        family: "people",
        bucket: "now",
        reason: "last_write",
        action: "restore",
        empties: true,
        work_rank: 1,
        covered: 1,
        row_number: 2,
        ordinal: 1,
      };

      const outside = { row_number: null, ordinal: null, external_id: ANA };

      const still = {
        bucket: "stays",
        action: null,
        empties: false,
        work_rank: 0,
      };

      const owner = { ...outside, ...still, bucket: "owner" };

      const items: [JsonObject, string][] = [
        [{}, "accepted"],
        [{ item_no: 0 }, "item_no_check"],
        [{ page_key: ZERO }, "page_key_check"],
        [{ covered: 0 }, "covered_check"],
        [{ ordinal: null }, "locator_check"],
        [{ external_id: ANA }, "locator_check"],
        [outside, "locator_check"],
        [{ row_number: 9 }, "import_effects"],
        [
          { action: null, work_rank: 0, empties: false },
          "fitting_action_check",
        ],
        [{ work_rank: 2 }, "fitting_action_check"],
        [{ bucket: "stays", reason: "edited" }, "fitting_action_check"],
        [{ action: "remove", reason: "unused" }, "fitting_action_check"],
        [
          { action: "remove", reason: "last_write", empties: false },
          "fitting_reason_check",
        ],
        [{ reason: "untouched" }, "fitting_reason_check"],
        [{ ...still, reason: "edited" }, "accepted"],
        [{ ...still, reason: "last_write" }, "fitting_reason_check"],
        [
          { ...still, bucket: "owner", reason: "edited" },
          "fitting_reason_check",
        ],
        [
          { ...still, family: "protections", reason: "never_removed" },
          "accepted",
        ],
        [
          { ...still, family: "protections", reason: "edited" },
          "fitting_reason_check",
        ],
        [{ ...owner, family: "gift_batches", reason: "batch" }, "accepted"],
        [
          { ...owner, family: "gift_batches", reason: "batch", covered: 2 },
          "locator_check",
        ],
        [
          { ...owner, family: "gift_batches", reason: "history" },
          "fitting_reason_check",
        ],
        [{ ...owner, family: "giving_history", reason: "history" }, "accepted"],
        [
          { ...owner, family: "recurring_tail", reason: "recurring" },
          "accepted",
        ],
        [{ ...owner, family: "records", reason: "correction_run" }, "accepted"],
        [
          { ...owner, family: "created_fields", reason: "created_by_switch" },
          "accepted",
        ],
        [
          { ...owner, family: "website", reason: "owner_correction" },
          "accepted",
        ],
        [
          { ...outside, ...still, family: "website", reason: "released" },
          "accepted",
        ],
        [
          {
            ...outside,
            ...still,
            family: "retired_designations",
            reason: "kept_for_history",
          },
          "accepted",
        ],
        [
          {
            ...outside,
            family: "website",
            action: "trash",
            reason: "trash",
            empties: false,
          },
          "accepted",
        ],
        [
          {
            ...outside,
            family: "website",
            action: "trash",
            reason: "private_revision",
            empties: false,
          },
          "fitting_reason_check",
        ],
        [
          { ...owner, family: "something", reason: "batch" },
          "fitting_reason_check",
        ],
      ];

      for (const [change, answer] of items) {
        await expect(
          checked(ITEMS, { ...item, ...change }),
          JSON.stringify(change),
        ).resolves.toBe(answer);
      }

      await unguarded(ITEMS, item);

      for (const [change, answer] of [
        [{}, "pkey"],
        [{ item_no: 2 }, "page_key"],
        [{ item_no: 2, page_key: randomUUID() }, "effect_key"],
      ] as const) {
        await expect(checked(ITEMS, { ...item, ...change })).resolves.toBe(
          answer,
        );
      }

      const outcome: JsonObject = {
        ...own,
        item_no: 1,
        generation: 2,
        chunk: 1,
        actor_id: ANA,
        happened_at: later(0),
        code: "restored",
        receipt_id: BEN,
      };

      for (const [change, answer] of [
        [{}, "accepted"],
        [{ receipt_id: null }, "receipt_check"],
        [{ code: "edited" }, "receipt_check"],
        [{ code: "edited", receipt_id: null }, "accepted"],
        [{ code: "last_write" }, "code_check"],
        [{ generation: 1 }, "generation_check"],
        [{ item_no: 2 }, "reversal_items"],
      ] as const) {
        await expect(
          checked(RESULTS, { ...outcome, ...change }),
          JSON.stringify(change),
        ).resolves.toBe(answer);
      }

      const step: JsonObject = {
        ...own,
        step: "prepare",
        actor_id: ANA,
        at: later(0),
        generation: 1,
        version: 1,
        operation_id: BEN,
        expected_import_revision: 1,
        result: "preparing",
      };

      const bySystem = { operation_id: null, expected_import_revision: null };

      for (const [change, answer] of [
        [{}, "accepted"],
        [bySystem, "operation_check"],
        [{ expected_import_revision: null }, "operation_check"],
        [{ expected_version: 1 }, "operation_check"],
        [{ step: "prepared" }, "operation_check"],
        [{ ...bySystem, step: "prepared" }, "accepted"],
        [
          { ...bySystem, step: "prepared", cause: "expired" },
          "operation_check",
        ],
        [
          { ...bySystem, step: "abandoned", result: "abandoned" },
          "operation_check",
        ],
        [
          {
            ...bySystem,
            step: "abandoned",
            result: "abandoned",
            cause: "superseded",
          },
          "accepted",
        ],
        [
          {
            step: "confirm",
            expected_version: 3,
            requested_reversal_id: reversal,
            result: "queued",
          },
          "accepted",
        ],
        [{ ...bySystem, step: "begin" }, "step_check"],
        [{ result: "yes" }, "result_check"],
        [{ operation_id: ZERO }, "operation_id_check"],
      ] as const) {
        await expect(
          checked(STEPS, { ...step, ...change }),
          JSON.stringify(change),
        ).resolves.toBe(answer);
      }

      const turn: JsonObject = {
        ...scope,
        job_id: randomUUID(),
        turn_no: 1,
        kind: "import_reversal",
        generation: 2,
        first_chunk: 1,
        actor_profile: ANA,
        confirmed_user: BEN,
        queued_at: later(-HOUR),
      };

      const ended = { released_at: later(0), release_code: "stopped" };

      for (const [change, answer] of [
        [{}, "accepted"],
        [ended, "accepted"],
        [{ released_at: later(0) }, "times_check"],
        [{ release_code: "stopped" }, "times_check"],
        [{ started_at: later(-2 * HOUR) }, "times_check"],
        [{ ...ended, released_at: later(-2 * HOUR) }, "times_check"],
        [{ kind: "import" }, "kind_check"],
        [{ generation: 1 }, "generation_check"],
      ] as const) {
        await expect(
          checked(TURNS, { ...turn, ...change }),
          JSON.stringify(change),
        ).resolves.toBe(answer);
      }

      await unguarded(TURNS, turn);
      const other = { job_id: randomUUID() };

      await expect(checked(TURNS, { ...turn, ...other })).resolves.toBe(
        "first_idx",
      );
      await expect(
        checked(TURNS, { ...turn, ...other, turn_no: 2 }),
      ).resolves.toBe("open_idx");
      await expect(
        checked(TURNS, { ...turn, ...other, ...ended, turn_no: 2 }),
      ).resolves.toBe("accepted");
    });
  });

  describe("the guards", () => {
    const SKIPPED = new Set(["reversal_id"]);

    const changing = (
      row: JsonObject,
      to: JsonObject,
      version = 1,
    ): [string, unknown[]] => {
      const next = { ...row, ...to, version: Number(row.version) + version };

      const names = Object.keys(next).filter((name) => !SKIPPED.has(name));

      return [
        `update ${REVERSALS} t set (${names.join(", ")}) = (select ${names.map((name) => `n.${name}`).join(", ")}
           from jsonb_populate_record(t, $1::jsonb) n) where t.reversal_id = $2`,
        [JSON.stringify(next), row.reversal_id],
      ];
    };

    const CLEARED = {
      stopped_by: null,
      stop_requested_at: null,
      stopped_at: null,
      failed_at: null,
      cause: null,
    };

    const moves = async () => {
      const { start, states, deadline } = await sample();

      const resumer = {
        ...CLEARED,
        state: "running",
        generation: 3,
        next_chunk: 1,
        acting_user: randomUUID(),
        acting_profile: randomUUID(),
        acting_assignment: randomUUID(),
        last_progress_at: later(0),
      };

      const at = later(0);
      const limit = Math.min(Date.parse(at) + 24 * HOUR, Date.parse(deadline));

      const publication = {
        state: "prepared",
        prepared_at: at,
        expires_at: new Date(limit).toISOString(),
        next_chunk: 2,
        last_progress_at: at,
      };

      const confirmed = Object.fromEntries(
        Object.entries(states.running ?? {}).filter(
          ([key]) => !["prepared_at", "expires_at"].includes(key),
        ),
      );

      const allowed: [string, string, JsonObject, JsonObject?][] = [
        ["preparing", "prepared", publication],
        [
          "preparing",
          "abandoned",
          { abandoned_at: at, abandon_code: "authority_lost" },
        ],
        ["prepared", "expired", { state: "expired", cause: "superseded" }],
        ["prepared", "running", confirmed],
        [
          "running",
          "stopping",
          {
            state: "stopping",
            stopped_by: randomUUID(),
            stop_requested_at: at,
            cause: "asked",
          },
        ],
        [
          "running",
          "failed",
          { state: "failed", failed_at: at, cause: "repeated_failure" },
        ],
        ["running", "finished", { state: "finished", finished_at: at }],
        [
          "running",
          "finished_left",
          { state: "finished_left", finished_at: at },
          LEFT,
        ],
        ["stopping", "stopped", { state: "stopped", stopped_at: at }],
        ["stopped", "running", resumer],
        ["failed", "running", resumer],
        ["finished", "finished", { notice_accepted_at: at }],
      ];

      return { start, states, allowed };
    };

    it("let an attempt start only empty and preparing", async () => {
      const { start, states } = await sample();
      const empty = refusal("imports: an attempt starts empty and preparing");

      await expect(attempt(...inserting(REVERSALS, start))).resolves.toEqual(
        DONE,
      );

      for (const [name, state] of Object.entries(states)) {
        if (name === "preparing") {
          continue;
        }

        const left = name === "finished_left" ? LEFT : {};
        await expect(
          attempt(...inserting(REVERSALS, { ...start, ...state, ...left })),
          name,
        ).resolves.toEqual(empty);
      }

      for (const change of [
        { version: 2 },
        { next_chunk: 2 },
        { total: 1, effects: 1, stays: 1 },
        { last_progress_at: later(0) },
      ]) {
        await expect(
          attempt(...inserting(REVERSALS, { ...start, ...change })),
          JSON.stringify(change),
        ).resolves.toEqual(empty);
      }
    });

    it("let through each step of the graph, and nothing else with it", async () => {
      const { start, states, allowed } = await moves();

      for (const [from, to, change, base] of allowed) {
        const row = { ...start, ...states[from], ...base };
        await db.query("savepoint move");
        await unguarded(REVERSALS, row);

        await expect(
          attempt(...changing(row, change)),
          `${from} to ${to}`,
        ).resolves.toEqual(DONE);

        for (const version of [0, 2]) {
          await expect(
            attempt(...changing(row, change, version)),
            `${from} to ${to} with version +${version}`,
          ).resolves.toEqual(MOVE);
        }

        for (const extra of [
          { source_revision: 99 },
          { through_write: 99 },
          {
            prepare_profile: randomUUID(),
            ...(from === "preparing" || from === "prepared"
              ? { acting_profile: randomUUID() }
              : null),
          },
          { requested_at: later(-6 * HOUR) },
          {
            retention_class: "run_evidence",
            last_progress_at: later(-9 * HOUR),
          },
        ]) {
          const answer = await attempt(
            ...changing(row, { ...change, ...extra }),
          );

          expect(answer.code, `${from} to ${to} ${JSON.stringify(extra)}`).toBe(
            "23514",
          );
        }

        await db.query("rollback to savepoint move");
      }
    });

    it("refuse every other step", async () => {
      const { start, states, allowed } = await moves();
      const known = new Set(allowed.map(([from, to]) => `${from} ${to}`));

      const blank = Object.fromEntries(
        Object.values(states).flatMap((state) =>
          Object.keys(state).map((key) => [key, start[key] ?? null]),
        ),
      );

      for (const [from, state] of Object.entries(states)) {
        const left = from === "finished_left" ? LEFT : {};
        const row = { ...start, ...state, ...left };
        await db.query("savepoint move");
        await unguarded(REVERSALS, row);

        for (const [to, target] of Object.entries(states)) {
          if (from !== to && known.has(`${from} ${to}`)) {
            continue;
          }

          await expect(
            attempt(
              ...changing(row, {
                ...blank,
                ...target,
                ...(to === "finished_left" ? LEFT : null),
              }),
            ),
            `${from} to ${to}`,
          ).resolves.toEqual(MOVE);
        }

        await db.query("rollback to savepoint move");
      }
    });

    it("tie a publication and a confirmation to the clock and to the person", async () => {
      const { start, states, allowed } = await moves();

      const wrong: [string, string, JsonObject, typeof WORK][] = [
        ["preparing", "prepared", { expires_at: later(25 * HOUR) }, WORK],
        ["preparing", "prepared", { expires_at: later(HOUR) }, WORK],
        ["preparing", "prepared", { next_chunk: 1 }, WORK],
        ["prepared", "running", { generation: 3 }, WORK],
        ["prepared", "running", { next_chunk: 2 }, WORK],
        ["prepared", "running", { acting_user: randomUUID() }, WORK],
        ["stopped", "running", { generation: 2 }, WORK],
        ["stopped", "running", { next_chunk: 4 }, WORK],
        ["finished", "finished", { finished_at: later(0) }, MOVE],
      ];

      for (const [from, to, change, answer] of wrong) {
        const row = { ...start, ...states[from] };
        const move = allowed.find(([a, b]) => a === from && b === to);
        await db.query("savepoint move");
        await unguarded(REVERSALS, row);
        await expect(
          attempt(...changing(row, { ...move?.[2], ...change })),
          `${from} to ${to} ${JSON.stringify(change)}`,
        ).resolves.toEqual(answer);
        await db.query("rollback to savepoint move");
      }
    });

    it("count the items themselves", async () => {
      await seed([
        {
          row: 2,
          effects: [wrote(ANA, "city"), wrote(ANA, "job", { after: BEN })],
        },
      ]);
      const { reversal_id: reversal } = await prepare.started(revision);
      const row = await attemptOf(reversal);

      const item = (no: number, more: JsonObject = {}): JsonObject => ({
        ...Object.fromEntries(
          [
            "tenant_id",
            "environment",
            "import_id",
            "reversal_id",
            "retention_class",
          ].map((key) => [key, row[key] ?? null]),
        ),
        item_no: no,
        page_key: randomUUID(),
        family: "people",
        bucket: "now",
        reason: "last_write",
        action: "restore",
        empties: no === 1,
        work_rank: 1,
        covered: 1,
        row_number: 2,
        ordinal: no,
        ...more,
      });

      const progress = {
        total: 2,
        effects: 2,
        ready: 2,
        restores: 2,
        empties: 1,
        next_chunk: 2,
        last_progress_at: later(HOUR),
      };

      await expect(attempt(...changing(row, progress))).resolves.toEqual(WORK);
      await db.query(...inserting(ITEMS, item(1)));
      await db.query(...inserting(ITEMS, item(2)));
      await expect(attempt(...changing(row, progress))).resolves.toEqual(DONE);

      for (const change of [
        { total: 1, ready: 1, restores: 1 },
        { empties: 0 },
        { effects: 3 },
        { next_chunk: 3 },
        { next_chunk: 1 },
        { ready: 1, restores: 1, stays: 1 },
        { restores: 1, removals: 1 },
      ]) {
        await expect(
          attempt(...changing(row, { ...progress, ...change })),
          JSON.stringify(change),
        ).resolves.toEqual(WORK);
      }

      await db.query(
        `update ${REVERSALS} set total = 2, effects = 2, ready = 2, restores = 2, empties = 1, next_chunk = 2,
                version = 2, last_progress_at = clock_timestamp() where reversal_id = $1`,
        [reversal],
      );
      const further = await attemptOf(reversal);
      await expect(
        attempt(...changing(further, { next_chunk: 3 })),
      ).resolves.toEqual(WORK);
    });

    it("count the outcomes of the chunk that runs", async () => {
      await seed([
        {
          row: 2,
          effects: [
            wrote(ANA, "city"),
            created(BEN),
            wrote(CEM, "job", { after: BEN }),
          ],
        },
      ]);

      const { reversalId } = await prepare.publish(revision, {
        judge: (unit) =>
          unit.record_id === CEM
            ? { ...passing(unit), code: "edited" }
            : passing(unit),
      });

      const published = await attemptOf(reversalId);
      const { states } = await sample();

      const confirmed = Object.fromEntries(
        Object.entries(states.running ?? {}).filter(
          ([key]) => !["prepared_at", "expires_at"].includes(key),
        ),
      );

      await expect(
        attempt(
          ...changing(published, {
            ...confirmed,
            confirmed_at: later(0),
            last_progress_at: later(0),
          }),
        ),
      ).resolves.toEqual(DONE);
      await db.query(
        ...changing(published, {
          ...confirmed,
          confirmed_at: later(0),
          last_progress_at: later(0),
        }),
      );

      const row = await attemptOf(reversalId);

      const outcome = (no: number, code: string, more: JsonObject = {}) =>
        inserting(RESULTS, {
          ...Object.fromEntries(
            [
              "tenant_id",
              "environment",
              "import_id",
              "reversal_id",
              "retention_class",
            ].map((key) => [key, row[key] ?? null]),
          ),
          item_no: no,
          generation: 2,
          chunk: 1,
          actor_id: row.acting_user ?? null,
          happened_at: later(0),
          code,
          receipt_id: ["restored", "person_archived", "removed"].includes(code)
            ? randomUUID()
            : null,
          ...more,
        });

      const unfit = refusal("imports: the outcome does not fit its correction");

      for (const wrong of [
        outcome(3, "edited"),
        outcome(1, "removed"),
        outcome(1, "person_archived"),
        outcome(2, "restored"),
        outcome(1, "released"),
        outcome(1, "restored", { chunk: 2 }),
        outcome(1, "restored", { generation: 3 }),
        outcome(1, "restored", { actor_id: randomUUID() }),
      ]) {
        await expect(attempt(...wrong)).resolves.toEqual(unfit);
      }

      const progress = {
        work_rank: 1,
        work_no: 1,
        examined: 1,
        applied: 1,
        next_chunk: 2,
        last_progress_at: later(HOUR),
      };

      await expect(attempt(...changing(row, progress))).resolves.toEqual(WORK);
      await db.query(...outcome(1, "restored"));
      await expect(attempt(...changing(row, progress))).resolves.toEqual(DONE);

      for (const change of [
        { applied: 0, skipped: 1 },
        { examined: 2, skipped: 1 },
        { next_chunk: 1 },
      ]) {
        await expect(
          attempt(...changing(row, { ...progress, ...change })),
          JSON.stringify(change),
        ).resolves.toEqual(WORK);
      }

      await db.query(...changing(row, progress));
      const second = await attemptOf(reversalId);
      await db.query(...outcome(2, "gift", { chunk: 2 }));

      const last = {
        state: "finished_left",
        finished_at: later(HOUR),
        work_rank: 2,
        work_no: 2,
        examined: 2,
        skipped: 1,
        next_chunk: 3,
        last_progress_at: later(HOUR),
      };

      await expect(attempt(...changing(second, last))).resolves.toEqual(DONE);
      await expect(
        attempt(...changing(second, { ...last, work_rank: 0, work_no: 9 })),
      ).resolves.toEqual(WORK);
      await expect(
        attempt(...changing(second, { ...last, state: "finished" })),
      ).resolves.toMatchObject({ code: "23514" });
    });

    it("let a turn wait, run and end once", async () => {
      const { own } = await sample();
      const { reversal_id: job, ...scope } = own;

      const turn = (no: number, more: JsonObject = {}) =>
        inserting(TURNS, {
          ...scope,
          job_id: job,
          turn_no: no,
          kind: "import_reversal",
          generation: 2,
          first_chunk: 1,
          actor_profile: ANA,
          confirmed_user: BEN,
          queued_at: later(-HOUR),
          ...more,
        });

      const waits = refusal(
        "imports: a turn starts by waiting, under the next number",
      );

      const closed = refusal("imports: a turn cannot change like this");

      const set = async (what: string) =>
        await attempt(`update ${TURNS} set ${what} where job_id = $1`, [job]);

      for (const wrong of [
        turn(2),
        turn(1, { started_at: later(0) }),
        turn(1, { released_at: later(0), release_code: "stopped" }),
      ]) {
        await expect(attempt(...wrong)).resolves.toEqual(waits);
      }

      await db.query(...turn(1));
      const release = "released_at = now() + interval '1 hour', release_code";

      for (const [what, answer] of [
        ["started_at = clock_timestamp()", DONE],
        [`${release} = 'stopped'`, DONE],
        ["queued_at = now()", closed],
        ["first_chunk = 2", closed],
        [`started_at = now(), ${release} = 'stopped'`, closed],
        ["turn_no = turn_no", closed],
      ] as const) {
        await expect(set(what), what).resolves.toEqual(answer);
      }

      await db.query(
        `update ${TURNS} set started_at = clock_timestamp() where job_id = $1`,
        [job],
      );
      await expect(set("started_at = null")).resolves.toEqual(closed);
      await expect(set(`${release} = 'paused'`)).resolves.toEqual(DONE);
      await db.query(
        `update ${TURNS} set ${release} = 'paused' where job_id = $1`,
        [job],
      );
      await expect(set("release_code = 'failed'")).resolves.toEqual(closed);
      await expect(attempt(...turn(1))).resolves.toEqual(waits);
      await expect(attempt(...turn(2))).resolves.toEqual(DONE);
    });
  });

  const answered = (outcome: string, more: JsonObject = {}) => ({
    data: {
      outcome,
      ...(outcome === "not_found" ? null : { tenant_id: world.A }),
      ...more,
    },
  });

  const abandoned = (code: string) => answered("abandoned", { code });

  const inAnotherEnvironment = async (tables: readonly string[]) => {
    await withoutTriggers(db, tables, async () => {
      await db.query("set local session_replication_role = replica");

      for (const table of tables) {
        await db.query(
          `update ${table} set environment = case environment when 'preview' then 'production' else 'preview' end
            where tenant_id = $1`,
          [world.A],
        );
      }

      await db.query("set local session_replication_role = origin");
    });
  };

  const importRow = async () => {
    const [row] = await recordOf(db, IMPORTS, "id = $1", [id]);

    return row;
  };

  const requestsOf = async (reversalId: string) =>
    await recordOf(
      db,
      LEDGER,
      "subject_type = 'import_reversal' and subject_id = $1 order by (t.context ->> 'chunk')::int",
      [reversalId],
    );

  const closeWindow = async () => {
    await changeImport(
      db,
      id,
      "reversal_deadline = clock_timestamp() - interval '1 second'",
    );
  };

  const resumed = async () => {
    await db.query(
      `insert into public.imports_migration_import_steps (tenant_id, environment, import_id, revision, operation_id, step, actor_id, last_row, retention_class)
       select tenant_id, environment, id, revision + 1, gen_random_uuid(), 'import_resumed', gen_random_uuid(), 2, 'run_evidence'
         from ${IMPORTS} where id = $1`,
      [id],
    );
  };

  const newEffect = async () => {
    await addEffects(db, id, [{ row: 99, effects: [wrote(CEM, "late")] }]);
  };

  describe("Prepare", () => {
    it("stores one attempt, its first step and one request, and changes nothing of the import", async () => {
      await seed([{ row: 2, effects: [wrote(ANA, "city")] }]);
      const before = await importRow();
      const operation = randomUUID();
      const staff = world.staffOf(world.A);
      const answer = await prepare.ask({ operation, revision });

      const { data } = z
        .object({
          data: z.object({ reversal_id: z.guid(), request_id: z.guid() }),
        })
        .parse(answer);

      expect(answer).toEqual(
        answered("preparing", {
          reversal_id: data.reversal_id,
          version: 1,
          request_id: data.request_id,
        }),
      );
      await expect(importRow()).resolves.toEqual(before);

      const row = await attemptOf(data.reversal_id);

      expect(row).toMatchObject({
        import_id: id,
        state: "preparing",
        source_revision: revision,
        prepared_by: staff.user,
        prepare_profile: world.personOf(world.A),
        prepare_assignment: staff.assignment,
        acting_profile: world.personOf(world.A),
        retention_class: "run_evidence",
      });
      expect(row.through_write).toBe(
        await valueOf(
          db,
          `select to_jsonb(max(write_order)) as value from ${EFFECTS} where import_id = $1`,
          [id],
        ),
      );

      const requests = await requestsOf(data.reversal_id);

      expect(requests).toMatchObject([
        {
          id: data.request_id,
          product_area: "imports-migration",
          workflow_name: "workflows/chunk.requested",
          idempotency_key: `workflow-chunk/import_reversal/${data.reversal_id}/1/1`,
          status: "pending",
        },
      ]);
      expect(requests[0]?.context).toEqual({
        planRevision: 1,
        chunk: 1,
        actorId: world.personOf(world.A),
      });
      await expect(
        recordOf(db, STEPS, "reversal_id = $1", [data.reversal_id]),
      ).resolves.toMatchObject([
        {
          step: "prepare",
          actor_id: staff.user,
          operation_id: operation,
          expected_import_revision: revision,
          version: 1,
          result: "preparing",
        },
      ]);
    });

    it("sees to it that the database knows how many effects there are, also after a tiny first import", async () => {
      const imports = async () =>
        await valueOf(
          db,
          `select to_jsonb(max(n_distinct)) as value from pg_stats
            where schemaname = 'public' and tablename = 'imports_migration_import_effects' and attname = 'import_id'`,
        );

      await db.query(
        `delete from pg_statistic where starelid = '${EFFECTS}'::regclass`,
      );
      await seed([{ row: 2, effects: [wrote(ANA, "city")] }]);
      await expect(imports()).resolves.toBeNull();
      await prepare.started(revision);
      await expect(imports()).resolves.toBeLessThan(0);

      const larger = Array.from({ length: 100 }, (_row, place) => ({
        row: place + 2,
        effects: [wrote(personAt(place + 1), "city")],
      }));

      await seed(larger);
      await prepare.started(revision);
      await expect(imports()).resolves.toBeGreaterThan(0);
      await forgetColumnsTogether(db, EFFECTS);
      await expect(knowsColumnsTogether(db, EFFECTS)).resolves.toBe(false);
      await seed(larger);
      await prepare.started(revision);
      await expect(knowsColumnsTogether(db, EFFECTS)).resolves.toBe(true);
    });

    it("answers the same operation as the first time, and joins for another one", async () => {
      const operation = randomUUID();
      const first = await prepare.ask({ operation, revision });

      const { data } = z
        .object({ data: z.object({ reversal_id: z.guid() }) })
        .parse(first);

      const known = { reversal_id: data.reversal_id };

      await expect(prepare.ask({ operation, revision })).resolves.toEqual(
        answered("existing", { ...known, version: 1, state: "preparing" }),
      );

      const colleague = await world.addColleague(world.A);

      const person = {
        user: colleague.userId,
        assignment: colleague.assignmentId,
      };

      const joining = randomUUID();

      const joined = await prepare.ask({
        person,
        operation: joining,
        revision,
      });

      expect(joined).toEqual(
        answered("joined", { ...known, version: 1, state: "preparing" }),
      );
      await expect(
        prepare.ask({ person, operation: joining, revision }),
      ).resolves.toEqual(
        answered("existing", { ...known, version: 1, state: "preparing" }),
      );
      await expect(stepsOf(data.reversal_id)).resolves.toEqual([
        ["prepare", null, "preparing"],
        ["joined", null, "preparing"],
      ]);
      await expect(requestsOf(data.reversal_id)).resolves.toHaveLength(1);

      const used = refusal("operation_id_is_used", "22023");

      for (const wrong of [
        { person, operation, revision },
        { operation: joining, revision },
        { operation, revision: revision + 1 },
      ]) {
        await expect(prepare.ask(wrong)).resolves.toEqual(used);
      }
    });

    it("still answers the same operation after the attempt moved on", async () => {
      const operation = randomUUID();
      await prepare.ask({ operation, revision });
      await closeWindow();
      await expect(prepare.ask({ operation, revision })).resolves.toMatchObject(
        {
          data: { outcome: "existing", version: 1, state: "preparing" },
        },
      );
    });

    it("joins a prepared attempt and gives a new one when that one no longer counts", async () => {
      await seed([{ row: 2, effects: [wrote(ANA, "city")] }]);
      const { reversalId } = await prepare.publish(revision);
      const { version } = await attemptOf(reversalId);

      await expect(prepare.ask({ revision })).resolves.toEqual(
        answered("joined", {
          reversal_id: reversalId,
          version: version ?? null,
          state: "prepared",
        }),
      );

      await withoutTriggers(db, [REVERSALS], async () => {
        await db.query(
          `update ${REVERSALS} set requested_at = requested_at - interval '30 hours', prepared_at = prepared_at - interval '25 hours',
                  expires_at = expires_at - interval '25 hours' where reversal_id = $1`,
          [reversalId],
        );
      });

      const next = await prepare.started(revision);
      expect(next.reversal_id).not.toBe(reversalId);
      await expect(attemptOf(reversalId)).resolves.toMatchObject({
        state: "expired",
        cause: "expired",
      });
      await expect(stepsOf(reversalId)).resolves.toEqual([
        ["prepare", null, "preparing"],
        ["prepared", null, "prepared"],
        ["joined", null, "prepared"],
        ["expired", "expired", "expired"],
      ]);
    });

    it("ends an unfinished attempt that new writes have passed, and starts again", async () => {
      await seed([{ row: 2, effects: [wrote(ANA, "city")] }]);
      const first = await prepare.started(revision);
      await seed([
        { row: 2, effects: [wrote(ANA, "city"), wrote(ANA, "job")] },
      ]);
      const second = await prepare.started(revision);
      expect(second.reversal_id).not.toBe(first.reversal_id);
      await expect(attemptOf(first.reversal_id)).resolves.toMatchObject({
        state: "preparing",
        abandon_code: "superseded",
      });
      await expect(prepare.job(first.request_id)).resolves.toMatchObject({
        data: { refusal: "gone" },
      });
    });

    const refused = async (outcome: string, asked = revision) => {
      const before = await storedCount();
      await expect(prepare.ask({ revision: asked })).resolves.toEqual(
        answered(outcome),
      );
      await expect(storedCount()).resolves.toBe(before);
    };

    it("refuses with one code for each reason, and stores nothing then", async () => {
      const reasons: [string, () => Promise<void>, number?][] = [
        ["changed_elsewhere", async () => undefined, revision + 1],
        [
          "already_confirmed",
          async () => {
            const { start, states } = await sample();
            await unguarded(REVERSALS, { ...start, ...states.running });
          },
        ],
        [
          "not_eligible",
          async () => {
            await changeImport(db, id, "reversal_deadline = null");
          },
        ],
        [
          "not_eligible",
          async () => {
            await changeImport(db, id, "profile_id = 'practice'");
          },
        ],
        ["window_closed", closeWindow],
        [
          "import_reversal_off",
          async () => {
            await switchReversal(false);
          },
        ],
        [
          "import_reversal_off",
          async () => {
            await db.query(
              `insert into public.imports_migration_global_reversal_changes
                 select (jsonb_populate_record(null::public.imports_migration_global_reversal_changes, to_jsonb(g) || jsonb_build_object(
                   'environment', private.imports_environment(), 'revision', 1 + coalesce((select max(revision)
                      from public.imports_migration_global_reversal_changes where environment = private.imports_environment()), 0),
                   'was_on', true, 'is_on', false, 'operator_id', $1::uuid, 'reason', 'acc2586 test', 'changed_at', now(),
                   'retention_class', 'run_evidence', 'operation_id', gen_random_uuid()))).*
                   from (select 1) g`,
              [world.operatorId],
            );
          },
        ],
      ];

      for (const [outcome, arrange, asked] of reasons) {
        await db.query("savepoint reason");
        await arrange();
        await refused(outcome, asked);
        await db.query("rollback to savepoint reason");
      }

      await switchReversal(false);
      await switchReversal(true);
      await expect(prepare.ask({ revision })).resolves.toMatchObject({
        data: { outcome: "preparing" },
      });
    });

    it("cannot say what changed while one row did not say how much it stored", async () => {
      const effects = [wrote(ANA, "city"), wrote(ANA, "job", { after: BEN })];

      for (const rows of [
        [{ row: 2, effects, said: null }],
        [{ row: 2, effects, said: 1 }],
        [{ row: 2, effects, said: 3 }],
        [
          { row: 2, effects },
          { row: 3, effects: [], said: null },
        ],
        [
          { row: 2, effects },
          { row: 3, effects: [], said: 1, place: "held_review" as const },
        ],
        [
          { row: 2, effects },
          { row: 3, effects, said: null, place: "held_review" as const },
        ],
      ]) {
        await seed(rows);
        await refused("evidence_unavailable");
      }

      await seed([{ row: 2, effects }]);
      await withoutTriggers(db, [EARLIER], async () => {
        await db.query(
          `delete from ${EARLIER} where import_id = $1 and before_state = 'value'`,
          [id],
        );
      });
      await refused("evidence_unavailable");

      await seed([{ row: 2, effects }]);
      await withoutTriggers(db, [OUTCOMES], async () => {
        await db.query(`delete from ${OUTCOMES} where import_id = $1`, [id]);
      });
      await refused("evidence_unavailable");

      await seed([
        { row: 2, effects },
        { row: 3, effects, place: "held_review" },
        { row: 4, effects: [] },
      ]);
      await expect(prepare.ask({ revision })).resolves.toMatchObject({
        data: { outcome: "preparing" },
      });
    });

    it("cannot say what changed while the answer to a write is missing", async () => {
      await changeImport(
        db,
        id,
        "status = 'needs_attention', importing_stopped = 'repeated_failure', new_count = new_count + 1, row_count = row_count + 1, no_result_count = 1",
      );
      await expect(prepare.ask({ revision })).resolves.toEqual(
        answered("evidence_unavailable"),
      );
    });

    it("needs the right to reverse, and that right alone is enough", async () => {
      const staff = world.staffOf(world.A);
      const denied = { code: "42501" };

      await giveImportRights(db, staff.user, world.A, [
        "imports.view",
        "imports.prepare",
        "imports.run",
      ]);
      await expect(prepare.ask({ revision })).resolves.toMatchObject(denied);
      await giveImportRights(db, staff.user, world.A, ["imports.reverse"]);
      await expect(prepare.ask({ revision })).resolves.toMatchObject({
        data: { outcome: "preparing" },
      });

      const other = world.staffOf(world.B);

      for (const person of [
        { user: staff.user, assignment: other.assignment },
        { user: other.user, assignment: staff.assignment },
        { user: staff.user, assignment: randomUUID() },
      ]) {
        await expect(prepare.ask({ person, revision })).resolves.toMatchObject(
          denied,
        );
      }

      for (const wrong of [
        { operation: null, revision },
        { operation: ZERO, revision },
        { revision: null },
        { revision: 0 },
      ]) {
        await expect(prepare.ask(wrong)).resolves.toMatchObject({
          code: "22023",
        });
      }
    });

    it("finds no import of another organization, of the other environment or without a row", async () => {
      const nothing = answered("not_found");

      await expect(
        asAnotherOrganization(
          async () =>
            await prepare.ask({ person: world.staffOf(world.B), revision }),
        ),
      ).resolves.toEqual(nothing);
      await expect(
        prepare.ask({ id: randomUUID(), revision }),
      ).resolves.toEqual(nothing);
      await inAnotherEnvironment([IMPORTS]);
      await expect(prepare.ask({ revision })).resolves.toEqual(nothing);
    });
  });

  describe("a page of corrections", () => {
    const WRITES = Array.from({ length: 8 }, () => randomUUID());
    const [W1 = "", W2 = "", W3 = "", W4 = "", OTHER = ""] = WRITES;

    const first = async (size = 1000) => {
      const { request_id: request, reversal_id: reversalId } =
        await prepare.started(revision);

      const held = await prepare.claim(request, size);

      return { held, reversalId, request, ...(await prepare.unitsOf(held)) };
    };

    const bare = async () => {
      const { units } = await first();

      return units;
    };

    it("goes back over its own writes on one field, up to the first edit of somebody else", async () => {
      await seed([
        { row: 2, effects: [wrote(ANA, "city", { write: W1, after: OTHER })] },
        { row: 3, effects: [wrote(ANA, "city", { write: W2, after: W1 })] },
        { row: 4, effects: [wrote(ANA, "city", { write: W3, after: W2 })] },
        { row: 5, effects: [wrote(BEN, "city", { write: W1 })] },
        { row: 6, effects: [wrote(BEN, "city", { write: W2, after: OTHER })] },
        { row: 7, effects: [wrote(BEN, "city", { write: W3, after: W2 })] },
        {
          row: 8,
          effects: [
            wrote(CEM, "city", { write: W4, state: "empty", after: OTHER }),
          ],
        },
      ]);

      await expect(bare()).resolves.toEqual([
        {
          row_number: 4,
          ordinal: 1,
          target: "field",
          kind: "field_replaced",
          record_id: ANA,
          field_key: "city",
          write_id: W3,
          covered: 3,
          before: { state: "value", write_id: OTHER },
        },
        {
          row_number: 7,
          ordinal: 1,
          target: "field",
          kind: "field_replaced",
          record_id: BEN,
          field_key: "city",
          write_id: W3,
          covered: 3,
          before: { state: "value", write_id: OTHER },
        },
        {
          row_number: 8,
          ordinal: 1,
          target: "field",
          kind: "field_filled",
          record_id: CEM,
          field_key: "city",
          write_id: W4,
          covered: 1,
          before: { state: "empty", write_id: OTHER },
        },
      ]);
    });

    it("leaves the tags alone as soon as somebody else changed them in between", async () => {
      await seed([
        { row: 2, effects: [tagged(ANA, W1)] },
        { row: 3, effects: [tagged(ANA, W2, W1)] },
        { row: 4, effects: [tagged(BEN, W1)] },
        { row: 5, effects: [tagged(BEN, W2, OTHER)] },
      ]);

      const tags = {
        ordinal: 1,
        target: "tags",
        kind: "tags_changed",
        field_key: "tag",
        write_id: W2,
        covered: 2,
      };

      await expect(bare()).resolves.toEqual([
        { ...tags, row_number: 3, record_id: ANA, before: { state: "absent" } },
        { ...tags, row_number: 5, record_id: BEN, code: "tags_changed" },
      ]);
    });

    const item = (kind: string, more: JsonObject, person = ANA) =>
      by({ kind, part: "fill_in", ...more }, person);

    it("holds a contact with its former main one, and an address with every address it ended", async () => {
      const [PHONE, HOME, OLD, OLDER] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];

      const ended = (address: string, state: string) =>
        item("address_ended", {
          field_key: "address",
          item_id: address,
          parent_id: HOME,
          write_id: W2,
          before: {
            state,
            write_id: OTHER,
            ...(state === "value"
              ? { type: "date", value: "2024-01-01" }
              : null),
          },
        });

      await seed([
        {
          row: 2,
          effects: [
            item("contact_added", {
              field_key: "phone",
              item_id: PHONE,
              write_id: W1,
            }),
            item("contact_made_main", {
              field_key: "phone",
              item_id: PHONE,
              write_id: W1,
              before: {
                state: "value",
                type: "detail",
                value: OLD,
                write_id: OTHER,
              },
            }),
            item("address_added", {
              field_key: "address",
              item_id: HOME,
              write_id: W2,
            }),
            ended(OLD, "null"),
            ended(OLDER, "value"),
          ],
        },
      ]);

      await expect(bare()).resolves.toEqual([
        {
          row_number: 2,
          ordinal: 5,
          target: "address",
          kind: "address_ended",
          record_id: ANA,
          field_key: "address",
          item_id: HOME,
          write_id: W2,
          covered: 3,
          ended: [
            {
              item_id: OLD,
              write_id: W2,
              before: { state: "null", write_id: OTHER },
            },
            {
              item_id: OLDER,
              write_id: W2,
              before: { state: "value", write_id: OTHER },
            },
          ],
        },
        {
          row_number: 2,
          ordinal: 2,
          target: "contact",
          kind: "contact_made_main",
          record_id: ANA,
          field_key: "phone",
          item_id: PHONE,
          write_id: W1,
          covered: 2,
          main: { write_id: W1, before: { state: "value", write_id: OTHER } },
        },
      ]);
    });

    const home = (
      household: string,
      members: readonly string[],
      owner = ANA,
    ) => [
      by(
        {
          kind: "household_created",
          part: "household",
          item_id: household,
          write_id: W3,
        },
        owner,
      ),
      ...members.map((member) =>
        by(
          {
            kind: "household_linked",
            part: "household",
            item_id: member.replace("4000", "4111"),
            parent_id: household,
            write_id: W3,
          },
          member,
        ),
      ),
    ];

    it("names everybody whom the import put into a household it created", async () => {
      const [OWN, SHARED] = [randomUUID(), randomUUID()];
      await seed([
        {
          row: 2,
          effects: [created(ANA), created(BEN), ...home(OWN, [ANA, BEN])],
        },
        { row: 3, effects: home(SHARED, [ANA, CEM]) },
      ]);
      const units = await bare();

      const member = (person: string, isOwn: boolean) => ({
        record_id: person,
        link_id: person.replace("4000", "4111"),
        created: isOwn,
      });

      expect(units.filter(({ target }) => target === "household")).toEqual(
        [
          {
            row_number: 2,
            ordinal: 3,
            target: "household",
            kind: "household_created",
            record_id: ANA,
            item_id: OWN,
            write_id: W3,
            covered: 1,
            members: [member(ANA, true), member(BEN, true)],
          },
          {
            row_number: 3,
            ordinal: 1,
            target: "household",
            kind: "household_created",
            record_id: ANA,
            item_id: SHARED,
            write_id: W3,
            covered: 1,
            members: [member(ANA, true), member(CEM, false)],
            code: "member_remains",
          },
        ].toSorted((a, b) => (a.item_id < b.item_id ? -1 : 1)),
      );
      expect(units.filter(({ target }) => target === "link")).toContainEqual({
        row_number: 2,
        ordinal: 5,
        target: "link",
        kind: "household_linked",
        record_id: BEN,
        item_id: BEN.replace("4000", "4111"),
        parent_id: OWN,
        write_id: W3,
        covered: 1,
      });
    });

    it("shows the rest as it is stored, and says itself what is never taken back", async () => {
      const [LIST, JOINED, MARK] = [randomUUID(), randomUUID(), randomUUID()];
      const { write_id: _receipt, ...found } = created(BEN);
      await seed([
        {
          row: 2,
          effects: [
            by(
              {
                kind: "restriction_added",
                part: "restriction",
                field_key: "no_mail",
                item_id: MARK,
                write_id: W1,
              },
              ANA,
            ),
            by(
              {
                kind: "evidence_kept",
                part: "opt_in",
                field_key: "opted_in",
                item_id: MARK,
                write_id: W1,
              },
              ANA,
            ),
            item("list_joined", {
              field_key: "list",
              item_id: JOINED,
              parent_id: LIST,
              write_id: W1,
            }),
            item("mailbox_shared", { field_key: "email", write_id: W1 }),
          ],
        },
        { row: 3, effects: [found] },
      ]);

      const common = {
        row_number: 2,
        record_id: ANA,
        covered: 1,
        write_id: W1,
      };

      await expect(bare()).resolves.toEqual([
        {
          ...common,
          ordinal: 2,
          target: "kept",
          kind: "evidence_kept",
          field_key: "opted_in",
          item_id: MARK,
          code: "evidence_kept",
        },
        {
          ...common,
          ordinal: 3,
          target: "list",
          kind: "list_joined",
          field_key: "list",
          item_id: JOINED,
          parent_id: LIST,
        },
        {
          ...common,
          ordinal: 4,
          target: "mailbox",
          kind: "mailbox_shared",
          field_key: "email",
        },
        {
          ...common,
          ordinal: 1,
          target: "kept",
          kind: "restriction_added",
          field_key: "no_mail",
          item_id: MARK,
          code: "never_removed",
        },
        {
          row_number: 3,
          ordinal: 1,
          target: "person",
          kind: "person_created",
          record_id: BEN,
          covered: 1,
        },
      ]);
    });

    it("ends the attempt when half of a change is missing", async () => {
      const PHONE = randomUUID();

      const main = {
        field_key: "phone",
        item_id: PHONE,
        before: { state: "absent" },
      };

      for (const effects of [
        [item("contact_made_main", main)],
        [
          item("contact_added", { field_key: "phone", item_id: PHONE }),
          item("contact_added", { field_key: "phone", item_id: PHONE }),
        ],
        [
          item("address_ended", {
            field_key: "address",
            item_id: PHONE,
            parent_id: BEN,
            before: { state: "null", write_id: W1 },
          }),
        ],
      ]) {
        await db.query("savepoint half");
        await seed([{ row: 2, effects }]);
        const { held, refusal: code, units, reversalId } = await first();
        expect(code).toBe("evidence_unavailable");
        expect(units).toEqual([]);
        await expect(prepare.record(held, [])).resolves.toEqual(
          abandoned("evidence_unavailable"),
        );
        await expect(attemptOf(reversalId)).resolves.toMatchObject({
          state: "preparing",
          abandon_code: "evidence_unavailable",
          total: 0,
        });
        await db.query("rollback to savepoint half");
      }
    });

    it("ends the attempt when an earlier state is stored for another change than its own", async () => {
      await seed([
        {
          row: 2,
          effects: [
            wrote(ANA, "city", { after: W1 }),
            item("mailbox_shared", { field_key: "email", write_id: W1 }),
          ],
        },
      ]);
      const PRIOR = "public.imports_migration_reversal_prior_values";
      await db.query(
        `create temporary table moved on commit drop as
           select * from ${PRIOR} where import_id = $1`,
        [id],
      );
      await db.query(`delete from ${PRIOR} where import_id = $1`, [id]);
      await db.query("update moved set ordinal = 2");
      await db.query(`insert into ${PRIOR} select * from moved`);

      const { held, refusal: code, units, reversalId } = await first();
      expect(code).toBe("evidence_unavailable");
      expect(units).toEqual([]);
      await expect(prepare.record(held, [])).resolves.toEqual(
        abandoned("evidence_unavailable"),
      );
      await expect(itemsOf(reversalId)).resolves.toEqual([]);
    });

    it("never lets an earlier value out of the database", async () => {
      await seed([{ row: 2, effects: [wrote(ANA, "city", { after: W1 })] }]);
      const { held, units, reversalId } = await first();

      const refused = await prepare.record(held, [
        { row_number: 2, ordinal: 1, code: "gift" },
      ]);

      const recorded = await prepare.record(held, units.map(passing));
      const { version } = await attemptOf(reversalId);

      const said = JSON.stringify([
        units,
        refused,
        recorded,
        await prepare.items(reversalId, Number(version)),
        await prepare.summary(),
        await itemsOf(reversalId),
        await stepsOf(reversalId),
      ]);

      expect(said).toContain("last_write");
      expect(said).not.toMatch(/Secret words|before_value|"text"/);
    });

    const many = (count: number): SeedRow[] =>
      Array.from({ length: Math.ceil(count / 7) }, (_row, person) => ({
        row: person + 2,
        effects: Array.from(
          { length: Math.min(7, count - person * 7) },
          (_field, field) =>
            wrote(personAt(person + 1), `field_${field}`, {
              after: field % 2 === 0 ? undefined : W1,
            }),
        ),
      }));

    it.each([
      [1000, [1000]],
      [1001, [1000, 1]],
      [0, [0]],
    ])("cuts %i corrections into pages of %j", async (count, sizes) => {
      await seed(many(count));
      const { reversalId, pages, units } = await prepare.publish(revision);
      expect(pages.map(({ processed }) => processed)).toEqual(sizes);
      expect(pages.map(({ has_next: more }) => more)).toEqual(
        sizes.map((_size, index) => index < sizes.length - 1),
      );
      expect(units).toHaveLength(count);
      expect(
        new Set(units.map((unit) => `${unit.row_number}/${unit.ordinal}`)).size,
      ).toBe(count);

      const row = await attemptOf(reversalId);

      const empties = many(count)
        .flatMap(({ effects }) => effects)
        .filter((effect) => effect.kind === "field_filled").length;

      expect(row).toMatchObject({
        state: "prepared",
        total: count,
        effects: count,
        ready: count,
        restores: count,
        empties,
        stays: 0,
        owner_count: 0,
        next_chunk: sizes.length + 1,
        version: sizes.length + 1,
      });
      await expect(stepsOf(reversalId)).resolves.toEqual([
        ["prepare", null, "preparing"],
        ["prepared", null, "prepared"],
      ]);
    });

    it("goes on in the middle of a person without losing or repeating one", async () => {
      await seed(many(23));
      const whole = await bare();
      await withoutTriggers(db, [REVERSALS], async () => {
        await db.query(
          `update ${REVERSALS} set abandoned_at = clock_timestamp(), abandon_code = 'superseded' where import_id = $1`,
          [id],
        );
      });
      const { units, pages } = await prepare.publish(revision, { size: 5 });
      expect(pages.map(({ processed }) => processed)).toEqual([5, 5, 5, 5, 3]);
      expect(units).toEqual(whole);
      expect(units.map(({ record_id: person }) => person)).toEqual(
        units.map(({ record_id: person }) => person).toSorted(),
      );
    });

    it("reads a person once, however often the import changed them", async () => {
      const changes = 400;

      await seed(
        Array.from({ length: changes }, (_, index) => ({
          row: index + 2,
          effects: [wrote(ANA, "last_name")],
        })),
      );
      const { request_id: request } = await prepare.started(revision);
      const held = await prepare.claim(request);

      const [{ units }, reads] = await withReads(
        db,
        EFFECTS,
        async () => await prepare.unitsOf(held),
      );

      expect(units).toMatchObject([{ record_id: ANA, covered: changes }]);
      expect(reads).toBeLessThan(changes * 6);
    });

    it("looks up only the effects it names, also beside many small imports", async () => {
      await seed(many(1100));
      await besideManySmallImports(db, EFFECTS, 40);
      const { request_id: request } = await prepare.started(revision);
      const { request_id: last } = await prepare.step(request, 1000);
      const held = await prepare.claim(z.guid().parse(last));
      const { units } = await prepare.unitsOf(held);
      const decisions = units.map(passing);

      const [answer, reads] = await withReads(
        db,
        EFFECTS,
        async () => await prepare.record(held, decisions),
      );

      expect(answer).toMatchObject({
        data: { outcome: "recorded", processed: 100, has_next: false },
      });
      expect(reads).toBeLessThan(100 * 100);
    });

    it("takes a list with one fitting code for each correction, in its order", async () => {
      await seed([
        {
          row: 2,
          effects: [wrote(ANA, "city"), wrote(ANA, "job"), created(BEN)],
        },
      ]);
      const { held, units, reversalId } = await first();
      const right = units.map(passing);
      const [city = {}, job = {}, person = {}] = right;

      for (const wrong of [
        [],
        [city, job],
        [...right, person],
        [job, city, person],
        [city, city, person],
        [city, { ...job, code: "untouched" }, person],
        [city, { ...job, code: "gift" }, person],
        [city, job, { ...person, code: "last_write" }],
        [city, job, { ...person, code: null }],
        [city, job, { ...person, action: "restore" }],
        [city, job, { row_number: 2, ordinal: 3 }],
        [city, job, "untouched"],
        [city, job, null],
        [city, job, { ...person, row_number: "2" }],
      ] satisfies Json[]) {
        await expect(
          prepare.record(held, wrong),
          JSON.stringify(wrong),
        ).resolves.toEqual(UNFIT);
      }

      for (const wrong of [{}, null, "[]"]) {
        await expect(prepare.record(held, wrong)).resolves.toMatchObject({
          code: "22023",
        });
      }

      await expect(itemsOf(reversalId)).resolves.toEqual([]);
      await expect(prepare.record(held, right)).resolves.toEqual(
        answered("recorded", {
          state: "prepared",
          processed: 3,
          has_next: false,
          request_id: null,
        }),
      );
    });

    it("takes for each target exactly the codes that fit it", async () => {
      const ACTIVITIES = [
        "gift",
        "draft_gift",
        "pledge",
        "recurring_gift",
        "note",
        "task",
        "file",
        "relationship",
        "consent",
        "restriction_event",
        "portal_account",
        "staff_assignment",
        "decided_duplicate",
        "activity",
      ];

      const ALWAYS = ["erased", "merged", "edited", "later_import"];
      const DETAIL = ["unused", ...ALWAYS, "detail_changed", "sent"];

      const fitting = {
        field: ["last_write", ...ALWAYS],
        tags: ["last_write", ...ALWAYS, "tags_changed"],
        contact: DETAIL,
        address: DETAIL,
        mailbox: DETAIL,
        list: [...DETAIL, "confirmed"],
        link: [...DETAIL, "household_used"],
        person: ["untouched", ...ALWAYS, "sent", ...ACTIVITIES],
        household: [
          "untouched",
          ...ALWAYS,
          "sent",
          "household_used",
          "member_remains",
          ...ACTIVITIES,
        ],
        kept: ["never_removed", "evidence_kept"],
      } satisfies Readonly<Record<string, readonly string[]>>;

      const codes = [
        ...new Set(Object.values(fitting).flat()),
        "something",
        "",
      ];

      const { rows } = await db.query(
        `select t.target, d.family, d.action, d.work_rank, jsonb_agg(c.code order by c.code) as codes, d.bucket
           from unnest($1::text[]) t (target) cross join unnest($2::text[]) c (code)
          cross join lateral tenant_guard.reversal_decision(t.target, c.code) d
          where d.bucket is not null group by 1, 2, 3, 4, 6`,
        [[...Object.keys(fitting), "something"], codes],
      );

      const ACTIONS = new Map<string, readonly [string, number]>([
        ["field", ["restore", 1]],
        ["tags", ["restore", 1]],
        ["person", ["archive_person", 2]],
        ["household", ["archive_household", 3]],
      ]);

      const passes = new Set(["last_write", "unused", "untouched"]);

      const expected = Object.entries(fitting).flatMap(([target, all]) => {
        const family = target === "kept" ? "protections" : "people";
        const [action, rank] = ACTIONS.get(target) ?? ["remove", 1];
        const pass = all.filter((code) => passes.has(code));

        return [
          ...(pass.length === 0
            ? []
            : [
                {
                  target,
                  family,
                  action,
                  work_rank: rank,
                  codes: pass,
                  bucket: "now",
                },
              ]),
          {
            target,
            family,
            action: null,
            work_rank: 0,
            codes: all.filter((code) => !passes.has(code)).toSorted(),
            bucket: "stays",
          },
        ];
      });

      expect(rows).toHaveLength(expected.length);
      expect(rows).toEqual(expect.arrayContaining(expected));
    });

    it("derives every number from the target, the code and the earlier state", async () => {
      const HOUSE = randomUUID();
      await seed([
        {
          row: 2,
          effects: [
            created(ANA),
            ...home(HOUSE, [ANA]),
            wrote(CEM, "city"),
            wrote(CEM, "job", { after: W1 }),
            wrote(CEM, "region", { write: W2, after: W1 }),
            tagged(CEM, W3),
            by(
              {
                kind: "restriction_added",
                part: "restriction",
                field_key: "no_mail",
                item_id: BEN,
              },
              CEM,
            ),
          ],
        },
        { row: 3, effects: [wrote(CEM, "region", { after: W2 })] },
      ]);

      const { reversalId } = await prepare.publish(revision, {
        judge: (unit) => {
          const decision = passing(unit);

          return unit.field_key === "job"
            ? { ...decision, code: "edited" }
            : decision;
        },
      });

      await expect(attemptOf(reversalId)).resolves.toMatchObject({
        state: "prepared",
        total: 8,
        effects: 9,
        ready: 6,
        owner_count: 0,
        stays: 2,
        restores: 3,
        empties: 2,
        removals: 1,
        people: 1,
        households: 1,
        trashes: 0,
        revisions: 0,
      });

      const items = await itemsOf(reversalId);

      expect(
        items.map(
          ({
            item_no: no,
            family,
            bucket,
            reason,
            action,
            empties,
            work_rank: rank,
            covered,
          }) => [no, family, bucket, reason, action, empties, rank, covered],
        ),
      ).toEqual([
        [1, "people", "now", "untouched", "archive_household", false, 3, 1],
        [2, "people", "now", "unused", "remove", false, 1, 1],
        [3, "people", "now", "untouched", "archive_person", false, 2, 1],
        [4, "people", "now", "last_write", "restore", true, 1, 1],
        [5, "people", "stays", "edited", null, false, 0, 1],
        [6, "people", "now", "last_write", "restore", false, 1, 2],
        [7, "protections", "stays", "never_removed", null, false, 0, 1],
        [8, "people", "now", "last_write", "restore", true, 1, 1],
      ]);
      expect(new Set(items.map(({ page_key: key }) => key)).size).toBe(8);
    });

    it("is published for 24 hours, or until the time to request a reversal ends", async () => {
      await seed([{ row: 2, effects: [wrote(ANA, "city")] }]);
      const long = await prepare.publish(revision);
      const day = await attemptOf(long.reversalId);
      expect(timeOf(day.expires_at) - timeOf(day.prepared_at)).toBe(24 * HOUR);

      await withoutTriggers(db, [REVERSALS], async () => {
        await db.query(
          `update ${REVERSALS} set state = 'expired', cause = 'superseded' where import_id = $1`,
          [id],
        );
      });
      const soon = later(HOUR);
      await changeImport(db, id, `reversal_deadline = '${soon}'`);
      const short = await prepare.publish(revision);
      const row = await attemptOf(short.reversalId);
      expect(timeOf(row.expires_at)).toBe(Date.parse(soon));
    });

    it("answers again when it was stored before, and counts nothing twice", async () => {
      await seed(many(8));

      const { request_id: request, reversal_id: reversalId } =
        await prepare.started(revision);

      const one = await prepare.step(request, 5);
      const row = await attemptOf(reversalId);
      const decisions = one.units.map(passing);

      await expect(prepare.record(one.held, decisions)).resolves.toEqual(
        answered("replayed", {
          state: "preparing",
          processed: 5,
          has_next: true,
          request_id: one.request_id,
        }),
      );
      await expect(prepare.page(one.held)).resolves.toMatchObject({
        data: { refusal: "replayed", units: [], has_next: false },
      });
      await expect(prepare.job(request)).resolves.toMatchObject({
        data: { refusal: "replayed", chunk: 1 },
      });
      await expect(attemptOf(reversalId)).resolves.toEqual(row);

      const two = await prepare.step(one.request_id ?? "", 5);
      await expect(prepare.record(two.held, [])).resolves.toEqual(
        answered("replayed", {
          state: "prepared",
          processed: 3,
          has_next: false,
          request_id: null,
        }),
      );
      await expect(countOf(db, ITEMS, "import_id = $1", [id])).resolves.toBe(8);
      await expect(requestsOf(reversalId)).resolves.toHaveLength(2);
    });

    it("stores nothing for a lost lease", async () => {
      await seed(many(3));
      const { held, units, request, reversalId } = await first();
      const decisions = units.map(passing);
      const stale = { request, token: held.token + 1 };

      for (const run of [
        async () => await prepare.page(stale),
        async () => await prepare.record(stale, decisions),
        async () => await prepare.interrupt(stale, "superseded"),
      ]) {
        await expect(run()).resolves.toEqual(LOST);
      }

      await db.query(
        `update ${LEASES} set lease_expires_at = clock_timestamp() - interval '1 second' where dispatch_request_id = $1`,
        [request],
      );
      await expect(prepare.record(held, decisions)).resolves.toEqual(LOST);
      await expect(itemsOf(reversalId)).resolves.toEqual([]);
      await expect(attemptOf(reversalId)).resolves.toMatchObject({
        version: 1,
        total: 0,
      });
    });

    it("rolls the whole page back when the lease ends while it is being stored", async () => {
      await seed(many(3));
      const { held, units, request, reversalId } = await first();
      await db.query(
        `create function pg_temp.end_lease() returns trigger language plpgsql as $$
           begin
             update ${LEASES} set lease_expires_at = clock_timestamp() where dispatch_request_id = '${request}';
             return null;
           end $$`,
      );
      await db.query(
        `create trigger acc2586_end_lease after insert on ${ITEMS} for each statement execute function pg_temp.end_lease()`,
      );
      await expect(prepare.record(held, units.map(passing))).resolves.toEqual(
        LOST,
      );
      await expect(itemsOf(reversalId)).resolves.toEqual([]);
      await expect(attemptOf(reversalId)).resolves.toMatchObject({
        state: "preparing",
        version: 1,
      });
    });

    const interruptions: [string, () => Promise<void>][] = [
      ["superseded", newEffect],
      ["superseded", resumed],
      ["window_closed", closeWindow],
      [
        "import_reversal_off",
        async () => {
          await switchReversal(false);
        },
      ],
      [
        "authority_lost",
        async () => {
          await giveImportRights(db, world.staffOf(world.A).user, world.A, [
            "imports.view",
            "imports.prepare",
          ]);
        },
      ],
      [
        "authority_lost",
        async () => {
          await db.query(
            "update public.tenants set status = 'suspended' where id = $1",
            [world.A],
          );
        },
      ],
    ];

    it.each(interruptions)(
      "ends with %s in the middle, and is never half published",
      async (code, happens) => {
        await seed(many(8));

        const { request_id: request, reversal_id: reversalId } =
          await prepare.started(revision);

        const one = await prepare.step(request, 5);
        const next = one.request_id ?? "";
        const held = await prepare.claim(next, 5);
        const { units } = await prepare.unitsOf(held);
        await happens();
        await expect(prepare.job(next)).resolves.toMatchObject({
          data: { refusal: code, state: "preparing" },
        });
        await expect(prepare.page(held)).resolves.toMatchObject({
          data: { refusal: code, units: [] },
        });
        await expect(prepare.record(held, units.map(passing))).resolves.toEqual(
          abandoned(code),
        );
        await expect(attemptOf(reversalId)).resolves.toMatchObject({
          state: "preparing",
          abandon_code: code,
          prepared_at: null,
          total: 5,
        });
        await expect(stepsOf(reversalId)).resolves.toEqual([
          ["prepare", null, "preparing"],
          ["abandoned", code, "abandoned"],
        ]);
        await expect(prepare.record(held, [])).resolves.toEqual(
          abandoned(code),
        );
        await expect(prepare.interrupt(held, "superseded")).resolves.toEqual(
          abandoned(code),
        );
        await expect(requestsOf(reversalId)).resolves.toHaveLength(2);
      },
    );

    it("checks the stored numbers again before it is published", async () => {
      await seed(many(8));

      const { request_id: request, reversal_id: reversalId } =
        await prepare.started(revision);

      const one = await prepare.step(request, 5);
      await withoutTriggers(db, [OUTCOMES], async () => {
        await db.query(
          `update ${OUTCOMES} set captured_effects = null where import_id = $1 and row_number = 2`,
          [id],
        );
      });
      const held = await prepare.claim(one.request_id ?? "", 5);
      const { units } = await prepare.unitsOf(held);
      await expect(prepare.record(held, units.map(passing))).resolves.toEqual(
        abandoned("evidence_unavailable"),
      );
      await expect(attemptOf(reversalId)).resolves.toMatchObject({
        abandon_code: "evidence_unavailable",
        total: 5,
      });
    });

    it("can be ended by the job with a code of its own, but the database has the last word", async () => {
      await seed(many(3));
      const { held, reversalId } = await first();

      for (const code of ["expired", "repeated_failure", "", null]) {
        await expect(prepare.interrupt(held, code)).resolves.toMatchObject({
          code: "22023",
        });
      }

      await db.query("savepoint own");
      await expect(
        prepare.interrupt(held, "evidence_unavailable"),
      ).resolves.toEqual(abandoned("evidence_unavailable"));
      await expect(attemptOf(reversalId)).resolves.toMatchObject({
        abandon_code: "evidence_unavailable",
      });
      await db.query("rollback to savepoint own");
      await closeWindow();
      await expect(prepare.interrupt(held, "authority_lost")).resolves.toEqual(
        abandoned("window_closed"),
      );
    });

    it("leaves a stored page alone when somebody interrupts it", async () => {
      await seed(many(3));

      const { request_id: request, reversal_id: reversalId } =
        await prepare.started(revision);

      const { held } = await prepare.step(request, 1000);
      await expect(prepare.interrupt(held, "superseded")).resolves.toEqual(
        answered("unchanged"),
      );
      await expect(attemptOf(reversalId)).resolves.toMatchObject({
        state: "prepared",
      });
    });

    it("tells a worker that its attempt was ended by a new Prepare", async () => {
      await seed(many(3));
      const { held, units } = await first();
      await newEffect();
      await withoutTriggers(db, [OUTCOMES], async () => {
        await db.query(
          `insert into ${OUTCOMES} (tenant_id, environment, import_id, row_number, outcome, added_record_id, captured_effects, retention_class)
           select tenant_id, environment, id, 99, 'added', gen_random_uuid(), 1, 'run_evidence' from ${IMPORTS} where id = $1`,
          [id],
        );
      });
      const next = await prepare.started(revision);
      await expect(prepare.record(held, units.map(passing))).resolves.toEqual(
        abandoned("superseded"),
      );
      await expect(attemptOf(next.reversal_id)).resolves.toMatchObject({
        abandoned_at: null,
        version: 1,
      });
    });

    it("gives up an attempt whose work failed too often, and only then", async () => {
      await seed(many(3));

      const { reversal_id: reversalId, request_id: request } =
        await prepare.started(revision);

      const unchanged = answered("unchanged");

      const given = answered("given_up", {
        failure: {
          import_id: id,
          reversal_id: reversalId,
          code: "repeated_failure",
        },
      });

      await db.query("savepoint unclaimed");
      await expect(prepare.giveUp(request)).resolves.toEqual(given);
      await expect(prepare.giveUp(request)).resolves.toEqual(unchanged);
      await expect(attemptOf(reversalId)).resolves.toMatchObject({
        abandon_code: "repeated_failure",
      });
      await expect(stepsOf(reversalId)).resolves.toEqual([
        ["prepare", null, "preparing"],
        ["abandoned", "repeated_failure", "abandoned"],
      ]);
      await db.query("rollback to savepoint unclaimed");

      const { token } = await prepare.claim(request);
      await expect(prepare.giveUp(request)).resolves.toEqual(unchanged);
      await expect(prepare.giveUp(request, token + 1)).resolves.toEqual(
        unchanged,
      );
      await db.query("savepoint processing");
      await db.query(
        `update ${LEDGER} set status = 'dead_letter', dead_letter_at = now() where id = $1`,
        [request],
      );
      await expect(prepare.job(request)).resolves.toMatchObject({
        data: { refusal: "gone" },
      });
      await expect(prepare.giveUp(request)).resolves.toEqual(unchanged);
      await db.query(
        `update ${LEASES} set lease_expires_at = clock_timestamp() - interval '1 second' where dispatch_request_id = $1`,
        [request],
      );
      await expect(prepare.giveUp(request)).resolves.toEqual(given);
      await db.query("rollback to savepoint processing");
      await expect(prepare.giveUp(request, token)).resolves.toEqual(given);
    });

    it("is not given up once it is stored", async () => {
      await seed(many(3));

      const { request_id: request, reversal_id: reversalId } =
        await prepare.started(revision);

      const { held } = await prepare.step(request, 1000);
      await expect(prepare.giveUp(request, held.token)).resolves.toEqual(
        answered("unchanged"),
      );
      await expect(attemptOf(reversalId)).resolves.toMatchObject({
        state: "prepared",
      });
    });

    it("shows a job its work without a lease, and nothing of a request that is not its own", async () => {
      await seed(many(3));

      const { request_id: request, reversal_id: reversalId } =
        await prepare.started(revision);

      const source = await importRow();

      const facts = answered("found", {
        import_id: id,
        reversal_id: reversalId,
        kind: "people_import",
        profile_id: "staff-import",
        profile_version: source?.profile_version ?? null,
        state: "preparing",
        acting_profile_id: world.personOf(world.A),
        generation: 1,
        chunk: 1,
        refusal: null,
      });

      await expect(prepare.job(request)).resolves.toEqual(facts);
      await expect(attemptOf(reversalId)).resolves.toMatchObject({
        version: 1,
      });

      const held = await prepare.claim(request);

      const { data } = z
        .object({ data: z.looseObject({}) })
        .parse(await prepare.page(held));

      const { units, has_next: more, ...rest } = data;
      expect(rest).toEqual(facts.data);
      expect(units).toHaveLength(3);
      expect(more).toBe(false);

      const nothing = answered("not_found");
      await expect(prepare.job(request, world.B)).resolves.toEqual(nothing);
      await expect(prepare.job(randomUUID())).resolves.toEqual(nothing);

      const [foreign] = await recordOf(
        db,
        LEDGER,
        "tenant_id = $1 and subject_type = 'import' limit 1",
        [world.A],
      );

      await expect(prepare.job(z.string().parse(foreign?.id))).resolves.toEqual(
        nothing,
      );
      await inAnotherEnvironment([IMPORTS, REVERSALS]);
      await expect(prepare.job(request)).resolves.toEqual(nothing);
      await expect(prepare.page(held)).resolves.toEqual(nothing);
      await expect(prepare.record(held, [])).resolves.toEqual(nothing);
      await expect(prepare.interrupt(held, "superseded")).resolves.toEqual(
        nothing,
      );
    });

    it("refuses a page of no or of more than 1,000 corrections", async () => {
      await seed(many(3));
      const { request_id: request } = await prepare.started(revision);
      const held = await prepare.claim(request, 1001);
      await expect(prepare.page(held)).resolves.toMatchObject({
        code: "22023",
      });
      await expect(prepare.record(held, [])).resolves.toMatchObject({
        code: "22023",
      });
    });
  });

  describe("reading a reversal", () => {
    const published = async (rows: readonly SeedRow[], judge = passing) => {
      await seed(rows);
      const { reversalId, units } = await prepare.publish(revision, { judge });
      const row = await attemptOf(reversalId);

      return { reversalId, units, row, version: Number(row.version) };
    };

    const summary = async () => {
      const { data } = z
        .object({
          data: z.object({
            reversals: z.array(
              z.looseObject({ closed: z.string().nullable() }),
            ),
          }),
        })
        .parse(await prepare.summary());

      return data.reversals;
    };

    const aTime: unknown = expect.stringMatching(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/,
    );

    const aNumber: unknown = expect.any(Number);
    const aText: unknown = expect.any(String);

    it("gives the newest attempt with its numbers, times and steps", async () => {
      await seed([{ row: 2, effects: [wrote(ANA, "city")] }]);
      await expect(prepare.summary()).resolves.toMatchObject(
        answered("found", { reversals: [] }),
      );
      const { reversal_id: first } = await prepare.started(revision);
      await expect(summary()).resolves.toMatchObject([
        { reversal_id: first, state: "preparing", closed: null, counts: null },
      ]);
      await newEffect();
      await expect(summary()).resolves.toMatchObject([
        { reversal_id: first, closed: "superseded", counts: null },
      ]);

      const { reversalId, version } = await published([
        {
          row: 2,
          effects: [wrote(ANA, "city"), wrote(ANA, "city", { after: BEN })],
        },
      ]);

      await prepare.ask({ revision });
      const staff = world.staffOf(world.A).user;
      const [found] = await summary();

      expect(found).toMatchObject({
        import_id: id,
        reversal_id: reversalId,
        state: "prepared",
        version,
        source_revision: revision,
        deadline: aTime,
        requested_at: aTime,
        prepared_at: aTime,
        expires_at: aTime,
        abandon_code: null,
        closed: null,
        prepared_by: staff,
        counts: {
          total: 1,
          effects: 2,
          ready: 1,
          owner: 0,
          stays: 0,
          restores: 1,
          empties: 0,
          removals: 0,
          people: 0,
          households: 0,
          trashes: 0,
          revisions: 0,
        },
        steps: ["prepare", "prepared"].map((step) => ({
          seq: aNumber,
          step,
          at: aTime,
          actor_id: staff,
          cause: null,
        })),
      });
    });

    it("says at once when an attempt no longer counts, and writes nothing", async () => {
      const { reversalId, version, row } = await published([
        { row: 2, effects: [wrote(ANA, "city")] },
      ]);

      const past = async () => {
        await withoutTriggers(db, [REVERSALS], async () => {
          await db.query(
            `update ${REVERSALS} set requested_at = requested_at - interval '30 hours', prepared_at = prepared_at - interval '24 hours',
                    expires_at = expires_at - interval '24 hours' where reversal_id = $1`,
            [reversalId],
          );
        });
      };

      const held = async () => {
        await db.query(
          `insert into public.imports_migration_legal_holds
             (tenant_id, environment, id, scope, reason_code, review_on, placed_as, placed_by, retention_class)
           values ($1, private.imports_environment(), gen_random_uuid(), 'ministry', 'audit', '2099-01-01', 'asym_legal', $2, 'run_evidence')`,
          [world.A, world.operatorId],
        );
      };

      const reasons: [string, () => Promise<void>][] = [
        ["expired", past],
        ["window_closed", closeWindow],
        [
          "window_closed",
          async () => {
            await held();
            await closeWindow();
          },
        ],
        ["superseded", newEffect],
        ["superseded", resumed],
        [
          "import_reversal_off",
          async () => {
            await switchReversal(false);
          },
        ],
      ];

      for (const [closed, happens] of reasons) {
        await db.query("savepoint reason");
        await happens();
        await expect(summary(), closed).resolves.toMatchObject([
          { reversal_id: reversalId, state: "prepared", closed, counts: null },
        ]);
        await expect(prepare.items(reversalId, version)).resolves.toEqual(
          answered("changed_elsewhere"),
        );
        await expect(attemptOf(reversalId)).resolves.toMatchObject({
          version: row.version,
          state: "prepared",
        });
        await db.query("rollback to savepoint reason");
      }
    });

    it("keeps the reason of an attempt that was ended", async () => {
      await published([{ row: 2, effects: [wrote(ANA, "city")] }]);
      await withoutTriggers(db, [REVERSALS], async () => {
        await db.query(
          `update ${REVERSALS} set state = 'expired', cause = 'superseded' where import_id = $1`,
          [id],
        );
      });
      await expect(summary()).resolves.toMatchObject([
        { state: "expired", closed: "superseded", counts: null },
      ]);
    });

    it("gives the numbers of an attempt that runs, also after its page would have expired", async () => {
      const { start, states } = await sample();
      await unguarded(REVERSALS, { ...start, ...states.finished });
      await closeWindow();
      await expect(summary()).resolves.toMatchObject([
        { state: "finished", closed: null, counts: { total: 0 } },
      ]);
    });

    it("reads up to 100 imports at once and leaves out those it may not see", async () => {
      await published([{ row: 2, effects: [wrote(ANA, "city")] }]);
      const others = Array.from({ length: 99 }, () => randomUUID());
      await expect(prepare.summary([...others, id])).resolves.toMatchObject({
        data: { outcome: "found", reversals: [{ import_id: id }] },
      });
      await expect(prepare.summary([id, id])).resolves.toMatchObject({
        data: { reversals: [{ import_id: id }] },
      });
      await expect(prepare.summary(others)).resolves.toEqual(
        answered("not_found"),
      );
      await expect(
        asAnotherOrganization(
          async () => await prepare.summary([id], world.staffOf(world.B)),
        ),
      ).resolves.toEqual(answered("not_found"));

      for (const wrong of [[], [...others, id, randomUUID()]]) {
        await expect(prepare.summary(wrong)).resolves.toMatchObject({
          code: "22023",
        });
      }

      await inAnotherEnvironment([IMPORTS, REVERSALS]);
      await expect(prepare.summary()).resolves.toEqual(answered("not_found"));
    });

    it("shows the summary to whoever may view, prepare or reverse, and the list only to the last two", async () => {
      const { reversalId, version } = await published([
        { row: 2, effects: [wrote(ANA, "city")] },
      ]);

      const { user } = world.staffOf(world.A);

      const cases: [
        Parameters<typeof giveImportRights>[3],
        boolean,
        boolean,
      ][] = [
        [["imports.view"], true, false],
        [["imports.prepare"], true, true],
        [["imports.reverse"], true, true],
        [["imports.run"], false, false],
        [[], false, false],
      ];

      for (const [rights, sees, lists] of cases) {
        await giveImportRights(db, user, world.A, rights);
        const found = { data: { outcome: "found" } };
        const denied = { code: "42501" };
        await expect(prepare.summary()).resolves.toMatchObject(
          sees ? found : denied,
        );
        await expect(prepare.items(reversalId, version)).resolves.toMatchObject(
          lists ? found : denied,
        );
      }
    });

    const listSchema = z.object({
      data: z.object({
        next: z.guid().nullable(),
        items: z.array(
          z.looseObject({ item_no: z.number(), page_key: z.guid() }),
        ),
      }),
    });

    it("lists the corrections with the state before, page by page and by filter", async () => {
      const W = randomUUID();

      const { reversalId, version } = await published(
        [
          {
            row: 2,
            effects: [
              wrote(ANA, "city"),
              wrote(ANA, "job", { after: W }),
              created(BEN),
            ],
          },
          {
            row: 3,
            effects: [
              by(
                {
                  kind: "restriction_added",
                  part: "restriction",
                  field_key: "no_mail",
                  item_id: CEM,
                },
                BEN,
              ),
            ],
          },
        ],
        (unit: Unit) =>
          unit.target === "person"
            ? { ...passing(unit), code: "gift" }
            : passing(unit),
      );

      const list = async (more: Readonly<Record<string, Json>> = {}) =>
        listSchema.parse(await prepare.items(reversalId, version, more)).data;

      const all = await list();
      expect(all.next).toBeNull();
      expect(all.items).toEqual([
        {
          page_key: aText,
          item_no: 1,
          bucket: "now",
          family: "people",
          reason: "last_write",
          action: "restore",
          empties: true,
          covered: 1,
          target: "field",
          kind: "field_filled",
          record_id: ANA,
          field_key: "city",
          item_id: null,
          parent_id: null,
          row_number: 2,
          before_state: "absent",
        },
        expect.objectContaining({
          item_no: 2,
          field_key: "job",
          empties: false,
          before_state: "value",
        }),
        expect.objectContaining({
          item_no: 3,
          bucket: "stays",
          reason: "gift",
          action: null,
          target: "person",
          before_state: null,
        }),
        expect.objectContaining({
          item_no: 4,
          family: "protections",
          reason: "never_removed",
          target: "kept",
          record_id: BEN,
          item_id: CEM,
          row_number: 3,
        }),
      ]);

      const numbers = async (more: Readonly<Record<string, Json>>) => {
        const { items, next } = await list(more);

        return [items.map(({ item_no: no }) => no), next];
      };

      const [one, two, three] = all.items.map(({ page_key: key }) => key);

      await expect(numbers({ p_bucket: "stays" })).resolves.toEqual([
        [3, 4],
        null,
      ]);
      await expect(numbers({ p_family: "protections" })).resolves.toEqual([
        [4],
        null,
      ]);
      await expect(numbers({ p_reason: "gift" })).resolves.toEqual([[3], null]);
      await expect(numbers({ p_bucket: "owner" })).resolves.toEqual([[], null]);
      await expect(numbers({ p_limit: 2 })).resolves.toEqual([[1, 2], two]);
      await expect(
        numbers({ p_limit: 2, p_after_page_key: two ?? null }),
      ).resolves.toEqual([[3, 4], null]);
      await expect(
        numbers({
          p_bucket: "stays",
          p_limit: 1,
          p_after_page_key: one ?? null,
        }),
      ).resolves.toEqual([[3], three]);

      const unknown: readonly JsonObject[] = [
        { p_limit: 0 },
        { p_limit: 1001 },
        { p_limit: null },
        { p_bucket: "gone" },
        { p_family: "everything" },
        { p_reason: "Gift" },
        { p_after_page_key: randomUUID() },
      ];

      for (const wrong of unknown) {
        await expect(
          prepare.items(reversalId, version, wrong),
          JSON.stringify(wrong),
        ).resolves.toMatchObject({ code: "22023" });
      }

      await expect(prepare.items(reversalId, version + 1)).resolves.toEqual(
        answered("changed_elsewhere"),
      );

      const foreign: readonly JsonObject[] = [
        { p_reversal_id: randomUUID() },
        { p_import_id: randomUUID() },
      ];

      for (const wrong of foreign) {
        await expect(
          prepare.items(reversalId, version, wrong),
        ).resolves.toEqual(answered("not_found"));
      }

      await expect(
        asAnotherOrganization(
          async () =>
            await prepare.items(
              reversalId,
              version,
              {},
              world.staffOf(world.B),
            ),
        ),
      ).resolves.toEqual(answered("not_found"));
    });

    it("lists nothing before an attempt is published", async () => {
      await seed([{ row: 2, effects: [wrote(ANA, "city")] }]);
      const { reversal_id: reversalId } = await prepare.started(revision);
      await expect(prepare.items(reversalId, 1)).resolves.toEqual(
        answered("changed_elsewhere"),
      );
    });
  });

  describe("an import that goes on", () => {
    const ending = async (
      stage: Awaited<ReturnType<typeof stoppedWithHeld>>,
    ) => ({
      own: preparing(world, stage.id),
      revision: (await readImport(stage, stage.id)).revision,
    });

    it("cannot be prepared while the rest is imported, and a stop later gives a new attempt", async () => {
      const stage = await stoppedWithHeld(world);
      await stage.drain();
      const before = await ending(stage);

      const { reversal_id: reversalId, request_id: request } =
        await before.own.started(before.revision);

      const held = await before.own.claim(request);
      const { units } = await before.own.unitsOf(held);
      await resumeRemaining(stage);
      const writing = await ending(stage);
      await expect(
        writing.own.ask({ revision: writing.revision }),
      ).resolves.toEqual(answered("still_writing"));
      await expect(
        before.own.record(held, units.map(passing)),
      ).resolves.toEqual(abandoned("superseded"));
      await stage.drain();
      const after = await ending(stage);
      const next = await after.own.publish(after.revision);
      expect(next.reversalId).not.toBe(reversalId);
      expect(next.units.length).toBeGreaterThan(units.length);
    });

    it("does not keep another finished import of the ministry from being prepared", async () => {
      const stage = await stoppedWithHeld(world);
      await stage.drain();
      await resumeRemaining(stage);
      await expect(readImport(stage, stage.id)).resolves.toMatchObject({
        status: "importing",
      });
      const { reversalId } = await prepare.publish(revision);
      await expect(attemptOf(reversalId)).resolves.toMatchObject({
        state: "prepared",
      });
      await expect(readImport(stage, stage.id)).resolves.toMatchObject({
        status: "importing",
      });
    });

    const bringIn = async ({ id: importId }: { readonly id: string }) => {
      const reviewer = await world.addColleague(world.A);

      const review = {
        p_membership_id: reviewer.assignmentId,
        p_actor_user_id: reviewer.userId,
        p_import_id: importId,
        p_plan_revision: 1,
      };

      const { data } = z
        .object({
          data: z.object({
            outcome: z.literal("recorded"),
            review_id: z.guid(),
          }),
        })
        .parse(
          await world.work.rpc("bring_in_held_import_row", {
            ...review,
            p_operation_id: randomUUID(),
            p_probe: false,
            p_items: [
              {
                row_number: 3,
                record_id: recordIdOf("Held3x"),
                prior_request_id: null,
                changes: [],
                household_rows: 0,
                may_replace: false,
              },
            ],
          }),
        );

      return async () => {
        await expect(
          world.work.rpc("stop_held_review", {
            ...review,
            p_request_id: data.review_id,
          }),
        ).resolves.toMatchObject({ data: { outcome: "recorded" } });
      };
    };

    it("cannot be prepared while a held row is brought in, and a preparation ends then because of that", async () => {
      const stage = await finishedWithHeld(world);
      const before = await ending(stage);

      const { request_id: request, reversal_id: reversalId } =
        await before.own.started(before.revision);

      const held = await before.own.claim(request);
      const { units } = await before.own.unitsOf(held);
      await bringIn(stage);

      const now = await ending(stage);
      await expect(now.own.ask({ revision: now.revision })).resolves.toEqual(
        answered("still_writing"),
      );
      await expect(before.own.job(request)).resolves.toMatchObject({
        data: { refusal: "still_writing", state: "preparing" },
      });
      await expect(
        before.own.record(held, units.map(passing)),
      ).resolves.toEqual(abandoned("still_writing"));
      await expect(attemptOf(reversalId)).resolves.toMatchObject({
        abandon_code: "still_writing",
      });
      await expect(stepsOf(reversalId)).resolves.toEqual([
        ["prepare", null, "preparing"],
        ["abandoned", "still_writing", "abandoned"],
      ]);
      await expect(
        before.own.interrupt(held, "still_writing"),
      ).resolves.toEqual(abandoned("still_writing"));
    });

    const preparedWithHeld = async () => {
      const stage = await finishedWithHeld(world);
      const { own, revision: asked } = await ending(stage);
      await own.publish(asked);

      const shown = async () => {
        const { data } = z
          .object({
            data: z.object({
              imports: z.tuple([z.looseObject({})]),
              reversals: z.tuple([z.looseObject({})]),
            }),
          })
          .parse(await own.summary());

        const [{ still_writes: writes }] = data.imports;
        const [{ closed, counts }] = data.reversals;

        return { writes, closed, counts };
      };

      return { stage, shown };
    };

    it("keeps a prepared page back while a held row is brought in, and gives it back when nothing was saved", async () => {
      const { stage, shown } = await preparedWithHeld();
      const first = await shown();
      expect(first).toMatchObject({ writes: false, closed: null });
      expect(first.counts).not.toBeNull();

      const stop = await bringIn(stage);
      await expect(shown()).resolves.toEqual({
        writes: true,
        closed: "still_writing",
        counts: null,
      });

      await stop();
      await expect(shown()).resolves.toEqual(first);
    });

    it("closes a prepared page for good as soon as a held row has saved something", async () => {
      const { stage, shown } = await preparedWithHeld();
      await bringIn(stage);
      await addEffects(db, stage.id, [
        { row: 3, place: "held_review", effects: [wrote(ANA, "city")] },
      ]);

      await expect(shown()).resolves.toEqual({
        writes: true,
        closed: "superseded",
        counts: null,
      });
    });
  });

  describe("the way back", () => {
    const steps = () => {
      const { back, forward } = stepsAfter(MIGRATION);

      return {
        back: `${back}\n${migrationBody(`${MIG}/rollback_${MIGRATION}`)}`,
        forward: `${migrationBody(`${MIG}/${MIGRATION}`)}\n${forward}`,
      };
    };

    const catalog = async () => {
      await db.query("set local search_path = ''");

      return await valueOf(
        db,
        `select jsonb_build_object(
           'schemas', (select jsonb_object_agg(n.nspname, n.nspacl::text) from pg_namespace n
             where n.nspname in ('public', 'private', 'tenant_guard')),
           'functions', (select jsonb_object_agg(p.oid::regprocedure::text, jsonb_build_array(p.proowner::regrole::text,
               p.proacl::text, obj_description(p.oid, 'pg_proc'), md5(pg_get_functiondef(p.oid)))) from pg_proc p
             where p.prokind = 'f' and p.pronamespace::regnamespace::text in ('public', 'private', 'tenant_guard')),
           'tables', (select jsonb_object_agg(c.relname, jsonb_build_array(c.relowner::regrole::text, c.relacl::text,
               c.relrowsecurity, c.relforcerowsecurity, obj_description(c.oid, 'pg_class'))) from pg_class c
             where c.relnamespace = 'public'::regnamespace and c.relname ~ '^imports_migration_'),
           'columns', (select jsonb_object_agg(c.relname || '.' || a.attname, jsonb_build_array(
               format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attidentity, pg_get_expr(d.adbin, d.adrelid),
               col_description(c.oid, a.attnum))) from pg_class c
             join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
             left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
             where c.relnamespace = 'public'::regnamespace and c.relname ~ '^imports_migration_' and c.relkind = 'r'),
           'indexes', (select jsonb_object_agg(i.indexname, i.indexdef) from pg_indexes i
             where i.schemaname = 'public' and i.tablename ~ '^imports_migration_'),
           'checks', (select jsonb_object_agg(c.conrelid::regclass::text || '.' || c.conname, pg_get_constraintdef(c.oid))
             from pg_constraint c where c.conrelid::regclass::text ~ '^public.imports_migration_'),
           'triggers', (select jsonb_object_agg(t.tgrelid::regclass::text || '.' || t.tgname, pg_get_triggerdef(t.oid) || t.tgenabled::text)
             from pg_trigger t where not t.tgisinternal and t.tgrelid::regclass::text ~ '^public.imports_migration_'),
           'policies', (select jsonb_object_agg(p.polrelid::regclass::text || '.' || p.polname, pg_get_expr(p.polqual, p.polrelid))
             from pg_policy p where p.polrelid::regclass::text ~ '^public.imports_migration_'),
           'fields', (select jsonb_object_agg(f.record_type || '.' || f.field_key || '.' || f.surface, f.sensitivity_category)
             from public.field_policies f where f.tenant_id is null and f.record_type ~ '^imports_migration_')) as value`,
      );
    };

    it("is closed as soon as one attempt is stored", async () => {
      await seed([{ row: 2, effects: [wrote(ANA, "city")] }]);
      await prepare.started(revision);
      await expect(attempt(steps().back)).resolves.toEqual(
        refusal("imports: an Import reversal is stored", "55000"),
      );
      await expect(storedCount()).resolves.toBe(2);
    });

    it("takes everything away, and the way forward gives the same again", async () => {
      const { back, forward } = steps();
      const installed = await catalog();
      expect(JSON.stringify(installed)).toMatch(new RegExp(NAMES));
      await db.query(back);
      const before = JSON.stringify(await catalog());

      for (const gone of [
        new RegExp(NAMES),
        /import_effects_(target|order|members|household)_idx/,
        new RegExp(COMMANDS.join("|")),
        /reversal_(target|units|keys|page|closed|decision)|hold_reversal/,
      ]) {
        expect(before).not.toMatch(gone);
      }

      await db.query(forward);
      await expect(catalog()).resolves.toEqual(installed);
    });
  });
});

describe.skipIf(!ADMIN_URL)("#2586 two people prepare at once", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const leader = new pg.Client({ connectionString: ADMIN_URL });
  const follower = new pg.Client({ connectionString: ADMIN_URL });
  const clients = [db, leader, follower];
  const worlds: RealWorld[] = [];
  const counted: Record<string, number>[] = [];

  beforeAll(async () => {
    await Promise.all(clients.map((client) => client.connect()));
  });

  beforeEach(async () => {
    counted.push(await committedRows(db));
  });

  afterEach(async () => {
    await Promise.all(clients.map((client) => client.query("rollback")));

    for (const world of worlds.splice(0)) {
      await removeWorld(db, world);
    }

    const left = await committedRows(db);

    if (!isDeepStrictEqual(left, counted.at(-1))) {
      throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
    }
  });

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.end()));
  });

  const arranged = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);
    await turnOn(world);
    const stage = await finishedImport(world);
    const { revision } = await readImport(stage, stage.id);
    const colleague = await world.addColleague(world.A);

    const asking =
      (person: Parameters<typeof asPerson>[0], operation = randomUUID()) =>
      async (client: pg.Client) => {
        await client.query("set local role service_role");

        const { rows } = await client.query(
          "select public.prepare_import_reversal($1, $2, $3, $4, $5) as data",
          [...Object.values(asPerson(person)), operation, stage.id, revision],
        );

        return z.object({ data: z.json() }).parse(rows[0]);
      };

    const stored = async () =>
      await valueOf(
        db,
        `select jsonb_build_object('attempts', (select count(*) from ${REVERSALS} where import_id = $1),
           'steps', (select jsonb_agg(step order by seq) from ${STEPS} where import_id = $1),
           'requests', (select count(*) from ${LEDGER} where subject_type = 'import_reversal' and tenant_id = $2)) as value`,
        [stage.id, world.A],
      );

    return {
      world,
      stage,
      revision,
      staff: world.staffOf(world.A),
      colleague: { user: colleague.userId, assignment: colleague.assignmentId },
      asking,
      stored,
    };
  };

  it.each(["staff", "colleague"] as const)(
    "gives one attempt and one request, and the second hears that it joined (%s first)",
    async (first) => {
      const s = await arranged();
      const second = first === "staff" ? "colleague" : "staff";

      const [one, two] = await inOrder(
        { first: leader, second: follower, watcher: db },
        s.asking(s[first]),
        s.asking(s[second]),
      );

      expect(one).toMatchObject({ data: { outcome: "preparing" } });
      expect(two).toMatchObject({
        data: { outcome: "joined", state: "preparing" },
      });
      await expect(s.stored()).resolves.toEqual({
        attempts: 1,
        steps: ["prepare", "joined"],
        requests: 1,
      });
    },
  );

  it("answers the same operation that arrives twice as one", async () => {
    const s = await arranged();
    const operation = randomUUID();

    const [one, two] = await inOrder(
      { first: leader, second: follower, watcher: db },
      s.asking(s.staff, operation),
      s.asking(s.staff, operation),
    );

    expect(one).toMatchObject({ data: { outcome: "preparing" } });
    expect(two).toMatchObject({
      data: { outcome: "existing", state: "preparing" },
    });
    await expect(s.stored()).resolves.toEqual({
      attempts: 1,
      steps: ["prepare"],
      requests: 1,
    });
  });
});
