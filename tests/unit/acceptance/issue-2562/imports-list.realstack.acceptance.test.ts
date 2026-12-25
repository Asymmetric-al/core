import { randomUUID } from "node:crypto";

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

import { LISTED_KINDS } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { addMember, callAs } from "../issue-2557/real-world";
import type { Member } from "../issue-2557/real-world";
import type { Arguments } from "../issue-2552/harness";
import { FILE_NAME, listRealWorld } from "./list-real-world";
import { describeImportsList } from "./list-scenarios";
import { STATUS_NEEDS_ATTENTION } from "./list-world";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const SIGNATURE =
  "read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer)";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2562: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2562 the Imports list on a real database", () => {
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

  const list = async (
    member: Member | string,
    tenant: string,
    changes: Arguments = {},
  ) =>
    await callAs(db, member, "read_data_imports", {
      p_tenant_id: tenant,
      p_needs_attention: false,
      p_kind: null,
      p_status: null,
      p_started_by: null,
      p_from: null,
      p_to: null,
      p_page: 1,
      p_page_size: 20,
      ...changes,
    });

  describeImportsList(async () => await listRealWorld(db));

  it("has a decision for every kind an import can have", async () => {
    const { rows } = await db.query(
      `select pg_get_constraintdef(oid) as definition from pg_constraint
        where conrelid = 'public.imports_migration_imports'::regclass
          and conname = 'imports_migration_imports_kind_check'`,
    );

    const [{ definition }] = z
      .tuple([z.object({ definition: z.string() })])
      .parse(rows);

    const kinds = [...definition.matchAll(/'([a-z_]+)'/g)].map(
      ([, kind]) => kind,
    );

    expect(kinds).toContain("people_import");
    expect(LISTED_KINDS).toEqual(expect.arrayContaining(kinds));
  });

  it("has a decision about attention for every status an import can have", async () => {
    const { rows } = await db.query(
      `select pg_get_constraintdef(oid) as definition from pg_constraint
        where conrelid = 'public.imports_migration_imports'::regclass
          and conname = 'imports_migration_imports_status_check'`,
    );

    const [{ definition }] = z
      .tuple([z.object({ definition: z.string() })])
      .parse(rows);

    expect(
      [...definition.matchAll(/'([a-z_]+)'/g)].map(([, status]) => status),
    ).toEqual(Object.keys(STATUS_NEEDS_ATTENTION));
  });

  it("offers the people by name, whatever their IDs are", async () => {
    const { world, seed, starter } = await listRealWorld(db);
    await seed({}, { by: "colleague" }, { by: "unnamed" });

    const byId = (["staff", "colleague", "unnamed"] as const)
      .map((by) => starter(by))
      .toSorted();

    const given = ["cy Third", "Bo Second", "Ana First"];

    for (const [index, id] of byId.entries()) {
      await db.query(
        "update public.profiles set display_name = $2 where user_id = $1",
        [id, given[index]],
      );
    }

    await expect(list(world.staffOf(world.A), world.A)).resolves.toMatchObject({
      data: { people: given.toReversed().map((name) => ({ name })) },
    });
  });

  it("refuses every caller who is no live administrator of this ministry", async () => {
    const { world, seed } = await listRealWorld(db);
    await seed({});
    const { A, B } = world;

    const refused = [
      [world.staffOf(B), A],
      [await addMember(db, A), A],
      [await addMember(db, A, { admin: true, active: false }), A],
      [await addMember(db, A, { kind: "donor" }), A],
      [world.operatorId, A],
    ] as const;

    for (const [member, tenant] of refused) {
      await expect(list(member, tenant)).resolves.toMatchObject({
        code: "42501",
      });
    }

    await expect(list(world.staffOf(A), A)).resolves.toMatchObject({
      data: { total: 1 },
    });
  });

  it("answers a colleague of another ministry and an unknown person alike", async () => {
    const { world, seed } = await listRealWorld(db);
    await seed({}, { tenant: "B" });
    const { A, B } = world;

    const [foreign, unknown] = [
      await list(world.staffOf(A), A, {
        p_started_by: world.staffOf(B).user,
      }),
      await list(world.staffOf(A), A, { p_started_by: randomUUID() }),
    ];

    expect(foreign).toEqual(unknown);
    expect(JSON.stringify(foreign)).not.toContain(B);
  });

  it("gives the file name to nobody, whatever is asked", async () => {
    const { world, seed } = await listRealWorld(db);
    await seed({ status: "done", rows: 2, added: 2 });
    const { A } = world;

    for (const word of [FILE_NAME, "Reyes"]) {
      const answer = await list(world.staffOf(A), A, {
        p_kind: word,
        p_status: word,
      });

      expect(answer).toMatchObject({ data: { any: true, total: 0 } });
      expect(JSON.stringify(answer)).not.toContain(FILE_NAME);
    }

    expect(JSON.stringify(await list(world.staffOf(A), A))).not.toContain(
      FILE_NAME,
    );
  });

  it("counts an import that waits for its first plan as being checked", async () => {
    const { world, seed } = await listRealWorld(db);
    await seed({ status: "ready_to_review" });
    const { A } = world;

    await expect(
      list(world.staffOf(A), A, { p_status: "checking_file" }),
    ).resolves.toMatchObject({
      data: { total: 1, statuses: ["checking_file"] },
    });
  });

  it.each<Arguments>([
    { p_page: 0 },
    { p_page: null },
    { p_page_size: 0 },
    { p_page_size: 101 },
    { p_page_size: null },
    { p_needs_attention: null },
  ])("refuses a page it can't read: %o", async (changes) => {
    const { world } = await listRealWorld(db);

    await expect(
      list(world.staffOf(world.A), world.A, changes),
    ).resolves.toMatchObject({
      code: "22023",
    });
  });

  it("is owned by the guard, and only signed-in callers may run it", async () => {
    const { rows } = await db.query(
      `select p.oid::regprocedure::text as name, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer,
              array(select r from unnest(array['anon', 'authenticated', 'service_role']) as r
                     where has_function_privilege(r, p.oid, 'execute')) as callers
         from pg_proc as p
        where p.oid in (to_regprocedure($1), to_regprocedure($2))
        order by p.prosecdef`,
      [`public.${SIGNATURE}`, `tenant_guard.${SIGNATURE}`],
    );

    expect(rows).toMatchObject([
      { owner: "postgres", definer: false, callers: ["authenticated"] },
      { owner: "tenant_guard", definer: true, callers: ["authenticated"] },
    ]);
  });

  it("leaves the table itself closed to the caller", async () => {
    const { world, seed } = await listRealWorld(db);
    await seed({});

    await db.query("savepoint closed");
    await db.query("set local role authenticated");

    await expect(
      db.query("select id from public.imports_migration_imports"),
    ).rejects.toMatchObject({ code: "42501" });

    await db.query("rollback to savepoint closed");
    await expect(list(world.staffOf(world.A), world.A)).resolves.toHaveProperty(
      "data",
    );
  });
});
