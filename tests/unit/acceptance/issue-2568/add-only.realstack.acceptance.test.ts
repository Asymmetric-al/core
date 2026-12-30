import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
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

import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { LEDGER } from "../issue-2547/database-world";
import { claimArgs, dataOf } from "../issue-2547/harness";
import {
  checkRows,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
  pressConfirm,
} from "../issue-2557/harness";
import {
  codeOf,
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { age, countOf, sweeping } from "../issue-2555/sweep-world";
import { describeAddOnly } from "./add-only-scenarios";
import { describeBound } from "./bound-scenarios";
import { csv, idOf, knownPeople } from "./known-people";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const IMPORTS = "public.imports_migration_imports";
const ROWS = "public.imports_migration_staged_rows";
const OUTCOMES = "public.imports_migration_row_outcomes";

const A_DAY: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2568: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2568 add only on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  const counted: Record<string, number>[] = [];

  const makeWorld = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);

    return world;
  };

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    counted.push(await committedRows(db));
  });

  afterEach(async () => {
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

  describeAddOnly("the shared scenarios", makeWorld);

  describeBound("everybody the import writes to is known again", makeWorld);

  const FILE_ROWS: readonly Readonly<Record<string, string>>[] = [
    { first_name: "New", employer: "North", phone: "1", household: "H1" },
    { first_name: "Fill", employer: "North", phone: "2", household: "H1" },
    { first_name: "Part", employer: "North", phone: "3" },
    { first_name: "Kept", employer: "North" },
  ];

  const importing = async (given?: RealWorld) => {
    const world = given ?? (await makeWorld());
    await turnOn(world);
    const s = stage(world);
    const people = knownPeople(s);
    people.know("Fill");
    people.know("Part", { employer: "South" });
    people.know("Kept", { employer: "South" });
    const { file, columns } = csv(FILE_ROWS);

    const { id } = await checkRows(
      s,
      target(
        saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(await toColumns(s, file, 1)),
            columns,
          }),
        ),
      ),
    );

    const confirmed = await pressConfirm(s, id, { planRevision: 1 });

    if (confirmed.outcome === "refused" || confirmed.job === undefined) {
      throw new Error("Confirm gave no job");
    }

    await sendJob(confirmed.job, s.planBox.dispatcher);
    s.planBox.events.splice(0);

    const { rows } = await db.query(
      `select id from ${LEDGER} where subject_id = $1 and subject_type = 'import'`,
      [id],
    );

    const request = z.object({ id: z.string() }).parse(rows[0]).id;

    const { fencing_token: token } = z
      .object({ fencing_token: z.number() })
      .parse(
        dataOf(
          await world.work.rpc("claim_workflow_chunk", {
            ...claimArgs(world.A, request),
            p_chunk_size: 100,
          }),
        ),
      );

    const held = { p_dispatch_request_id: request, p_fencing_token: token };
    const read = async () => await world.work.rpc("read_import_chunk", held);
    await expect(read()).resolves.toMatchObject({ data: { outcome: "found" } });

    return {
      world,
      s,
      id,
      read,
      record: async (...outcomes: JsonObject[]) =>
        await world.work.rpc("record_import_outcomes", {
          ...held,
          p_outcomes: outcomes,
        }),
    };
  };

  const countsOf = async (id: string) => {
    const { rows } = await db.query(
      `select status, new_count, fill_in_count, kept_count, update_count, written_count,
              filled_in_count, not_filled_in_count, kept_outcome_count, moved_to_kept_count, incomplete_count
         from ${IMPORTS} where id = $1`,
      [id],
    );

    return z.record(z.string(), z.json()).parse(rows[0]);
  };

  const attempt = async (sql: string, values: unknown[] = []) => {
    await db.query("begin");

    try {
      await db.query(sql, values);

      return "";
    } catch (error) {
      return codeOf(error);
    } finally {
      await db.query("rollback");
    }
  };

  const added = (row: number): JsonObject => ({
    row_number: row,
    outcome: "added",
    added_record_id: randomUUID(),
  });

  it("hands out the rows that write, with the record and the revision the check saw", async () => {
    const { read } = await importing();

    await expect(read()).resolves.toMatchObject({
      data: {
        outcome: "found",
        confirmed_on: A_DAY,
        rows: [
          { ordinal: 2, planned: "new", household_rows: 2 },
          {
            ordinal: 3,
            planned: "fill_in",
            record_revision: "r1",
            household_rows: 2,
          },
          { ordinal: 4, record_revision: "r1", household_rows: 0 },
        ],
      },
    });
  });

  it.each([
    [
      "private",
      "guard_imports_migration_import",
      [
        "update_count",
        "filled_in_count",
        "not_filled_in_count",
        "kept_outcome_count",
        "moved_to_kept_count",
        "incomplete_count",
      ],
    ],
    ["tenant_guard", "confirm_data_import", ["update_count"]],
    [
      "tenant_guard",
      "record_import_outcomes",
      ["update_count", "moved_to_kept_count", "incomplete_count"],
    ],
  ])(
    "still counts the updates in %s.%s after every later migration",
    async (schema, name, counts) => {
      const { rows } = await db.query(
        `select p.prosrc as body from pg_catalog.pg_proc p
          where p.pronamespace = $1::regnamespace and p.proname = $2`,
        [schema, name],
      );

      const bodies = z.array(z.object({ body: z.string() })).parse(rows);
      expect(bodies).toHaveLength(1);

      for (const count of counts) {
        expect(bodies[0]?.body, count).toMatch(new RegExp(`\\b${count}\\b`));
      }
    },
  );

  it("hands out only the rows that have no outcome yet", async () => {
    const { read, record } = await importing();
    await record({ row_number: 3, outcome: "filled_in" });

    const { rows } = z
      .object({ rows: z.array(z.object({ ordinal: z.number() })) })
      .parse(dataOf(await read()));

    expect(rows.map(({ ordinal }) => ordinal)).toEqual([2, 4]);
  });

  const codeWithin = async (sql: string, values: unknown[]) => {
    await db.query("savepoint attempt");

    try {
      await db.query(sql, values);

      return "";
    } catch (error) {
      return codeOf(error);
    } finally {
      await db.query("rollback to savepoint attempt");
    }
  };

  it("shows the same counts after the retention sweep took the rows, and can still be renamed", async () => {
    await db.query("begin");

    try {
      const world = await realWorld(db);
      const { s, id, record } = await importing(world);

      await record(
        added(2),
        { row_number: 3, outcome: "kept" },
        { row_number: 4, outcome: "not_filled_in", reason_code: "email_taken" },
      );

      const shown = async () => {
        const found = await s.queries.readImport(s.caller(), id);

        return "groups" in found
          ? { groups: found.groups, outcomes: found.outcomes, plan: found.plan }
          : found;
      };

      const before = { counts: await countsOf(id), shown: await shown() };

      expect(before.shown).toMatchObject({
        outcomes: { written: 1, notFilledIn: 1, kept: 1, allKept: 2 },
      });

      const sweeps = sweeping(db, world);
      await sweeps.startDeleting("run_staging");
      await age(db, id, 31);
      await sweeps.sweep();

      await expect(countOf(db, ROWS, "import_id = $1", [id])).resolves.toBe(0);
      await db.query(`update ${IMPORTS} set name = 'Renamed' where id = $1`, [
        id,
      ]);
      await expect(
        codeWithin(
          `update ${IMPORTS} set kept_outcome_count = 2 where id = $1`,
          [id],
        ),
      ).resolves.toBe("23514");
      expect({ counts: await countsOf(id), shown: await shown() }).toEqual(
        before,
      );
    } finally {
      await db.query("rollback");
    }
  });

  it("takes only an outcome that fits the group of the row", async () => {
    const { id, record } = await importing();

    for (const outcome of [
      { row_number: 2, outcome: "filled_in" },
      { row_number: 2, outcome: "kept" },
      { ...added(3) },
      { row_number: 3, outcome: "not_added", reason_code: "owner_refused" },
      { row_number: 4, outcome: "filled_in" },
      { ...added(4) },
      { row_number: 5, outcome: "kept" },
      { row_number: 5, outcome: "filled_in" },
      { row_number: 9, outcome: "filled_in" },
    ]) {
      await expect(
        record(outcome),
        JSON.stringify(outcome),
      ).resolves.toMatchObject({ code: "22023" });
    }

    for (const outcome of [
      { row_number: 3, outcome: "not_filled_in" },
      { row_number: 3, outcome: "filled_in", added_record_id: randomUUID() },
      { row_number: 2, outcome: "added" },
    ]) {
      await expect(
        record(outcome),
        JSON.stringify(outcome),
      ).resolves.toMatchObject({ code: "23514" });
    }

    await expect(countsOf(id)).resolves.toMatchObject({
      status: "importing",
      written_count: 0,
      filled_in_count: 0,
    });
  });

  it("counts a moved row once, with the outcome that moved it", async () => {
    const { id, record } = await importing();
    const kept = { row_number: 3, outcome: "kept" };

    await expect(record(kept)).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });
    await expect(record(kept)).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });

    const before = await countsOf(id);
    expect(before).toMatchObject({
      status: "importing",
      kept_outcome_count: 1,
      moved_to_kept_count: 1,
    });

    await record(added(2));
    await record({ row_number: 4, outcome: "kept" });

    await expect(countsOf(id)).resolves.toMatchObject({
      status: "done",
      moved_to_kept_count: 1,
      not_filled_in_count: 0,
      incomplete_count: 0,
    });
  });

  it("keeps an outcome that was recorded, and the counts that belong to it", async () => {
    const { id, record } = await importing();
    await record(
      { row_number: 3, outcome: "filled_in" },
      { row_number: 4, outcome: "not_filled_in", reason_code: "email_taken" },
    );
    await record({ row_number: 3, outcome: "kept" });

    const { rows } = await db.query(
      `select row_number, outcome, reason_code from ${OUTCOMES} where import_id = $1 order by 1`,
      [id],
    );

    expect(rows).toEqual([
      { row_number: 3, outcome: "filled_in", reason_code: null },
      { row_number: 4, outcome: "not_filled_in", reason_code: "email_taken" },
    ]);

    for (const change of [
      "update_count = update_count + 1",
      "filled_in_count = 9",
      "moved_to_kept_count = kept_outcome_count + 1",
      "incomplete_count = 9",
      "status = 'done', finished_at = now()",
    ]) {
      await expect(
        attempt(`update ${IMPORTS} set ${change} where id = $1`, [id]),
        change,
      ).resolves.toBe("23514");
    }
  });

  it("refuses an end whose counts do not match the outcomes", async () => {
    const { id, record } = await importing();
    await record(added(2), { row_number: 3, outcome: "filled_in" });

    await expect(
      attempt(
        `update ${IMPORTS}
            set status = 'needs_attention', finished_at = now(),
                not_filled_in_count = update_count - filled_in_count
          where id = $1`,
        [id],
      ),
    ).resolves.toBe("23514");
  });

  it("stores the household ID as a digest that never changes", async () => {
    const { id } = await importing();

    const { rows } = await db.query(
      `select row_number, household_key from ${ROWS}
        where import_id = $1 and household_key is not null order by 1`,
      [id],
    );

    const keys = z
      .array(z.object({ row_number: z.number(), household_key: z.string() }))
      .parse(rows);

    expect(keys.map(({ row_number: row }) => row)).toEqual([2, 3]);
    expect(new Set(keys.map(({ household_key: key }) => key)).size).toBe(1);
    expect(keys[0]?.household_key).toMatch(/^[0-9a-f]{64}$/);

    await expect(
      attempt(
        `update ${ROWS} set household_key = repeat('a', 64) where import_id = $1 and row_number = 2`,
        [id],
      ),
    ).resolves.toBe("23514");
  });

  it("keeps the household ID of a row when a decision about it is stored", async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    knownPeople(s);
    s.crm.emails.set("office@example.org", idOf("Holder"));

    const { file, columns } = csv([
      { first_name: "Asks", email: "office@example.org", household: "H1" },
    ]);

    const { id } = await checkRows(
      s,
      target(
        saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(await toColumns(s, file, 1)),
            columns,
          }),
        ),
      ),
    );

    const decide = (more = "") =>
      attempt(
        `with changed as (
           update ${ROWS} set planned = 'new', decision = 'add_as_new'${more}
            where import_id = $1 and planned = 'needs_decision' and household_key is not null
           returning 1)
         select 1 / count(*) from changed`,
        [id],
      );

    await expect(decide()).resolves.toBe("");
    await expect(decide(", household_key = repeat('a', 64)")).resolves.toBe(
      "23514",
    );
  });

  it("shows another organization's guard no row, outcome or count", async () => {
    const { world, id, record } = await importing();
    await record({ row_number: 3, outcome: "filled_in" });

    const seenFrom = async (tenant: string) => {
      await db.query("begin");

      try {
        await db.query("set local role tenant_guard");
        await db.query("select tenant_guard.enter($1)", [tenant]);

        const { rows } = await db.query(
          `select (select count(*)::int from ${ROWS} where import_id = $1) as staged,
                  (select count(*)::int from ${OUTCOMES} where import_id = $1) as outcomes,
                  (select count(*)::int from ${IMPORTS} where id = $1) as imports`,
          [id],
        );

        return rows[0] as unknown;
      } finally {
        await db.query("rollback");
      }
    };

    await expect(seenFrom(world.A)).resolves.toEqual({
      staged: 4,
      outcomes: 1,
      imports: 1,
    });
    await expect(seenFrom(world.B)).resolves.toEqual({
      staged: 0,
      outcomes: 0,
      imports: 0,
    });
  });
});

