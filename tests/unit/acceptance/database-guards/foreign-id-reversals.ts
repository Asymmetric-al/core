import { randomUUID } from "node:crypto";

import type pg from "pg";
import { z } from "zod";

import { seededRow } from "./foreign-id-organizations";
import type { Organization } from "./foreign-id-organizations";

const REVERSAL = "import reversal";
const REVERSAL_CHUNK = "import reversal dispatch";
const REVERSAL_NOTICE = "import reversal notice dispatch";

const STAFF_COMMANDS = [
  "prepare_import_reversal",
  "confirm_import_reversal",
  "stop_import_reversal",
  "resume_import_reversal",
];

const STAFF_READS = ["read_import_reversals", "read_reversal_items"];

const JOB_STEPS = [
  "read_reversal_job",
  "read_reversal_page",
  "record_reversal_page",
  "start_waiting_reversal",
  "apply_reversal_chunk",
  "interrupt_reversal",
  "give_up_reversal",
];

const NOTICE_STEPS = ["read_reversal_notice", "ack_reversal_notice"];

export const REVERSAL_NAMED_ROWS = Object.fromEntries<string | null>([
  ...[...STAFF_COMMANDS, ...STAFF_READS].map(
    (name) => [`${name}.membership_id`, "staff membership"] as const,
  ),
  ...STAFF_COMMANDS.map((name) => [`${name}.operation_id`, null] as const),
  ...[
    "confirm_import_reversal",
    "stop_import_reversal",
    "resume_import_reversal",
    "read_reversal_items",
  ].map((name) => [`${name}.reversal_id`, REVERSAL] as const),
  ["read_reversal_items.after_page_key", null],
  ...JOB_STEPS.map(
    (name) => [`${name}.dispatch_request_id`, REVERSAL_CHUNK] as const,
  ),
  ...NOTICE_STEPS.map(
    (name) => [`${name}.dispatch_request_id`, REVERSAL_NOTICE] as const,
  ),
]);

export const REVERSAL_JSON_ARGUMENTS = {
  "confirm_import_reversal.counts": {
    namesNoRow: "How many corrections the person has read before Confirm",
    value: {
      total: 1,
      effects: 1,
      ready: 1,
      owner: 0,
      stays: 0,
      restores: 0,
      empties: 0,
      removals: 0,
      people: 1,
      households: 0,
      trashes: 0,
      revisions: 0,
    },
  },
  "record_reversal_page.decisions": {
    namesNoRow: "What becomes of each correction of the anchored page",
    value: [{ row_number: 1, ordinal: 1, code: "untouched" }],
  },
};

export const nameReversalRows = ({ rows }: Organization) => {
  for (const name of [REVERSAL, REVERSAL_CHUNK, REVERSAL_NOTICE]) {
    rows.set(name, { id: randomUUID() });
  }
};

type Stage =
  | "eligible"
  | "preparing"
  | "prepared"
  | "waiting"
  | "running"
  | "stopped"
  | "finished";

const TABLES = [
  "imports_migration_imports",
  "imports_migration_row_outcomes",
  "imports_migration_import_effects",
  "imports_migration_import_reversals",
  "imports_migration_reversal_items",
  "imports_migration_reversal_outcomes",
  "imports_migration_reversal_steps",
  "imports_migration_job_turns",
];

async function withoutGuards(db: pg.Client, work: () => Promise<void>) {
  const { rows } = await db.query(
    `SELECT c.relname AS "table", t.tgname AS "trigger"
       FROM pg_catalog.pg_trigger AS t
       JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
      WHERE c.relnamespace = 'public'::regnamespace
        AND c.relname = ANY ($1::text[])
        AND t.tgenabled = 'A'
        AND NOT t.tgisinternal`,
    [TABLES],
  );

  const guards = z
    .array(z.object({ table: z.string(), trigger: z.string() }))
    .parse(rows);

  for (const { table, trigger } of guards) {
    await db.query(`ALTER TABLE public.${table} DISABLE TRIGGER ${trigger}`);
  }

  await work();

  for (const { table, trigger } of guards) {
    await db.query(
      `ALTER TABLE public.${table} ENABLE ALWAYS TRIGGER ${trigger}`,
    );
  }
}

const idOf = (organization: Organization, name: string, column = "id") =>
  String(seededRow(organization, name)[column]);

async function finishImport(db: pg.Client, organization: Organization) {
  const tenant = organization.side.tenant;
  const importId = idOf(organization, "public.imports_migration_imports");
  const person = idOf(organization, "public.donors", "party_id");

  await db.query(
    `UPDATE public.imports_migration_imports
        SET status = 'done',
            revision = 1,
            profile_id = 'staff-import',
            row_count = 1,
            new_count = 1,
            written_count = 1,
            not_written_count = 0,
            no_result_count = 0,
            partly_saved_count = 0,
            importing_stopped = NULL,
            writing_token = NULL,
            first_finished_at = now() - interval '1 day',
            finished_at = now() - interval '1 day',
            reversal_deadline = now() + interval '29 days'
      WHERE id = $1`,
    [importId],
  );
  await db.query(
    `UPDATE public.imports_migration_row_outcomes
        SET captured_effects = 1
      WHERE import_id = $1`,
    [importId],
  );
  await db.query(
    `INSERT INTO public.imports_migration_import_effects
         (tenant_id, environment, import_id, row_number, ordinal, kind, part, stays, record_id,
          written_in, written_by, retention_class)
       VALUES ($1, private.imports_environment(), $2, 1, 1, 'person_created', 'person', false, $3,
               'import', $4, 'run_evidence')`,
    [tenant, importId, person, organization.staff.user],
  );
}

