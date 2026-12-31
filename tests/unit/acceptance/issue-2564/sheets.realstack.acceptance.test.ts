import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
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

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { asServiceWithin } from "../issue-2547/database-world";
import type { Arguments } from "../issue-2552/harness";
import { holding, holdOf } from "../issue-2555/hold-world";
import { storageDouble } from "../issue-2555/storage-double";
import { age, answersOf, logOf, sweeping } from "../issue-2555/sweep-world";
import { saved, stage, turnOn, upload } from "../issue-2557/harness";
import {
  addMember,
  callAs,
  codeOf,
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { Member, RealWorld } from "../issue-2557/real-world";
import { stepsAfter } from "../issue-2674/harness";
import {
  fileOf,
  LISTED,
  nameSheetRow,
  readSheet,
  THREE_SHEETS,
  uploadWorkbook,
} from "./harness";
import { describeSheets } from "./sheet-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const UPLOADS = "public.imports_migration_uploads";
const MAPPINGS = "public.imports_migration_mapping_versions";
const FORWARD = "20270357366678_al2564_xlsx_files.sql";

const migration = (name: string) =>
  readFileSync(
    path.resolve(import.meta.dirname, "../../../../supabase/migrations", name),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const rowSchema = z.object({ row: z.record(z.string(), z.json()) });

const asked = async (
  client: pg.Client,
  member: Member,
  name: string,
  args: Arguments,
) => {
  const answer = await callAs(client, member, name, {
    p_tenant_id: member.tenant,
    ...args,
  });

  return z
    .looseObject({ outcome: z.string() })
    .parse(
      "code" in answer
        ? { outcome: `${answer.code} ${answer.message}` }
        : answer.data,
    );
};

const committed = async (
  client: pg.Client,
  member: Member,
  name: string,
  args: Arguments,
) => {
  await client.query("begin");
  const answer = await asked(client, member, name, args);
  await client.query("commit");

  return answer;
};

const COLUMNS = [
  { ordinal: 1, field: null },
  { ordinal: 2, field: null },
  { ordinal: 3, field: null },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2564: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2564 Excel files on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const first = new pg.Client({ connectionString: ADMIN_URL });
  const second = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  let before: Record<string, number> = {};

  beforeAll(async () => {
    await Promise.all([db.connect(), first.connect(), second.connect()]);
  });

  beforeEach(async () => {
    before = await committedRows(db);
  });

  afterEach(async () => {
    await Promise.all([first.query("rollback"), second.query("rollback")]);

    for (const world of worlds.splice(0)) {
      await removeWorld(db, world);
    }

    const left = await committedRows(db);

    if (!isDeepStrictEqual(left, before)) {
      throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
    }
  });

  afterAll(async () => {
    await Promise.all([db.end(), first.end(), second.end()]);
  });

  const makeWorld = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);

    return world;
  };

  describeSheets("the shared scenarios", makeWorld);

  const chosen = async () => {
    const world = await makeWorld();
    await turnOn(world);
    await turnOn(world, world.B);
    const s = stage(world);

    const record = saved(
      await readSheet(s, await uploadWorkbook(s, THREE_SHEETS), 3),
    );

    return { world, s, record, member: world.staffOf(world.A) };
  };

  const rowOf = async (sql: string, id: string) => {
    const { rows } = await db.query(sql, [id]);

    return rowSchema.parse(rows[0]).row;
  };

  const uploadRow = async (id: string) =>
    await rowOf(
      `select to_jsonb(u) as row from ${UPLOADS} u where u.id = $1`,
      id,
    );

  const undone = async (work: () => Promise<void>) => {
    await db.query("begin");

    try {
      await work();
    } finally {
      await db.query("rollback");
    }
  };

  const refusalOf = async (sql: string, values: unknown[] = []) => {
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

  it("keeps the shapes of a text file and of an Excel file apart", async () => {
    const { s, record } = await chosen();
    const file = record.file?.id ?? "";

    const text = saved(
      await upload(s, saved(await nameSheetRow(s, record, 3, 3))),
    );

    const textFile = text.file?.id ?? "";

    await undone(async () => {
      for (const change of [
        "separator = ','",
        "text_encoding = 'utf-8'",
        "samples = '[]'",
        "sheet = null",
        "sheet = 0",
        "formula_cells = null",
        "formula_cells = -1",
        "sheets = '{}'",
      ]) {
        await expect(
          refusalOf(`update ${UPLOADS} set ${change} where id = $1`, [file]),
        ).resolves.toBe("23514");
      }

      for (const change of [
        "sheet = 1",
        "sheets = '[]'",
        "formula_cells = 0",
      ]) {
        await expect(
          refusalOf(`update ${UPLOADS} set ${change} where id = $1`, [
            textFile,
          ]),
        ).resolves.toBe("23514");
      }

      await expect(
        refusalOf(`update ${UPLOADS} set import_id = null where id = $1`, [
          file,
        ]),
      ).resolves.toBe("");
    });
  });

  it("takes the sheet of the columns from the file, and names it itself", async () => {
    const { s, record, member } = await chosen();

    await undone(async () => {
      const args = {
        p_operation_id: randomUUID(),
        p_import_id: record.id,
        p_expected_revision: record.revision,
        p_header_row: 3,
        p_separator: ",",
        p_text_encoding: null,
        p_columns: COLUMNS,
        p_confirmed: false,
        p_source_namespace_id: null,
      };

      await expect(
        asked(db, member, "record_data_import_columns", args),
      ).resolves.not.toMatchObject({ outcome: "recorded" });
    });

    saved(await nameSheetRow(s, record, 3, 3));

    await expect(
      rowOf(
        `select to_jsonb(m) as row from ${MAPPINGS} m where m.import_id = $1`,
        record.id,
      ),
    ).resolves.toMatchObject({
      separator: null,
      text_encoding: null,
      sheet: 3,
      sheet_name: "Members 😀 2027",
      header_row: 3,
    });
  });

  it("gives the first rows only to a person who may import, for the read they see", async () => {
    const { world, record, member } = await chosen();
    const file = record.file?.id ?? "";
    const { read_revision: revision } = await uploadRow(file);

    const args = {
      p_import_id: record.id,
      p_upload_id: file,
      p_read_revision: revision ?? 0,
    };

    await undone(async () => {
      const mine = await asked(db, member, "read_data_import_first_rows", args);

      expect(mine.outcome).toBe("found");
      expect(mine.rows).toContainEqual({ row: 1, count: 1 });

      const rows = await asServiceWithin(db, "read_import_file_values", {
        ...args,
        p_actor_user_id: member.user,
        p_membership_id: member.assignment ?? null,
        p_part: "rows",
        p_header_row: null,
      });

      const { data } = z
        .object({ data: z.object({ rows: z.array(z.json()) }) })
        .parse(rows);

      expect(data.rows).toContainEqual({
        row: 1,
        cells: ["Members of the mission"],
      });
      expect(mine.rows).toHaveLength(10);

      for (const changes of [
        { p_read_revision: 1 },
        { p_upload_id: randomUUID() },
        { p_import_id: randomUUID() },
      ]) {
        await expect(
          asked(db, member, "read_data_import_first_rows", {
            ...args,
            ...changes,
          }),
        ).resolves.toEqual({ outcome: "changed_elsewhere" });
      }

      await expect(
        asked(db, world.staffOf(world.B), "read_data_import_first_rows", args),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });

      const { outcome } = await asked(
        db,
        await addMember(db, world.A, { kind: "missionary" }),
        "read_data_import_first_rows",
        args,
      );

      expect(outcome).toContain("42501");
    });
  });

  it("deletes the names of the sheets with the import, and keeps no name in a request", async () => {
    const { s, record } = await chosen();
    const file = record.file?.id ?? "";
    await expect(uploadRow(file)).resolves.toMatchObject({ sheets: LISTED });

    const { rows } = await db.query(
      "select count(*)::int as found from public.workflow_dispatch_requests where subject_id = $1 and to_jsonb(workflow_dispatch_requests)::text like '%Members%'",
      [file],
    );

    expect(rows).toEqual([{ found: 0 }]);
    saved(await upload(s, record));
    await expect(uploadRow(file)).resolves.toMatchObject({
      sheets: null,
      header_reads: null,
    });
  });

  it.each([false, true])(
    "lets only one of two preparers change sheets or save columns (confirmed %s)",
    async (confirmed) => {
      const both = async () => {
        const { record: read, member, s } = await chosen();

        const record = confirmed
          ? saved(await nameSheetRow(s, read, 3, 3))
          : read;

        const sheet: Arguments = {
          p_operation_id: randomUUID(),
          p_import_id: record.id,
          p_expected_revision: record.revision,
          p_read_revision:
            (await uploadRow(record.file?.id ?? "")).read_revision ?? 0,
          p_upload_id: record.file?.id ?? "",
          p_separator: null,
          p_sheet: 1,
        };

        const columns: Arguments = {
          p_operation_id: randomUUID(),
          p_import_id: record.id,
          p_expected_revision: record.revision,
          p_header_row: 3,
          p_separator: null,
          p_text_encoding: null,
          p_columns: COLUMNS,
          p_confirmed: confirmed,
          p_source_namespace_id: null,
        };

        return {
          member,
          importId: record.id,
          sheet: ["request_data_import_file_read", sheet] as const,
          columns: ["record_data_import_columns", columns] as const,
        };
      };

      const race = async (
        member: Member,
        one: readonly [string, Arguments],
        two: readonly [string, Arguments],
      ) => {
        const colleague = await addMember(db, member.tenant, { admin: true });
        const { rows } = await second.query("select pg_backend_pid() as pid");
        const { pid } = z.object({ pid: z.number() }).parse(rows[0]);
        await first.query("begin");
        const early = await asked(first, member, ...one);
        const late = committed(second, colleague, ...two);

        await expect
          .poll(async () => {
            const found = await db.query(
              "select cardinality(pg_blocking_pids($1)) as blockers",
              [pid],
            );

            return z.object({ blockers: z.number() }).parse(found.rows[0])
              .blockers;
          })
          .toBeGreaterThan(0);
        await first.query("commit");

        return { early, late: await late };
      };

      const expected = {
        early: { outcome: "recorded" },
        late: { outcome: "changed_elsewhere" },
      };

      const current = async (id: string) =>
        await rowOf(
          `select jsonb_build_object('sheet', u.sheet, 'plan', i.plan_revision,
          'mapping', i.mapping_version, 'confirmed', m.confirmed) as row
         from public.imports_migration_imports i
         join ${UPLOADS} u on u.id = i.file_id
         left join ${MAPPINGS} m on m.import_id = i.id and m.version = i.mapping_version
         where i.id = $1`,
          id,
        );

      const one = await both();

      await expect(
        race(one.member, one.sheet, one.columns),
      ).resolves.toMatchObject(expected);

      await expect(current(one.importId)).resolves.toEqual({
        sheet: 1,
        plan: null,
        mapping: null,
        confirmed: null,
      });

      const two = await both();

      await expect(
        race(two.member, two.columns, two.sheet),
      ).resolves.toMatchObject(expected);
      await expect(current(two.importId)).resolves.toEqual({
        sheet: 3,
        plan: null,
        mapping: confirmed ? 2 : 1,
        confirmed,
      });
    },
  );

  it("keeps the sheet list, first rows and mapping under Legal hold until the draft is swept", async () => {
    await undone(async () => {
      const world = await realWorld(db);
      await turnOn(world);
      const s = stage(world);

      const record = saved(
        await readSheet(s, await uploadWorkbook(s, THREE_SHEETS), 3),
      );

      saved(await nameSheetRow(s, record, 3, 3));
      const fileId = record.file?.id ?? "";
      const { storage } = storageDouble();
      const sweeps = sweeping(db, world, storage);
      const holds = holding(db, world, sweeps, storage);

      const names = async () =>
        (
          await db.query<{ sheet_name: string | null }>(
            "select sheet_name from public.imports_migration_mapping_versions where import_id = $1",
            [record.id],
          )
        ).rows;

      await sweeps.startDeleting("import_draft", "run_staging");
      const hold = holdOf(await holds.placeOn(record.id));
      await age(db, record.id, 15);
      await sweeps.sweep();

      const held = await uploadRow(fileId);
      expect(held).toMatchObject({
        origin_import_id: record.id,
        retention_class: "import_file",
        sheets: LISTED,
      });
      expect(held.header_reads).toContainEqual(
        expect.objectContaining({ cells: ["Members of the mission"] }),
      );
      await expect(names()).resolves.toEqual([
        { sheet_name: "Members 😀 2027" },
      ]);

      await expect(answersOf(db, record.id)).resolves.toEqual(["held"]);
      await expect(logOf(db, record.id)).resolves.toEqual([]);
      await holds.release(hold.id);
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(uploadRow(fileId)).resolves.toMatchObject({
        origin_import_id: record.id,
        import_id: record.id,
        sheets: null,
        header_reads: null,
        header_counts: null,
      });
      await expect(names()).resolves.toEqual([]);
      await expect(logOf(db, record.id)).resolves.toHaveLength(1);
      await expect(logOf(db, fileId)).resolves.toEqual([]);
      await expect(answersOf(db, fileId)).resolves.toEqual([
        "held",
        "to_delete",
      ]);
    });
  });

  it("raises operation_id_is_used when request_data_import_file_read reuses an operation id with another sheet or separator", async () => {
    const { s, record, member } = await chosen();
    const uploadId = record.file?.id ?? "";
    const op = randomUUID();
    const { readRevision } = await fileOf(s, record.id);

    const ask = async (extra: {
      p_sheet: number | null;
      p_separator: string | null;
    }) =>
      await committed(db, member, "request_data_import_file_read", {
        p_operation_id: op,
        p_import_id: record.id,
        p_expected_revision: record.revision,
        p_upload_id: uploadId,
        p_read_revision: readRevision,
        ...extra,
      });

    await expect(ask({ p_sheet: 2, p_separator: null })).resolves.toMatchObject(
      { outcome: "recorded" },
    );
    await expect(ask({ p_sheet: 2, p_separator: null })).resolves.toMatchObject(
      { outcome: "existing" },
    );
    await expect(ask({ p_sheet: 3, p_separator: null })).resolves.toEqual({
      outcome: "22023 operation_id_is_used",
    });
    await expect(ask({ p_sheet: null, p_separator: "," })).resolves.toEqual({
      outcome: "22023 operation_id_is_used",
    });
  });

  it("refuses confirm_data_import_file_encoding on an Excel upload both before and after a sheet is read", async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    const member = world.staffOf(world.A);
    const waiting = await uploadWorkbook(s, THREE_SHEETS);
    const uploadId = waiting.file?.id ?? "";

    await expect(
      committed(db, member, "confirm_data_import_file_encoding", {
        p_import_id: waiting.id,
        p_upload_id: uploadId,
      }),
    ).resolves.toEqual({ outcome: "changed_elsewhere" });

    await readSheet(s, waiting, 3);

    await expect(
      committed(db, member, "confirm_data_import_file_encoding", {
        p_import_id: waiting.id,
        p_upload_id: uploadId,
      }),
    ).resolves.toEqual({ outcome: "changed_elsewhere" });
  });

  it("refuses its rollback over an Excel file, and else leaves nothing behind", async () => {
    const rollback = migration(`rollback_${FORWARD}`);

    const closed = async (expected: number) => {
      const { rows } = await db.query<{ closed: boolean }>(
        `select not exists (
            select 1 from aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) acl
            where acl.grantee <> p.proowner and acl.privilege_type = 'EXECUTE'
          ) as closed
          from pg_proc p where p.pronamespace = 'public'::regnamespace
          and p.proname in ('request_data_import_file_read', 'read_data_import_first_rows')`,
      );

      expect(rows).toHaveLength(expected);
      expect(rows.every((row) => row.closed)).toBe(true);
    };

    const names = async () => {
      const { rows } = await db.query<{ name: string }>(
        `select p.oid::regprocedure::text || md5(p.prosrc) || coalesce(p.proacl::text, '') as name
           from pg_proc p where p.pronamespace in ('public'::regnamespace, 'tenant_guard'::regnamespace, 'private'::regnamespace) and p.proname ~ 'import'
         union all select c.conrelid::regclass::text || c.conname || pg_get_constraintdef(c.oid)
           from pg_constraint c where c.conrelid::regclass::text like '%imports_migration_%'
         union all select a.attrelid::regclass::text || a.attname || a.attnotnull::text
           from pg_attribute a where a.attnum > 0 and not a.attisdropped and a.attrelid::regclass::text ~ 'imports_migration_(uploads|imports|mapping_versions)$'
         union all select record_type || '.' || field_key || '.' || surface
           from public.field_policies where record_type like 'imports_migration_%'
         order by 1`,
      );

      return rows.map(({ name }) => name);
    };

    await chosen();

    await undone(async () => {
      await db.query(stepsAfter(FORWARD).back);
      await expect(db.query(rollback)).rejects.toThrow("AL-2564 is in use");
    });

    for (const world of worlds.splice(0)) {
      await removeWorld(db, world);
    }

    await undone(async () => {
      await db.query(stepsAfter(FORWARD).back);
      await db.query("set local search_path = ''");
      const whole = await names();
      await closed(2);
      await db.query(rollback);
      await closed(1);
      const earlier = await names();

      expect(
        earlier.filter((name) => /first_rows|sheet|formula|xlsx/u.test(name)),
      ).toEqual([]);
      await db.query(migration(FORWARD));
      await closed(2);
      await expect(names()).resolves.toEqual(whole);
    });
  });
});
