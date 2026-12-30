import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Json } from "@asym/database/types";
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
import { giveImportRights } from "../issue-2543/import-rights";
import {
  checkRows,
  saved,
  stage,
  startCheck,
  target,
  turnOn,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { callAs, realWorld } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import {
  CARD,
  columnsOf,
  confirmWith,
  FIELDS,
  FILE,
  matchedWith,
  READY,
  shownImport,
} from "./harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const NAME = "20270357364400_al2559_column_overrides.sql";
const REASON = "These are order numbers";
const DOUBTFUL = FILE.replace("A-2", CARD);

const overridden = (reason = REASON) =>
  matchedWith({ ...READY, 7: { override: { reason } } });

const overrideSchema = z.object({
  reason: z.string(),
  by: z.string(),
  at: z.iso.datetime({ offset: true }),
});

const storedSchema = z.array(
  z.object({
    column: z.number(),
    rules: z.object({ override: overrideSchema.optional() }).optional(),
  }),
);

const batch = (file: string) =>
  readFileSync(`supabase/migrations/${file}`, "utf-8").replaceAll(
    /^(?:BEGIN|COMMIT);$/gm,
    "",
  );

const earlierFunction = () => {
  const text = batch("20270357313500_al2557_import_records.sql");

  const from = text.indexOf(
    "CREATE FUNCTION tenant_guard.record_data_import_columns(",
  );

  const end = "TO authenticated;";

  return text.slice(from, text.indexOf(end, from) + end.length);
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2559: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2559 overrides on a real database", () => {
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

  const staged = async () => {
    const world = await realWorld(db);
    await turnOn(world);

    const s = stage(world);
    s.offer(FIELDS);

    return { world, s };
  };

  const overrideOf = async (importId: string, version: number) => {
    const { rows } = await db.query(
      "select columns from public.imports_migration_mapping_versions where import_id = $1 and version = $2",
      [importId, version],
    );

    const { columns } = z.object({ columns: storedSchema }).parse(rows[0]);

    return columns.find(({ column }) => column === 7)?.rules?.override;
  };

  const send = async (
    world: RealWorld,
    s: Stage,
    record: Awaited<ReturnType<typeof columnsOf>>,
    columns: Json,
  ) => {
    const { operationId, importId, expectedRevision } = target(record);

    return await callAs(
      db,
      world.staffOf(world.A),
      "record_data_import_columns",
      {
        p_tenant_id: s.caller().subject.tenantId,
        p_operation_id: operationId,
        p_import_id: importId,
        p_expected_revision: expectedRevision,
        p_header_row: 1,
        p_separator: ",",
        p_text_encoding: null,
        p_columns: columns,
        p_confirmed: true,
        p_source_namespace_id: null,
      },
    );
  };

  const columnWith = (override: Json) => [
    { column: 6, header: "Other", empty: false, proposed: null, field: null },
    {
      column: 7,
      header: "Reference",
      empty: false,
      proposed: "reference",
      field: "reference",
      rules: { override },
    },
  ];

  it("writes the signed-in person and its own clock through the whole path", async () => {
    const { world, s } = await staged();
    const record = await columnsOf(s, DOUBTFUL);
    const confirmed = saved(await confirmWith(s, record, overridden()));

    const override = await overrideOf(record.id, 2);

    expect(override).toMatchObject({
      reason: REASON,
      by: world.personOf(world.A),
    });
    expect(Math.abs(Date.now() - Date.parse(override?.at ?? ""))).toBeLessThan(
      600_000,
    );

    const { plan } = await checkRows(s, target(confirmed));

    expect(plan).toMatchObject({ new: 2, needsFixing: 0 });

    const { mapping } = await shownImport(s, record.id);

    expect(mapping.columns[6]?.rules?.override).toMatchObject({
      reason: REASON,
      yours: true,
    });
  });

  it("shows only the time and authorship of an override to a colleague who can confirm", async () => {
    const { world, s } = await staged();
    const record = await columnsOf(s, DOUBTFUL);
    const confirmed = saved(await confirmWith(s, record, overridden()));
    await checkRows(s, target(confirmed));
    const override = await overrideOf(record.id, 2);

    await giveImportRights(db, world.staffOf(world.A).user, world.A, [
      "imports.view",
      "imports.run",
    ]);
    s.take("imports.prepare");
    await expect(
      s.queries.readImport(s.caller(), record.id),
    ).resolves.toMatchObject({
      overrides: [
        {
          column: 7,
          header: null,
          reason: null,
          yours: true,
          at: override?.at,
        },
      ],
    });

    await s.handToColleague();
    s.take("imports.prepare");
    const member = world.staffOf(world.A);
    await giveImportRights(db, member.user, world.A, [
      "imports.view",
      "imports.run",
    ]);

    const read = async () =>
      await callAs(db, member, "read_data_import", {
        p_import_id: record.id,
        p_tenant_id: world.A,
      });

    const raw = await read();

    const { mapping, time_zone: timeZone } = z
      .object({
        data: z.object({
          mapping: z.object({ columns: z.array(z.json()) }),
          time_zone: z.string(),
        }),
      })
      .parse(raw).data;

    expect.soft(mapping.columns[6]).toEqual({
      field: "reference",
      override: { column: 7, yours: false, at: override?.at },
    });
    expect(JSON.stringify(raw)).not.toContain(REASON);
    await expect
      .soft(s.queries.readImport(s.caller(), record.id))
      .resolves.toMatchObject({
        overrides: [
          {
            column: 7,
            header: null,
            reason: null,
            yours: false,
            at: override?.at,
            day: new Date(override?.at ?? "").toLocaleDateString("en-US", {
              dateStyle: "long",
              timeZone,
            }),
          },
        ],
      });

    s.take("imports.run");
    await giveImportRights(db, member.user, world.A, ["imports.view"]);
    await expect(read()).resolves.toMatchObject({ data: { mapping: null } });
    await expect(
      s.queries.readImport(s.caller(), record.id),
    ).resolves.toMatchObject({ followOnly: true, overrides: [] });
  });

  it("puts no other author and no other time in the record, also for a prepared call", async () => {
    const { world, s } = await staged();
    const record = await columnsOf(s, DOUBTFUL);

    const answer = await send(
      world,
      s,
      record,
      columnWith({
        reason: `  ${REASON}\n`,
        by: world.personOf(world.B),
        at: "2001-01-01T00:00:00Z",
        more: "x",
      }),
    );

    expect(answer).toMatchObject({ data: { outcome: "recorded" } });

    const override = await overrideOf(record.id, 2);

    expect(Object.keys(override ?? {}).toSorted()).toEqual([
      "at",
      "by",
      "reason",
    ]);
    expect(override).toMatchObject({
      reason: REASON,
      by: world.personOf(world.A),
    });
    expect(override?.at).not.toContain("2001-01-01");
  });

  it("keeps the first author of a carried reason, and names the new author of a new one", async () => {
    const { world, s } = await staged();
    const record = await columnsOf(s, DOUBTFUL);
    const first = saved(await confirmWith(s, record, overridden()));
    const kept = await overrideOf(record.id, 2);

    await world.replaceStaff(world.A);

    await expect(
      send(world, s, first, columnWith({ reason: REASON, by: "x" })),
    ).resolves.toMatchObject({ data: { outcome: "recorded" } });
    await expect(overrideOf(record.id, 3)).resolves.toEqual(kept);

    const second = { ...first, revision: first.revision + 1 };

    await send(world, s, second, columnWith({ reason: "Member numbers" }));

    await expect(overrideOf(record.id, 4)).resolves.toMatchObject({
      reason: "Member numbers",
      by: world.personOf(world.A),
    });
    expect((await overrideOf(record.id, 4))?.by).not.toBe(kept?.by);

    const third = { ...first, revision: first.revision + 2 };

    const renamed = columnWith({ reason: "Member numbers" }).map((column) =>
      column.column === 7 ? { ...column, header: "Another" } : column,
    );

    await world.replaceStaff(world.A);
    await send(world, s, third, renamed);

    expect((await overrideOf(record.id, 5))?.by).toBe(world.personOf(world.A));
  });

  it("refuses a reason that says nothing, without repeating what was sent", async () => {
    const { world, s } = await staged();
    const record = await columnsOf(s, DOUBTFUL);

    for (const override of [
      {},
      { reason: " \n" },
      { reason: "secret".repeat(100) },
      { reason: 4 },
      "secret",
      null,
    ]) {
      await expect(
        send(world, s, record, columnWith(override)),
      ).resolves.toEqual({
        code: "22023",
        message: "override_reason_is_not_usable",
      });
    }
  });

  it("stores columns without a reason as they are", async () => {
    const { s } = await staged();
    const record = await columnsOf(s);

    await startCheck(s, target(saved(await confirmWith(s, record))));

    await expect(overrideOf(record.id, 2)).resolves.toBeUndefined();
  });
});