describe.skipIf(!ADMIN_URL)("#2568 taking the change back", () => {
  const database = `acc2568_${randomUUID().replaceAll("-", "")}`;
  let admin: pg.Client;
  let own: pg.Client;

  beforeAll(async () => {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${database}`;
    admin = new pg.Client({ connectionString: ADMIN_URL });
    own = new pg.Client({ connectionString: url.toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
    await own.connect();
  });

  beforeEach(async () => {
    await own.query(`begin;
      create table public.imports_migration_imports (status text);
      create table public.imports_migration_row_outcomes (outcome text, reason_code text);`);
  });

  afterEach(async () => {
    await own.query("rollback");
  });

  afterAll(async () => {
    await own.end();
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.end();
  });

  const body = () => {
    const rollback = readFileSync(
      "supabase/migrations/rollback_20270357366525_al2568_add_only.sql",
      "utf-8",
    );

    return rollback.slice(
      rollback.indexOf("LOCK TABLE"),
      rollback.indexOf("CREATE OR REPLACE FUNCTION"),
    );
  };

  const refusal = async () => {
    try {
      await own.query(body());

      return null;
    } catch (error) {
      return error instanceof Error ? error.message : "";
    }
  };

  it("may happen while every outcome is one the earlier version knows", async () => {
    await own.query(`insert into public.imports_migration_imports values ('done'), ('draft');
      insert into public.imports_migration_row_outcomes values ('added', null), ('not_added', 'owner_refused')`);

    await expect(refusal()).resolves.toBeNull();
  });

  it("is refused while an import runs", async () => {
    await own.query(
      "insert into public.imports_migration_imports values ('importing')",
    );
    await expect(refusal()).resolves.toContain("runs or is paused");
  });

  it.each([
    ["filled_in", null],
    ["not_filled_in", "email_taken"],
    ["kept", null],
    ["added", "row_unfinished"],
  ])(
    "is refused over an outcome %s with reason %s",
    async (outcome, reason) => {
      await own.query(
        "insert into public.imports_migration_row_outcomes values ($1, $2)",
        [outcome, reason],
      );
      await expect(refusal()).resolves.toContain("already in Asym");
    },
  );
});
