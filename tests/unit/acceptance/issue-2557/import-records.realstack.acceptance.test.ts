import { createHash, randomUUID } from "node:crypto";

import { buildPlan, readText } from "@asym/lib/import/text";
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
import { comma, d17Profile, sourceOf } from "../issue-2083/fixtures";
import { giveImportRights } from "../issue-2543/import-rights";
import { readPhase30Contract } from "../issue-2546/harness";
import type { Arguments } from "../issue-2552/harness";
import { change } from "../issue-2552/harness";
import { FILE, pressConfirm, stage, toReview, turnOn } from "./harness";
import { describeImports } from "./import-scenarios";
import {
  addBatch,
  addMember,
  callAs,
  codeOf,
  committedRows,
  FOLLOWED_IMPORT,
  linkRecord,
  realWorld,
  RECORDS,
  removeWorld,
  SEALED,
  withoutTriggers,
} from "./real-world";
import type { Member, RealWorld } from "./real-world";

const UPLOADS = "public.imports_migration_uploads";
const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const IMPORTS = "public.imports_migration_imports";
const STEPS = "public.imports_migration_import_steps";
const PLANS = "public.imports_migration_plan_revisions";
const MAPPINGS = "public.imports_migration_mapping_versions";
const ROWS = "public.imports_migration_staged_rows";
const OUTCOMES = "public.imports_migration_row_outcomes";
const REVERSED = "public.imports_migration_reversal_outcomes";
const TURNS = "public.imports_migration_job_turns";

const EVIDENCE = "'preview', $2, 'run_evidence'";

const PEOPLE_IMPORT_RUNNING = {
  code: "55000",
  message: "people_import_running",
};

const READY = { state: "ready", phase: null };
const COMMITTED = { state: "committed", phase: null };

const commitBatch = async (client: pg.Client, member: Member, id: string) =>
  await callAs(client, member, "commit_import", {
    p_batch_id: id,
    p_reason: "Reviewed",
    ...SEALED,
  });

const reverseBatch = async (client: pg.Client, member: Member, id: string) =>
  await callAs(client, member, "reverse_import", {
    p_batch_id: id,
    p_action: "reverse",
    p_reason: "Wrong file",
  });

