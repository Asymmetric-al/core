import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { z } from "zod";

import { LEDGER } from "../issue-2547/database-world";
import { claimArgs, dataOf } from "../issue-2547/harness";
import { turnOn } from "../issue-2557/harness";
import { codeOf, realWorld } from "../issue-2557/real-world";
import { WITHOUT_A_SOURCE } from "./artifact-tables";
import {
  age,
  answersOf,
  countOf,
  finishedImport,
  logOf,
  requestSweeps,
  runsOf,
  sweeping,
  T,
} from "./sweep-world";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const NAME = "20270357380000_al2555_retention_sweep.sql";
const HOLDS = "20270357381000_al2555_legal_hold.sql";
const HOLD_TABLES = ["legal_holds", "legal_hold_releases", "storage_holds"];

const TABLES = [
  "sweep_settings",
  "sweep_class_reports",
  "sweep_runs",
  "sweep_findings",
];

const HOURLY_IMPORTS = `
      create or replace function tenant_guard.sweep_sources()
      returns table (source text, place integer, cadence text,
                     classes public.imports_migration_retention_class[], tables text[])
      language sql immutable set search_path = ''
      as $$ values ('imports', 1, 'hourly',
              array['import_draft', 'run_staging']::public.imports_migration_retention_class[], array[]::text[]) $$;`;

