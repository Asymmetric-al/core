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
} from "vitest";
import { z } from "zod";

import { asService, asServiceWithin } from "../issue-2547/database-world";
import { claimArgs, dataOf } from "../issue-2547/harness";
import {
  MATCHES,
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import { confirmedImport, peopleFile } from "../issue-2557/job-scenarios";
import {
  addBatch,
  callAs,
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { dayFromNow } from "./hold-world";
import {
  age,
  countOf,
  finishedImport,
  logOf,
  requestSweeps,
  T,
} from "./sweep-world";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const REPORTS = T("sweep_class_reports");

const holdSchema = z.object({
  data: z.object({ hold: z.object({ id: z.string() }) }),
});

describe.skipIf(!ADMIN_URL)("#2555 two sessions at once", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const other = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  let dbPid = 0;
  const counted: Record<string, number>[] = [];

  beforeAll(async () => {
    await Promise.all([db.connect(), other.connect()]);
    const { rows } = await db.query("select pg_backend_pid() as pid");
    dbPid = z.object({ pid: z.number() }).parse(rows[0]).pid;
  });

  beforeEach(async () => {
    counted.push(await committedRows(db));
  });

  afterEach(async () => {
    await other.query("rollback");

    for (const world of worlds.splice(0)) {
      await removeWorld(db, world);
    }

    const left = await committedRows(db);

    if (!isDeepStrictEqual(left, counted.at(-1))) {
      throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
    }
  });

  afterAll(async () => {
    await Promise.all([db.end(), other.end()]);
  });

  const setup = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);
    await turnOn(world);

    return world;
  };

  const setting = async (world: RealWorld, name: string, state: string) =>
    await db.query(
      `insert into ${T("sweep_settings")} (environment, target, revision, old_state, new_state, reason_reference, rule_version, operator_id)
       select private.imports_environment(), $1::text, coalesce(max(revision), 0) + 1,
              case when $2::text = 'deleting' then 'report_only' else 'running' end, $2::text, 'AL-2555', private.imports_deletion_rule_version(), $3
         from ${T("sweep_settings")} where target = $1::text`,
      [name, state, world.operatorId],
    );

  const withReports = async (work: () => Promise<void>) => {
    const { rows } = await db.query(
      `insert into ${REPORTS} (environment, artifact_class, rule_version)
       select private.imports_environment(), c, private.imports_deletion_rule_version()
         from unnest(array['import_draft', 'run_staging']::public.imports_migration_retention_class[]) c
       on conflict do nothing returning artifact_class`,
    );

    try {
      await work();
    } finally {
      await db.query("begin");
      await db.query(`alter table ${REPORTS} disable trigger user`);
      await db.query(
        `delete from ${REPORTS} where artifact_class::text = any ($1::text[])`,
        [
          z
            .array(z.object({ artifact_class: z.string() }))
            .parse(rows)
            .map((row) => row.artifact_class),
        ],
      );

      for (const name of ["no_mutate", "no_truncate"]) {
        await db.query(
          `alter table ${REPORTS} enable always trigger imports_migration_sweep_class_reports_${name}`,
        );
      }

      await db.query("commit");
    }
  };

  const sweepOf = async (world: RealWorld, report = true) => {
    await requestSweeps(db, 1000);

    const { rows } = await db.query(
      "select id from public.workflow_dispatch_requests where tenant_id = $1 and subject_type = 'import_sweep'",
      [world.A],
    );

    const request = z.object({ id: z.string() }).parse(rows[0]).id;

    await db.query(
      "delete from public.workflow_dispatch_requests where subject_type = 'import_sweep' and tenant_id <> $1",
      [world.A],
    );

    const claim = {
      ...claimArgs(world.A, request),
      p_chunk_size: 50,
    };

    const { fencing_token: token } = z
      .object({ fencing_token: z.number() })
      .parse(dataOf(await asService(db, "claim_workflow_chunk", claim)));

    const anchor = { p_dispatch_request_id: request, p_fencing_token: token };

    if (report) {
      await asService(db, "report_import_sweep_page", anchor);
    }

    return {
      anchor,
      claim,
      deletion: (artifactId: string) => ({
        ...anchor,
        p_source: "imports",
        p_artifact_id: artifactId,
        p_piece: 1000,
      }),
    };
  };

  const waits = async (pending: Promise<unknown>) => {
    let answer = "";

    const settled = (async () => {
      try {
        await pending;

        return "went through";
      } catch {
        return "failed";
      }
    })();

    while (answer === "") {
      const { rows } = await other.query(
        "select cardinality(pg_blocking_pids($1)) > 0 as blocked",
        [dbPid],
      );

      const [{ blocked }] = z
        .tuple([z.object({ blocked: z.boolean() })])
        .parse(rows);

      answer = blocked
        ? "waits"
        : await Promise.race([
            settled,
            new Promise<string>((resolve) => {
              setTimeout(resolve, 20, "");
            }),
          ]);
    }

    return answer;
  };

  const atRetention = async () => {
    const world = await setup();
    const s = await confirmedImport(world, peopleFile(101), 1);
    await s.start();
    const event = s.box.events.shift();

    if (!event) {
      throw new Error("Missing the first import batch");
    }

    await s.run(event);

    const stopped = saved(
      await s.commands.end(s.caller(), {
        operationId: randomUUID(),
        importId: s.id,
        wish: "stop",
      }),
    );

    expect(stopped).toMatchObject({
      status: "needs_attention",
      written: 100,
    });
    await age(db, s.id, 30);
    await setting(world, "run_staging", "deleting");
    const { deletion } = await sweepOf(world);
    const args = deletion(s.id);
    const request = target(stopped);

    return { world, s, args, request, stopped };
  };

  it("refuses staff resume when just part of the staging rows were swept", async () => {
    await withReports(async () => {
      const { s, args, request } = await atRetention();
      await asService(db, "delete_import_sweep_artifact", {
        ...args,
        p_piece: 40,
      });
      await expect(
        countOf(db, T("staged_rows"), "import_id = $1", [s.id]),
      ).resolves.toBe(61);
      await expect(
        s.commands.resume(s.caller(), request),
      ).resolves.toMatchObject({
        outcome: "refused",
        code: "rows_no_longer_kept",
      });
      await expect(s.view()).resolves.toMatchObject({
        status: { code: "needs_attention" },
      });
    });
  });

  it("keeps the rows when staff resume wins the race at day 30", async () => {
    await withReports(async () => {
      const { s, args, world, request, stopped } = await atRetention();
      await other.query("begin");

      const resumed = await callAs(
        other,
        world.staffOf(world.A),
        "resume_data_import",
        {
          p_tenant_id: world.A,
          p_operation_id: request.operationId,
          p_import_id: s.id,
          p_expected_revision: stopped.revision,
          p_left_out_fields: [],
        },
      );

      try {
        expect(resumed).toMatchObject({ data: { outcome: "recorded" } });

        const deleting = asService(db, "delete_import_sweep_artifact", args);

        await expect(waits(deleting)).resolves.toBe("waits");
        await other.query("commit");
        await expect(deleting).resolves.toMatchObject({
          data: { outcome: "kept" },
        });
      } finally {
        await other.query("rollback");
      }

      await expect(
        countOf(db, T("staged_rows"), "import_id = $1", [s.id]),
      ).resolves.toBe(101);
    });
  });

  it("refuses staff resume when deletion wins the race at day 30", async () => {
    await withReports(async () => {
      const { s, args, request } = await atRetention();
      await other.query("begin");

      const deleted = await asServiceWithin(
        other,
        "delete_import_sweep_artifact",
        args,
      );

      try {
        expect(deleted).toMatchObject({ data: { outcome: "deleted" } });
        const resuming = s.commands.resume(s.caller(), request);
        await expect(waits(resuming)).resolves.toBe("waits");
        await other.query("commit");
        await expect(resuming).resolves.toMatchObject({
          outcome: "refused",
          code: "rows_no_longer_kept",
        });
        await expect(s.view()).resolves.not.toHaveProperty("resume.remaining");
      } finally {
        await other.query("rollback");
      }

      await expect(
        countOf(db, T("staged_rows"), "import_id = $1", [s.id]),
      ).resolves.toBe(0);
    });
  });

  it("honors a saved name that wins the import lock before the report", async () => {
    await withReports(async () => {
      const world = await setup();
      const { id } = await toReview(stage(world), peopleFile(2), 1);
      await age(db, id, 15);
      const { anchor } = await sweepOf(world, false);
      await other.query("begin");

      const renamed = await callAs(
        other,
        world.staffOf(world.A),
        "rename_data_import",
        {
          p_tenant_id: world.A,
          p_import_id: id,
          p_operation_id: randomUUID(),
          p_expected_name_version: 0,
          p_name: "Autumn letter",
        },
      );

      expect(renamed).toMatchObject({ data: { outcome: "recorded" } });

      const reporting = asService(db, "report_import_sweep_page", anchor);
      await expect(waits(reporting)).resolves.toBe("waits");
      await other.query("commit");
      await expect(reporting).resolves.toMatchObject({ data: { due: 0 } });
      await expect(
        countOf(db, T("imports"), "id = $1 and status = 'ready_to_review'", [
          id,
        ]),
      ).resolves.toBe(1);
      await expect(logOf(db, id)).resolves.toEqual([]);
    });
  });

  it("refuses a later rename when the report has already discarded the draft", async () => {
    await withReports(async () => {
      const world = await setup();
      const { id } = await toReview(stage(world), peopleFile(2), 1);
      await age(db, id, 15);
      const { anchor } = await sweepOf(world, false);
      await other.query("begin");

      const reported = await asServiceWithin(
        other,
        "report_import_sweep_page",
        anchor,
      );

      expect(reported).toMatchObject({ data: { due: 1 } });

      const naming = world.backend({ staffOf: world.A }, "rename_data_import", {
        p_tenant_id: world.A,
        p_import_id: id,
        p_operation_id: randomUUID(),
        p_expected_name_version: 0,
        p_name: "Autumn letter",
      });

      await expect(waits(naming)).resolves.toBe("waits");
      await other.query("commit");
      await expect(naming).resolves.toMatchObject({
        data: { outcome: "changed_elsewhere" },
      });
      await expect(
        countOf(db, T("imports"), "id = $1 and status = 'discarded'", [id]),
      ).resolves.toBe(1);
      await expect(logOf(db, id)).resolves.toEqual([]);
    });
  });

  it("keeps a draft whose check is sent again while the sweep comes for it", async () => {
    await withReports(async () => {
      const world = await setup();
      const s = stage(world);
      const mapped = await toColumns(s, peopleFile(2), 1);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      await startCheck(s, target(confirmed));
      const { id } = mapped;
      await age(db, id, 15);

      const setCheck = async (client: pg.Client, status: string) =>
        await client.query(
          "update public.workflow_dispatch_requests set status = $2, lease_expires_at = null where subject_type = 'import_plan' and subject_id = $1",
          [id, status],
        );

      await setCheck(db, "dead_letter");
      await setting(world, "import_draft", "deleting");
      await setting(world, "run_staging", "deleting");
      const { anchor } = await sweepOf(world, false);

      await other.query("begin");
      await other.query(
        `select from ${T("imports")} where id = $1 for update`,
        [id],
      );
      await setCheck(other, "pending");

      const reporting = asService(db, "report_import_sweep_page", anchor);
      await expect(waits(reporting)).resolves.toBe("waits");
      await other.query("commit");
      await expect(reporting).resolves.toMatchObject({ data: { kept: 1 } });
      await expect(
        countOf(db, T("imports"), "id = $1 and discarded_at is null", [id]),
      ).resolves.toBe(1);
      await expect(logOf(db, id)).resolves.toEqual([]);
    });
  });

  it("refuses to confirm a discarded draft after the sweep removes its rows", async () => {
    await withReports(async () => {
      const world = await setup();
      const s = stage(world);
      const { id, revision } = await toReview(s, peopleFile(2), 1);
      await age(db, id, 15);
      await setting(world, "import_draft", "deleting");
      await setting(world, "run_staging", "deleting");
      const { deletion } = await sweepOf(world);

      await expect(
        asService(db, "delete_import_sweep_artifact", deletion(id)),
      ).resolves.toMatchObject({ data: { outcome: "deleted" } });
      await expect(
        s.commands.confirm(s.caller(), {
          operationId: randomUUID(),
          importId: id,
          planRevision: 1,
          expectedRevision: revision,
        }),
      ).resolves.toMatchObject({ outcome: "refused" });
      await expect(logOf(db, id)).resolves.toHaveLength(1);
    });
  });

  it("lets a pause return only when no deletion is under way", async () => {
    await withReports(async () => {
      const world = await setup();
      const { id } = await finishedImport(world);
      await age(db, id, 31);
      await setting(world, "run_staging", "deleting");
      const { deletion } = await sweepOf(world);

      await other.query("begin");
      await other.query("set local role service_role");

      const { rows } = await other.query(
        "select public.delete_import_sweep_artifact($1, $2, $3, $4, 1) as answer",
        Object.values(deletion(id)).slice(0, 4),
      );

      expect(rows).toMatchObject([{ answer: { outcome: "more" } }]);

      const pausing = world.backend("operator", "change_imports_sweep", {
        p_target: "sweep",
        p_state: "paused",
        p_reason: "AL-2555",
        p_expected_revision: 0,
      });

      await expect(waits(pausing)).resolves.toBe("waits");
      await other.query("commit");
      await expect(pausing).resolves.toMatchObject({
        data: { outcome: "changed" },
      });
      await expect(
        asService(db, "delete_import_sweep_artifact", deletion(id)),
      ).resolves.toMatchObject({ data: { outcome: "kept" } });
      await expect(logOf(db, id)).resolves.toEqual([]);
    });
  });

  const placeAs = async (
    session: pg.Client,
    world: RealWorld,
    importId: string | null = null,
  ) =>
    await callAs(session, world.staffOf(world.A), "place_import_legal_hold", {
      p_tenant_id: world.A,
      p_operation_id: randomUUID(),
      p_scope: importId === null ? "ministry" : "import",
      p_import_id: importId,
      p_reason: "litigation",
      p_review_on: dayFromNow(30),
    });

  it("answers a Legal hold only when a deletion under way has ended, and says what is gone", async () => {
    await withReports(async () => {
      const world = await setup();
      const { id } = await finishedImport(world);
      await age(db, id, 31);
      await setting(world, "run_staging", "deleting");
      const { deletion } = await sweepOf(world);

      await other.query("begin");
      await other.query("set local role service_role");
      await other.query(
        "select public.delete_import_sweep_artifact($1, $2, $3, $4, 1)",
        Object.values(deletion(id)).slice(0, 4),
      );

      await db.query("begin");
      const placing = placeAs(db, world, id);
      await expect(waits(placing)).resolves.toBe("waits");
      await other.query("commit");
      await expect(placing).resolves.toMatchObject({
        data: { outcome: "recorded", hold: { partly_deleted: 1 } },
      });
      await db.query("commit");
      await expect(
        asService(db, "delete_import_sweep_artifact", deletion(id)),
      ).resolves.toMatchObject({ data: { outcome: "kept" } });
      await expect(logOf(db, id)).resolves.toEqual([]);
    });
  });

  it("keeps an import while a Legal hold is being placed", async () => {
    await withReports(async () => {
      const world = await setup();
      const { id } = await finishedImport(world);
      await age(db, id, 31);
      await setting(world, "run_staging", "deleting");
      const { deletion } = await sweepOf(world);

      await other.query("begin");
      await expect(placeAs(other, world)).resolves.toMatchObject({
        data: { outcome: "recorded" },
      });

      const deleting = asService(
        db,
        "delete_import_sweep_artifact",
        deletion(id),
      );

      await expect(waits(deleting)).resolves.toBe("waits");
      await other.query("commit");
      await expect(deleting).resolves.toMatchObject({
        data: { outcome: "kept" },
      });
      await expect(
        countOf(db, T("staged_rows"), "import_id = $1", [id]),
      ).resolves.toBe(3);
      await expect(logOf(db, id)).resolves.toEqual([]);
    });
  });

  it("keeps a draft that somebody discards while a Legal hold is being placed", async () => {
    const world = await setup();
    const { id, revision } = await toReview(stage(world), peopleFile(2), 1);
    await other.query("begin");
    await expect(placeAs(other, world, id)).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });

    const discarding = world.backend(
      { staffOf: world.A },
      "discard_data_import",
      {
        p_tenant_id: world.A,
        p_import_id: id,
        p_operation_id: randomUUID(),
        p_expected_revision: revision,
      },
    );

    await expect(waits(discarding)).resolves.toBe("waits");
    await other.query("commit");
    await expect(discarding).resolves.toEqual({
      data: { outcome: "has_to_be_kept" },
    });
    await expect(
      countOf(db, T("imports"), "id = $1 and status = 'ready_to_review'", [id]),
    ).resolves.toBe(1);
  });

  it.each(["placed", "released"])(
    "lets no hold be %s by a person whose assignment ends at that moment",
    async (change) => {
      const world = await setup();
      const member = world.staffOf(world.A);
      await db.query("begin");
      const placed = await placeAs(db, world);
      await db.query("commit");

      await other.query("begin");
      await other.query(
        "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
        [member.assignment],
      );
      await db.query("begin");

      const changing =
        change === "placed"
          ? placeAs(db, world)
          : callAs(db, member, "release_import_legal_hold", {
              p_tenant_id: world.A,
              p_operation_id: randomUUID(),
              p_hold_id: holdSchema.parse(placed).data.hold.id,
              p_reason: "matter_ended",
            });

      await expect(waits(changing)).resolves.toBe("waits");
      await other.query("commit");
      await expect(changing).resolves.toMatchObject({ code: "42501" });
      await db.query("commit");
    },
  );

  const holdJob = async (world: RealWorld) => {
    await db.query("begin");
    const placed = await placeAs(db, world);
    await db.query("commit");

    const { request_id: request } = z
      .object({ data: z.object({ request_id: z.string() }) })
      .parse(placed).data;

    const claimed = await asService(db, "claim_workflow_chunk", {
      ...claimArgs(world.A, request),
      p_chunk_size: 50,
    });

    const { fencing_token: token } = z
      .object({ fencing_token: z.number() })
      .parse(dataOf(claimed));

    return {
      p_dispatch_request_id: request,
      p_fencing_token: token,
      p_offset: 0,
      p_limit: 50,
    };
  };

  it("starts one hold on a file when two workers plan at once", async () => {
    const world = await setup();
    await finishedImport(world);
    const planning = await holdJob(world);
    const { anchor } = await sweepOf(world);

    await other.query("begin");
    await other.query("set local role service_role");
    await other.query(
      "select public.plan_import_storage_holds($1, $2, $3, $4)",
      Object.values(planning),
    );

    const second = asService(db, "plan_import_storage_holds", {
      ...planning,
      ...anchor,
    });

    await expect(waits(second)).resolves.toBe("waits");
    await other.query("commit");
    await expect(second).resolves.toMatchObject({
      data: { work: [{ action: "apply" }] },
    });
    await expect(
      countOf(db, T("storage_holds"), "tenant_id = $1", [world.A]),
    ).resolves.toBe(1);
  });

  it("takes no storage work from a worker with an old token or an ended lease", async () => {
    const world = await setup();
    await finishedImport(world);
    const planning = await holdJob(world);

    const plan = async (token = planning.p_fencing_token) =>
      await asService(db, "plan_import_storage_holds", {
        ...planning,
        p_fencing_token: token,
      });

    await expect(plan(planning.p_fencing_token + 1)).resolves.toMatchObject({
      code: "55000",
    });
    await expect(plan()).resolves.toMatchObject({
      data: { outcome: "planned" },
    });

    await db.query(
      "update public.workflow_chunk_leases set lease_expires_at = now() - interval '1 second' where dispatch_request_id = $1",
      [planning.p_dispatch_request_id],
    );
    await expect(plan()).resolves.toMatchObject({ code: "55000" });
  });

  it("lets the first importer claim no purge while a Legal hold is being placed", async () => {
    const world = await setup();

    const id = await addBatch(db, world.staffOf(world.A), {
      state: "committed",
      phase: null,
    });

    await db.query(
      "update private.import_batches set purge_at = now() - interval '1 day' where id = $1",
      [id],
    );
    await other.query("begin");
    await placeAs(other, world);

    const claiming = db.query(
      "select tenant_guard.claim_import_purge($1, $2) as claim",
      [world.A, id],
    );

    await expect(waits(claiming)).resolves.toBe("waits");
    await other.query("commit");
    await expect(claiming).rejects.toMatchObject({ code: "P2555" });
  });

  it("refuses a change by an operator who is being removed", async () => {
    const world = await setup();
    await other.query("begin");
    await other.query(
      "delete from authz.platform_operators where user_id = $1",
      [world.operatorId],
    );

    const pausing = world.backend("operator", "change_imports_sweep", {
      p_target: "sweep",
      p_state: "paused",
      p_reason: "AL-2555",
      p_expected_revision: 0,
    });

    await expect(waits(pausing)).resolves.toBe("waits");
    await other.query("commit");
    await expect(pausing).resolves.toMatchObject({ code: "42501" });
    await expect(countOf(db, T("sweep_settings"))).resolves.toBe(0);
  });

  it("gives two workers one sweep, and two scans one request", async () => {
    const world = await setup();
    await other.query("begin");
    await requestSweeps(other, 1000);
    const second = requestSweeps(db, 1000);
    await expect(waits(second)).resolves.toBe("waits");
    await other.query("rollback");
    await second;
    const { claim } = await sweepOf(world);

    await expect(
      countOf(
        db,
        "public.workflow_dispatch_requests",
        "tenant_id = $1 and subject_type = 'import_sweep'",
        [world.A],
      ),
    ).resolves.toBe(1);
    await expect(
      asService(other, "claim_workflow_chunk", claim),
    ).resolves.toMatchObject({ data: { outcome: "not_acquired" } });
  });

  it("finds a code for a sweep that names no tenant", async () => {
    await expect(
      asService(db, "finish_import_sweep", {
        p_dispatch_request_id: randomUUID(),
        p_fencing_token: 1,
      }),
    ).resolves.toMatchObject({ data: { outcome: "unknown_anchor" } });
  });
});