const outcomeSchema = z.looseObject({
  outcome: z.string(),
  import: z.looseObject({ id: z.string(), revision: z.number() }).optional(),
  plan_revision: z.number().optional(),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2557: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2557 import records on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    await db.query("begin");
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    await db.end();
  });

  const attempt = async (
    databaseRole: string,
    sql: string,
    values: unknown[] = [],
  ) => {
    await db.query("savepoint attempt");

    try {
      await db.query(`set local role ${databaseRole}`);
      await db.query(sql, values);
      await db.query("reset role");
      await db.query("release savepoint attempt");

      return "";
    } catch (error) {
      await db.query("rollback to savepoint attempt");

      return codeOf(error);
    }
  };

  const rowOf = async (id: string) => {
    const { rows } = await db.query(
      `select to_jsonb(i) as row from ${IMPORTS} i where i.id = $1`,
      [id],
    );

    return z.object({ row: z.record(z.string(), z.json()) }).parse(rows[0]).row;
  };

  const ask = async (
    member: Member,
    name: string,
    args: Arguments,
  ): Promise<z.output<typeof outcomeSchema>> => {
    const answer = await callAs(db, member, name, {
      p_tenant_id: member.tenant,
      ...args,
    });

    return outcomeSchema.parse(
      "code" in answer ? { outcome: answer.code } : answer.data,
    );
  };

  const reviewed = async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const s = stage(world);
    const { id, revision } = await toReview(s);

    return { world, s, id, revision, member: world.staffOf(world.A) };
  };

  const confirmed = async () => {
    const made = await reviewed();

    await expect(
      ask(made.member, "confirm_data_import", {
        p_may_wait: true,
        p_left_out_fields: [],
        p_operation_id: randomUUID(),
        p_import_id: made.id,
        p_plan_revision: 1,
        p_expected_revision: made.revision,
      }),
    ).resolves.toMatchObject({ outcome: "recorded" });

    return made;
  };

  const addOutcome = async (
    id: string,
    tenant: string,
    rowNumber: number,
    outcome = "added",
  ) =>
    await attempt(
      "postgres",
      `insert into ${OUTCOMES} (environment, import_id, retention_class, tenant_id, row_number, outcome, added_record_id, reason_code)
       values (${EVIDENCE}, $1, $3, $4, $5, $6)`,
      [
        tenant,
        id,
        rowNumber,
        outcome,
        outcome === "added" ? randomUUID() : null,
        outcome === "added" ? null : "owner_refused",
      ],
    );

  const toMapped = async (world: RealWorld) => {
    const member = world.staffOf(world.A);
    const importId = randomUUID();
    await ask(member, "start_data_import", {
      p_operation_id: importId,
      p_kind: "people_import",
    });
    await ask(member, "record_data_import_file", {
      p_operation_id: randomUUID(),
      p_import_id: importId,
      p_expected_revision: 1,
      p_file_id: randomUUID(),
      p_file_name: "a.csv",
      p_file_type: "csv",
      p_file_bytes: 10,
    });
    await ask(member, "record_data_import_columns", {
      p_operation_id: randomUUID(),
      p_import_id: importId,
      p_expected_revision: 2,
      p_header_row: 1,
      p_separator: ",",
      p_text_encoding: null,
      p_columns: [],
      p_confirmed: true,
      p_source_namespace_id: null,
    });

    return { member, importId };
  };

  const commandsFor = (id: string): [string, Arguments][] => {
    const edit = {
      p_operation_id: randomUUID(),
      p_import_id: id,
      p_expected_revision: 1,
    };

    return [
      [
        "start_data_import",
        { p_operation_id: randomUUID(), p_kind: "people_import" },
      ],
      [
        "record_data_import_file",
        {
          ...edit,
          p_file_id: randomUUID(),
          p_file_name: "a.csv",
          p_file_type: "csv",
          p_file_bytes: 1,
        },
      ],
      [
        "record_data_import_columns",
        {
          ...edit,
          p_header_row: 1,
          p_separator: ",",
          p_text_encoding: null,
          p_columns: [],
          p_confirmed: false,
          p_source_namespace_id: null,
        },
      ],
      ["open_data_import_plan", { ...edit, p_content: "{}" }],
      [
        "stage_data_import_rows",
        {
          p_import_id: id,
          p_plan_revision: 1,
          p_first_position: 1,
          p_rows: [],
        },
      ],
      [
        "finish_data_import_plan",
        {
          p_operation_id: randomUUID(),
          p_import_id: id,
          p_plan_revision: 1,
        },
      ],
      ["request_data_import_plan", edit],
      [
        "confirm_data_import",
        {
          p_may_wait: true,
          p_left_out_fields: [],
          ...edit,
          p_plan_revision: 1,
        },
      ],
    ];
  };

  const readsFor = (id: string): [string, Arguments][] => [
    ["read_data_import", { p_import_id: id }],
    ["read_data_import_plan", { p_import_id: id, p_plan_revision: 1 }],
    [
      "read_data_import_problems",
      { p_import_id: id, p_after_row: 0, p_limit: 10 },
    ],
    [
      "read_data_import_outcomes",
      { p_import_id: id, p_outcome: "added", p_after_row: 0, p_limit: 10 },
    ],
    ["count_data_import_people", { p_import_id: id, p_left_out_fields: [] }],
  ];

  describeImports("the shared scenarios", async () => await realWorld(db));

  it("records who confirmed, who acts, what the run needs and each step", async () => {
    const { world, id, member } = await confirmed();

    await expect(rowOf(id)).resolves.toMatchObject({
      environment: "preview",
      status: "importing",
      created_by: member.user,
      confirmed_by: member.user,
      acting_profile_id: world.personOf(world.A),
      acting_needs: [{ key: "imports.run" }],
      retention_class: "run_evidence",
    });

    const { rows } = await db.query(
      `select step, revision, actor_id from ${STEPS} where import_id = $1 order by revision`,
      [id],
    );

    expect(rows).toEqual(
      [
        "draft_started",
        "file_recorded",
        "header_confirmed",
        "columns_confirmed",
        undefined,
        "plan_built",
        "import_confirmed",
      ].flatMap((step, index) =>
        step === undefined
          ? []
          : [
              {
                step,
                revision: index + 1,
                actor_id: member.user,
              },
            ],
      ),
    );
  });

  it("names a new import by its kind and the ministry's own time, and falls back to UTC", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const member = world.staffOf(world.A);

    const nameFor = async (zone: string) => {
      await db.query(
        "update public.tenants set default_timezone = $2 where id = $1",
        [world.A, zone],
      );

      const id = randomUUID();
      await ask(member, "start_data_import", {
        p_operation_id: id,
        p_kind: "people_import",
      });

      return (await rowOf(id)).name;
    };

    const { rows } = await db.query(
      `select 'People import, ' || to_char(now() at time zone 'Asia/Bangkok', 'FMDD Mon YYYY, HH24:MI') as bangkok,
              'People import, ' || to_char(now() at time zone 'UTC', 'FMDD Mon YYYY, HH24:MI') as utc`,
    );

    expect([
      { bangkok: await nameFor("Asia/Bangkok"), utc: await nameFor("Nowhere") },
    ]).toEqual(rows);
  });

  it("refuses everyone who may not set up an import, with the answer of no access", async () => {
    const { world, id } = await reviewed();
    const { A, B } = world;

    const callers = {
      "staff without the right": await addMember(db, A),
      "former staff": await addMember(db, A, { admin: true, active: false }),
      donor: await addMember(db, A, { kind: "donor" }),
      missionary: await addMember(db, A, { kind: "missionary" }),
      "staff of another organization": {
        user: world.staffOf(B).user,
        tenant: A,
      },
    };

    const before = await world.recorded();

    for (const [label, member] of Object.entries(callers)) {
      for (const [name, args] of [...commandsFor(id), ...readsFor(id)]) {
        await expect(
          ask(member, name, args),
          `${label}: ${name}`,
        ).resolves.toEqual({ outcome: "42501" });
      }
    }

    await expect(world.recorded()).resolves.toEqual(before);
  });

  it("answers another organization's import as an unknown one, in every function", async () => {
    const { world, id } = await reviewed();
    await turnOn(world, world.B);
    const outsider = world.staffOf(world.B);
    const before = await world.recorded();

    for (const importId of [id, randomUUID()]) {
      for (const [name, args] of [
        ...commandsFor(importId).slice(1),
        ...readsFor(importId),
      ]) {
        await expect(ask(outsider, name, args), name).resolves.toEqual({
          outcome: "not_found",
        });
      }
    }

    await expect(world.recorded()).resolves.toEqual(before);
  });

  it("writes nothing while the kind is switched off, whichever function is called", async () => {
    const { world, id, member } = await reviewed();
    await change(world, world.A, "people_import", false);
    const before = await world.recorded();

    for (const [name, args] of commandsFor(id)) {
      await expect(ask(member, name, args), name).resolves.toEqual({
        outcome: "not_switched_on",
      });
    }

    await expect(world.recorded()).resolves.toEqual(before);
  });

  it("keeps the tables closed and both layers of the commands signed-in only", async () => {
    for (const databaseRole of ["anon", "authenticated", "service_role"]) {
      for (const table of RECORDS) {
        for (const sql of [
          `select * from ${table}`,
          `insert into ${table} default values`,
          `update ${table} set environment = 'preview'`,
          `delete from ${table}`,
          `truncate ${table} cascade`,
        ]) {
          await expect(
            attempt(databaseRole, sql),
            `${databaseRole}: ${sql}`,
          ).resolves.toBe("42501");
        }
      }
    }

    const { rows } = await db.query(
      `select r.name as holder,
              count(*) filter (where has_function_privilege(r.name, p.oid, 'execute'))::int as callable,
              count(*) filter (where n.nspname = 'public' and has_function_privilege(r.name, p.oid, 'execute'))::int as exposed,
              count(*)::int as functions
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        cross join unnest(array['anon', 'authenticated', 'service_role']) r (name)
        where n.nspname in ('public', 'tenant_guard') and p.proname like '%\\_data\\_import%'
        group by r.name order by r.name`,
    );

    expect(rows).toEqual([
      { holder: "anon", callable: 0, exposed: 0, functions: 60 },
      { holder: "authenticated", callable: 56, exposed: 26, functions: 60 },
      { holder: "service_role", callable: 0, exposed: 0, functions: 60 },
    ]);
  });

  it("hides another organization's records from the guard, and refuses a write for it", async () => {
    const { world, id } = await reviewed();
    await db.query("select set_config('app.current_tenant_id', $1, true)", [
      world.B,
    ]);

    for (const table of RECORDS) {
      await db.query("set local role tenant_guard");
      const { rowCount } = await db.query(`select from ${table}`);
      await db.query("reset role");

      expect(rowCount, table).toBe(0);
    }

    await expect(
      attempt(
        "tenant_guard",
        `insert into ${STEPS} (environment, import_id, retention_class, tenant_id, revision, operation_id, step, actor_id)
         values (${EVIDENCE}, $1, 90, $3, 'plan_built', $3)`,
        [world.A, id, randomUUID()],
      ),
    ).resolves.toBe("42501");
  });

  it("starts as a draft, and moves only one step forward", async () => {
    const { id } = await reviewed();

    for (const status of [
      "draft",
      "checking_file",
      "done",
      "needs_attention",
    ]) {
      await expect(
        attempt("postgres", `update ${IMPORTS} set status = $2 where id = $1`, [
          id,
          status,
        ]),
        status,
      ).resolves.toBe("23514");
    }

    await expect(
      attempt(
        "postgres",
        `insert into ${IMPORTS} (tenant_id, environment, id, kind, name, status, created_by, file_id, file_name, file_type, file_bytes, retention_class)
         select tenant_id, environment, gen_random_uuid(), kind, name, 'checking_file', created_by, file_id, file_name, file_type, file_bytes, 'import_draft'
           from ${IMPORTS} where id = $1`,
        [id],
      ),
    ).resolves.toBe("23514");
  });

  it("keeps what was confirmed, and never deletes it", async () => {
    const { id } = await confirmed();

    for (const changed of [
      "name = ''",
      "file_name = 'Another name.csv'",
      "file_name = null, file_id = null",
      "file_type = null",
      "file_bytes = null",
      "file_sha256 = repeat('b', 64)",
      "plan_sha256 = null",
      "schema_version = 1",
      "profile_id = 'another'",
      "profile_version = '1'",
      "mapped_fields = '[]'",
      "confirmed_by = gen_random_uuid()",
      "file_id = gen_random_uuid()",
      "row_count = 2, new_count = 2",
      "plan_revision = 2",
      "revision = 1",
      "tenant_id = gen_random_uuid()",
    ]) {
      await expect(
        attempt("postgres", `update ${IMPORTS} set ${changed} where id = $1`, [
          id,
        ]),
        changed,
      ).resolves.toBe("23514");
    }

    await expect(
      attempt("postgres", `delete from ${IMPORTS} where id = $1`, [id]),
    ).resolves.toBe("23514");
    await expect(
      attempt("postgres", `truncate ${IMPORTS} cascade`),
    ).resolves.toBe("23514");
  });

  it("takes the review counts from the stored rows only", async () => {
    const { id } = await reviewed();

    for (const changed of [
      "new_count = 2, needs_fixing_count = 1",
      "row_count = 4, new_count = 4",
      "plan_revision = 7",
    ]) {
      await expect(
        attempt("postgres", `update ${IMPORTS} set ${changed} where id = $1`, [
          id,
        ]),
        changed,
      ).resolves.toBe("23514");
    }
  });

  it("holds one outcome for each row, and ends only when they add up", async () => {
    const { world, id } = await confirmed();
    const { A } = world;

    const end = async (status: string, written: number, notWritten: number) =>
      await attempt(
        "postgres",
        `update ${IMPORTS} set status = $2, written_count = $3, not_written_count = $4, finished_at = now() where id = $1`,
        [id, status, written, notWritten],
      );

    await expect(end("done", 3, 0)).resolves.toBe("23514");
    await expect(addOutcome(id, A, 3)).resolves.toBe("");
    await expect(addOutcome(id, A, 3)).resolves.toBe("23505");
    await expect(addOutcome(id, A, 3, "not_added")).resolves.toBe("23505");
    await expect(addOutcome(id, A, 4)).resolves.toBe("");
    await expect(addOutcome(id, A, 6, "not_added")).resolves.toBe("");
    await expect(end("done", 3, 0)).resolves.toBe("23514");
    await expect(end("done", 2, 1)).resolves.toBe("23514");
    await expect(end("needs_attention", 1, 2)).resolves.toBe("23514");
    await expect(end("needs_attention", 2, 0)).resolves.toBe("23514");
    await expect(end("needs_attention", 2, 1)).resolves.toBe("");

    for (const sql of [
      `update ${OUTCOMES} set reason_code = 'other_reason' where import_id = $1 and row_number = 6`,
      `delete from ${OUTCOMES} where import_id = $1`,
    ]) {
      await expect(attempt("postgres", sql, [id]), sql).resolves.toBe("23514");
    }
  });

  const finished = async () => {
    const made = await confirmed();

    for (const row of [3, 4, 6]) {
      await expect(addOutcome(made.id, made.world.A, row)).resolves.toBe("");
    }

    await expect(
      attempt(
        "postgres",
        `update ${IMPORTS} set status = 'done', written_count = 3, finished_at = now() where id = $1`,
        [made.id],
      ),
    ).resolves.toBe("");

    return made;
  };

  it.each([
    ["a confirmed", confirmed],
    ["a Done", finished],
  ])(
    "lets %s import be renamed and its file name be forgotten, for good",
    async (_, make) => {
      const { s, id, revision } = await make();

      await expect(
        attempt(
          "postgres",
          `update ${IMPORTS} set name = 'Spring people' where id = $1`,
          [id],
        ),
      ).resolves.toBe("");
      await expect(
        attempt(
          "postgres",
          `update ${IMPORTS} set file_name = null where id = $1`,
          [id],
        ),
      ).resolves.toBe("");
      await expect(
        attempt(
          "postgres",
          `update ${IMPORTS} set file_name = 'people of may.csv' where id = $1`,
          [id],
        ),
      ).resolves.toBe("23514");

      const { file_id: fileId } = await rowOf(id);

      await expect(pressConfirm(s, id)).resolves.toMatchObject({
        outcome: "refused",
        code: "changed_elsewhere",
      });
      await expect(
        pressConfirm(s, id, { expectedRevision: revision }),
      ).resolves.toMatchObject({
        outcome: "existing",
        import: {
          name: "Spring people",
          file: { id: fileId, name: null, type: "csv" },
        },
      });
      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          outcome: "found",
          name: "Spring people",
          prepared: { fileName: null },
        },
      );
    },
  );

  it("needs a file name until Confirm", async () => {
    const { id } = await reviewed();

    await expect(
      attempt(
        "postgres",
        `update ${IMPORTS} set file_name = null where id = $1`,
        [id],
      ),
    ).resolves.toBe("23514");
  });

  it("still says which file and which columns after the staging is deleted", async () => {
    const { id } = await confirmed();

    const { rows: plans } = await db.query(
      `select content_sha256 from ${PLANS} where import_id = $1`,
      [id],
    );

    const plan = z.object({ content_sha256: z.string() }).parse(plans[0]);

    for (const table of [ROWS, PLANS, MAPPINGS]) {
      await expect(
        attempt("postgres", `delete from ${table} where import_id = $1`, [id]),
        table,
      ).resolves.toBe("");
    }

    await expect(rowOf(id)).resolves.toMatchObject({
      status: "importing",
      mapping_version: 2,
      plan_revision: 1,
      file_sha256: createHash("sha256").update(FILE).digest("hex"),
      plan_sha256: plan.content_sha256,
      schema_version: 3,
      profile_id: "staff-import",
      profile_version: "4",
      mapped_fields: [
        { column: 1, field: "first_name" },
        { column: 2, field: "last_name" },
        { column: 3, field: "email" },
        { column: 4, field: null },
      ],
    });
  });

  it("holds no evidence of a file before Confirm", async () => {
    const { id } = await reviewed();

    await expect(rowOf(id)).resolves.toMatchObject({
      file_sha256: null,
      plan_sha256: null,
      schema_version: null,
      profile_id: null,
      profile_version: null,
      mapped_fields: null,
    });
  });

  it("keeps the first importer from starting while a People import runs", async () => {
    const { world, member } = await confirmed();
    const neighbour = world.staffOf(world.B);

    await expect(
      commitBatch(db, member, await addBatch(db, member, READY)),
    ).resolves.toEqual(PEOPLE_IMPORT_RUNNING);
    await expect(
      reverseBatch(db, member, await addBatch(db, member, COMMITTED)),
    ).resolves.toEqual(PEOPLE_IMPORT_RUNNING);
    await expect(
      commitBatch(db, neighbour, await addBatch(db, neighbour, READY)),
    ).resolves.toMatchObject({ data: { state: "committing" } });

    await db.query("savepoint inserted");
    await expect(addBatch(db, member)).rejects.toMatchObject(
      PEOPLE_IMPORT_RUNNING,
    );
    await db.query("rollback to savepoint inserted");
  });

  it("lets the first importer start before Confirm and after the import is done", async () => {
    const { member } = await reviewed();

    await expect(
      commitBatch(db, member, await addBatch(db, member, READY)),
    ).resolves.toMatchObject({ data: { state: "committing" } });

    const { member: other } = await finished();

    await expect(
      reverseBatch(db, other, await addBatch(db, other, COMMITTED)),
    ).resolves.toMatchObject({ data: { state: "reversing" } });
  });

  it("does not let a preview import hold up the first importer in production", async () => {
    const { member } = await confirmed();
    const batch = await addBatch(db, member, READY);

    await db.query(
      "alter table platform.environment disable trigger environment_marker_forward_only",
    );
    await db.query("update platform.environment set kind = 'production'");

    await expect(commitBatch(db, member, batch)).resolves.toMatchObject({
      data: { state: "committing" },
    });
  });

  it("lets a batch pause, resume and finish, and holds the People import until then", async () => {
    const { id, member, revision } = await reviewed();
    const batch = await addBatch(db, member);

    const press = async (mayWait: boolean) =>
      await ask(member, "confirm_data_import", {
        p_may_wait: mayWait,
        p_left_out_fields: [],
        p_operation_id: randomUUID(),
        p_import_id: id,
        p_plan_revision: 1,
        p_expected_revision: revision,
      });

    const move = async (state: string, phase: string | null) =>
      await attempt(
        "postgres",
        "update private.import_batches set state = $2, phase = $3 where id = $1",
        [batch, state, phase],
      );

    await expect(press(false)).resolves.toEqual({
      outcome: "other_import_running",
    });
    await expect(move("paused", "apply")).resolves.toBe("");
    await expect(press(false)).resolves.toEqual({
      outcome: "other_import_running",
    });
    await expect(press(true)).resolves.toMatchObject({
      outcome: "recorded",
      import: { status: "waiting_to_start", started_at: null },
    });
    await expect(
      callAs(db, member, "resume_import", {
        p_batch_id: batch,
        p_phase: "apply",
        p_reason: "Fixed",
      }),
    ).resolves.toMatchObject({ data: { state: "committing" } });
    await expect(move("committed", null)).resolves.toBe("");
    await expect(press(true)).resolves.toMatchObject({ outcome: "existing" });
  });

  it("never changes a Done import", async () => {
    const { id } = await finished();

    for (const changed of [
      "status = 'importing', finished_at = null",
      "status = 'needs_attention'",
      "updated_at = now() + interval '1 day'",
      "acting_profile_id = gen_random_uuid()",
      "name = 'Another name', revision = revision + 1",
      "file_name = 'Another name.csv'",
      "file_name = null, file_id = null",
      "file_type = null",
      "file_bytes = null",
      "mapped_fields = '[]'",
    ]) {
      await expect(
        attempt("postgres", `update ${IMPORTS} set ${changed} where id = $1`, [
          id,
        ]),
        changed,
      ).resolves.toBe("23514");
    }
  });

  it("stores no record without its retention class, and none with another one", async () => {
    const { world, id } = await confirmed();
    await expect(addOutcome(id, world.A, 3)).resolves.toBe("");
    await db.query(
      `insert into public.imports_migration_plan_decisions
         (tenant_id, environment, import_id, plan_revision, row_number, revision, choice, reason_code, actor_id, operation_id, retention_class)
       values ($1, 'preview', $2, 1, 3, 1, 'leave_out', 'shared_mailbox', $3, $3, 'run_staging')`,
      [world.A, id, randomUUID()],
    );
    await db.query(
      `insert into public.imports_migration_held_rows
         (tenant_id, environment, import_id, plan_revision, row_number, record_id, record_revision, state, prepared_by, retention_class)
       values ($1, 'preview', $2, 1, 3, $3, 'r1', 'held', $3, 'run_staging')`,
      [world.A, id, randomUUID()],
    );
    const reviewer = world.staffOf(world.A);

    await db.query(
      `insert into public.imports_migration_held_review_requests
         (tenant_id, environment, import_id, plan_revision, import_revision, operation_id, request_id,
          actor_id, profile_id, assignment_id, asked_at, rows, refused, retention_class)
       values ($1, 'preview', $2, 1, 1, $3, $4, $5, $6, $7, now(), array[3], '{}', 'run_evidence')`,
      [
        world.A,
        id,
        randomUUID(),
        randomUUID(),
        reviewer.user,
        world.personOf(world.A),
        reviewer.assignment,
      ],
    );
    await db.query(
      `insert into public.imports_migration_held_reviews
         (tenant_id, environment, import_id, plan_revision, row_number, operation_id, import_revision, decision, outcome, actor_id, retention_class)
       values ($1, 'preview', $2, 1, 3, $3, 1, 'leave_out', 'left_out', $3, 'run_evidence')`,
      [world.A, id, randomUUID()],
    );
    await db.query(
      `insert into public.imports_migration_row_duplicates
         (tenant_id, environment, import_id, row_number, retention_class)
       values ($1, 'preview', $2, 3, 'run_evidence')`,
      [world.A, id],
    );
    await db.query(
      `insert into public.imports_migration_left_out_fields
         (tenant_id, environment, import_id, field_key, reason_code, retention_class)
       values ($1, 'preview', $2, 'employer', 'confirmer_cannot_edit', 'run_evidence')`,
      [world.A, id],
    );
    await db.query(
      `insert into public.imports_migration_import_activity
         (tenant_id, environment, import_id, sequence, operation_id, activity, actor_id, retention_class)
       values ($1, 'preview', $2, 1, $3, 'renamed', $3, 'run_evidence')`,
      [world.A, id, randomUUID()],
    );
    await db.query(
      `insert into public.imports_migration_import_effects
         (tenant_id, environment, import_id, row_number, ordinal, kind, part, stays, record_id, field_key, write_id, written_in, written_by, retention_class)
       values ($1, 'preview', $2, 3, 1, 'field_replaced', 'fill_in', false, $3, 'last_name', $3, 'import', $3, 'run_evidence')`,
      [world.A, id, randomUUID()],
    );
    await db.query(
      `insert into public.imports_migration_reversal_prior_values
         (tenant_id, environment, import_id, row_number, ordinal, before_state, value_type, before_value, before_write_id, retention_class)
       values ($1, 'preview', $2, 3, 1, 'value', 'text', '"Meyer"', $3, 'reversal_prior_values')`,
      [world.A, id, randomUUID()],
    );

    const reversal = randomUUID();
    await db.query(
      `insert into public.imports_migration_import_reversals
         (tenant_id, environment, import_id, reversal_id, state, version, source_revision, through_write,
          prepared_by, prepare_profile, prepare_assignment, acting_user, acting_profile, acting_assignment,
          requested_at, last_progress_at, generation, next_chunk, total, effects, ready, owner_count, stays,
          restores, empties, removals, people, households, trashes, revisions, work_rank, work_no,
          examined, applied, skipped, retention_class)
       values ($1, 'preview', $2, $3, 'preparing', 1, 1, 1, $3, $3, $3, $3, $3, $3, now(), now(), 1, 1,
               0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 'run_evidence')`,
      [world.A, id, reversal],
    );
    await db.query(
      `insert into public.imports_migration_reversal_items
         (tenant_id, environment, import_id, reversal_id, item_no, page_key, family, bucket, reason, action,
          empties, work_rank, covered, row_number, ordinal, retention_class)
       values ($1, 'preview', $2, $3, 1, $3, 'people', 'now', 'last_write', 'restore', false, 1, 1, 3, 1, 'run_evidence')`,
      [world.A, id, reversal],
    );
    await db.query(
      `insert into public.imports_migration_reversal_steps
         (tenant_id, environment, import_id, reversal_id, step, actor_id, at, generation, version,
          operation_id, expected_import_revision, result, retention_class)
       values ($1, 'preview', $2, $3, 'prepare', $3, now(), 1, 1, $3, 1, 'preparing', 'run_evidence')`,
      [world.A, id, reversal],
    );
    await db.query(
      `insert into ${TURNS}
         (tenant_id, environment, import_id, job_id, turn_no, kind, generation, first_chunk,
          actor_profile, confirmed_user, queued_at, retention_class)
       values ($1, 'preview', $2, $3, 1, 'import_reversal', 2, 1, $3, $3, now(), 'run_evidence')`,
      [world.A, id, reversal],
    );
    await withoutTriggers(db, [REVERSED], async () => {
      await db.query(
        `insert into ${REVERSED}
           (tenant_id, environment, import_id, reversal_id, item_no, generation, chunk, actor_id, happened_at, code, retention_class)
         values ($1, 'preview', $2, $3, 1, 2, 1, $3, now(), 'edited', 'run_evidence')`,
        [world.A, id, reversal],
      );
    });

    for (const table of RECORDS.filter((name) => name !== UPLOADS)) {
      const { rows } = await db.query(
        `select string_agg(quote_ident(attname), ', ') filter (where attname <> 'retention_class') as columns
           from pg_attribute where attrelid = $1::regclass and attnum > 0 and not attisdropped and attidentity = ''`,
        [table],
      );

      const { columns } = z.object({ columns: z.string() }).parse(rows[0]);

      for (const [value, code] of [
        ["null", "23502"],
        ["'final_export'", "23514"],
      ]) {
        const source =
          table === IMPORTS
            ? `select tenant_id, environment, gen_random_uuid(), kind, name, created_by, ${value} from ${table} where import_id = $1`.replace(
                "where import_id",
                "where id",
              )
            : `select ${columns}, ${value} from ${table} where import_id = $1`;

        const names =
          table === IMPORTS
            ? "tenant_id, environment, id, kind, name, created_by"
            : columns;

        await withoutTriggers(
          db,
          [REVERSED, TURNS].filter((guarded) => guarded === table),
          async () => {
            await expect(
              attempt(
                "postgres",
                `insert into ${table} (${names}, retention_class) ${source}`,
                [id],
              ),
              `${table} ${value}`,
            ).resolves.toBe(code);
          },
        );
      }
    }
  });

  it("stores a version 1 plan byte for byte and withholds it from the person", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const { member, importId } = await toMapped(world);

    const read = readText(
      sourceOf('label,email\n"Zoë ""Z"" 日本",z@example.org\nNo mail,\n'),
      comma,
      d17Profile,
    );

    if (!read.ok) {
      throw new Error(read.code);
    }

    const plan = buildPlan(read.value, {
      mapping: {
        version: "mapping-7",
        columns: [
          { column: 1, field: "label" },
          { column: 2, field: "email" },
        ],
      },
      excludedRows: [],
      revisions: { catalog: "catalog-1", policy: "policy-1" },
    });

    if (!plan.ok) {
      throw new Error(plan.code);
    }

    const content = JSON.stringify(plan.value, undefined, 3);

    await expect(
      ask(member, "open_data_import_plan", {
        p_operation_id: randomUUID(),
        p_import_id: importId,
        p_expected_revision: 3,
        p_content: content,
      }),
    ).resolves.toEqual({ outcome: "opened", plan_revision: 1 });

    await expect(
      callAs(db, member, "read_data_import_plan", {
        p_tenant_id: member.tenant,
        p_import_id: importId,
        p_plan_revision: 1,
      }),
    ).resolves.toMatchObject({
      data: { outcome: "found", content: null },
    });

    const { rows } = await db.query(
      `select content,schema_version, profile_id, profile_version, row_count, content_sha256 from ${PLANS} where import_id = $1`,
      [importId],
    );

    expect(rows).toEqual([
      {
        content,
        schema_version: 1,
        profile_id: "fixture-d17",
        profile_version: "1",
        row_count: 2,
        content_sha256: createHash("sha256").update(content).digest("hex"),
      },
    ]);
  });

  const V2 = (rowCount: number) =>
    JSON.stringify({
      schemaVersion: 2,
      target: { id: "staff-import", version: "1" },
      rowCount,
    });

  const proposed = (ordinal: number) => ({ ordinal, disposition: "proposed" });

  it("finishes a plan only with every planned row, and fixes the rows then", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const { member, importId } = await toMapped(world);

    const open = {
      p_operation_id: randomUUID(),
      p_import_id: importId,
      p_expected_revision: 3,
      p_content: V2(2),
    };

    const plan = { p_import_id: importId, p_plan_revision: 1 };

    for (let press = 0; press < 2; press += 1) {
      await expect(ask(member, "open_data_import_plan", open)).resolves.toEqual(
        { outcome: "opened", plan_revision: 1 },
      );
    }

    await expect(
      ask(member, "open_data_import_plan", { ...open, p_content: V2(3) }),
    ).resolves.toEqual({ outcome: "22023" });

    const finish = { ...plan, p_operation_id: open.p_operation_id };

    const put = async (position: number, ordinal: number) =>
      await ask(member, "stage_data_import_rows", {
        ...plan,
        p_first_position: position,
        p_rows: [proposed(ordinal)],
      });

    await expect(put(1, 2)).resolves.toEqual({ outcome: "staged" });
    await expect(put(1, 2)).resolves.toEqual({ outcome: "staged" });
    await expect(put(1, 5)).resolves.toEqual({ outcome: "23505" });
    await expect(
      ask(member, "finish_data_import_plan", finish),
    ).resolves.toEqual({ outcome: "23514" });
    await expect(put(2, 5)).resolves.toEqual({ outcome: "staged" });
    await expect(
      ask(member, "finish_data_import_plan", finish),
    ).resolves.toMatchObject({ outcome: "recorded" });
    await expect(put(3, 9)).resolves.toEqual({ outcome: "changed_elsewhere" });

    const next = {
      ...open,
      p_operation_id: randomUUID(),
      p_expected_revision: 4,
      p_content: V2(0),
    };

    const second = { p_import_id: importId, p_plan_revision: 2 };

    await expect(ask(member, "open_data_import_plan", next)).resolves.toEqual({
      outcome: "opened",
      plan_revision: 2,
    });
    await expect(
      ask(member, "finish_data_import_plan", {
        ...second,
        p_operation_id: randomUUID(),
      }),
    ).resolves.toEqual({ outcome: "changed_elsewhere" });
    await expect(
      ask(member, "finish_data_import_plan", {
        ...second,
        p_operation_id: next.p_operation_id,
      }),
    ).resolves.toMatchObject({ outcome: "recorded" });
    await expect(put(3, 9)).resolves.toEqual({ outcome: "changed_elsewhere" });
    await expect(
      ask(member, "finish_data_import_plan", {
        ...plan,
        p_operation_id: randomUUID(),
      }),
    ).resolves.toEqual({ outcome: "changed_elsewhere" });
    await expect(
      attempt(
        "postgres",
        `update ${ROWS} set position = 9 where import_id = $1`,
        [importId],
      ),
    ).resolves.toBe("23514");
  });

  it("projects only safe details for a follower, even through direct reads", async () => {
    const { world, id, member: starter } = await confirmed();
    await expect(addOutcome(id, world.A, 3)).resolves.toBe("");
    await db.query(
      "update public.profiles set display_name = 'Grace Field' where user_id = $1",
      [starter.user],
    );
    await world.endAssignment(world.A);
    const member = await addMember(db, world.A);
    await giveImportRights(db, member.user, world.A, ["imports.view"]);

    const read = async (name: string, args: Arguments = {}) =>
      await callAs(db, member, name, {
        p_tenant_id: world.A,
        p_import_id: id,
        ...args,
      });

    await db.query(
      `insert into public.imports_migration_left_out_fields
         (tenant_id, environment, import_id, field_key, reason_code, retention_class)
       values ($1, 'preview', $2, 'employer', 'confirmer_cannot_edit', 'run_evidence')`,
      [world.A, id],
    );
    const summary = await read("read_data_import");

    const details = z
      .object({ data: z.object({ import: z.record(z.string(), z.unknown()) }) })
      .parse(summary);

    expect
      .soft(Object.keys(details.data.import).sort())
      .toEqual(FOLLOWED_IMPORT);
    expect.soft(summary).toMatchObject({ data: { left_out_fields: [] } });
    await expect
      .soft(
        read("count_data_import_people", { p_left_out_fields: ["first_name"] }),
      )
      .resolves.toMatchObject({ code: "42501" });
    await expect(
      read("count_data_import_people", { p_left_out_fields: [] }),
    ).resolves.toMatchObject({ data: { outcome: "found" } });
    expect(summary).toMatchObject({
      data: {
        outcomes: { no_result: 0, partly_saved: 0 },
        started_by_name: "Grace Field",
        mapping: null,
        import: { row_count: 3 },
      },
    });
    const file = await read("read_data_import_file");
    expect(file).toMatchObject({
      data: { file: { state: "clean", row_count: 5 } },
    });
    const plan = await read("read_data_import_plan", { p_plan_revision: 1 });
    expect(plan).toMatchObject({ data: { outcome: "found", content: null } });
    const page = { p_after_row: 0, p_limit: 10 };
    const problems = await read("read_data_import_problems", page);

    const outcomes = await read("read_data_import_outcomes", {
      ...page,
      p_outcome: "added",
    });

    expect(outcomes).toEqual({
      data: { outcome: "found", rows: [{ ordinal: 3, code: null }] },
    });

    for (const answer of [summary, file, plan, problems, outcomes]) {
      expect(answer).toMatchObject({ data: { outcome: "found" } });
      expect(JSON.stringify(answer)).not.toMatch(
        /people of may|Shoe size|First name|Reyes|ana@example|samples|sourceRef/,
      );
    }

    await giveImportRights(db, member.user, world.A, [
      "imports.view",
      "imports.run",
    ]);
    const runner = await read("read_data_import");
    expect
      .soft(runner)
      .toMatchObject({ data: { left_out_fields: [], mapping: null } });
    await expect
      .soft(read("read_data_import_plan", { p_plan_revision: 1 }))
      .resolves.toEqual({ data: { outcome: "found", content: null } });
    await expect(
      read("count_data_import_people", { p_left_out_fields: ["first_name"] }),
    ).resolves.toMatchObject({ data: { outcome: "found" } });
    await giveImportRights(db, member.user, world.A, ["imports.prepare"]);
    await expect(read("read_data_import")).resolves.toMatchObject({
      data: { import: { file_name: null } },
    });
    expect(JSON.stringify(await read("read_data_import_file"))).not.toContain(
      "people of may",
    );
    await db.query(
      "update public.profiles set display_name=null,full_name=null,first_name=null,last_name=null where user_id=$1",
      [starter.user],
    );
    await expect
      .soft(read("read_data_import"))
      .resolves.toMatchObject({ data: { started_by_name: null } });
    await db.query(
      "update public.profiles set display_name='Grace Field' where user_id=$1",
      [starter.user],
    );
    await linkRecord(db, world.A, starter.user, "restricted");
    await expect(read("read_data_import")).resolves.toMatchObject({
      data: { started_by_name: null },
    });
    await db.query(
      "update public.profiles set display_name=null,full_name=null,first_name=null,last_name=null where user_id=$1",
      [starter.user],
    );
    await expect(read("read_data_import")).resolves.toMatchObject({
      data: { started_by_name: null },
    });
  });

  it("answers a problem row without the value of a cell", async () => {
    const world = await realWorld(db);
    await turnOn(world);

    const { id } = await toReview(
      stage(world),
      `${FILE}\nDelphine,Moss,first@example.org; second@example.org,,`,
    );

    const { rows } = await db.query(
      `select content::text like '%first@example.org%' as holds from ${ROWS} where import_id = $1 and planned = 'needs_fixing'`,
      [id],
    );

    expect(rows).toEqual([{ holds: true }]);
    await giveImportRights(db, world.staffOf(world.A).user, world.A, [
      "imports.view",
    ]);
    await expect(
      callAs(db, world.staffOf(world.A), "read_data_import_problems", {
        p_tenant_id: world.A,
        p_import_id: id,
        p_after_row: 0,
        p_limit: 10,
      }),
    ).resolves.toEqual({
      data: {
        outcome: "found",
        rows: [
          {
            ordinal: 7,
            problems: [{ code: "merged_cell", column: 3, field: "email" }],
          },
        ],
      },
    });
  });

  it("does not confirm a plan without rows", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const { member, importId } = await toMapped(world);
    const operation = randomUUID();
    const plan = { p_import_id: importId, p_plan_revision: 1 };

    await ask(member, "open_data_import_plan", {
      p_operation_id: operation,
      p_import_id: importId,
      p_expected_revision: 3,
      p_content: V2(0),
    });
    await expect(
      ask(member, "finish_data_import_plan", {
        ...plan,
        p_operation_id: operation,
      }),
    ).resolves.toMatchObject({ outcome: "recorded" });
    await expect(
      ask(member, "confirm_data_import", {
        p_may_wait: true,
        p_left_out_fields: [],
        ...plan,
        p_operation_id: randomUUID(),
        p_expected_revision: 4,
      }),
    ).resolves.toEqual({ outcome: "nothing_to_add" });
  });

  it("refuses an operation ID that another step used", async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const { member, importId } = await toMapped(world);

    await expect(
      ask(member, "record_data_import_file", {
        p_operation_id: importId,
        p_import_id: importId,
        p_expected_revision: 3,
        p_file_id: randomUUID(),
        p_file_name: "a.csv",
        p_file_type: "csv",
        p_file_bytes: 1,
      }),
    ).resolves.toEqual({ outcome: "22023" });
  });

  it("answers a Confirm with a used operation ID, or without a plan, as every other step", async () => {
    const { member, id, revision: seen } = await reviewed();
    const world = await realWorld(db);
    await turnOn(world);
    const mapped = await toMapped(world);

    const press = {
      p_import_id: id,
      p_plan_revision: 1,
      p_expected_revision: seen,
    };

    await expect(
      callAs(db, member, "confirm_data_import", {
        p_may_wait: true,
        p_left_out_fields: [],
        ...press,
        p_tenant_id: member.tenant,
        p_operation_id: id,
      }),
    ).resolves.toEqual({ code: "22023", message: "operation_id_is_used" });

    for (const revision of [null, 1]) {
      await expect(
        ask(mapped.member, "confirm_data_import", {
          p_may_wait: true,
          p_left_out_fields: [],
          p_operation_id: randomUUID(),
          p_import_id: mapped.importId,
          p_plan_revision: revision,
          p_expected_revision: 3,
        }),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });
    }

    await expect(
      ask(member, "confirm_data_import", {
        p_may_wait: true,
        p_left_out_fields: [],
        ...press,
        p_operation_id: randomUUID(),
      }),
    ).resolves.toMatchObject({ outcome: "recorded" });
    await expect(
      callAs(db, member, "confirm_data_import", {
        p_may_wait: true,
        p_left_out_fields: [],
        ...press,
        p_tenant_id: member.tenant,
        p_operation_id: id,
      }),
    ).resolves.toEqual({ code: "22023", message: "operation_id_is_used" });
  });

  it("keeps the storage contract, and is reached only through its guarded functions", async () => {
    const { tables, problems } = await readPhase30Contract(db);

    expect(tables).toEqual(
      expect.arrayContaining(RECORDS.map((name) => name.split(".")[1])),
    );
    expect(
      Object.entries(problems).filter(([, found]) => found.length > 0),
    ).toEqual([]);
  });
});

