import type { Json } from "@asym/database/types";
import type { Client } from "pg";
import { z } from "zod";

import {
  changeImportsSweep,
  readImportsSweep,
} from "../../../../packages/api/src/admin/imports-migration/retention-operations";
import type { SweepChange } from "../../../../packages/api/src/admin/imports-migration/retention-operations";
import type { RetentionStorage } from "../../../../packages/api/src/admin/imports-migration/retention-ports";
import { createRetentionSweepJob } from "../../../../packages/api/src/admin/imports-migration/retention-sweep-job";
import type { ChunkJob } from "../../../../packages/api/src/workflows/chunk-job";
import { requestImportSweeps } from "../../../../packages/api/src/workflows/sweep-requests";
import { recordedTelemetry } from "../issue-2545/harness";
import { LEDGER, TABLE } from "../issue-2547/database-world";
import { clientOf, deliver, outbox } from "../issue-2547/harness";
import type { SentEvent, World } from "../issue-2547/harness";
import { clientOf as signedIn } from "../issue-2552/harness";
import type { World as SwitchWorld } from "../issue-2552/harness";
import { confirmedImport, peopleFile } from "../issue-2557/job-scenarios";
import type { RealWorld } from "../issue-2557/real-world";

export const T = (name: string) => `public.imports_migration_${name}`;

export const STAGING = [
  "held_rows",
  "plan_decisions",
  "staged_rows",
  "plan_revisions",
  "mapping_versions",
];

const counted = z.object({ n: z.number() });

export const countOf = async (
  db: Client,
  table: string,
  where = "true",
  values: unknown[] = [],
) => {
  const { rows } = await db.query(
    `select count(*)::int as n from ${table} where ${where}`,
    values,
  );

  return counted.parse(rows[0]).n;
};

const findingsSchema = z.array(
  z.object({
    artifact_class: z.string(),
    answer: z.string(),
    size_bytes: z.coerce.number(),
    rule_version: z.number(),
  }),
);

const logSchema = z.array(
  z.object({
    artifact_retention_class: z.string(),
    size_bytes: z.number(),
    rule_version: z.number(),
    verification_result: z.string(),
  }),
);

const runsSchema = z.array(
  z.object({
    state: z.string(),
    seen_count: z.number(),
    due_count: z.number(),
    kept_count: z.number(),
    deleted_count: z.number(),
    failed_count: z.number(),
  }),
);

export const findingsOf = async (db: Client, artifactId: string) => {
  const { rows } = await db.query(
    `select artifact_class, answer, size_bytes, rule_version
       from ${T("sweep_findings")} where artifact_id = $1 order by place`,
    [artifactId],
  );

  return findingsSchema.parse(rows);
};

export const answersOf = async (db: Client, artifactId: string) =>
  (await findingsOf(db, artifactId)).map(({ answer }) => answer);

export const runsOf = async (db: Client, tenantId: string) => {
  const { rows } = await db.query(
    `select state, seen_count, due_count, kept_count, deleted_count, failed_count
       from ${T("sweep_runs")} where tenant_id = $1 order by period_start`,
    [tenantId],
  );

  return runsSchema.parse(rows);
};

export const logOf = async (db: Client, artifactId: string) => {
  const { rows } = await db.query(
    `select artifact_retention_class, size_bytes::int as size_bytes, rule_version, verification_result
       from ${T("deletion_log")} where artifact_id = $1`,
    [artifactId],
  );

  return logSchema.parse(rows);
};

export const editing = async (
  db: Client,
  tables: readonly string[],
  edit: () => Promise<void>,
) => {
  for (const table of tables) {
    await db.query(`alter table ${T(table)} disable trigger user`);
  }

  await edit();

  const { rows } = await db.query(
    `select tgrelid::regclass::text as table, quote_ident(tgname) as name
       from pg_trigger where not tgisinternal and tgrelid = any ($1::regclass[])`,
    [tables.map(T)],
  );

  for (const { table, name } of z
    .array(z.object({ table: z.string(), name: z.string() }))
    .parse(rows)) {
    await db.query(`alter table ${table} enable always trigger ${name}`);
  }
};

export const addCorrection = async (db: Client, importId: string) => {
  await db.query(
    `with edit as (
       insert into ${T("plan_edits")} (tenant_id, environment, import_id, revision, row_number, column_number, file_id,
         plan_revision, edit_kind, actor_id, operation_id, retention_class)
       select tenant_id, environment, id, revision, 2, 2, file_id, plan_revision, 'fix', gen_random_uuid(),
              gen_random_uuid(), 'run_evidence'
         from ${T("imports")} where id = $1 returning *
     ) insert into ${T("plan_edit_values")}
       select tenant_id, environment, import_id, revision, row_number, column_number, '', 'Reyes', 'digest',
              'plan_edit_cell_values' from edit`,
    [importId],
  );
};