describe.skipIf(!ADMIN_URL)("#2555 the guard of the sweep", () => {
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

  const setup = async () => {
    const world = await realWorld(db);
    await turnOn(world);
    await turnOn(world, world.B);

    return { world, sweeps: sweeping(db, world) };
  };

  const claimed = async (
    { sweeps }: Awaited<ReturnType<typeof setup>>,
    tenantId: string,
  ) => {
    await sweeps.request();
    const [event] = sweeps.eventsOf(tenantId);

    const request = z.string().parse(event?.data.dispatchRequestId);

    const { fencing_token: token } = z
      .object({ fencing_token: z.number() })
      .parse(
        dataOf(
          await sweeps.work.rpc("claim_workflow_chunk", {
            ...claimArgs(tenantId, request),
            p_chunk_size: 50,
          }),
        ),
      );

    return { p_dispatch_request_id: request, p_fencing_token: token };
  };

  describe("asking for sweeps", () => {
    it("asks once a day for each ministry, with the date of the database", async () => {
      const { world } = await setup();
      await requestSweeps(db, 1000);
      await expect(requestSweeps(db, 1000)).resolves.toEqual([]);

      const { rows } = await db.query(
        `select subject_id = 'daily:' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD') || 'T00:00Z' as today
           from ${LEDGER} where subject_type = 'import_sweep' and tenant_id = any ($1::uuid[])`,
        [[world.A, world.B]],
      );

      expect(rows).toEqual([{ today: true }, { today: true }]);
    });

    it("does not ask again while a sweep of the ministry is open", async () => {
      const { world, sweeps } = await setup();
      await sweeps.request();
      await db.query(
        `update ${LEDGER} set subject_id = 'daily:2020-01-01T00:00Z', idempotency_key = 'yesterday/' || id
          where subject_type = 'import_sweep' and tenant_id = $1`,
        [world.A],
      );

      const asked = z
        .array(z.object({ tenant_id: z.string() }))
        .parse(await requestSweeps(db, 1000));

      expect(asked).toEqual([]);
    });

    it("gives one run for a repeated event and a lost answer", async () => {
      const { world, sweeps } = await setup();
      const { id } = await finishedImport(world);
      await age(db, id, 31);
      await sweeps.startDeleting("run_staging");
      await sweeps.request();
      const [event] = sweeps.eventsOf(world.A);

      if (event === undefined) {
        throw new Error("No sweep was asked for");
      }

      const rpc = sweeps.work.rpc;
      let lost = false;

      Object.assign(sweeps.work, {
        rpc: async (name: string, args: Parameters<typeof rpc>[1]) => {
          const answer = await rpc(name, args);

          if (name === "finish_import_sweep" && !lost) {
            lost = true;

            return { code: "08006", message: "connection lost" };
          }

          return answer;
        },
      });

      await expect(sweeps.run(event)).rejects.toThrow(/./);
      await sweeps.work.expireLeases();
      await expect(sweeps.run(event)).resolves.toMatchObject({
        outcome: "completed",
        next: "none",
      });
      await expect(sweeps.run(event)).resolves.toMatchObject({
        replayed: true,
      });
      await expect(runsOf(db, world.A)).resolves.toMatchObject([
        {},
        { state: "finished", seen_count: 1, deleted_count: 1 },
      ]);
      await expect(logOf(db, id)).resolves.toHaveLength(1);
    });
  });

  describe("between ministries", () => {
    it("never sees or deletes an artifact of another one", async () => {
      const found = await setup();
      const { world, sweeps } = found;
      const { id } = await finishedImport(world);
      await age(db, id, 31);
      await sweeps.startDeleting("run_staging");
      const anchor = await claimed(found, world.B);

      await expect(
        sweeps.work.rpc("report_import_sweep_page", anchor),
      ).resolves.toMatchObject({ data: { seen: 0, delete: [] } });
      await expect(
        sweeps.work.rpc("delete_import_sweep_artifact", {
          ...anchor,
          p_source: "imports",
          p_artifact_id: id,
          p_piece: 1000,
        }),
      ).resolves.toMatchObject({ data: { outcome: "kept" } });
      await expect(
        countOf(db, T("staged_rows"), "import_id = $1", [id]),
      ).resolves.toBe(3);
      await expect(logOf(db, id)).resolves.toEqual([]);
      await expect(answersOf(db, id)).resolves.toEqual(["would_delete"]);
    });

    it("costs a ministry the same calls, however many others there are", async () => {
      const { world, sweeps } = await setup();
      await finishedImport(world);
      await db.query(
        `insert into public.tenants (id, name, slug, default_timezone)
         select gen_random_uuid(), 'acc2555', 'acc2555-' || n || '-' || gen_random_uuid(), 'UTC'
           from generate_series(1, 200) n`,
      );

      await sweeps.request();
      await sweeps.request();
      await sweeps.request();
      expect(sweeps.box.events.length).toBeGreaterThanOrEqual(202);

      const [event] = sweeps.eventsOf(world.A);

      if (event === undefined) {
        throw new Error("No sweep was asked for");
      }

      sweeps.calls.length = 0;
      await sweeps.run(event);

      expect(sweeps.calls).toEqual([
        "claim_workflow_chunk",
        "report_import_sweep_page",
        "finish_import_sweep",
        "complete_workflow_chunk",
      ]);
      await expect(
        countOf(db, T("sweep_runs"), "tenant_id <> $1", [world.A]),
      ).resolves.toBe(0);
    }, 60_000);

    it("goes through more artifacts than fit on a page, each once", async () => {
      const found = await setup();
      const { world, sweeps } = found;
      const { id } = await finishedImport(world);
      await db.query(
        `insert into ${T("imports")} (tenant_id, environment, id, kind, name, created_by, retention_class)
         select tenant_id, environment, gen_random_uuid(), kind, 'x', created_by, 'import_draft'
           from ${T("imports")}, generate_series(1, 120) where id = $1`,
        [id],
      );
      const outcomes = await sweeps.sweep();

      expect(outcomes).toHaveLength(3);
      await expect(runsOf(db, world.A)).resolves.toMatchObject([
        { state: "finished", seen_count: 121 },
      ]);
    });
  });

  it("caps the date of staging when the ministry's closure is known", async () => {
    const { world, sweeps } = await setup();
    const { id } = await finishedImport(world);
    await sweeps.sweep();
    await expect(answersOf(db, id)).resolves.toEqual([]);

    await db.query(
      "create or replace function private.imports_tenant_closed_at(p_tenant_id uuid) returns timestamptz language sql stable set search_path = '' as $$ select now() - interval '31 days' $$",
    );
    await sweeps.nextDay();
    await sweeps.sweep();
    await expect(answersOf(db, id)).resolves.toEqual(["would_delete"]);
  });

  it("runs a second cadence on the same job and the same guard", async () => {
    const { world, sweeps } = await setup();
    const { id } = await finishedImport(world);
    await age(db, id, 31);
    await db.query(`
      create or replace function public.import_sweep_cadences()
      returns table (cadence text, lasts interval) language sql immutable set search_path = ''
      as $$ values ('daily', interval '1 day'), ('hourly', interval '1 hour') $$;
      ${HOURLY_IMPORTS}
    `);
    await sweeps.sweep();

    const { rows } = await db.query(
      `select sweep_cadence, state, seen_count from ${T("sweep_runs")} where tenant_id = $1 order by 1`,
      [world.A],
    );

    expect(rows).toEqual([
      { sweep_cadence: "daily", state: "finished", seen_count: 0 },
      { sweep_cadence: "hourly", state: "finished", seen_count: 1 },
    ]);
    await expect(answersOf(db, id)).resolves.toEqual(["would_delete"]);
  });

  it("lets no sweep delete an artifact that another cadence sweeps", async () => {
    const found = await setup();
    const { id } = await finishedImport(found.world);
    await age(db, id, 31);
    await found.sweeps.startDeleting("run_staging");
    const anchor = await claimed(found, found.world.A);
    await found.sweeps.work.rpc("report_import_sweep_page", anchor);
    await db.query(HOURLY_IMPORTS);

    await expect(
      found.sweeps.work.rpc("delete_import_sweep_artifact", {
        ...anchor,
        p_source: "imports",
        p_artifact_id: id,
        p_piece: 1000,
      }),
    ).resolves.toMatchObject({ code: "22023" });
    await expect(logOf(db, id)).resolves.toEqual([]);
  });

  describe("the catalog", () => {
    it("has a source for every table that can hold something to delete", async () => {
      const { rows: classed } = await db.query(
        `select c.relname as name
           from pg_class c join pg_attribute a on a.attrelid = c.oid and not a.attisdropped
          where c.relkind in ('r', 'p') and a.attname = 'retention_class'
            and a.atttypid = 'public.imports_migration_retention_class'::regtype
            and not exists (
              select from pg_constraint k
               where k.conrelid = c.oid and k.contype = 'c' and k.conkey = array[a.attnum]
                 and pg_get_constraintdef(k.oid) ~ '^CHECK \\(\\(retention_class = ''run_evidence''::(public\\.)?imports_migration_retention_class\\)\\)$')
          order by 1`,
      );

      const { rows: covered } = await db.query(
        "select distinct unnest(tables) as name from tenant_guard.sweep_sources() order by 1",
      );

      const names = (rows: unknown) =>
        z
          .array(z.object({ name: z.string() }))
          .parse(rows)
          .map(({ name }) => name);

      expect(covered.length).toBeGreaterThan(0);
      expect(
        names(classed).filter((name) => !WITHOUT_A_SOURCE.has(name)),
      ).toEqual(names(covered));
    });

    it("lets one function delete an artifact, and only the guard call it", async () => {
      const { rows } = await db.query(
        `select p.oid::regprocedure::text as name from pg_proc p
          where p.prosrc ~* 'delete\\s+from\\s+(only\\s+)?public\\.imports_migration_'`,
      );

      expect(rows).toEqual([
        { name: "tenant_guard.delete_sweep_piece(uuid,text,uuid,integer)" },
      ]);

      const { rows: callers } = await db.query(
        `select p.oid::regprocedure::text as name from pg_proc p
          where p.prosrc ~ 'delete_sweep_piece'`,
      );

      expect(callers).toEqual([
        {
          name: "tenant_guard.delete_import_sweep_artifact(uuid,uuid,bigint,text,uuid,integer)",
        },
      ]);
    });

    it("gives no client role a table or a function that reads a run", async () => {
      const { rows } = await db.query(
        `select r.role, c.relname
           from unnest(array['anon', 'authenticated', 'service_role']) r (role)
          cross join pg_class c
          where c.relname = any ($1) and has_table_privilege(r.role, c.oid, 'select, insert, update, delete, truncate')`,
        [TABLES.map((name) => `imports_migration_${name}`)],
      );

      expect(rows).toEqual([]);

      const { rows: callable } = await db.query(
        `select r.role, string_agg(p.oid::regproc::text, ', ' order by p.oid::regproc::text) as names
           from unnest(array['anon', 'authenticated', 'service_role']) r (role)
           join pg_proc p on p.proname ~ 'sweep|imports_deletion|imports_tenant_closed|imports_class_reports'
            and has_function_privilege(r.role, p.oid, 'execute')
            and (p.prosrc ~ 'import' or p.proname ~ 'import')
          group by 1 order by 1`,
      );

      expect(callable).toEqual([
        {
          role: "authenticated",
          names:
            "change_imports_sweep, imports_sweep_settings, platform.change_imports_sweep, platform.imports_sweep_settings",
        },
        {
          role: "service_role",
          names:
            "delete_import_sweep_artifact, finish_import_sweep, import_sweep_cadences, report_import_sweep_page, request_import_sweeps, tenant_guard.delete_import_sweep_artifact, tenant_guard.finish_import_sweep, tenant_guard.report_import_sweep_page",
        },
      ]);
    });

    it("refuses a change to what a run or a finding said", async () => {
      const { world, sweeps } = await setup();
      const { id } = await finishedImport(world);
      await age(db, id, 31);
      await sweeps.sweep();

      for (const sql of [
        `update ${T("sweep_findings")} set answer = 'deleted'`,
        `delete from ${T("sweep_findings")}`,
        `update ${T("sweep_runs")} set due_count = 0`,
        `update ${T("sweep_runs")} set state = 'running'`,
        `delete from ${T("sweep_runs")}`,
      ]) {
        await db.query("savepoint attempt");
        await expect(db.query(sql).catch(codeOf), sql).resolves.toBe("23514");
        await db.query("rollback to savepoint attempt");
      }
    });

    it("refuses an artifact and a piece that are not of this sweep", async () => {
      const found = await setup();
      const anchor = await claimed(found, found.world.A);
      const rest = { ...anchor, p_artifact_id: randomUUID() };
      await found.sweeps.work.rpc("report_import_sweep_page", anchor);

      for (const args of [
        { p_source: "files", p_piece: 10 },
        { p_source: "imports", p_piece: 1001 },
        { p_source: "imports", p_piece: 0 },
      ]) {
        await expect(
          found.sweeps.work.rpc("delete_import_sweep_artifact", {
            ...rest,
            ...args,
          }),
        ).resolves.toMatchObject({ code: "22023" });
      }

      await expect(
        found.sweeps.work.rpc("report_import_sweep_page", {
          ...anchor,
          p_fencing_token: 99,
        }),
      ).resolves.toMatchObject({ code: "55000" });
    });
  });
});