async function openAttempt(
  db: pg.Client,
  organization: Organization,
  stage: Exclude<Stage, "eligible">,
) {
  const tenant = organization.side.tenant;
  const importId = idOf(organization, "public.imports_migration_imports");
  const reversalId = idOf(organization, REVERSAL);
  const { user, assignment } = organization.staff;
  const isConfirmed = !["preparing", "prepared"].includes(stage);
  const isDone = stage === "running" || stage === "finished";
  const ready = stage === "preparing" ? 0 : 1;

  await db.query(
    `INSERT INTO public.imports_migration_import_reversals (
         tenant_id, environment, import_id, reversal_id, state, version, source_revision, through_write,
         prepared_by, prepare_profile, prepare_assignment, requested_at, prepared_at, expires_at,
         total, effects, ready, owner_count, stays, restores, empties, removals, people, households, trashes, revisions,
         confirmed_at, confirmed_by, confirm_profile, confirm_assignment,
         acting_user, acting_profile, acting_assignment, generation, next_chunk, last_progress_at,
         work_rank, work_no, examined, applied, skipped,
         stopped_by, stop_requested_at, stopped_at, cause, finished_at, retention_class)
       SELECT $1, private.imports_environment(), $2, $3, $4, 1, 1,
              (SELECT max(e.write_order) FROM public.imports_migration_import_effects AS e WHERE e.import_id = $2),
              $5, p.id, $6, now() - interval '3 hours',
              CASE WHEN $7 = 1 THEN now() - interval '2 hours' END,
              CASE WHEN $7 = 1 THEN now() + interval '22 hours' END,
              $7, $7, $7, 0, 0, 0, 0, 0, $7, 0, 0, 0,
              CASE WHEN $8 THEN now() - interval '1 hour' END,
              CASE WHEN $8 THEN $5::uuid END, CASE WHEN $8 THEN p.id END, CASE WHEN $8 THEN $6::uuid END,
              $5, p.id, $6, CASE WHEN $8 THEN 2 ELSE 1 END, 1, now() - interval '1 hour',
              CASE WHEN $9 THEN 2 ELSE 0 END, CASE WHEN $9 THEN 1 ELSE 0 END,
              CASE WHEN $9 THEN 1 ELSE 0 END, CASE WHEN $9 THEN 1 ELSE 0 END, 0,
              CASE WHEN $4 = 'stopped' THEN $5::uuid END,
              CASE WHEN $4 = 'stopped' THEN now() - interval '30 minutes' END,
              CASE WHEN $4 = 'stopped' THEN now() - interval '30 minutes' END,
              CASE WHEN $4 = 'stopped' THEN 'asked' END,
              CASE WHEN $4 = 'finished' THEN now() - interval '30 minutes' END,
              'run_evidence'
         FROM (SELECT private.eve_actor_profile_id($5) AS id) AS p`,
    [
      tenant,
      importId,
      reversalId,
      stage === "waiting" ? "running" : stage,
      user,
      assignment,
      ready,
      isConfirmed,
      isDone,
    ],
  );

  if (stage !== "preparing") {
    await db.query(
      `INSERT INTO public.imports_migration_reversal_items
           (tenant_id, environment, import_id, reversal_id, item_no, page_key, family, bucket, reason, action,
            empties, work_rank, covered, row_number, ordinal, retention_class)
         VALUES ($1, private.imports_environment(), $2, $3, 1, gen_random_uuid(), 'people', 'now', 'untouched',
                 'archive_person', false, 2, 1, 1, 1, 'run_evidence')`,
      [tenant, importId, reversalId],
    );
  }

  if (isDone) {
    await db.query(
      `INSERT INTO public.imports_migration_reversal_outcomes
           (tenant_id, environment, import_id, reversal_id, item_no, generation, chunk, actor_id, happened_at,
            code, receipt_id, retention_class)
         VALUES ($1, private.imports_environment(), $2, $3, 1, 2, 1, $4, now() - interval '40 minutes',
                 'person_archived', gen_random_uuid(), 'run_evidence')`,
      [tenant, importId, reversalId, user],
    );
  }

  if (isConfirmed) {
    await db.query(
      `INSERT INTO public.imports_migration_reversal_steps
           (tenant_id, environment, import_id, reversal_id, step, actor_id, at, generation, version,
            operation_id, expected_version, expected_import_revision, result, requested_reversal_id, retention_class)
         SELECT $1, private.imports_environment(), $2, $3, s.step, $4, now() - interval '1 hour', 2, 1,
                CASE WHEN s.step = 'confirm' THEN gen_random_uuid() END,
                CASE WHEN s.step = 'confirm' THEN 1 END,
                CASE WHEN s.step = 'confirm' THEN 1 END,
                s.result,
                CASE WHEN s.step = 'confirm' THEN $3::uuid END,
                'run_evidence'
           FROM (VALUES (1, 'confirm', 'running'), (2, 'finish', 'finished')) AS s (place, step, result)
          WHERE s.step = 'confirm' OR $5
          ORDER BY s.place`,
      [tenant, importId, reversalId, user, stage === "finished"],
    );
    await db.query(
      `INSERT INTO public.imports_migration_job_turns
           (tenant_id, environment, import_id, job_id, turn_no, kind, generation, first_chunk, actor_profile,
            confirmed_user, queued_at, started_at, released_at, release_code, retention_class)
         VALUES ($1, private.imports_environment(), $2, $3, 1, 'import_reversal', 2, 1,
                 private.eve_actor_profile_id($4), $4, now() - interval '1 hour',
                 CASE WHEN $5 <> 'waiting' THEN now() - interval '1 hour' END,
                 CASE WHEN $5 IN ('stopped', 'finished') THEN now() - interval '30 minutes' END,
                 CASE WHEN $5 IN ('stopped', 'finished') THEN $5 END,
                 'run_evidence')`,
      [tenant, importId, reversalId, user, stage],
    );
  }
}

