import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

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

import type { JsonObject } from "@asym/database/types";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { giveImportRights } from "../issue-2543/import-rights";
import { asServiceWithin } from "../issue-2547/database-world";
import { stage, turnOn } from "../issue-2557/harness";
import { confirmedImport } from "../issue-2557/job-scenarios";
import {
  addMember,
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { Member, RealWorld } from "../issue-2557/real-world";
import { describeImportPeople, peopleIn } from "./people-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const OUTCOMES = "public.imports_migration_row_outcomes";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2580: the migrate job supplies the admin database URL for the people of an import",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "#2580 the people of an import on a real database",
  () => {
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

    describeImportPeople("the shared scenarios", makeWorld);

    const ended = async () => {
      const world = await makeWorld();
      await turnOn(world);
      const importing = await confirmedImport(world);
      await importing.start();
      await importing.drain();

      return { world, s: stage(world), id: importing.id };
    };

    const reads = async (
      { user, assignment = "" }: Member,
      importId: string,
      page: JsonObject = {},
    ) => {
      await db.query("select set_config('app.current_tenant_id', '', true)");

      return await asServiceWithin(db, "read_import_people", {
        p_membership_id: assignment,
        p_actor_user_id: user,
        p_import_id: importId,
        p_after: null,
        p_limit: 1000,
        ...page,
      });
    };

    const addPeople = async (importId: string, count: number) => {
      await db.query(
        `insert into ${OUTCOMES}
         select (jsonb_populate_record(o, jsonb_build_object(
                  'row_number', 1000 + n, 'outcome', 'added', 'reason_code', null,
                  'changed_record_id', null, 'saved_with_kept', false,
                  'added_record_id', gen_random_uuid()))).*
           from ${OUTCOMES} o, generate_series(1, $2::integer) n
          where o.import_id = $1
            and o.row_number = (select min(row_number) from ${OUTCOMES} where import_id = $1)`,
        [importId, count],
      );
    };

    it("hands out more than a thousand people page by page, each once", async () => {
      const { s, id } = await ended();
      const before = await peopleIn(s, id);
      await addPeople(id, 2300);

      const people = await peopleIn(s, id);
      expect(people).toHaveLength(before.length + 2300);
      expect(people).toEqual([...new Set(people)].toSorted());
      expect(people).toEqual(expect.arrayContaining(before));
    });

    it("gives at most a thousand people and at least one", async () => {
      const { world, id } = await ended();
      await db.query("begin");
      await addPeople(id, 1200);
      const member = world.staffOf(world.A);

      for (const [limit, count] of [
        [5000, 1000],
        [2, 2],
        [0, 1],
      ]) {
        const answer = await reads(member, id, { p_limit: limit });
        expect(answer).toMatchObject({ data: { outcome: "found" } });
        expect(answer).toHaveProperty("data.people.length", count);
      }
    });

    it("answers alike for an unknown import and one of another ministry", async () => {
      const { world, id } = await ended();
      await db.query("begin");
      const viewer = await addMember(db, world.A);
      await giveImportRights(db, viewer.user, world.A, ["imports.view"]);
      const stranger = await addMember(db, world.B);
      await giveImportRights(db, stranger.user, world.B, ["imports.view"]);

      await expect(reads(viewer, id)).resolves.toMatchObject({
        data: { outcome: "found", tenant_id: world.A },
      });
      await expect(reads(viewer, randomUUID())).resolves.toEqual({
        data: { outcome: "not_found" },
      });
      await expect(reads(stranger, id)).resolves.toEqual({
        data: { outcome: "not_found" },
      });
    });

    it("refuses an unknown assignment, someone else's and one without Data Tools", async () => {
      const { world, id } = await ended();
      await db.query("begin");
      const nobody = await addMember(db, world.A);
      const member = world.staffOf(world.A);

      for (const asking of [
        nobody,
        { ...member, assignment: randomUUID() },
        { ...member, user: nobody.user },
      ]) {
        await expect(reads(asking, id)).resolves.toMatchObject({
          code: "42501",
        });
      }
    });

    it("keeps the list of changed people when the step is taken back", async () => {
      const down = readFileSync(
        "supabase/migrations/rollback_20270357366870_al2584_results.sql",
        "utf-8",
      );

      const guard = down.slice(
        down.indexOf("LOCK TABLE public."),
        down.indexOf("END;\n$$;") + 8,
      );

      const { id } = await ended();
      await db.query("begin");
      await expect(db.query(guard)).resolves.toHaveLength(2);
      await db.query(
        `insert into ${OUTCOMES}
         select (jsonb_populate_record(o, jsonb_build_object(
                  'row_number', 1000, 'outcome', 'filled_in', 'reason_code', null,
                  'saved_with_kept', false, 'added_record_id', null,
                  'changed_record_id', gen_random_uuid()))).*
           from ${OUTCOMES} o where import_id = $1 limit 1`,
        [id],
      );
      await expect(db.query(guard)).rejects.toMatchObject({
        code: "55000",
        message: "imports: the people an import changed are still listed",
      });
    });

    it("opens the read to the server alone", async () => {
      const { rows } = await db.query(
        `select n.nspname || '.' || p.proname as name, p.prosecdef as definer,
                pg_get_userbyid(p.proowner) as owner,
                array(select r from unnest(array['anon', 'authenticated', 'service_role', 'tenant_guard']) r
                       where has_function_privilege(r, p.oid, 'execute')) as callers
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where p.proname in ('read_import_people', 'import_people_saved')
          order by n.nspname, p.proname`,
      );

      expect(rows).toEqual([
        {
          name: "public.read_import_people",
          definer: false,
          owner: "postgres",
          callers: ["service_role"],
        },
        {
          name: "tenant_guard.import_people_saved",
          definer: false,
          owner: "postgres",
          callers: ["tenant_guard"],
        },
        {
          name: "tenant_guard.read_import_people",
          definer: true,
          owner: "tenant_guard",
          callers: ["service_role", "tenant_guard"],
        },
      ]);
    });

    it.each([
      { outcome: "added", reason: null, kept: false },
      { outcome: "not_added", reason: "email_taken", kept: false },
      { outcome: "kept", reason: null, kept: false },
      { outcome: "not_filled_in", reason: "changed_since_check", kept: false },
      { outcome: "not_filled_in", reason: null, kept: false },
    ])(
      "stores no changed person for $outcome with the code $reason",
      async ({ outcome, reason, kept }) => {
        const { id } = await ended();
        await db.query("begin");

        await expect(
          db.query(
            `insert into ${OUTCOMES}
             select (jsonb_populate_record(o, jsonb_build_object(
                      'row_number', 1000, 'outcome', $2::text, 'reason_code', $3::text,
                      'saved_with_kept', $4::boolean, 'changed_record_id', gen_random_uuid(),
                      'added_record_id', case when $2 = 'added' then gen_random_uuid() end))).*
               from ${OUTCOMES} o where import_id = $1 limit 1`,
            [id, outcome, reason, kept],
          ),
        ).rejects.toMatchObject({ code: "23514" });
      },
    );
  },
);