describe.skipIf(!ADMIN_URL)("#2557 two starts at the same moment", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const other = new pg.Client({ connectionString: ADMIN_URL });
  const watcher = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await Promise.all([db.connect(), other.connect(), watcher.connect()]);
  });

  afterAll(async () => {
    await Promise.all([db.end(), other.end(), watcher.end()]);
  });

  type Start = (client: pg.Client) => ReturnType<typeof callAs>;

  const race = async (first: Start, second: Start) => {
    const { rows: backends } = await other.query(
      "select pg_backend_pid() as pid",
    );

    const { pid } = z.object({ pid: z.number() }).parse(backends[0]);

    await db.query("begin");
    const answer = await first(db);
    await other.query("begin");
    const waiting = second(other);

    try {
      await expect
        .poll(async () => {
          const { rows } = await watcher.query(
            "select cardinality(pg_blocking_pids($1)) as blockers",
            [pid],
          );

          return z.object({ blockers: z.number() }).parse(rows[0]).blockers;
        })
        .toBeGreaterThan(0);
    } catch (error) {
      await db.query("rollback");
      await waiting;

      throw error;
    }

    await db.query("commit");
    const late = await waiting;
    await other.query("commit");

    return [answer, late];
  };

  const inCommittedWorld = async (
    prove: (made: {
      world: RealWorld;
      id: string;
      revision: number;
    }) => Promise<void>,
  ) => {
    const before = await committedRows(watcher);
    await db.query("begin");
    const world = await realWorld(db);

    try {
      await turnOn(world);
      const { id, revision } = await toReview(stage(world));
      await prove({ world, id, revision });
    } finally {
      await db.query("rollback");
      await other.query("rollback");
      await removeWorld(db, world);
    }

    await expect(committedRows(watcher)).resolves.toEqual(before);
  };

  const confirm =
    (presser: Member, id: string, revision: number): Start =>
    async (client) =>
      await callAs(client, presser, "confirm_data_import", {
        p_may_wait: true,
        p_left_out_fields: [],
        p_tenant_id: presser.tenant,
        p_operation_id: randomUUID(),
        p_import_id: id,
        p_plan_revision: 1,
        p_expected_revision: revision,
      });

  it("two confirms start one import, and both answers name it", async () => {
    await inCommittedWorld(async ({ world, id, revision }) => {
      const member = world.staffOf(world.A);
      const colleague = await addMember(db, world.A, { admin: true });
      await db.query("commit");

      const confirmedImport = {
        id,
        status: "importing",
        confirmed_by: member.user,
      };

      await expect(
        race(confirm(member, id, revision), confirm(colleague, id, revision)),
      ).resolves.toMatchObject([
        { data: { outcome: "recorded", import: confirmedImport } },
        { data: { outcome: "existing", import: confirmedImport } },
      ]);

      const { rows } = await watcher.query(
        `select import_id, count(*)::int as confirms from ${STEPS}
          where tenant_id = $1 and step = 'import_confirmed' group by import_id`,
        [world.A],
      );

      expect(rows).toEqual([{ import_id: id, confirms: 1 }]);
    });
  }, 30_000);

  it("starts no batch from an older snapshot, which could hide a People import", async () => {
    await inCommittedWorld(async ({ world }) => {
      const member = world.staffOf(world.A);
      const batch = await addBatch(db, member, READY);
      await db.query("commit");

      await db.query("begin isolation level repeatable read");
      await expect(commitBatch(db, member, batch)).resolves.toEqual({
        code: "25001",
        message: "read_committed_required",
      });
    });
  }, 30_000);

  it.each([
    ["commit", READY, commitBatch, "committing"],
    ["reversal", COMMITTED, reverseBatch, "reversing"],
  ])(
    "a People import and a %s of the first importer: only the first one starts",
    async (_, from, startBatch, running) => {
      for (const peopleFirst of [true, false]) {
        await inCommittedWorld(async ({ world, id, revision }) => {
          const member = world.staffOf(world.A);
          const batch = await addBatch(db, member, from);
          await db.query("commit");

          const people = confirm(member, id, revision);

          const batchStart: Start = async (client) =>
            await startBatch(client, member, batch);

          await expect(
            peopleFirst ? race(people, batchStart) : race(batchStart, people),
          ).resolves.toMatchObject(
            peopleFirst
              ? [{ data: { outcome: "recorded" } }, PEOPLE_IMPORT_RUNNING]
              : [
                  { data: { state: running } },
                  {
                    data: {
                      outcome: "recorded",
                      import: { status: "waiting_to_start", started_at: null },
                    },
                  },
                ],
          );
        });
      }
    },
    60_000,
  );
});