async function handOut(
  db: pg.Client,
  organization: Organization,
  subject: { type: string; dispatch: string; generation: number },
) {
  const { type, dispatch, generation } = subject;
  const reversalId = idOf(organization, REVERSAL);
  const dispatchId = idOf(organization, dispatch);

  await db.query(
    `INSERT INTO public.workflow_dispatch_requests
         (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status, context)
       VALUES ($1, $2, 'imports-migration', 'workflows/chunk.requested', $3, $4, $5, 'dispatched',
               jsonb_build_object('planRevision', $6::integer, 'chunk', 1,
                                  'actorId', private.eve_actor_profile_id($7)))`,
    [
      dispatchId,
      organization.side.tenant,
      type,
      reversalId,
      `workflow-chunk/${type}/${reversalId}/${generation}/1`,
      generation,
      organization.staff.user,
    ],
  );
  await db.query(
    `INSERT INTO public.workflow_chunk_leases
         (tenant_id, subject_type, subject_id, plan_revision, chunk_key, dispatch_request_id, fencing_token,
          chunk_size, status, lease_expires_at)
       VALUES ($1, $2, $3, $4, 1, $5, 1, 50, 'leased', clock_timestamp() + interval '1 hour')`,
    [organization.side.tenant, type, reversalId, generation, dispatchId],
  );
}

const reachStage =
  (stage: Stage) =>
  async (
    db: pg.Client,
    organizations: { north: Organization; south: Organization },
  ) => {
    await db.query(
      `INSERT INTO public.imports_migration_global_reversal_changes
           (environment, revision, was_on, is_on, operator_id)
         SELECT private.imports_environment(), coalesce(max(c.revision), 0) + 1, false, true, $1
           FROM public.imports_migration_global_reversal_changes AS c
          WHERE c.environment = private.imports_environment()`,
      [organizations.north.operator.user],
    );

    await withoutGuards(db, async () => {
      for (const organization of [organizations.north, organizations.south]) {
        await finishImport(db, organization);

        if (stage !== "eligible") {
          await openAttempt(db, organization, stage);
          await handOut(db, organization, {
            type: "import_reversal",
            dispatch: REVERSAL_CHUNK,
            generation: ["preparing", "prepared"].includes(stage) ? 1 : 2,
          });
        }

        if (stage === "finished") {
          await handOut(db, organization, {
            type: "import_reversal_notice",
            dispatch: REVERSAL_NOTICE,
            generation: 1,
          });
        }
      }
    });
  };

const STAGES = {
  prepare_import_reversal: "eligible",
  read_reversal_job: "preparing",
  read_reversal_page: "preparing",
  record_reversal_page: "preparing",
  interrupt_reversal: "preparing",
  give_up_reversal: "preparing",
  confirm_import_reversal: "prepared",
  read_import_reversals: "prepared",
  read_reversal_items: "prepared",
  start_waiting_reversal: "waiting",
  stop_import_reversal: "running",
  apply_reversal_chunk: "running",
  resume_import_reversal: "stopped",
  read_reversal_notice: "finished",
  ack_reversal_notice: "finished",
} satisfies Record<string, Stage>;

export const REVERSAL_CALL_SETUPS = Object.fromEntries(
  Object.entries(STAGES).flatMap(([name, stage]) =>
    ["public", "tenant_guard"].map(
      (schema) => [`${schema}.${name}`, reachStage(stage)] as const,
    ),
  ),
);
