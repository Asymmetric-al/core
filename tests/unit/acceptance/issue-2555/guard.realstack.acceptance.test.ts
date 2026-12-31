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
import { stage, toReview, turnOn } from "../issue-2557/harness";
import { peopleFile } from "../issue-2557/job-scenarios";
import { codeOf, realWorld } from "../issue-2557/real-world";
import {
  IN_CUSTODY,
  REVIEWED_RULES,
  STATUS_RULES,
  STAYS_WITH_THE_IMPORT,
  WITHOUT_A_SOURCE,
} from "./artifact-tables";
import {
  age,
  answersOf,
  countOf,
  editing,
  finishedImport,
  logOf,
  requestSweeps,
  runsOf,
  sweeping,
  T,
} from "./sweep-world";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const NAME = "20270357365580_al2555_retention_sweep.sql";
const HOLDS = "20270357365581_al2555_legal_hold.sql";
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

      await expect(sweeps.run(event)).resolves.toMatchObject({
        next: "dispatched",
      });
      const [upload] = sweeps.eventsOf(world.A);

      if (!upload) {
        throw new Error("Missing upload page");
      }

      await expect(sweeps.run(upload)).resolves.toMatchObject({
        next: "dispatched",
      });
      const [corrections] = sweeps.eventsOf(world.A);

      if (!corrections) {
        throw new Error("Missing correction values page");
      }

      await expect(sweeps.run(corrections)).resolves.toMatchObject({
        next: "dispatched",
      });
      const [last] = sweeps.eventsOf(world.A);

      if (!last) {
        throw new Error("Missing earlier values page");
      }

      await expect(sweeps.run(last)).rejects.toThrow(/./);
      await sweeps.work.expireLeases();
      await expect(sweeps.run(last)).resolves.toMatchObject({
        outcome: "completed",
        next: "none",
      });
      await expect(sweeps.run(last)).resolves.toMatchObject({
        replayed: true,
      });
      await expect(runsOf(db, world.A)).resolves.toMatchObject([
        {},
        { state: "finished", seen_count: 2, deleted_count: 1 },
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
      const [upload] = sweeps.eventsOf(world.A);

      if (!upload) {
        throw new Error("Missing upload page");
      }

      await expect(sweeps.run(upload)).resolves.toMatchObject({
        next: "dispatched",
      });
      const [corrections] = sweeps.eventsOf(world.A);

      if (!corrections) {
        throw new Error("Missing correction values page");
      }

      await expect(sweeps.run(corrections)).resolves.toMatchObject({
        next: "dispatched",
      });
      const [last] = sweeps.eventsOf(world.A);

      if (!last) {
        throw new Error("Missing earlier values page");
      }

      await sweeps.run(last);

      expect(sweeps.calls).toEqual([
        "claim_workflow_chunk",
        "report_import_sweep_page",
        "complete_workflow_chunk",
        "record_workflow_dispatch_outcome",
        "claim_workflow_chunk",
        "report_import_sweep_page",
        "complete_workflow_chunk",
        "record_workflow_dispatch_outcome",
        "claim_workflow_chunk",
        "report_import_sweep_page",
        "complete_workflow_chunk",
        "record_workflow_dispatch_outcome",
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

      expect(outcomes).toHaveLength(6);
      await expect(runsOf(db, world.A)).resolves.toMatchObject([
        { state: "finished", seen_count: 122 },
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
            and (c.relname = 'imports_migration_plan_edits' or not exists (
              select from pg_constraint k
               where k.conrelid = c.oid and k.contype = 'c' and k.conkey = array[a.attnum]
                 and pg_get_constraintdef(k.oid) ~ '^CHECK \\(\\(retention_class = ''run_evidence''::(public\\.)?imports_migration_retention_class\\)\\)$'))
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
        "A table with a Retention class is in no source, so nothing ever deletes its rows, or a source names a table without a class. Add the table to tenant_guard.sweep_sources, list_sweep_artifacts, sweep_artifact_size and delete_sweep_piece, or say in WITHOUT_A_SOURCE why it holds nothing to delete.",
      ).toEqual(names(covered));
    });

    const namesOf = async (sql: string, values: unknown[] = []) => {
      const { rows } = await db.query(sql, values);

      return z
        .array(z.object({ name: z.string() }))
        .parse(rows)
        .map(({ name }) => name);
    };

    const sweptBySource = async () => {
      const { rows } = await db.query(
        "select source, tables from tenant_guard.sweep_sources() order by place",
      );

      return z
        .array(z.object({ source: z.string(), tables: z.array(z.string()) }))
        .parse(rows);
    };

    const holdingOn = async () => {
      const found: string[] = [];

      for (const { source, tables } of await sweptBySource()) {
        const referring = await namesOf(
          `select distinct c.relname as name
             from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_class p on p.oid = k.confrelid
            where k.contype = 'f' and p.relnamespace = 'public'::regnamespace and p.relname = any ($1) order by 1`,
          [tables],
        );

        found.push(
          ...referring
            .filter(
              (name) =>
                !tables.includes(name) && !STAYS_WITH_THE_IMPORT.has(name),
            )
            .map((name) => `${name} holds on to ${source}`),
        );
      }

      return found;
    };

    it("knows every table that refers to a swept one, for each source", async () => {
      expect((await sweptBySource()).length).toBeGreaterThan(0);
      await expect(
        holdingOn(),
        "A row of this table stops the deletion of the other source's artifact, also when the table has a source of its own. Add it to the tables of that source in tenant_guard.sweep_sources, and to its branch in sweep_artifact_size and delete_sweep_piece, or say in STAYS_WITH_THE_IMPORT why no such row can be there.",
      ).resolves.toEqual([]);
    });

    it("would find a table that has a source of its own and still holds on to a mapping", async () => {
      await db.query(`
        create table public.acc2555_uploads (
          tenant_id uuid, environment text, import_id uuid, version integer,
          foreign key (tenant_id, environment, import_id, version) references ${T("mapping_versions")} (tenant_id, environment, import_id, version) on delete restrict);
        alter function tenant_guard.sweep_sources() rename to acc2555_sources;
        create function tenant_guard.sweep_sources()
        returns table (source text, place integer, cadence text,
                       classes public.imports_migration_retention_class[], tables text[])
        language sql immutable set search_path = ''
        as $$ select * from tenant_guard.acc2555_sources()
              union all
              select 'uploads', 2, 'daily', array['import_file']::public.imports_migration_retention_class[],
                     array['acc2555_uploads'] $$;
      `);

      await expect(holdingOn()).resolves.toEqual([
        "acc2555_uploads holds on to imports",
      ]);
    });

    const withEdit = async (id: string) => {
      await db.query(
        `with edit as (
           insert into ${T("plan_edits")} (tenant_id,environment,import_id,revision,row_number,column_number,file_id,plan_revision,edit_kind,actor_id,operation_id,retention_class)
           select tenant_id,environment,id,revision,2,2,file_id,plan_revision,'fix',gen_random_uuid(),gen_random_uuid(),'run_evidence'
             from ${T("imports")} where id=$1 returning *
         ) insert into ${T("plan_edit_values")}
           select tenant_id,environment,import_id,revision,row_number,column_number,'','Reyes','digest','plan_edit_cell_values' from edit`,
        [id],
      );
    };

    const withEarlierValue = async (id: string) => {
      await db.query(
        `with effect as (
           insert into ${T("import_effects")} (tenant_id,environment,import_id,row_number,ordinal,kind,part,stays,record_id,field_key,write_id,written_in,written_by,retention_class)
           select tenant_id,environment,id,2,100,'field_replaced','fill_in',false,gen_random_uuid(),'last_name',gen_random_uuid(),'import',gen_random_uuid(),'run_evidence'
             from ${T("imports")} where id=$1 returning *
         ) insert into ${T("reversal_prior_values")}
           select tenant_id,environment,import_id,row_number,ordinal,'value','text','"Reyes"',gen_random_uuid(),'reversal_prior_values' from effect`,
        [id],
      );
    };

    const draftWithEverything = async () => {
      const { world, sweeps } = await setup();
      const { id } = await toReview(stage(world), peopleFile(2), 1);
      await withEdit(id);
      await db.query(
        `insert into ${T("plan_decisions")} (tenant_id, environment, import_id, plan_revision, row_number, revision, choice, reason_code, actor_id, operation_id, retention_class)
         select tenant_id, environment, import_id, plan_revision, row_number, 1, 'leave_out', 'not_needed', gen_random_uuid(), gen_random_uuid(), 'run_staging'
           from ${T("staged_rows")} where import_id = $1`,
        [id],
      );
      await editing(db, ["held_rows"], async () => {
        await db.query(
          `insert into ${T("held_rows")} (tenant_id, environment, import_id, plan_revision, row_number, record_id, record_revision, state, prepared_by, retention_class)
           select tenant_id, environment, import_id, plan_revision, row_number, gen_random_uuid(), 'x', 'held', gen_random_uuid(), 'run_staging'
             from ${T("staged_rows")} where import_id = $1`,
          [id],
        );
      });

      await age(db, id, 15);
      await sweeps.sweep();
      await expect(
        countOf(db, T("imports"), "id = $1 and status = 'discarded'", [id]),
      ).resolves.toBe(1);

      return { tenantId: world.A, id };
    };

    const fullUpload = async () => {
      const { world } = await setup();
      const { file } = await toReview(stage(world), peopleFile(2), 1);

      if (!file) {
        throw new Error("Missing file");
      }

      return { tenantId: world.A, id: file.id };
    };

    const FULL_ARTIFACTS = new Map([
      ["imports", draftWithEverything],
      ["uploads", fullUpload],
      [
        "plan_edit_values",
        async () => {
          const { world } = await setup();
          const { id } = await finishedImport(world);
          await withEdit(id);

          return { tenantId: world.A, id };
        },
      ],
      [
        "reversal_prior_values",
        async () => {
          const { world } = await setup();
          const { id } = await finishedImport(world);
          await withEarlierValue(id);

          return { tenantId: world.A, id };
        },
      ],
    ]);

    const deletions = async () => {
      const { rows } = await db.query(
        "select relname as name, n_tup_del::int as rows from pg_stat_xact_user_tables where n_tup_del > 0",
      );

      return new Map(
        z
          .array(z.object({ name: z.string(), rows: z.number() }))
          .parse(rows)
          .map(({ name, rows: deleted }) => [name, deleted]),
      );
    };

    const verifyCustody = async (
      source: string,
      artifact: Awaited<ReturnType<typeof fullUpload>> | undefined,
      before: Awaited<ReturnType<typeof deletions>>,
    ) => {
      const namesCustody: unknown = expect.stringContaining("custody");
      await db.query("savepoint custody");
      await expect(
        db.query("select tenant_guard.delete_sweep_piece($1,$2,$3,1000)", [
          artifact?.tenantId,
          source,
          artifact?.id,
        ]),
      ).rejects.toMatchObject({
        code: "55000",
        message: namesCustody,
      });
      await db.query("rollback to savepoint custody");
      await expect(deletions()).resolves.toEqual(before);
      expect(
        (
          await db.query(
            "select id from public.imports_migration_uploads where id=$1",
            [artifact?.id],
          )
        ).rowCount,
      ).toBe(1);
    };

    it("deletes from the tables that each source names, and from no other", async () => {
      const swept = await sweptBySource();

      expect(
        swept.map(({ source }) => source),
        "Say in FULL_ARTIFACTS how to make an artifact of this source with a row in each of its tables.",
      ).toEqual([...FULL_ARTIFACTS.keys()]);

      for (const { source, tables } of swept) {
        const artifact = await FULL_ARTIFACTS.get(source)?.();
        const before = await deletions();

        if (IN_CUSTODY.has(source)) {
          await verifyCustody(source, artifact, before);
          continue;
        }

        const { rows } = await db.query(
          "select tenant_guard.delete_sweep_piece($1, $2, $3, 1000) as gone",
          [artifact?.tenantId, source, artifact?.id],
        );

        expect(rows).toEqual([{ gone: true }]);
        const after = await deletions();

        expect(
          [...after]
            .flatMap(([name, deleted]) =>
              deleted > (before.get(name) ?? 0) ? [name] : [],
            )
            .sort(),
          `tenant_guard.delete_sweep_piece doesn't empty the tables that tenant_guard.sweep_sources names for ${source}. Make both say the same, and give the artifact in FULL_ARTIFACTS a row in each table.`,
        ).toEqual([...tables].sort());
      }
    });

    it("has a rule for every status of an import", async () => {
      const { rows } = await db.query(
        `select (regexp_matches(pg_get_constraintdef(oid), '''([a-z_]+)''::text', 'g'))[1] as name
           from pg_constraint where conname = 'imports_migration_imports_status_check'`,
      );

      const statuses = z.array(z.object({ name: z.string() })).parse(rows);
      expect(statuses.length).toBeGreaterThan(3);
      expect(
        statuses
          .map(({ name }) => name)
          .filter((name) => !STATUS_RULES.has(name)),
        "Without a rule in tenant_guard.list_sweep_artifacts such an import is kept for ever. Add the rule there, raise private.imports_deletion_rule_version, and name the status in STATUS_RULES.",
      ).toEqual([]);
    });

    it("has a new version for every change of the rules", async () => {
      const { rows } = await db.query(
        `select private.imports_deletion_rule_version() as version,
                encode(sha256(convert_to(
                  (select string_agg(p.prosrc, E'\n' order by p.oid::regprocedure::text)
                     from pg_proc p
                    where p.oid in (
                      'private.imports_deletion_date(public.imports_migration_retention_class, jsonb)'::regprocedure,
                      'private.imports_tenant_closed_at(uuid)'::regprocedure,
                      'private.guard_imports_migration_upload()'::regprocedure,
                      'private.forget_imports_migration_file_content()'::regprocedure,
                      'tenant_guard.import_file_read_open(uuid, uuid, integer)'::regprocedure,
                      'private.remove_discarded_import_file(uuid, text, uuid, text)'::regprocedure,
                      'tenant_guard.delete_sweep_piece(uuid, text, uuid, integer)'::regprocedure,
                      'tenant_guard.delete_import_sweep_artifact(uuid, uuid, bigint, text, uuid, integer)'::regprocedure,
                      'tenant_guard.report_import_sweep_page(uuid, uuid, bigint)'::regprocedure,
                      'tenant_guard.draft_discard_due(public.imports_migration_imports)'::regprocedure,
                      'tenant_guard.import_draft_file_in_use(uuid, uuid, uuid)'::regprocedure,
                      'tenant_guard.list_upload_artifacts(uuid, uuid, integer, uuid)'::regprocedure,
                      'tenant_guard.import_still_files_duplicates(uuid, uuid)'::regprocedure,
                      'tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid)'::regprocedure))
                  || (select jsonb_agg(to_jsonb(s) order by s.place) from tenant_guard.sweep_sources() s)::text,
                  'UTF8')), 'hex') as digest`,
      );

      expect(
        rows,
        "A date rule, a clock or a source has changed. Raise private.imports_deletion_rule_version in the same migration, so that each class is report-only until it is reviewed again; then put the new version and digest into REVIEWED_RULES.",
      ).toEqual([REVIEWED_RULES]);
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

  it("is refused for the Legal hold once a finding says held", async () => {
    await own.query(`insert into ${T("sweep_findings")} values (1, 'held')`);
    await expect(refusal(HOLDS)).resolves.toContain("repair forward");
  });

  it.each(TABLES)("is refused once %s holds a row", async (table) => {
    await own.query(`insert into ${T(table)} values (1)`);
    await expect(refusal()).resolves.toContain("repair forward");
  });
});
