import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { downloadScenarios } from "./download-scenarios";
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
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { drain } from "../issue-2547/harness";
import { holding, holdOf } from "../issue-2555/hold-world";
import { storageDouble } from "../issue-2555/storage-double";
import { age, logOf, sweeping } from "../issue-2555/sweep-world";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  readImport,
  saved,
  stage,
  target,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import { realWorld } from "../issue-2557/real-world";
import { HEADER, knownPeople } from "../issue-2561/people";
import { identifyingCells } from "./identifying-cells";
import { problemRowScenarios } from "./problem-row-scenarios";
import { remappingScenarios } from "./remapping-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const FILE = [
  HEADER,
  "Ana,,ana@file,",
  "Bea,,bea@file,",
  "Cal,Reyes,cal@file,",
].join("\n");

const fix = { action: "fix", row: 2, column: 2, seen: "", value: "Reyes" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2567 has a real database in migrate",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2567 guarded corrections", () => {
  const database = `acc2567_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(ADMIN_URL || "postgresql://localhost");
  url.pathname = `/${database}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  const db = new pg.Client({ connectionString: url.toString() });
  let created = false;

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
    created = true;
    execFileSync(process.execPath, ["scripts/verify/supabase-migrations.mjs"], {
      env: { ...process.env, DATABASE_URL: url.toString() },
      maxBuffer: 256 * 1024 * 1024,
      stdio: "pipe",
    });
    await db.connect();
  }, 600_000);

  beforeEach(async () => {
    await db.query("begin");
  });
  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    try {
      await db.end();
    } finally {
      if (created) {
        await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      }

      await admin.end();
    }
  }, 60_000);

  downloadScenarios(async () => await realWorld(db));
  problemRowScenarios(async () => await realWorld(db));
  identifyingCells(async () => await realWorld(db));
  remappingScenarios(async () => await realWorld(db));

  it("opens both public commands to the server alone, and only with the import rights", async () => {
    const file = "20270357366646_al2567_plan_edits.sql";
    const rights = "20270357366647_al2543_import_rights.sql";

    const batch = (name: string) =>
      readFileSync(`supabase/migrations/${name}`, "utf-8")
        .replace(/^BEGIN;$/mu, "")
        .replace(/^COMMIT;$/mu, "");

    const wrappers = async () =>
      (
        await db.query<{ proname: string; callers: string[] }>(
          `select p.proname, array(
        select acl.grantee::regrole::text
          from aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) acl
         where acl.grantee <> p.proowner and acl.privilege_type='EXECUTE'
      ) as callers from pg_proc p where p.pronamespace='public'::regnamespace
         and p.proname in ('edit_import_problem_rows','read_import_cell_edits') order by 1`,
        )
      ).rows;

    const openTo = (...callers: string[]) => [
      { proname: "edit_import_problem_rows", callers },
      { proname: "read_import_cell_edits", callers },
    ];

    await expect(wrappers()).resolves.toEqual(openTo("service_role"));
    await db.query(batch(`rollback_${rights}`));
    await expect(wrappers()).resolves.toEqual(openTo());
    await db.query(batch(`rollback_${file}`));
    await expect(wrappers()).resolves.toEqual([]);
    await db.query(batch(file));
    await expect(wrappers()).resolves.toEqual(openTo());
    await db.query(batch(rights));
    await expect(wrappers()).resolves.toEqual(openTo("service_role"));
  });

  const setup = async (file = FILE) => {
    const world = await realWorld(db);
    await turnOn(world);
    await turnOn(world, world.B);
    const s = stage(world);
    knownPeople(s);
    const record = await toReview(s, file, 1);
    const request = { ...target(record), planRevision: 1 };
    const id = record.id;

    const confirm = async (planRevision = 1) =>
      await s.commands.confirm(s.caller(), {
        operationId: randomUUID(),
        importId: id,
        planRevision,
        expectedRevision: (await readImport(s, id)).revision,
      });

    const rows = async (group: string, planRevision = 1) =>
      await s.queries.readRows(s.caller(), {
        importId: id,
        planRevision,
        group,
        afterRow: 0,
      });

    return { s, id, world, request, confirm, rows };
  };

  it("rejects invalid batches atomically", async () => {
    const { s, request, id, world } = await setup();

    const { assignmentId, userId } = s.caller().assignment;

    const cell = { row: 2, column: 2, seen: "", value: "Chen" };

    for (const other of [
      cell,
      { ...cell, row: 3, seen: "obsolete" },
      { ...cell, row: 3, value: "😀".repeat(32_767) },
    ]) {
      const result = await db.query(
        "select tenant_guard.edit_import_problem_rows($1,$2,$3,$4,$5,1,$6,'replace',$7) as answer",
        [
          world.A,
          assignmentId,
          userId,
          randomUUID(),
          id,
          request.expectedRevision,
          { request: {}, cells: [cell, other] },
        ],
      );

      expect(result.rows).toMatchObject([
        { answer: { outcome: "changed_elsewhere" } },
      ]);

      expect(
        (
          await db.query(
            "select from public.imports_migration_plan_edits where import_id=$1",
            [id],
          )
        ).rowCount,
      ).toBe(0);
    }
  });

  it("requires values with the edit", async () => {
    const { s, request, id } = await setup();
    await s.commands.editRows(s.caller(), { ...request, ...fix });

    await expect(
      db.query(
        `insert into public.imports_migration_plan_edits
 (tenant_id,environment,import_id,revision,row_number,column_number,file_id,plan_revision,edit_kind,actor_id,operation_id,retention_class)
 select tenant_id,environment,import_id,revision+1,row_number,column_number,file_id,plan_revision,edit_kind,actor_id,gen_random_uuid(),retention_class
 from public.imports_migration_plan_edits where import_id=$1`,
        [id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      message: "import_edit_requires_values",
    });
  });

  it("starts after the supplied row", async () => {
    const { s, id } = await setup();

    await expect(
      s.queries.readRows(s.caller(), {
        importId: id,
        group: "needs_fixing",
        afterRow: 2,
        planRevision: 1,
      }),
    ).resolves.toMatchObject({ rows: [{ row: 3 }] });
  });

  it("audits exactly one request with its actor and counts but no file or person values", async () => {
    const { world, s, id } = await setup();
    const { assignmentId, userId } = s.caller().assignment;

    const download = await s.commands.downloadRows(
      s.caller(),
      { importId: id, planRevision: 1 },
      {
        record: async ({ action, resource, resourceId, facts }) => {
          const answer = await world.work.rpc("record_export_audit", {
            p_membership_id: assignmentId,
            p_actor_user_id: userId,
            p_action: action,
            p_resource_type: resource,
            p_resource_id: resourceId,
            p_details: JSON.stringify(facts),
            p_ip_address: null,
            p_user_agent: null,
          });

          const anyText: unknown = expect.any(String);

          expect(answer).toMatchObject({ data: anyText });
        },
      },
    );

    if (download.outcome === "refused") {
      throw new Error(download.code);
    }

    await new Response(download.stream).arrayBuffer();

    const { rows } = await db.query(
      "select user_id,details,ip_address,user_agent from public.audit_logs where tenant_id=$1 and action='import_rows_downloaded' and resource_type='import' and resource_id=$2",
      [world.A, id],
    );

    expect(rows).toEqual([
      {
        user_id: userId,
        details: { planRevision: 1, rowCount: 2, heldCount: 0 },
        ip_address: null,
        user_agent: null,
      },
    ]);
  });

  it.each([false, true])(
    "keeps corrections under Legal hold and sweeps only what can expire (confirmed %s)",
    async (confirmed) => {
      const { world, s, id, request, confirm } = await setup(
        [HEADER, "Ana,,ana@file,", "Cal,Reyes,cal@file,"].join("\n"),
      );

      const edited = saved(
        await s.commands.editRows(s.caller(), { ...request, ...fix }),
      );

      const evidence = async () =>
        (
          await db.query<{
            actor_id: string;
            recorded_at: Date;
            row_number: number;
            column_number: number;
            old_value: string | null;
            new_value: string | null;
          }>(
            `select e.actor_id,e.recorded_at,e.row_number,e.column_number,v.old_value,v.new_value
       from public.imports_migration_plan_edits e left join public.imports_migration_plan_edit_values v
       using(tenant_id,environment,import_id,revision,row_number,column_number) where e.import_id=$1`,
            [id],
          )
        ).rows;

      const before = await evidence();
      expect(before).toMatchObject([
        { old_value: "", new_value: "Reyes", row_number: 2, column_number: 2 },
      ]);
      await db.query("savepoint retained");
      await expect(
        db.query(
          readFileSync(
            "supabase/migrations/rollback_20270357366646_al2567_plan_edits.sql",
            "utf-8",
          )
            .replace(/^BEGIN;$/mu, "")
            .replace(/^COMMIT;$/mu, ""),
        ),
      ).rejects.toThrow("import_edits_are_kept");
      await db.query("rollback to savepoint retained");

      const finishAndCheck = async () => {
        await checkRows(s, target(edited));
        const started = await confirm(2);

        if (started.outcome === "refused" || !started.job) {
          throw new Error("Confirm failed");
        }

        await expect(
          s.commands.editRows(s.caller(), {
            ...target(started.import),
            planRevision: 2,
            ...fix,
          }),
        ).resolves.toMatchObject({
          outcome: "refused",
          code: "changed_elsewhere",
        });
        await sendJob(started.job, s.planBox.dispatcher);
        await drain(
          world.work,
          createPeopleImportJob({
            owners: s.owners,
            access: s.ports.access,
            registry: REGISTRY,
          }),
          s.planBox,
        );
        await db.query("savepoint confirmed");
        await expect(
          db.query(
            "delete from public.imports_migration_plan_edits where import_id=$1",
            [id],
          ),
        ).rejects.toMatchObject({ code: "55000" });
        await db.query("rollback to savepoint confirmed");
      };

      if (confirmed) {
        await finishAndCheck();
      }

      const { storage } = storageDouble();
      const sweeps = sweeping(db, world, storage);
      const holds = holding(db, world, sweeps, storage);
      await age(db, id, confirmed ? 29 : 13);
      await sweeps.startDeleting(
        ...(confirmed
          ? ["plan_edit_cell_values"]
          : ["import_draft", "run_staging"]),
      );
      await sweeps.sweep();
      await expect(evidence()).resolves.toEqual(before);
      await sweeps.nextDay();
      await age(db, id, 2);
      const hold = holdOf(await holds.placeOn(id));
      await sweeps.sweep();
      await expect(evidence()).resolves.toEqual(before);
      await expect(logOf(db, id)).resolves.toEqual([]);
      await holds.release(hold.id);
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(evidence()).resolves.toEqual(
        confirmed ? [{ ...before[0], old_value: null, new_value: null }] : [],
      );
      await expect(logOf(db, id)).resolves.toMatchObject([
        {
          artifact_retention_class: confirmed
            ? "plan_edit_cell_values"
            : "import_draft",
        },
      ]);
    },
    90_000,
  );

  it("saves the database value, retries once, rejects stale edits and rechecks the latest correction against untouched bytes", async () => {
    const { s, id, request, confirm } = await setup();

    const first = saved(
      await s.commands.editRows(s.caller(), { ...request, ...fix }),
    );

    await expect(
      s.commands.editRows(s.caller(), { ...request, ...fix }),
    ).resolves.toMatchObject({ outcome: "existing" });
    await expect(
      s.commands.editRows(s.caller(), {
        ...request,
        ...fix,
        operationId: randomUUID(),
      }),
    ).resolves.toMatchObject({
      code: "changed_elsewhere",
      present: { changedAt: expect.any(String) as unknown },
    });
    await expect(
      s.commands.editRows(s.caller(), { ...request, ...target(first), ...fix }),
    ).resolves.toMatchObject({ code: "changed_elsewhere" });

    const second = saved(
      await s.commands.editRows(s.caller(), {
        ...target(first),
        planRevision: 1,
        ...fix,
        seen: "Reyes",
        value: "Chen",
      }),
    );

    await expect(confirm()).resolves.toMatchObject({
      code: "check_out_of_date",
    });
    const result = await checkRows(s, target(second));
    expect(result.plan).toMatchObject({ revision: 2, needsFixing: 1, new: 2 });

    const { rows } = await db.query(
      `select e.actor_id, e.row_number,e.column_number,e.plan_revision,e.recorded_at,
      e.retention_class as evidence, v.retention_class,v.old_value,v.new_value
      from public.imports_migration_plan_edits e join public.imports_migration_plan_edit_values v
      using(tenant_id,environment,import_id,revision,row_number,column_number)
      where e.import_id=$1 order by e.revision`,
      [id],
    );

    const common = {
      actor_id: s.caller().assignment.userId,
      row_number: 2,
      column_number: 2,
      plan_revision: 1,
      recorded_at: expect.any(Date) as unknown,
      evidence: "run_evidence",
      retention_class: "plan_edit_cell_values",
    };

    expect(rows).toEqual([
      { ...common, old_value: "", new_value: "Reyes" },
      { ...common, old_value: "Reyes", new_value: "Chen" },
    ]);

    const digests = await db.query(
      "select count(distinct content::jsonb->>'sourceDigest')::int n from public.imports_migration_plan_revisions where import_id=$1",
      [id],
    );

    expect(digests.rows).toEqual([{ n: 1 }]);

    const values = await db.query(
      "select content->'effects' cells from public.imports_migration_staged_rows where import_id=$1 and row_number=2 and plan_revision=2",
      [id],
    );

    expect(values.rows).toMatchObject([
      {
        cells: expect.arrayContaining([
          expect.objectContaining({ value: "Chen" }),
        ]) as unknown,
      },
    ]);
    await expect(
      db.query(
        "insert into public.imports_migration_plan_edit_values(tenant_id,environment,import_id,revision,row_number,column_number,old_value,new_value,cell_change_digest) select tenant_id,environment,import_id,revision,row_number,column_number,old_value,new_value,cell_change_digest from public.imports_migration_plan_edit_values where import_id=$1",
        [id],
      ),
    ).rejects.toMatchObject({ code: "23502", column: "retention_class" });
  });

  it("checks the original operation, revision and payload before replay or Undo", async () => {
    const { s, request, rows } = await setup();
    const a = { ...request, ...fix };
    const first = saved(await s.commands.editRows(s.caller(), a));
    const b = { ...a, ...target(first), row: 3, value: "Chen" };
    const second = saved(await s.commands.editRows(s.caller(), b));
    await expect(s.commands.editRows(s.caller(), a)).resolves.toMatchObject({
      outcome: "existing",
      operationRevision: first.revision,
      import: { revision: second.revision },
    });

    for (const wrong of [
      { ...a, value: "Other" },
      { ...a, row: 3 },
      { ...request, action: "exclude", row: 2 },
      {
        ...target(second),
        planRevision: 1,
        action: "undo",
        undoOperationId: a.operationId,
      },
    ]) {
      await expect(
        s.commands.editRows(s.caller(), wrong),
      ).resolves.toMatchObject({ code: "changed_elsewhere" });
    }

    await expect(
      s.commands.editRows(s.caller(), {
        ...target(second),
        planRevision: 1,
        action: "undo",
        undoOperationId: b.operationId,
      }),
    ).resolves.toMatchObject({ outcome: "recorded", changed: 1 });
    await expect(rows("needs_fixing")).resolves.toMatchObject({
      rows: [
        { row: 2, repairs: [{ value: "Reyes" }] },
        { row: 3, repairs: [{ value: "" }] },
      ],
    });
  });

  it("excludes a single problem and the exact column group, restores before Confirm, writes only New and finishes Needs attention", async () => {
    const { s, id, request, confirm, rows, world } = await setup();

    const one = saved(
      await s.commands.editRows(s.caller(), {
        ...request,
        action: "exclude",
        row: 2,
      }),
    );

    expect(one.plan?.groups).toMatchObject({ left_out: 1, needs_fixing: 1 });
    await expect(rows("left_out")).resolves.toMatchObject({
      rows: [{ row: 2, excluded: true }],
    });

    const back = saved(
      await s.commands.editRows(s.caller(), {
        ...target(one),
        planRevision: 1,
        action: "restore",
        row: 2,
      }),
    );

    expect(back.plan?.groups).toMatchObject({ left_out: 0, needs_fixing: 2 });

    const all = saved(
      await s.commands.editRows(s.caller(), {
        ...target(back),
        planRevision: 1,
        action: "excludeGroup",
        problem: "missing_value",
        column: 2,
      }),
    );

    expect(all.plan?.groups).toMatchObject({ left_out: 2, needs_fixing: 0 });
    const again = await checkRows(s, target(all));
    expect(again.plan?.groups).toMatchObject({ left_out: 2, needs_fixing: 0 });
    const confirmed = await confirm(2);

    if (confirmed.outcome === "refused" || !confirmed.job) {
      throw new Error("Confirm failed");
    }

    await sendJob(confirmed.job, s.planBox.dispatcher);
    await drain(
      world.work,
      createPeopleImportJob({
        owners: s.owners,
        access: s.ports.access,
        registry: REGISTRY,
      }),
      s.planBox,
    );
    await expect(world.outcomes(id)).resolves.toMatchObject([
      { row_number: 4, outcome: "added" },
    ]);
    await expect(readImport(s, id)).resolves.toMatchObject({
      status: "needs_attention",
      written: 1,
    });
  });

  it("does not let a correction steal a decision from an identical row", async () => {
    const { s, id, request, rows } = await setup(
      [HEADER, "Mailbox2x,Reyes,a@file,", "Mailbox2x,,a@file,"].join("\n"),
    );

    const decided = saved(
      await s.commands.decideRow(s.caller(), {
        importId: id,
        operationId: randomUUID(),
        row: 2,
        choice: "leave_out",
        planRevision: 1,
        seenDecision: null,
      }),
    );

    const done = saved(
      await s.commands.editRows(s.caller(), {
        ...request,
        ...target(decided),
        ...fix,
        row: 3,
      }),
    );

    await checkRows(s, target(done));
    await expect(rows("needs_decision", 2)).resolves.toMatchObject({
      rows: [{ row: 3 }],
    });
    await expect(rows("left_out", 2)).resolves.toMatchObject({
      rows: [{ row: 2, decision: { choice: "leave_out" } }],
    });
  });

  it("refuses foreign and missing IDs, nonproblem cells, and forged old values without a write", async () => {
    const { s, request, world } = await setup();
    const edit = { ...request, ...fix };
    await expect(
      s.commands.editRows(s.caller(world.B), edit),
    ).resolves.toMatchObject({ code: "import_not_found" });
    await expect(
      s.commands.editRows(s.caller(), { ...edit, importId: randomUUID() }),
    ).resolves.toMatchObject({ code: "import_not_found" });

    await expect(
      s.commands.editRows(s.caller(), { ...edit, row: 4, seen: "Reyes" }),
    ).resolves.toMatchObject({ code: "request_refused" });

    for (const bad of [
      { ...edit, column: 1, seen: "Ana" },
      { ...edit, seen: "fake" },
      { ...edit, row: 4, seen: "Reyes", value: "Chen" },
    ]) {
      await expect(s.commands.editRows(s.caller(), bad)).resolves.toMatchObject(
        { code: "changed_elsewhere" },
      );
    }

    expect(
      (
        await db.query(
          "select * from public.imports_migration_plan_edits where import_id=$1",
          [request.importId],
        )
      ).rowCount,
    ).toBe(0);
  });
});
