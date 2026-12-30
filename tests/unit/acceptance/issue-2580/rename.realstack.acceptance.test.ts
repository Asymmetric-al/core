import { randomUUID } from "node:crypto";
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
import { z } from "zod";

import {
  DATA_TOOLS_KEYS,
  keysOfLevel,
} from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { giveImportRights } from "../issue-2543/import-rights";
import { IMPORT_NAME } from "../issue-2545/harness";
import {
  saved,
  stage,
  start,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { confirmedImport } from "../issue-2557/job-scenarios";
import {
  addMember,
  callAs,
  codeOf,
  committedRows,
  inOrder,
  linkRecord,
  realWorld,
  RECORDS,
  removeWorld,
} from "../issue-2557/real-world";
import type { Member, RealWorld, Step } from "../issue-2557/real-world";
import { asked, describeRename, viewOf } from "./rename-scenarios";
import { EVERY_UNSEEN_SIGN } from "./unseen-signs";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const IMPORTS = "public.imports_migration_imports";
const ACTIVITY = "public.imports_migration_import_activity";
const MANAGE = keysOfLevel("manage");

const stateSchema = z.array(z.object({ status: z.string(), kept: z.json() }));
const rowsSchema = z.array(z.object({ rows: z.json() }));

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2580: the migrate job supplies the admin database URL for a new name",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2580 a new name on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const first = new pg.Client({ connectionString: ADMIN_URL });
  const second = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  const counted: Record<string, number>[] = [];

  const makeWorld = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);

    return world;
  };

  beforeAll(async () => {
    await Promise.all([db.connect(), first.connect(), second.connect()]);
  });

  beforeEach(async () => {
    counted.push(await committedRows(db));
  });

  afterEach(async () => {
    await Promise.all(
      [db, first, second].map(async (client) => await client.query("rollback")),
    );

    for (const world of worlds.splice(0)) {
      await removeWorld(db, world);
    }

    const left = await committedRows(db);

    if (!isDeepStrictEqual(left, counted.at(-1))) {
      throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
    }
  });

  afterAll(async () => {
    await Promise.all([db.end(), first.end(), second.end()]);
  });

  describeRename("the shared scenarios", makeWorld);

  const setting = async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    s.permissions.grantLevel(world.personOf(world.A), "manage", {
      tenantId: world.A,
    });

    return { world, s, member: world.staffOf(world.A) };
  };

  const committed = async (step: Step) => {
    await db.query("begin");
    const answer = await step(db);
    await db.query("commit");

    return answer;
  };

  const give =
    (
      member: Member,
      importId: string,
      changes: Readonly<Record<string, string | number | null>> = {},
    ): Step =>
    async (client) =>
      await callAs(client, member, "rename_data_import", {
        p_tenant_id: member.tenant,
        p_operation_id: randomUUID(),
        p_import_id: importId,
        p_expected_name_version: 0,
        p_name: IMPORT_NAME,
        ...changes,
      });

  const named = (outcome: string, name: string) => ({
    data: { outcome, import: { name } },
  });

  const restOf = async (importId: string) => {
    const { rows } = await db.query(
      `select status, to_jsonb(i) - 'name' as kept from ${IMPORTS} i where id = $1`,
      [importId],
    );

    const others = [];

    for (const table of [
      ...RECORDS.filter((name) => name !== IMPORTS && name !== ACTIVITY),
      "public.workflow_dispatch_requests",
      "public.audit_logs",
    ]) {
      const found = await db.query(
        `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]') as rows from ${table} t`,
      );

      others.push(rowsSchema.parse(found.rows));
    }

    return { import: stateSchema.parse(rows), others };
  };

  describe("everything else of the import", () => {
    const states: [string, (s: Stage, world: RealWorld) => Promise<string>][] =
      [
        ["draft", async (s) => (await start(s)).id],
        [
          "checking_file",
          async (s) => {
            const mapped = await toColumns(s);

            const columns = saved(
              await s.commands.confirmColumns(s.caller(), {
                ...target(mapped),
                columns: [
                  { column: 1, field: "first_name" },
                  { column: 2, field: "last_name" },
                  { column: 3, field: "email" },
                  { column: 4, field: null, reason: "not_needed" },
                ],
              }),
            );

            return (await startCheck(s, target(columns))).id;
          },
        ],
        ["ready_to_review", async (s) => (await toReview(s)).id],
        ["importing", async (_s, world) => (await confirmedImport(world)).id],
        [
          "stopped",
          async (_s, world) => {
            const { id, commands, caller } = await confirmedImport(world);
            saved(
              await commands.end(caller(), {
                operationId: randomUUID(),
                importId: id,
                wish: "cancel",
              }),
            );

            return id;
          },
        ],
        [
          "done",
          async (_s, world) => {
            const importing = await confirmedImport(world);
            await importing.start();
            await importing.drain();

            return importing.id;
          },
        ],
      ];

    it.each(states)(
      "stays to the byte while the import is %s, and nothing new is asked for",
      async (status, reach) => {
        const { s, world } = await setting();
        const id = await reach(s, world);
        const before = await restOf(id);
        expect(before.import).toMatchObject([{ status }]);

        saved(await s.commands.rename(s.caller(), asked(id, IMPORT_NAME)));

        await expect(viewOf(s, id)).resolves.toMatchObject({
          name: IMPORT_NAME,
        });
        await expect(restOf(id)).resolves.toEqual(before);
      },
    );
  });

  describe("two at the same moment", () => {
    it("keeps the first name and tells the second person that it changed", async () => {
      const { s, member } = await setting();
      const { id } = await start(s);

      await expect(
        inOrder(
          { first, second, watcher: db },
          give(member, id),
          give(member, id, { p_name: "Autumn letter" }),
        ),
      ).resolves.toMatchObject([
        named("recorded", IMPORT_NAME),
        { data: { outcome: "changed_elsewhere" } },
      ]);
      await expect(viewOf(s, id)).resolves.toMatchObject({
        name: IMPORT_NAME,
        rename: { version: 1 },
      });
    });

    it("answers one operation sent twice alike, with one record", async () => {
      const { world, s, member } = await setting();
      const { id } = await start(s);
      const same = give(member, id, { p_operation_id: randomUUID() });

      await expect(
        inOrder({ first, second, watcher: db }, same, same),
      ).resolves.toMatchObject([
        named("recorded", IMPORT_NAME),
        named("existing", IMPORT_NAME),
      ]);
      await expect(world.activity(id)).resolves.toHaveLength(1);
    });

    it("refuses a person whose assignment ended while the request waited", async () => {
      const { world, s, member } = await setting();
      const { id, name } = await start(s);

      const [, late] = await inOrder(
        { first, second, watcher: db },
        async (client) => {
          await client.query(
            "update authz.memberships set is_active = false where id = $1",
            [member.assignment],
          );

          return { data: null };
        },
        give(member, id),
      );

      expect(late).toMatchObject({ code: "42501" });
      await expect(world.activity(id)).resolves.toEqual([]);

      const { rows } = await db.query(
        `select name from ${IMPORTS} where id = $1`,
        [id],
      );

      expect(rows).toEqual([{ name }]);
    });
  });

  describe("who may give a name", () => {
    const without = (missing: DataToolsKey) =>
      DATA_TOOLS_KEYS.filter((key) => key !== missing);

    it.each<{ who: string; rights: DataToolsKey[] }>([
      { who: "View", rights: ["imports.view"] },
      { who: "Prepare alone", rights: ["imports.prepare"] },
      { who: "Run alone", rights: ["imports.run"] },
      ...MANAGE.map((key) => ({ who: `all but ${key}`, rights: without(key) })),
    ])("refuses $who in the database itself", async ({ rights }) => {
      const { world, s } = await setting();
      const { id } = await start(s);
      await db.query("begin");
      const person = await addMember(db, world.A);
      await giveImportRights(db, person.user, world.A, rights);
      const before = await world.recorded();

      await expect(give(person, id)(db)).resolves.toMatchObject({
        code: "42501",
      });
      await expect(world.recorded()).resolves.toEqual(before);
    });

    it("takes a name from Manage, and finds no import of another ministry", async () => {
      const { world, s } = await setting();
      const { id } = await start(s);
      await db.query("begin");
      const manager = await addMember(db, world.A);
      await giveImportRights(db, manager.user, world.A, MANAGE);
      const stranger = await addMember(db, world.B);
      await giveImportRights(db, stranger.user, world.B, MANAGE);

      for (const importId of [id, randomUUID()]) {
        await expect(give(stranger, importId)(db)).resolves.toEqual({
          data: { outcome: "not_found" },
        });
      }

      await expect(
        give({ ...stranger, tenant: world.A }, id)(db),
      ).resolves.toMatchObject({ code: "42501" });
      await expect(give(manager, id)(db)).resolves.toMatchObject(
        named("recorded", IMPORT_NAME),
      );
    });

    it("opens the command to signed-in people, its record to nobody", async () => {
      const { rows } = await db.query(
        `select n.nspname || '.' || p.proname as name, p.prosecdef as definer,
                pg_get_userbyid(p.proowner) as owner,
                array(select r from unnest(array['anon', 'authenticated', 'service_role', 'tenant_guard']) r
                       where has_function_privilege(r, p.oid, 'execute')) as callers
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where p.proname in ('rename_data_import', 'import_last_rename')
          order by n.nspname, p.proname`,
      );

      expect(rows).toEqual([
        {
          name: "public.rename_data_import",
          definer: false,
          owner: "postgres",
          callers: ["authenticated"],
        },
        {
          name: "tenant_guard.import_last_rename",
          definer: false,
          owner: "postgres",
          callers: ["tenant_guard"],
        },
        {
          name: "tenant_guard.rename_data_import",
          definer: true,
          owner: "tenant_guard",
          callers: ["authenticated", "tenant_guard"],
        },
      ]);

      for (const role of ["anon", "authenticated", "service_role"]) {
        await db.query("begin");
        await db.query(`set local role ${role}`);
        await expect(
          db.query(`select from ${ACTIVITY}`),
          role,
        ).rejects.toMatchObject({ code: "42501" });
        await db.query("rollback");
      }
    });
  });

  describe("what the database says and stores", () => {
    it.each([
      ["200 signs and one more", `${IMPORT_NAME} ${"x".repeat(200)}`],
      ["a space before it", ` ${IMPORT_NAME}`],
      ["a line end", `${IMPORT_NAME}\nof May`],
      ["a turned direction", `${IMPORT_NAME}\u202E`],
    ])("refuses %s without repeating it", async (_name, given) => {
      const { world, s, member } = await setting();
      const { id } = await start(s);
      await db.query("begin");
      const before = await world.recorded();

      await expect(give(member, id, { p_name: given })(db)).resolves.toEqual({
        code: "22023",
        message: "imports: this name cannot be stored",
      });
      await expect(world.recorded()).resolves.toEqual(before);
    });

    it.each([
      ["nothing", null],
      ["an empty text", ""],
      ["spaces", "  "],
      ["two signs nobody sees", "\u200B\u00A0"],
      ["every sign that shows nothing", EVERY_UNSEEN_SIGN],
    ])(
      "needs a name from a direct call, and %s is none",
      async (_name, given) => {
        const { s, member } = await setting();
        const { id } = await start(s);

        await expect(
          committed(give(member, id, { p_name: given })),
        ).resolves.toEqual({ data: { outcome: "name_needed" } });
      },
    );

    it("records identifiers alone, and keeps what it recorded", async () => {
      const { s, member } = await setting();
      const { id, name } = await start(s);
      const request = asked(id, IMPORT_NAME);
      saved(await s.commands.rename(s.caller(), request));

      const { rows } = await db.query(
        `select to_jsonb(a) - 'recorded_at' as stored from ${ACTIVITY} a where import_id = $1`,
        [id],
      );

      expect(rows).toEqual([
        {
          stored: {
            tenant_id: member.tenant,
            environment: expect.stringMatching(
              /^(?:production|preview)$/,
            ) as unknown,
            import_id: id,
            sequence: 1,
            operation_id: request.operationId,
            activity: "renamed",
            actor_id: member.user,
            import_revision: null,
            retention_class: "run_evidence",
          },
        },
      ]);

      const { others } = await restOf(id);
      const elsewhere = JSON.stringify([rows, others]);
      expect(elsewhere).not.toContain(IMPORT_NAME);
      expect(elsewhere).not.toContain(name);

      for (const change of [
        `update ${ACTIVITY} set sequence = 2`,
        `delete from ${ACTIVITY}`,
        `truncate ${ACTIVITY}`,
      ]) {
        await db.query("begin");
        const refusal = await db.query(change).catch(codeOf);
        await db.query("rollback");
        expect(refusal, change).toBe("23514");
      }
    });
  });

  it("names who renamed the import and who started it apart, and holds a protected person's name back", async () => {
    const { world, s, member } = await setting();
    const { id } = await start(s);
    await db.query("begin");
    const colleague = await addMember(db, world.A);
    await giveImportRights(db, colleague.user, world.A, MANAGE);

    for (const [user, name] of [
      [member.user, "Grace Field"],
      [colleague.user, "Bo Lindqvist"],
    ]) {
      await db.query(
        "update public.profiles set display_name = $2 where user_id = $1",
        [user, name],
      );
    }

    await expect(give(colleague, id)(db)).resolves.toMatchObject(
      named("recorded", IMPORT_NAME),
    );

    const reads = async () => {
      const page = { p_tenant_id: member.tenant, p_import_id: id };

      const list = await callAs(db, member, "read_data_imports", {
        p_tenant_id: member.tenant,
        p_needs_attention: false,
        p_kind: null,
        p_status: null,
        p_started_by: null,
        p_from: null,
        p_to: null,
        p_page: 1,
        p_page_size: 20,
      });

      return [await callAs(db, member, "read_data_import", page), list];
    };

    const shown = (renamed: string | null) => {
      const both = {
        started_by_name: "Grace Field",
        last_rename: { version: 1, renamed_by_name: renamed },
      };

      return [{ data: both }, { data: { imports: [both] } }];
    };

    await expect(reads()).resolves.toMatchObject(shown("Bo Lindqvist"));
    await linkRecord(db, world.A, colleague.user, "restricted");
    await expect(reads()).resolves.toMatchObject(shown(null));
  });
});
