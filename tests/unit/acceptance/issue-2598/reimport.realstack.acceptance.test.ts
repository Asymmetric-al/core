import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { JsonObject } from "@asym/database/types";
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
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { drain } from "../issue-2547/harness";
import { T } from "../issue-2555/sweep-world";
import {
  confirmHeader,
  readImport,
  saved,
  startCheck,
  target,
  upload,
} from "../issue-2557/harness";
import {
  besideManySmallImports,
  committedRows,
  forgetColumnsTogether,
  knowsColumnsTogether,
  realWorld,
  removeWorld,
  withoutTriggers,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { csv } from "../issue-2568/known-people";
import { committed, service } from "../issue-2571/steps";
import {
  changeImport,
  IMPORTS,
  recordOf,
  withReads,
} from "../issue-2586/stored-reversals";
import { claimImport, handOut } from "../issue-620/harness";
import { migrationBody, stepsAfter } from "../issue-2674/harness";
import {
  ANA,
  ARCHIVED,
  BEN,
  CARA,
  DORA,
  FILE,
  importsAgain,
} from "./importing-again";
import { describeAddedWishes } from "./added-wishes-scenarios";
import { describeGroups } from "./one-person-groups";
import { describeOnePerson } from "./one-person-scenarios";
import { describeWishes } from "./person-wishes";
import { describeReimport } from "./reimport-scenarios";
import { describeRestoredWishes } from "./restored-wishes-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const MIGRATION = "20270357367014_al2598_reimport.sql";

const REPLACED = [
  "count_writable_import_people",
  "decide_import_review_rows",
  "read_import_chunk",
  "record_import_plan_rows",
];

const CHANGED = { data: { outcome: "changed_elsewhere" } };
const DECISIONS = T("plan_decisions");
const EFFECTS = T("import_effects");
const OUTCOMES = T("row_outcomes");
const PLANS = T("plan_revisions");
const ROWS = T("staged_rows");

interface Known {
  readonly statistics: "empty" | "filled";
  readonly plans: "custom" | "generic";
}

const KNOWN: readonly Known[] = [
  { statistics: "filled", plans: "generic" },
  { statistics: "filled", plans: "custom" },
  { statistics: "empty", plans: "generic" },
  { statistics: "empty", plans: "custom" },
];

const EVE = { first_name: "Eve", phone: "555-0105" };

const WRONG_DECISIONS: readonly (readonly [string, JsonObject])[] = [
  ["the rows themselves", { p_rows: [2, 3] }],
  ["one of the rows", { p_rows: [2] }],
  ["one row and a person", { p_rows: [{ row: 2, record_id: randomUUID() }] }],
  ["fewer rows than there are", { p_rows: 1 }],
  ["more rows than there are", { p_rows: 3 }],
  ["no number", { p_rows: null }],
  ["another plan", { p_plan_revision: 2 }],
  ["the wish to add them", { p_choice: "add_as_new" }],
  ["no choice", { p_choice: null }],
  ["the wish to skip changed rows", { p_skip_changed: true }],
  ["nothing about changed rows", { p_skip_changed: null }],
  ["a decision that nobody made", { p_seen_decision: 1 }],
  ["another reason", { p_reason_code: "uncertain_match", p_rows: [2, 3] }],
];

const WRONG_ROWS: readonly JsonObject[] = [
  { planned: "new" },
  { planned: "fill_in" },
  { planned: "no_change" },
  { planned: "left_out" },
  { planned: null },
  { record_id: null },
  { match_planned: "no_change" },
  { match_planned: "kept" },
  { match_planned: null },
  { refused_choice: "use_match" },
  { refused_choice: null },
];

const planRows = z.array(
  z.object({ row_number: z.number() }).catchall(z.json()),
);

const ASKING: readonly Readonly<Record<string, string>>[] = [
  ANA,
  { ...ANA, no_contact: "yes", no_mail: "yes" },
  BEN,
  { ...CARA, no_mail: "yes" },
  { first_name: "Kim", donor: "D-6", employer: "North", no_mail: "yes" },
];

const outcomeRows = z.array(
  z
    .object({
      row_number: z.number(),
      effects: z.array(
        z
          .object({ record_id: z.guid(), write_id: z.guid() })
          .catchall(z.json()),
      ),
    })
    .catchall(z.json()),
);

const chunk = z.object({
  data: z.object({
    rows: z.array(
      z.object({ ordinal: z.number(), restores: z.boolean().optional() }),
    ),
  }),
});

const batch = z.object({
  data: z.object({
    rows: z.array(
      z.object({ ordinal: z.number(), household_rows: z.number() }),
    ),
  }),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2598: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "#2598 the same file after an import reversal on a real database",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const worlds: RealWorld[] = [];
    const counted: Record<string, number>[] = [];

    const makeWorld = async () => {
      const world = await realWorld(db, { commits: true });
      worlds.push(world);

      return world;
    };

    const withCopies = async (
      importId: string,
      row: number,
      copies: number,
      task: () => Promise<void>,
      own = "'{}'::jsonb",
    ) => {
      await db.query("begin");

      try {
        await db.query(
          `insert into ${ROWS}
           select copied.*
             from ${ROWS} s
            cross join (select count(*)::int as rows, max(row_number) as last from ${ROWS} where import_id = $1) a
            cross join generate_series(1, $3::int) n
            cross join lateral jsonb_populate_record(s, ${own} || jsonb_build_object(
                    'row_number', a.last + n, 'position', a.rows + n,
                    'content', s.content || jsonb_build_object('ordinal', a.last + n))) as copied
            where s.import_id = $1 and s.row_number = $2`,
          [importId, row, copies],
        );
        await withoutTriggers(db, [PLANS], async () => {
          await db.query(
            `update ${PLANS} set row_count = row_count + $2 where import_id = $1`,
            [importId, copies],
          );
        });
        await task();
      } finally {
        await db.query("rollback");
      }
    };

    const besideSmallImports = async (
      tables: readonly string[],
      { statistics, plans }: Known,
    ) => {
      for (const table of tables) {
        await besideManySmallImports(db, table);

        if (statistics === "empty") {
          await forgetColumnsTogether(db, table);
        }
      }

      await db.query(`set local plan_cache_mode = 'force_${plans}_plan'`);
    };

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      counted.push(await committedRows(db));
    });

    afterEach(async () => {
      await db.query("rollback");

      for (const world of worlds.splice(0)) {
        await removeWorld(db, world);
      }

      const left = await committedRows(db);

      if (!isDeepStrictEqual(left, counted.at(-1))) {
        throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
      }
    });

    afterAll(async () => {
      await db.end();
    });

    describeReimport("the shared scenarios", makeWorld);

    describeRestoredWishes(
      "what the rows of a restored person ask for",
      makeWorld,
    );

    describeAddedWishes(
      "a new person with more than one row in the file",
      makeWorld,
    );

    describeOnePerson("the rows that stand for one new person", makeWorld);

    describeGroups("random rows", makeWorld, db);

    describeWishes("what random rows ask for", makeWorld, db);

    describe("what the database itself accepts", () => {
      const opened = async () => {
        const world = await makeWorld();

        return { world, ...(await importsAgain(world)) };
      };

      const rowsOf = async (importId: string) =>
        (await recordOf(db, ROWS, "t.import_id = $1", [importId]))
          .map((row) => [
            z.number().parse(row.row_number),
            row.planned,
            row.reason_code,
            row.decision,
          ])
          .toSorted(([one], [other]) => Number(one) - Number(other));

      const decide =
        (world: RealWorld, importId: string) => async (changes: JsonObject) => {
          const { assignmentId, userId } = world.assignmentOf(world.A);

          return await committed(
            db,
            service("decide_import_review_rows", {
              p_membership_id: assignmentId,
              p_actor_user_id: userId,
              p_operation_id: randomUUID(),
              p_import_id: importId,
              p_plan_revision: 1,
              p_choice: "use_match",
              p_reason_code: ARCHIVED,
              p_rows: 2,
              p_seen_decision: null,
              p_skip_changed: false,
              ...changes,
            }),
          );
        };

      const watching = (
        { work }: RealWorld,
        name: string,
        watch: (args: JsonObject) => Promise<void>,
      ): WorkflowWorld => ({
        ...work,
        rpc: async (called, args) => {
          if (called === name) {
            await watch(args);
          }

          return await work.rpc(called, args);
        },
      });

      it("takes one decision for all of these people and no other", async () => {
        const { world, file } = await opened();
        const { id } = await file.again();
        const asked = await rowsOf(id);
        const decideOn = decide(world, id);

        expect(asked).toEqual([
          [2, "needs_decision", ARCHIVED, null],
          [3, "needs_decision", ARCHIVED, null],
          [4, "no_change", null, null],
        ]);

        for (const [name, changes] of WRONG_DECISIONS) {
          await expect(decideOn(changes), name).resolves.toEqual(CHANGED);
        }

        await expect(rowsOf(id)).resolves.toEqual(asked);
        await expect(
          recordOf(db, T("plan_decisions"), "t.import_id = $1", [id]),
        ).resolves.toEqual([]);

        const operation = { p_operation_id: randomUUID() };

        for (const outcome of ["recorded", "existing"]) {
          await expect(decideOn(operation)).resolves.toMatchObject({
            data: { outcome, decided: 2 },
          });
        }

        await expect(decideOn({ p_choice: "leave_out" })).resolves.toEqual(
          CHANGED,
        );
        await expect(rowsOf(id)).resolves.toEqual([
          [2, "fill_in", ARCHIVED, "use_match"],
          [3, "fill_in", ARCHIVED, "use_match"],
          [4, "no_change", null, null],
        ]);
      });

      it("takes no decision where nobody was archived", async () => {
        const { world, file } = await opened();
        const { id } = await file.plan(FILE);

        for (const rows of [0, null, [], [2]]) {
          await expect(decide(world, id)({ p_rows: rows })).resolves.toEqual(
            CHANGED,
          );
        }
      });

      it("stores such a person only as somebody to decide on", async () => {
        const { world, s, file } = await opened();
        const { ana } = await file.again();
        const { id } = await startCheck(s, target(await file.mapped(FILE)));
        const answers: unknown[] = [];

        await drain(
          watching(world, "record_import_plan_rows", async (args) => {
            const rows = planRows.parse(args.p_rows);

            for (const wrong of WRONG_ROWS) {
              answers.push(
                await world.work.rpc("record_import_plan_rows", {
                  ...args,
                  p_rows: rows.map((row) =>
                    row.row_number === 2 ? { ...row, ...wrong } : row,
                  ),
                }),
              );
            }
          }),
          s.planJob,
          s.planBox,
        );

        expect(answers).toMatchObject(
          WRONG_ROWS.map(() => ({
            code: "22023",
            message:
              "imports: a person whom an Import reversal archived needs a decision",
          })),
        );
        await expect(rowsOf(id)).resolves.toEqual([
          [2, "needs_decision", ARCHIVED, null],
          [3, "needs_decision", ARCHIVED, null],
          [4, "no_change", null, null],
        ]);
        expect(file.isArchived(ana)).toBe(true);
      });

      it("looks up each checked row by its own number, also beside many small imports", async () => {
        const { world, s, file } = await opened();
        const { id } = await startCheck(s, target(await file.mapped(FILE)));
        const person = randomUUID();
        const answers: unknown[] = [];
        const read: number[] = [];

        const uncertain = Array.from({ length: 100 }, (_, index) => ({
          row_number: index + 2,
          planned: "needs_decision",
          reason_code: "uncertain_match",
          record_id: person,
          record_revision: "r1",
          fitted_record_ids: [person],
          match_planned: "no_change",
          changes: [],
        }));

        await drain(
          watching(world, "record_import_plan_rows", async (args) => {
            await withCopies(
              id,
              2,
              2000,
              async () => {
                await besideManySmallImports(db, ROWS, 3);
                await db.query(
                  "set local plan_cache_mode = 'force_generic_plan'",
                );

                const [answer, reads] = await withReads(
                  db,
                  ROWS,
                  async () =>
                    await service("record_import_plan_rows", {
                      ...args,
                      p_rows: uncertain,
                    })(db),
                );

                answers.push(answer);
                read.push(reads);
              },
              `jsonb_build_object('file_source_id', 'D-9' || n,
               'content_key', encode(sha256(n::text::bytea), 'hex'))`,
            );
          }),
          s.planJob,
          s.planBox,
        );

        expect(answers).toMatchObject([{ data: { outcome: "recorded" } }]);
        expect(Math.max(...read)).toBeLessThan(100 * 10);
      });

      it.each(KNOWN)(
        "looks up what was decided about the same content by its own key, with $statistics statistics and $plans plans",
        async (known) => {
          const { world, s, file } = await opened();
          const { id } = await file.plan([EVE]);
          const sent = csv([EVE]);

          const uploaded = saved(
            await upload(s, await readImport(s, id), sent.file),
          );

          const columns = saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(saved(await confirmHeader(s, uploaded, 1))),
              columns: sent.columns,
              source: { name: "Sitestacker" },
            }),
          );

          const person = randomUUID();

          const uncertain = {
            reason_code: "uncertain_match",
            record_id: person,
            record_revision: "r1",
            fitted_record_ids: [person],
            match_planned: "no_change",
            changes: [],
          };

          const answers: unknown[] = [];
          const read: number[] = [];
          const decided: unknown[] = [];

          await startCheck(s, target(columns));
          await drain(
            watching(world, "record_import_plan_rows", async (args) => {
              await withCopies(
                id,
                2,
                2000,
                async () => {
                  await db.query(
                    `insert into ${DECISIONS} (tenant_id, environment, import_id, plan_revision, row_number, revision,
                                               choice, reason_code, actor_id, operation_id, retention_class)
                     select tenant_id, environment, import_id, plan_revision, row_number, 1, decision, reason_code,
                            gen_random_uuid(), gen_random_uuid(), 'run_staging'
                       from ${ROWS} where import_id = $1 and decision is not null`,
                    [id],
                  );
                  await besideSmallImports([ROWS], known);

                  const [answer, reads] = await withReads(
                    db,
                    ROWS,
                    async () =>
                      await service("record_import_plan_rows", {
                        ...args,
                        p_rows: Array.from({ length: 98 }, (_, index) => ({
                          ...uncertain,
                          row_number: index + 3,
                          planned: "needs_decision",
                        })),
                      })(db),
                  );

                  answers.push(answer);
                  read.push(reads);

                  const { rows } = await db.query(
                    `select decision, count(*)::int as rows from ${ROWS}
                      where import_id = $1 and plan_revision = 2 and reason_code is not null group by decision`,
                    [id],
                  );

                  decided.push(rows);
                },
                `case s.plan_revision when 1 then '${JSON.stringify({ ...uncertain, planned: "left_out", decision: "leave_out" })}'::jsonb else '{}' end
                 || jsonb_build_object('content_key', encode(sha256(n::text::bytea), 'hex'))`,
              );
            }),
            s.planJob,
            s.planBox,
          );

          expect(answers).toMatchObject([{ data: { outcome: "recorded" } }]);
          expect(decided).toEqual([[{ decision: "leave_out", rows: 98 }]]);
          expect(Math.max(...read)).toBeLessThan(98 * 10);
        },
      );

      it("tells the worker whom a row restores", async () => {
        const { world, file } = await opened();
        file.inAsym.know("Dora");

        const { id } = await file.again([
          ANA,
          BEN,
          { ...CARA, employer: "North" },
          { first_name: "Eve", donor: "D-5", phone: "555-0105" },
          { ...DORA, employer: "South" },
        ]);

        await file.decide(id, "use_match");
        await file.decideOne(id, 6, "use_match");
        const told: unknown[] = [];

        await file.run(
          id,
          [],
          watching(world, "read_import_chunk", async (args) => {
            const { data } = chunk.parse(
              await world.work.rpc("read_import_chunk", args),
            );

            told.push(data.rows.map((row) => [row.ordinal, row.restores]));
          }),
        );

        expect(told).toEqual([
          [
            [2, true],
            [3, true],
            [4, false],
            [5, undefined],
            [6, false],
          ],
        ]);
      });

      it.each(KNOWN)(
        "reads only the rows of its own batch and their outcomes beside many small imports, with $statistics statistics and $plans plans",
        async (known) => {
          const { world, file } = await opened();
          const { id } = await file.plan([{ first_name: "Eve" }]);
          await file.start(id);
          const held = await claimImport(world, id);
          await handOut(world, held);

          await withCopies(id, 2, 2000, async () => {
            await withoutTriggers(db, [OUTCOMES], async () => {
              await db.query(
                `insert into ${OUTCOMES} (tenant_id, environment, import_id, row_number, outcome, added_record_id,
                                          retention_class, chunk_key, captured_effects)
                 select i.tenant_id, i.environment, i.id, n, 'added', gen_random_uuid(), 'run_evidence', 9, 1
                   from ${IMPORTS} i cross join generate_series(1001, 3000) n where i.id = $1`,
                [id],
              );
            });

            await besideSmallImports([ROWS, OUTCOMES], known);

            const [[answer, outcomesRead], rowsRead] = await withReads(
              db,
              ROWS,
              async () =>
                await withReads(
                  db,
                  OUTCOMES,
                  async () =>
                    await service("read_import_chunk", {
                      p_dispatch_request_id: held.request,
                      p_fencing_token: held.token,
                    })(db),
                ),
            );

            expect(chunk.parse(answer).data.rows).toHaveLength(100);
            expect(outcomesRead).toBeLessThan(200);
            expect(rowsRead).toBeLessThan(1000);
          });
        },
      );

      it.each(KNOWN)(
        "stores what became of each row by its own number beside many small imports, with $statistics statistics and $plans plans",
        async (known) => {
          const { world, file } = await opened();
          await file.importedBefore();

          const { id } = await file.plan(
            FILE.map((row) => ({ ...row, employer: "North" })),
          );

          const answers: unknown[] = [];
          const read: number[] = [];

          await file.run(
            id,
            [],
            watching(world, "record_import_outcomes", async (args) => {
              const outcomes = outcomeRows.parse(args.p_outcomes);

              await withCopies(
                id,
                2,
                2000,
                async () => {
                  await changeImport(
                    db,
                    id,
                    "row_count = row_count + 2000, fill_in_count = fill_in_count + 2000, update_count = update_count + 2000",
                  );
                  await besideSmallImports([ROWS], known);

                  const [answer, reads] = await withReads(
                    db,
                    ROWS,
                    async () =>
                      await service("record_import_outcomes", {
                        ...args,
                        p_outcomes: [
                          ...outcomes.slice(1),
                          ...Array.from({ length: 10 }, (_, index) => ({
                            ...outcomes[0],
                            row_number: index + 91,
                          })),
                        ],
                      })(db),
                  );

                  answers.push(answer);
                  read.push(reads);
                },
                `jsonb_build_object('file_source_id', 'D-9' || n)`,
              );
            }),
          );

          expect(answers).toMatchObject([{ data: { outcome: "recorded" } }]);
          expect(Math.max(...read)).toBeLessThan(200);
        },
      );

      it("stores nobody as restored whom no decision restores", async () => {
        const { world, file } = await opened();
        file.inAsym.know("Dora", { phone: DORA.phone });

        const { ana, ben, id } = await file.again([
          ANA,
          BEN,
          { ...CARA, employer: "North" },
          { ...DORA, employer: "North" },
        ]);

        await file.decide(id, "use_match");
        await file.decideOne(id, 5, "use_match");
        const answers: unknown[] = [];

        await file.run(
          id,
          [],
          watching(world, "record_import_outcomes", async (args) => {
            const rows = outcomeRows.parse(args.p_outcomes);

            for (const number of [4, 5]) {
              const written = rows.find((row) => row.row_number === number)
                ?.effects[0];

              if (written !== undefined) {
                const { record_id, write_id } = written;

                const restored = {
                  part: "person",
                  kind: "person_unarchived",
                  record_id,
                  write_id,
                };

                answers.push(
                  await world.work.rpc("record_import_outcomes", {
                    ...args,
                    p_outcomes: rows.map((row) =>
                      row.row_number === number
                        ? { ...row, effects: [restored, ...row.effects] }
                        : row,
                    ),
                  }),
                );
              }
            }
          }),
        );

        const notThat = {
          code: "22023",
          message: "imports: the effects do not fit the outcome",
        };

        expect(answers).toMatchObject([notThat, notThat]);
        await expect(file.stored(id)).resolves.toEqual([
          [2, "filled_in", null],
          [3, "filled_in", null],
          [4, "filled_in", null],
          [5, "filled_in", null],
        ]);
        await expect(file.restoredIn(id)).resolves.toEqual([
          [2, "person", ana],
          [3, "person", ben],
        ]);
      });

      it("never changes which rows stand for one person once the file was checked", async () => {
        const { world, file } = await opened();
        file.inAsym.know("Dora");

        const { id } = await file.plan([
          { first_name: "Nora", donor: "N-77" },
          { first_name: "Nora", donor: "N-77" },
          { first_name: "Olaf", donor: "N-78" },
          { first_name: "Dora", donor: "N-79" },
        ]);

        saved(await file.decideOne(id, 5, "add_as_new"));

        const peopleIn = async () =>
          (await recordOf(db, ROWS, "t.import_id = $1", [id]))
            .map((row) => [z.number().parse(row.row_number), row.person_row])
            .toSorted(([one], [other]) => Number(one) - Number(other));

        const people = await peopleIn();

        expect(people).toEqual([
          [2, null],
          [3, 2],
          [4, null],
          [5, null],
        ]);

        for (const role of ["postgres", "tenant_guard"]) {
          for (const [row, person] of [
            [3, null],
            [4, 2],
            [5, 2],
          ]) {
            await db.query("begin");
            await db.query(`set local role ${role}`);
            await db.query("select tenant_guard.enter($1)", [world.A]);
            await expect(
              db.query(
                `update ${ROWS} set person_row = $3 where import_id = $1 and row_number = $2`,
                [id, row, person],
              ),
              `row ${row} by ${role}`,
            ).rejects.toThrow("imports_migration_staged_row_is_fixed");
            await db.query("rollback");
          }
        }

        await expect(peopleIn()).resolves.toEqual(people);
      });

      const filesKnown = async () => {
        const { rows } = await db.query(
          `select max(n_distinct) as files from pg_stats
            where schemaname = 'public' and tablename = 'imports_migration_staged_rows' and attname = 'import_id'`,
        );

        return z.object({ files: z.number() }).parse(rows[0]).files;
      };

      it.each([
        {
          known: "without statistics",
          prepare: async () => {
            await db.query(
              `delete from pg_statistic where starelid = '${ROWS}'::regclass`,
            );
          },
        },
        {
          known: "when the statistics come from many small files",
          prepare: async () => {
            await besideManySmallImports(db, ROWS);
          },
        },
      ])(
        "decides on 20,000 people within the time of one request, $known",
        async ({ prepare }) => {
          const { world, file } = await opened();
          const { id } = await file.again();
          const { assignmentId, userId } = world.assignmentOf(world.A);
          const more = 20_000;

          await withCopies(
            id,
            2,
            more,
            async () => {
              await prepare();
              await db.query(
                "set local plan_cache_mode = 'force_generic_plan'",
              );
              await db.query("set local statement_timeout = '12s'");

              await expect(
                service("decide_import_review_rows", {
                  p_membership_id: assignmentId,
                  p_actor_user_id: userId,
                  p_operation_id: randomUUID(),
                  p_import_id: id,
                  p_plan_revision: 1,
                  p_choice: "use_match",
                  p_reason_code: ARCHIVED,
                  p_rows: more + 2,
                  p_seen_decision: null,
                  p_skip_changed: false,
                })(db),
              ).resolves.toMatchObject({
                data: { outcome: "recorded", decided: more + 2 },
              });
              await expect(filesKnown()).resolves.toBeGreaterThan(0);
            },
            `jsonb_build_object('file_source_id', 'D-9' || n,
             'address_key', encode(sha256(n::text::bytea), 'hex'))`,
          );
        },
      );

      it("sees to it that the database knows how many files there are, also after a tiny first one", async () => {
        const { file } = await importsAgain(await makeWorld());

        const couple = ["Ana", "Ben"].map((name) => ({
          first_name: name,
          email: "home@example.org",
        }));

        await db.query(
          `delete from pg_statistic where starelid = '${ROWS}'::regclass`,
        );
        await file.plan(couple);
        await expect(filesKnown()).resolves.toBeLessThan(0);
        await file.plan([
          ...couple,
          ...Array.from({ length: 60 }, (_, index) => ({
            first_name: `Cara ${index}`,
          })),
        ]);
        await expect(filesKnown()).resolves.toBeGreaterThan(0);
        await forgetColumnsTogether(db, ROWS);
        await file.plan(couple);
        await expect(knowsColumnsTogether(db, ROWS)).resolves.toBe(true);
      });

      it("counts somebody who is only restored as somebody the import writes to", async () => {
        const { file } = await opened();
        file.inAsym.know("Dora", { phone: DORA.phone });

        const { id } = await file.again([
          { ...ANA, employer: "North" },
          { ...BEN, no_mail: "yes" },
          { ...CARA, employer: "South" },
          { ...DORA, employer: "West" },
        ]);

        const counts = async (...leftOut: readonly string[]) => {
          const { rows } = await db.query(
            `select tenant_guard.count_writable_import_people(i, $2) as counts from ${IMPORTS} i where i.id = $1`,
            [id, leftOut],
          );

          return z
            .object({
              counts: z.object({
                not_writable: z.number(),
                new: z.number(),
                updates: z.number(),
              }),
            })
            .parse(rows[0]).counts;
        };

        await expect(counts("employer")).resolves.toEqual({
          not_writable: 1,
          new: 0,
          updates: 0,
        });
        await file.decide(id, "use_match");
        await file.decideOne(id, 5, "use_match");

        await expect(counts()).resolves.toEqual({
          not_writable: 0,
          new: 0,
          updates: 4,
        });
        await expect(counts("employer")).resolves.toEqual({
          not_writable: 2,
          new: 0,
          updates: 2,
        });
        await expect(counts("employer", "no_mail")).resolves.toEqual({
          not_writable: 3,
          new: 0,
          updates: 1,
        });

        await file.decide(id, "leave_out");
        await expect(counts("employer")).resolves.toEqual({
          not_writable: 2,
          new: 0,
          updates: 0,
        });
      });
    });

    describe("a household with many rows in the file", () => {
      const COPIES = 400;

      const handedOut = async () => {
        const world = await makeWorld();
        const { file } = await importsAgain(world);

        const { id } = await file.plan([
          { first_name: "Ana", employer: "North", household: "H1" },
          { first_name: "Ben", employer: "North", household: "H2" },
        ]);

        await file.start(id);
        const held = await claimImport(world, id);
        await handOut(world, held);

        const read = async (wholeTable: "on" | "off") => {
          const [answer, reads] = await withReads(db, ROWS, async () => {
            await db.query(`set local enable_seqscan = ${wholeTable}`);

            return await service("read_import_chunk", {
              p_dispatch_request_id: held.request,
              p_fencing_token: held.token,
            })(db);
          });

          return { rows: batch.parse(answer).data.rows, reads };
        };

        return { id, read };
      };

      it("is counted once for each batch", async () => {
        const { id, read } = await handedOut();

        await withCopies(id, 2, COPIES, async () => {
          const { rows, reads } = await read("off");

          expect(rows).toHaveLength(100);
          expect(rows.map((row) => [row.ordinal, row.household_rows])).toEqual(
            rows.map((_, index) => [index + 2, index === 1 ? 1 : 401]),
          );
          expect(reads).toBeLessThan(COPIES * 10);
        });
      });

      it("is found by its own index, also when the statistics know only one household", async () => {
        const { id, read } = await handedOut();

        await withCopies(
          id,
          2,
          COPIES * 10,
          async () => {
            await db.query(`analyze ${ROWS}`);
            await db.query(
              `update pg_statistic set stadistinct = 1, stakind1 = 0, stakind2 = 0, stakind3 = 0
                where (starelid, staattnum) = (select attrelid, attnum from pg_attribute
                       where attrelid = $1::regclass and attname = 'household_key')`,
              [ROWS],
            );

            const { rows, reads } = await read("on");

            expect(rows.map(({ household_rows: people }) => people)).toEqual(
              Array.from({ length: 100 }, () => 1),
            );
            expect(reads).toBeLessThan(COPIES * 10);
          },
          "jsonb_build_object('household_key', encode(sha256(n::text::bytea), 'hex'))",
        );
      });

      it("is looked through once when a field may not be saved", async () => {
        const { file } = await importsAgain(await makeWorld());
        file.inAsym.know("Kim");

        const { id } = await file.plan([
          { first_name: "Kim", employer: "North", phone: "1", household: "H1" },
        ]);

        await withCopies(id, 2, COPIES, async () => {
          const [{ rows }, reads] = await withReads(
            db,
            ROWS,
            async () =>
              await db.query(
                `select tenant_guard.count_writable_import_people(i, '{employer}') as counts from ${IMPORTS} i where i.id = $1`,
                [id],
              ),
          );

          expect(rows).toMatchObject([
            { counts: { not_writable: 0, new: 0, updates: 1 } },
          ]);
          expect(reads).toBeLessThan(COPIES * 6);
        });
      });
    });

    describe("asked about the people a file restores", () => {
      type Asking = ReturnType<RealWorld["assignmentOf"]>;

      const ask = async (
        { assignmentId, userId }: Asking,
        importId: string,
        people: string[] | null,
        planRevision = 1,
        rows: number[] = [],
      ) =>
        await committed(
          db,
          service("read_import_people_restrictions", {
            p_membership_id: assignmentId,
            p_actor_user_id: userId,
            p_import_id: importId,
            p_plan_revision: planRevision,
            p_people: people,
            p_row_numbers: rows,
          }),
        );

      const decided = async () => {
        const world = await makeWorld();
        const { s, file } = await importsAgain(world);
        const kim = file.inAsym.know("Kim", { employer: "South" });
        s.crm.personOf(kim).restrictions.add("no_mail");
        const own = world.assignmentOf(world.A);

        return { world, file, own, kim, ...(await file.again(ASKING)) };
      };

      const inOrder = <Row extends { readonly record_id: string }>(
        rows: readonly Row[],
      ) =>
        rows.toSorted((one, other) =>
          one.record_id < other.record_id ? -1 : 1,
        );

      it("names what the rows of each person ask for, and the rows that restored somebody", async () => {
        const { world, file, own, ana, ben, cara, kim, id } = await decided();
        const everybody = [cara, ana, kim, ben, ana, randomUUID()];

        const silent = [cara, kim].map((person) => ({
          record_id: person,
          restrictions: ["no_mail"],
          restored_in: [],
        }));

        await expect(ask(own, id, everybody)).resolves.toEqual({
          data: {
            outcome: "found",
            tenant_id: world.A,
            rows: [],
            people: inOrder(silent),
          },
        });

        await file.decide(id, "use_match");
        const wishes = ["no_contact", "no_mail"];

        await expect(ask(own, id, everybody)).resolves.toEqual({
          data: {
            outcome: "found",
            tenant_id: world.A,
            rows: [],
            people: inOrder([
              { record_id: ana, restrictions: wishes, restored_in: [] },
              ...silent,
            ]),
          },
        });
        await expect(
          db.query(
            `select w.record_id from ${IMPORTS} i cross join lateral tenant_guard.import_person_restrictions(i, $2) w where i.id = $1`,
            [id, [ana]],
          ),
        ).resolves.toMatchObject({ rows: [{ record_id: ana }], rowCount: 1 });

        await file.run(id);

        await expect(ask(own, id, everybody)).resolves.toEqual({
          data: {
            outcome: "found",
            tenant_id: world.A,
            rows: [],
            people: inOrder([
              { record_id: ana, restrictions: wishes, restored_in: [2] },
              { record_id: ben, restrictions: [], restored_in: [4] },
              ...silent,
            ]),
          },
        });
        await expect(ask(own, id, [ben])).resolves.toMatchObject({
          data: { people: [{ record_id: ben, restored_in: [4] }] },
        });
      });

      it("says nothing about another check of the file or another organization", async () => {
        const { world, file, own, ana, cara, id } = await decided();
        await file.decide(id, "use_match");
        const stranger = world.assignmentOf(world.B);

        await expect(ask(own, id, [ana])).resolves.toMatchObject({
          data: { people: [{ record_id: ana }] },
        });
        await expect(ask(own, id, [ana], 2)).resolves.toEqual(CHANGED);

        for (const [who, importId] of [
          [stranger, id],
          [own, randomUUID()],
        ] as const) {
          await expect(ask(who, importId, [ana])).resolves.toEqual({
            data: { outcome: "not_found" },
          });
        }

        for (const who of [
          { ...own, userId: stranger.userId },
          { ...own, assignmentId: stranger.assignmentId },
          { ...own, assignmentId: randomUUID() },
        ]) {
          await expect(ask(who, id, [ana])).resolves.toMatchObject({
            code: "42501",
          });
        }

        await file.checkWithout(id, ASKING, "donor");

        await expect(ask(own, id, [ana])).resolves.toEqual(CHANGED);
        await expect(ask(own, id, [ana, cara], 2)).resolves.toMatchObject({
          data: { outcome: "found", people: [] },
        });

        await world.endAssignment(world.A);
        await expect(ask(own, id, [ana], 2)).resolves.toMatchObject({
          code: "42501",
        });
      });

      it("names only their own rows for somebody whom the file doesn't restore", async () => {
        const world = await makeWorld();
        const { file } = await importsAgain(world);
        const dora = file.inAsym.know("Dora");

        const { id } = await file.plan([
          { ...DORA, no_mail: "yes" },
          { first_name: "D.", donor: DORA.donor, no_contact: "yes" },
        ]);

        const answer = async () =>
          await ask(world.assignmentOf(world.A), id, [dora], 1, [2, 3]);

        await expect(answer()).resolves.toMatchObject({
          data: {
            rows: [{ row: 3, restrictions: ["no_contact"] }],
            people: [],
          },
        });

        saved(await file.decideOne(id, 2, "use_match"));

        await expect(answer()).resolves.toMatchObject({
          data: {
            rows: [{ row: 3, restrictions: ["no_contact", "no_mail"] }],
            people: [{ record_id: dora, restrictions: ["no_mail"] }],
          },
        });
      });

      it("names nothing for somebody whom the file leaves archived, whatever another row of theirs asks for", async () => {
        const world = await makeWorld();
        const { file } = await importsAgain(world);
        const own = world.assignmentOf(world.A);
        const email = "ana@example.org";

        const { ana, id } = await file.again([
          { ...ANA, email },
          { first_name: ANA.first_name, email, no_contact: "yes" },
        ]);

        const other = { row: 3, restrictions: ["no_contact"] };

        await expect(ask(own, id, [ana], 1, [2, 3])).resolves.toMatchObject({
          data: { rows: [other], people: [] },
        });

        saved(await file.decide(id, "leave_out"));

        await expect(ask(own, id, [ana], 1, [2, 3])).resolves.toMatchObject({
          data: { rows: [other], people: [] },
        });
      });

      it("names for somebody whom the file leaves archived only what the row asks for that staff matched to them", async () => {
        const world = await makeWorld();
        const { s, file } = await importsAgain(world);
        const own = world.assignmentOf(world.A);
        const email = "ana@example.org";
        const [ana = "", ben = ""] = await file.importedBefore([ANA, BEN]);
        await file.alsoBind({ sourceId: "D-9" });
        await file.alsoBind({
          sourceId: "D-9",
          bindingRole: "contact",
          target: { kind: "person", id: ben },
        });
        s.crm.archive(ana, "import_reversal");

        const { id } = await file.plan([
          ANA,
          { ...ANA, email, donor: "D-9", no_mail: "yes" },
          { first_name: ANA.first_name, email, no_contact: "yes" },
        ]);

        await file.decide(id, "leave_out");
        saved(await file.decideOne(id, 3, "use_match", ana));

        await expect(ask(own, id, [ana], 1, [3, 4])).resolves.toMatchObject({
          data: {
            rows: [{ row: 4, restrictions: ["no_contact", "no_mail"] }],
            people: [{ record_id: ana, restrictions: ["no_mail"] }],
          },
        });
      });

      it("names nobody for a row that adds somebody instead", async () => {
        const { file } = await importsAgain(await makeWorld());
        const dora = file.inAsym.know("Dora");
        const { id } = await file.plan([{ ...DORA, no_contact: "yes" }]);
        saved(await file.decideOne(id, 2, "add_as_new"));

        await expect(
          db.query(
            `select w.* from ${IMPORTS} i cross join lateral tenant_guard.import_person_restrictions(i, $2) w where i.id = $1`,
            [id, [dora]],
          ),
        ).resolves.toMatchObject({ rows: [] });
      });

      it("names for somebody in Asym only what the row asks for that staff matched to them", async () => {
        const { file } = await importsAgain(await makeWorld());
        const dora = file.inAsym.know("Dora");
        const row = { first_name: "Dora", email: "dora@example.org" };

        const { id } = await file.plan([
          { ...row, no_mail: "yes" },
          { ...row, no_contact: "yes" },
        ]);

        saved(await file.decideOne(id, 2, "use_match"));
        saved(await file.decideOne(id, 3, "add_as_new"));
        await file.keepAddress(id, 2);

        await expect(
          db.query(
            `select w.* from ${IMPORTS} i cross join lateral tenant_guard.import_person_restrictions(i, $2) w where i.id = $1`,
            [id, [dora]],
          ),
        ).resolves.toMatchObject({
          rows: [{ record_id: dora, fields: ["no_mail"] }],
        });
      });

      it("names what all rows of a new person ask for", async () => {
        const world = await makeWorld();
        const { file } = await importsAgain(world);
        const nora = { first_name: "Nora", email: "nora@example.org" };

        const { id } = await file.plan([
          nora,
          { ...nora, donor: "N-77", no_mail: "yes" },
          { first_name: "N.", donor: "N-77", no_contact: "yes" },
          { first_name: "Olaf", donor: "N-78" },
        ]);

        const askRows = async (numbers: number[]) => {
          const { assignmentId, userId } = world.assignmentOf(world.A);

          const { data } = z
            .object({ data: z.object({ rows: z.json() }) })
            .parse(
              await committed(
                db,
                service("read_import_people_restrictions", {
                  p_membership_id: assignmentId,
                  p_actor_user_id: userId,
                  p_import_id: id,
                  p_plan_revision: 1,
                  p_people: [],
                  p_row_numbers: numbers,
                }),
              ),
            );

          return data.rows;
        };

        const both = ["no_contact", "no_mail"];

        await expect(askRows([5, 4, 3, 2, 99])).resolves.toEqual([
          { row: 2, restrictions: both },
          { row: 3, restrictions: both },
          { row: 4, restrictions: both },
        ]);
        await expect(askRows([2])).resolves.toEqual([
          { row: 2, restrictions: both },
        ]);
      });

      it("reads only the rows of whom it is asked about, however many others the file restricts", async () => {
        const world = await makeWorld();
        const { file } = await importsAgain(world);
        const { assignmentId, userId } = world.assignmentOf(world.A);

        const { id } = await file.plan([
          { first_name: "Nora", donor: "N-77", no_contact: "yes" },
        ]);

        const asked = Array.from({ length: 100 }, (_, index) => index + 2);

        const cost = async () => {
          const [answer, read] = await withReads(
            db,
            ROWS,
            async () =>
              await service("read_import_people_restrictions", {
                p_membership_id: assignmentId,
                p_actor_user_id: userId,
                p_import_id: id,
                p_plan_revision: 1,
                p_people: [],
                p_row_numbers: asked,
              })(db),
          );

          const { data } = z
            .object({ data: z.object({ rows: z.array(z.json()) }) })
            .parse(answer);

          return { answers: data.rows.length, read };
        };

        await withCopies(id, 2, 400, async () => {
          const unknown = await cost();
          await db.query(`analyze ${ROWS}`);
          const known = await cost();

          expect([unknown.answers, known.answers]).toEqual([100, 100]);
          expect(unknown.read).toBeLessThan(500);
          expect(known.read).toBeLessThan(500);
        });
      });

      it("reads only the effects on whom it is asked about, also beside many small imports", async () => {
        const { file, own, id } = await decided();
        await file.decide(id, "use_match");
        await file.run(id);
        await db.query("begin");
        await withoutTriggers(db, [EFFECTS], async () => {
          await db.query(
            `insert into ${EFFECTS} overriding system value
             select more.*
               from (select e as effect from ${EFFECTS} e where e.import_id = $1 limit 1) known
              cross join generate_series(1001, 3000) n
              cross join lateral jsonb_populate_record(known.effect,
                      jsonb_build_object('row_number', n, 'record_id', gen_random_uuid())) as more`,
            [id],
          );
        });
        await besideManySmallImports(db, EFFECTS);
        await db.query("set local plan_cache_mode = 'force_generic_plan'");

        const [answer, reads] = await withReads(
          db,
          EFFECTS,
          async () =>
            await service("read_import_people_restrictions", {
              p_membership_id: own.assignmentId,
              p_actor_user_id: own.userId,
              p_import_id: id,
              p_plan_revision: 1,
              p_people: Array.from({ length: 100 }, () => randomUUID()),
              p_row_numbers: [],
            })(db),
        );

        expect(answer).toMatchObject({
          data: { outcome: "found", people: [] },
        });
        expect(reads).toBeLessThan(2000);
      });

      it("takes up to 1000 people and 1000 rows at once", async () => {
        const { file, own, ana, id } = await decided();
        await file.decide(id, "use_match");
        const many = [ana, ...Array.from({ length: 999 }, () => randomUUID())];
        const rows = Array.from({ length: 1001 }, (_, index) => index + 2);

        await expect(
          ask(own, id, many, 1, rows.slice(1)),
        ).resolves.toMatchObject({ data: { people: [{ record_id: ana }] } });

        for (const [people, numbers] of [
          [[...many, randomUUID()], []],
          [null, []],
          [[ana], rows],
        ] satisfies [string[] | null, number[]][]) {
          await expect(ask(own, id, people, 1, numbers)).resolves.toMatchObject(
            {
              code: "22023",
              message:
                "imports: ask about at most 1000 people and 1000 rows at once",
            },
          );
        }
      });
    });

    describe("the way back", () => {
      const steps = () => {
        const { back, forward } = stepsAfter(MIGRATION);
        const folder = "supabase/migrations";

        return {
          back: `${back}\n${migrationBody(`${folder}/rollback_${MIGRATION}`)}`,
          forward: `${migrationBody(`${folder}/${MIGRATION}`)}\n${forward}`,
        };
      };

      const installed = async () => {
        const { rows } = await db.query(
          `select p.oid::regprocedure::text as name, p.prosrc, p.proowner::regrole::text as owner,
                  p.proacl::text as grants, p.prosecdef, p.proconfig, p.proname = any ($1) as replaced
             from pg_proc p where p.pronamespace = any ('{tenant_guard,private,public}'::regnamespace[])
              and p.prokind = 'f' order by 1`,
          [REPLACED],
        );

        return z
          .array(
            z.looseObject({
              name: z.string(),
              prosrc: z.string(),
              proconfig: z.array(z.string()).nullable(),
              replaced: z.boolean(),
            }),
          )
          .parse(rows);
      };

      const about = async () =>
        (await installed()).flatMap(({ name, prosrc, replaced }) =>
          replaced && prosrc.includes(ARCHIVED) ? [name] : [],
        );

      const namingPersonRow = async () =>
        (await installed()).flatMap(({ name, prosrc }) =>
          prosrc.includes("person_row") ? [name.split("(")[0]] : [],
        );

      const givenAMinute = async () =>
        (await installed()).flatMap(({ name, proconfig }) =>
          /^public\.(?:decide|finish)_import_/u.test(name) &&
          proconfig?.includes("statement_timeout=60s") === true
            ? [name.split("(")[0]]
            : [],
        );

      it("gives the functions as they were, and the way forward the same again", async () => {
        await db.query("begin");
        await db.query("set local search_path = ''");
        const now = await installed();
        await expect(about()).resolves.toHaveLength(REPLACED.length);
        await expect(namingPersonRow()).resolves.toEqual([
          "private.guard_imports_migration_staged_row",
          "tenant_guard.count_writable_import_people",
          "tenant_guard.import_new_person_restrictions",
          "tenant_guard.join_address_people",
          "tenant_guard.relate_source_rows",
        ]);
        await expect(givenAMinute()).resolves.toEqual([
          "public.decide_import_review_rows",
          "public.finish_import_file_read",
          "public.finish_import_plan",
        ]);
        await db.query(steps().back);
        await expect(about()).resolves.toEqual([]);
        await expect(namingPersonRow()).resolves.toEqual([]);
        await expect(givenAMinute()).resolves.toEqual([
          "public.finish_import_file_read",
        ]);
        await db.query(steps().forward);
        await expect(installed()).resolves.toEqual(now);
      });

      it("is closed while a plan asks about such a person", async () => {
        const { file } = await importsAgain(await makeWorld());
        await file.again();
        await db.query("begin");
        await expect(db.query(steps().back)).rejects.toMatchObject({
          code: "55000",
          message:
            "imports: a plan asks about people whom an Import reversal archived",
        });
      });
    });
  },
);