export const age = async (db: Client, importId: string, days: number) => {
  await editing(
    db,
    ["imports", "import_steps", "import_activity"],
    async () => {
      await db.query(
        `update ${T("imports")}
          set created_at = created_at - make_interval(days => $2),
              finished_at = finished_at - make_interval(days => $2),
              first_finished_at = first_finished_at - make_interval(days => $2),
              reversal_deadline = reversal_deadline - make_interval(days => $2),
              plan_started_at = plan_started_at - make_interval(days => $2),
              checking_started_at = checking_started_at - make_interval(days => $2)
        where id = $1`,
        [importId, days],
      );

      for (const table of ["import_steps", "import_activity"]) {
        await db.query(
          `update ${T(table)} set recorded_at = recorded_at - make_interval(days => $2)
          where import_id = $1`,
          [importId, days],
        );
      }
    },
  );
};

const nextDay = async (db: Client) => {
  await editing(db, ["sweep_runs"], async () => {
    await db.query(
      `do $$ declare r record; begin
         for r in select ctid from ${T("sweep_runs")} order by period_start loop
           update ${T("sweep_runs")} set period_start = period_start - interval '1 day' where ctid = r.ctid;
         end loop;
       end $$`,
    );
  });
  await db.query(`delete from ${TABLE} where subject_type = 'import_sweep'`);
  await db.query(`delete from ${LEDGER} where subject_type = 'import_sweep'`);
};

export const requestSweeps = async (
  db: Client,
  limit: number,
): Promise<Json> => {
  const { rows } = await db.query(
    "select coalesce(jsonb_agg(to_jsonb(r)), '[]') as found from public.request_import_sweeps($1) as r",
    [limit],
  );

  return z.object({ found: z.json() }).parse(rows[0]).found;
};

export function sweeping(
  db: Client,
  world: RealWorld,
  storage?: RetentionStorage,
) {
  const calls: string[] = [];
  const telemetry = recordedTelemetry();
  const box = outbox();

  const job = createRetentionSweepJob(telemetry.ports, {
    storedFiles: storage,
  });

  const operator = signedIn(world.backend, "operator");
  const listeners: ((name: string) => Promise<void>)[] = [];

  const work: World = {
    ...world.work,
    rpc: async (name, args) => {
      calls.push(name);

      for (const listener of listeners) {
        await listener(name);
      }

      await db.query("select set_config('app.current_tenant_id', '', true)");

      if (name !== "request_import_sweeps") {
        return await world.work.rpc(name, args);
      }

      await db.query("set local role service_role");
      const data = await requestSweeps(db, z.int().parse(args.p_limit));
      await db.query("reset role");

      return { data };
    },
  };

  const scan = async () =>
    await requestImportSweeps({
      client: clientOf(work),
      dispatcher: box.dispatcher,
    });

  const request = async () => {
    let requested = 0;
    let failed = 0;
    let answer = await scan();

    while (answer.requested > 0) {
      requested += answer.requested;
      failed += answer.failed;
      answer = await scan();
    }

    return { requested, failed };
  };

  const run = async (event: SentEvent, attempt = 0, asked: ChunkJob = job) =>
    await deliver(work, asked, box, event, attempt);

  const eventsOf = (tenantId: string) =>
    box.events
      .splice(0)
      .filter(({ data }) => z.string().parse(data.tenantId) === tenantId);

  const sweep = async (tenantId = world.A) => {
    await request();
    const outcomes = [];

    for (
      let events = eventsOf(tenantId);
      events.length > 0;
      events = eventsOf(tenantId)
    ) {
      for (const event of events) {
        outcomes.push(await run(event));
      }
    }

    return outcomes;
  };

  const settings = async () => {
    const read = await readImportsSweep(operator);

    if (read.outcome === "refused") {
      throw new Error(read.code);
    }

    return new Map(read.settings.map((row) => [row.target, row]));
  };

  const set = async (target: string, state: SweepChange["state"]) =>
    await changeImportsSweep(operator, {
      target,
      state,
      reason: "AL-2555",
      expectedRevision: (await settings()).get(target)?.revision ?? -1,
    });

  return {
    work,
    calls,
    box,
    telemetry,
    operator,
    beforeCalls: (listener: (typeof listeners)[number]) =>
      listeners.push(listener),
    request,
    run,
    eventsOf,
    sweep,
    settings,
    set,
    nextDay: async () => {
      await nextDay(db);
    },
    startDeleting: async (...classes: readonly string[]) => {
      await sweep();
      await nextDay(db);
      await db.query(
        `insert into ${T("sweep_class_reports")} (environment, artifact_class, rule_version)
         select private.imports_environment(), c::public.imports_migration_retention_class, private.imports_deletion_rule_version()
           from unnest($1::text[]) c on conflict do nothing`,
        [classes],
      );

      for (const target of classes) {
        const changed = await set(target, "deleting");

        if (changed.outcome !== "changed") {
          throw new Error(JSON.stringify(changed));
        }
      }
    },
  };
}

export async function finishedImport(world: RealWorld & SwitchWorld, rows = 3) {
  const s = await confirmedImport(world, peopleFile(rows), 1);
  await s.start();
  await s.drain();

  return s;
}