describe.skipIf(!ADMIN_URL)("#2559 taking the migration back", () => {
  const database = `acc2559_${randomUUID().replaceAll("-", "")}`;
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

  afterAll(async () => {
    await own.end();
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.end();
  });

  it("goes back to the earlier function and forward again, twice", async () => {
    const body = async () => {
      const { rows } = await own.query(
        "select prosrc, proacl::text as grants, pg_get_userbyid(proowner) as owner from pg_proc where oid = 'tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean)'::regprocedure",
      );

      return z
        .object({ prosrc: z.string(), grants: z.string(), owner: z.string() })
        .parse(rows[0]);
    };

    await own.query(`begin;
      create schema tenant_guard;
      grant usage on schema tenant_guard to tenant_guard;
      create type tenant_guard.command_context as (tenant_id uuid);
      create table public.imports_migration_imports (id uuid);
      create table public.imports_migration_import_steps (id uuid);
      grant create on schema tenant_guard to tenant_guard;
      set local role tenant_guard;`);
    await own.query(earlierFunction());
    await own.query(`reset role;
      revoke create on schema tenant_guard from tenant_guard;`);

    const earlier = await body();

    await own.query(batch(NAME));
    const later = await body();

    await own.query(batch(`rollback_${NAME}`));
    await expect(body()).resolves.toEqual(earlier);

    await own.query(batch(NAME));
    await own.query(batch(NAME));
    await expect(body()).resolves.toEqual(later);
    expect(later.prosrc).toContain("override");
    expect({ ...later, prosrc: "" }).toEqual({ ...earlier, prosrc: "" });
    await own.query("rollback");
  });
});