describe.skipIf(!ADMIN_URL)("#2555 taking the sweep back", () => {
  const database = `acc2555_${randomUUID().replaceAll("-", "")}`;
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
    await own.query("begin");

    for (const table of [...TABLES, ...HOLD_TABLES]) {
      await own.query(
        `create table ${T(table)} (recorded integer, answer text)`,
      );
    }
  });

  afterEach(async () => {
    await own.query("rollback");
  });

  afterAll(async () => {
    await own.end();
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.end();
  });

  const body = (name: string) => {
    const rollback = readFileSync(
      `supabase/migrations/rollback_${name}`,
      "utf-8",
    );

    return rollback.slice(
      rollback.indexOf("LOCK TABLE"),
      rollback.indexOf("DROP FUNCTION"),
    );
  };

  const refusal = async (name = NAME) => {
    try {
      await own.query(body(name));

      return null;
    } catch (error) {
      return error instanceof Error ? error.message : "";
    }
  };

  it("may happen while nothing is recorded", async () => {
    await expect(refusal()).resolves.toBeNull();
    await expect(refusal(HOLDS)).resolves.toBeNull();
  });

  it.each(["legal_holds", "storage_holds"])(
    "is refused for the Legal hold once %s holds a row",
    async (table) => {
      await own.query(`insert into ${T(table)} values (1)`);
      await expect(refusal(HOLDS)).resolves.toContain("repair forward");
    },
  );

  it.each(["held", "partly_deleted"])(
    "is refused for the Legal hold once a finding says %s",
    async (answer) => {
      await own.query(`insert into ${T("sweep_findings")} values (1, $1)`, [
        answer,
      ]);
      await expect(refusal(HOLDS)).resolves.toContain("repair forward");
    },
  );

  it.each(TABLES)("is refused once %s holds a row", async (table) => {
    await own.query(`insert into ${T(table)} values (1)`);
    await expect(refusal()).resolves.toContain("repair forward");
  });
});
