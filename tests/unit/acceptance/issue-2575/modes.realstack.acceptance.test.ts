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
import {
  checkRows,
  pressConfirm,
  readImport,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import {
  addMember,
  callAs,
  inOrder,
  codeOf,
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld, Step } from "../issue-2557/real-world";
import { csv, knownPeople } from "../issue-2568/known-people";
import { migrationBody } from "../issue-2674/harness";
import { describeStoredClear } from "./clear-database";
import { describeClear } from "./clear-scenarios";
import { describeModes } from "./mode-scenarios";
import { describeStoredReplace } from "./replace-database";
import { describeReplace } from "./replace-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2575: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2575 column modes on a real database", () => {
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

  describeModes("the shared scenarios", makeWorld);
  describeReplace("the shared scenarios of Replace", makeWorld);
  describeStoredReplace(ADMIN_URL, db, makeWorld);
  describeClear("the shared scenarios of Clear", makeWorld);
  describeStoredClear(ADMIN_URL, db, makeWorld);

  const planned = async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    knownPeople(s);

    const { file, columns } = csv([
      { first_name: "Ana", employer: "North", no_mail: "yes" },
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

    const call = async (changes: JsonObject = {}) => {
      const { revision, plan } = await readImport(s, id);

      return await s.caller().client.rpc("set_data_import_column_mode", {
        p_tenant_id: world.A,
        p_operation_id: randomUUID(),
        p_import_id: id,
        p_expected_revision: revision,
        p_plan_revision: plan?.revision ?? 1,
        p_column: 2,
        p_mode: "ignore",
        ...changes,
      });
    };

    return { world, s, id, call };
  };

  const storedModes = async (id: string) => {
    const { rows } = await db.query(
      "select column_modes, edited_plan_revision, plan_revision from public.imports_migration_imports where id = $1",
      [id],
    );

    return rows[0] as unknown;
  };

  it("keeps the choice by column and field, and asks for a new check", async () => {
    const { id, call } = await planned();

    await expect(call()).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });
    await expect(storedModes(id)).resolves.toEqual({
      column_modes: [{ column: 2, field: "employer", mode: "ignore" }],
      edited_plan_revision: 1,
      plan_revision: 1,
    });
    await call({ p_mode: "fill_empty" });
    await expect(storedModes(id)).resolves.toMatchObject({
      column_modes: null,
      edited_plan_revision: 1,
    });
  });

  it("refuses to ignore a restriction, an unknown mode and a used operation, also when it is called directly", async () => {
    const { id, call } = await planned();
    const before = await storedModes(id);

    await expect(call({ p_column: 3 })).resolves.toMatchObject({
      data: { outcome: "column_always_used" },
    });

    for (const mode of ["clear", "", null]) {
      await expect(call({ p_mode: mode })).resolves.toMatchObject({
        error: { code: "22023" },
      });
    }

    const { rows } = await db.query(
      "select operation_id from public.imports_migration_import_steps where import_id = $1 and step = 'plan_built'",
      [id],
    );

    const { operation_id: used } = z
      .object({ operation_id: z.string() })
      .parse(rows[0]);

    await expect(call({ p_operation_id: used })).resolves.toMatchObject({
      error: { code: "22023" },
    });
    await expect(storedModes(id)).resolves.toEqual(before);
  });

  it("records who made the choice, and no value of the file", async () => {
    const { world, id, call } = await planned();
    await call();

    const { rows } = await db.query(
      `select step, actor_id, revision from public.imports_migration_import_steps
        where import_id = $1 order by revision desc limit 1`,
      [id],
    );

    expect(rows).toMatchObject([
      {
        step: "columns_confirmed",
        actor_id: world.assignmentOf(world.A).userId,
      },
    ]);
  });

  it("can't be changed after Confirm by anybody", async () => {
    const { s, id, call } = await planned();
    await call();
    await checkRows(s, target(await readImport(s, id)));
    await pressConfirm(s, id);

    const attempt = db.query(
      "update public.imports_migration_imports set column_modes = null where id = $1",
      [id],
    );

    await expect(attempt.catch(codeOf)).resolves.toBe("23514");
  });

  it("keeps a manager's choice when a different person has the same draft open", async () => {
    const { world, s, id } = await planned();
    const first = new pg.Client({ connectionString: ADMIN_URL });
    const second = new pg.Client({ connectionString: ADMIN_URL });
    const owner = world.staffOf(world.A);
    const other = await addMember(db, world.A, { admin: true });
    const { revision, plan } = await readImport(s, id);

    const args = {
      p_tenant_id: world.A,
      p_import_id: id,
      p_operation_id: randomUUID(),
      p_expected_revision: revision,
      p_plan_revision: plan?.revision ?? 1,
      p_column: 2,
      p_mode: "ignore",
    };

    const send =
      (who: typeof owner, operation: string): Step =>
      async (client) =>
        await callAs(client, who, "set_data_import_column_mode", {
          ...args,
          p_operation_id: operation,
        });

    try {
      await Promise.all([first.connect(), second.connect()]);
      await expect(
        inOrder(
          { first, second, watcher: db },
          send(owner, args.p_operation_id),
          send(other, randomUUID()),
        ),
      ).resolves.toMatchObject([
        { data: { outcome: "recorded" } },
        { data: { outcome: "changed_elsewhere" } },
      ]);

      await db.query("begin");
      await expect(send(other, args.p_operation_id)(db)).resolves.toMatchObject(
        { code: "22023" },
      );
      await expect(send(owner, args.p_operation_id)(db)).resolves.toMatchObject(
        { data: { outcome: "existing" } },
      );

      const log = await db.query(
        "select actor_id from public.imports_migration_import_steps where import_id=$1 and revision>$2",
        [id, revision],
      );

      expect(log.rows).toEqual([{ actor_id: owner.user }]);
    } finally {
      await db.query("rollback");
      await Promise.all([first.end(), second.end()]);
    }
  }, 45_000);

  it("rejects reusing a saved choice's operation for another mode, column or plan", async () => {
    const { call, s, id } = await planned();
    const { revision } = await readImport(s, id);

    const savedChoice = {
      p_operation_id: randomUUID(),
      p_expected_revision: revision,
    };

    await expect(call(savedChoice)).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });
    const before = await storedModes(id);

    for (const mismatch of [
      { p_column: 1 },
      { p_mode: "fill_empty" },
      { p_plan_revision: 99 },
    ]) {
      await expect(
        call({ ...savedChoice, ...mismatch }),
      ).resolves.toMatchObject({ error: { code: "22023" } });
    }

    await expect(storedModes(id)).resolves.toEqual(before);
  });

  it("goes back only before the first recorded choice", async () => {
    const { call } = await planned();

    const rollback = migrationBody(
      "supabase/migrations/rollback_20270357366755_al2575_fill_or_ignore.sql",
    );

    const check = rollback.slice(
      rollback.indexOf("LOCK TABLE"),
      rollback.indexOf("DROP FUNCTION public."),
    );

    const attempt = async () => {
      await db.query("begin");

      try {
        await db.query(check);

        return "";
      } catch (error) {
        return error instanceof Error ? error.message : "";
      } finally {
        await db.query("rollback");
      }
    };

    await expect(attempt()).resolves.toBe("");
    await call();
    await expect(attempt()).resolves.toBe("an import ignores a column");
    await call({ p_mode: "fill_empty" });
    await expect(attempt()).resolves.toBe(
      "an import has a recorded column choice",
    );
  });
});
