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
import { z } from "zod";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { LEDGER } from "../issue-2547/database-world";
import {
  claimArgs,
  dataOf,
  deliver,
  drain,
  LEASE_LOST,
} from "../issue-2547/harness";
import {
  checkRows,
  MATCHES,
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
  upload,
  pressConfirm,
} from "../issue-2557/harness";
import {
  confirmedImport,
  failingOnce,
  nextEvent,
  peopleFile,
  recordArgs,
} from "../issue-2557/job-scenarios";
import { codeOf, realWorld } from "../issue-2557/real-world";
import { fileOf, knownPeople } from "../issue-2561/people";
import { holding, holdOf } from "./hold-world";
import { REVIEWED_RULES } from "./artifact-tables";
import {
  age,
  answersOf,
  countOf,
  findingsOf,
  finishedImport,
  logOf,
  runsOf,
  STAGING,
  sweeping,
  T,
} from "./sweep-world";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2555: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2555 the sweep on a real database", () => {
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

  const stagingOf = async (importId: string) => {
    let left = 0;

    for (const table of STAGING) {
      left += await countOf(db, T(table), "import_id = $1", [importId]);
    }

    return left;
  };

  const stopHalfway = async (
    world: Awaited<ReturnType<typeof realWorld>>,
    sweeps: ReturnType<typeof sweeping>,
  ) => {
    let pieces = 0;

    sweeps.beforeCalls(async (name) => {
      if (name === "delete_import_sweep_artifact") {
        pieces += 1;

        if (pieces === 2) {
          await sweeps.set("sweep", "paused");
        }
      }
    });

    const { rpc } = sweeps.work;

    await sweeps.request();
    const [event] = sweeps.eventsOf(world.A);

    if (event === undefined) {
      throw new Error("No sweep was asked for");
    }

    Object.assign(sweeps.work, {
      rpc: async (name: string, args: Parameters<typeof rpc>[1]) =>
        await rpc(name, "p_piece" in args ? { ...args, p_piece: 2 } : args),
    });
    await sweeps.run(event);

    for (let page = 0; page < 2; page += 1) {
      const remaining = sweeps.eventsOf(world.A);

      expect(remaining).toHaveLength(1);

      for (const next of remaining) {
        await sweeps.run(next);
      }
    }

    expect(sweeps.eventsOf(world.A)).toEqual([]);

    expect(pieces).toBe(2);
  };

  const refusal = async (sql: string, values: unknown[] = []) => {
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

  describe("report-only", () => {
    it("records what it would delete and deletes nothing", async () => {
      const { world, sweeps } = await setup();
      const { id } = await finishedImport(world);
      const before = await stagingOf(id);
      await age(db, id, 31);

      await sweeps.sweep();

      const [finding, ...others] = await findingsOf(db, id);
      expect(others).toEqual([]);
      expect(finding).toMatchObject({
        artifact_class: "run_staging",
        answer: "would_delete",
        rule_version: REVIEWED_RULES.version,
      });
      expect(finding?.size_bytes).toBeGreaterThan(100);
      await expect(stagingOf(id)).resolves.toBe(before);
      await expect(logOf(db, id)).resolves.toEqual([]);
      await expect(runsOf(db, world.A)).resolves.toEqual([
        {
          state: "finished",
          seen_count: 2,
          due_count: 2,
          kept_count: 0,
          deleted_count: 0,
          failed_count: 0,
        },
      ]);
    });

    it("writes nothing new for an artifact while its answer stays the same", async () => {
      const { world, sweeps } = await setup();
      const { id } = await finishedImport(world);
      await age(db, id, 31);

      await sweeps.sweep();
      await sweeps.nextDay();
      await sweeps.sweep();

      await expect(answersOf(db, id)).resolves.toEqual(["would_delete"]);
      await expect(runsOf(db, world.A)).resolves.toHaveLength(2);
    });

    it("says nothing about an artifact that is not due yet", async () => {
      const { world, sweeps } = await setup();
      const { id } = await finishedImport(world);
      await age(db, id, 29);
      await sweeps.sweep();

      await expect(answersOf(db, id)).resolves.toEqual([]);
    });

    it("carries identifiers and counts only", async () => {
      const { world, sweeps } = await setup();
      const { id } = await finishedImport(world);
      await age(db, id, 31);
      await sweeps.sweep();

      const { rows } = await db.query(
        `select (select jsonb_agg(to_jsonb(f)) from ${T("sweep_findings")} f)::text
             || (select jsonb_agg(to_jsonb(r)) from ${T("sweep_runs")} r)::text
             || (select jsonb_agg(to_jsonb(d)) from ${LEDGER} d where subject_type = 'import_sweep')::text as stored`,
      );

      const { stored } = z.object({ stored: z.string() }).parse(rows[0]);
      const said = stored + JSON.stringify(sweeps.telemetry);

      for (const word of [
        "Ana1",
        "Reyes",
        "example.org",
        "First name",
        ".csv",
      ]) {
        expect(said).not.toContain(word);
      }
    });
  });

  describe("deleting", () => {
    it("refuses to guess a historical chunk after its positions expire", async () => {
      const { world, sweeps } = await setup();
      const s = await confirmedImport(world, peopleFile(3), 1);
      await s.start();
      const event = nextEvent(s);
      const request = z.string().parse(event.data.dispatchRequestId);

      const claimed = await world.work.rpc("claim_workflow_chunk", {
        ...claimArgs(world.A, request),
        p_chunk_size: 2,
      });

      const { fencing_token: token } = z
        .object({ fencing_token: z.number() })
        .parse(dataOf(claimed));

      await db.query(
        `insert into ${T("row_outcomes")} (tenant_id, environment, import_id, row_number,
                                         outcome, added_record_id, reason_code, retention_class)
         select tenant_id, environment, import_id, row_number,
                case when position = 1 then 'not_added' else 'added' end,
                case when position <> 1 then gen_random_uuid() end,
                case when position = 1 then 'owner_refused' end, 'run_evidence'
           from ${T("staged_rows")} where import_id = $1`,
        [s.id],
      );
      await db.query(
        `update ${T("imports")} set status = 'needs_attention', written_count = 2,
                not_written_count = 1, finished_at = clock_timestamp() where id = $1`,
        [s.id],
      );

      const read = async () =>
        await world.work.rpc(
          "record_import_outcomes",
          recordArgs(request, token, []),
        );

      await expect(read()).resolves.toMatchObject({
        data: { chunk_counts: { added: 1, not_added: 1 } },
      });
      await age(db, s.id, 31);
      await sweeps.startDeleting("run_staging");
      await sweeps.sweep();
      await expect(stagingOf(s.id)).resolves.toBe(0);
      await expect(read()).resolves.toMatchObject({
        code: "55000",
        message: "imports: incomplete chunk evidence",
      });
      await world.work.expireLeases();
      await expect(s.run(event)).rejects.toThrow("unexpected_failure");
      expect(s.asked).toEqual([]);
      const leases = await world.work.leases();

      expect(
        leases.find((lease) => lease.dispatch_request_id === request),
      ).toMatchObject({
        status: "leased",
        result: null,
      });
    });

    it("requires the current fence and live authority even after full cleanup", async () => {
      const { world, sweeps } = await setup();
      const s = await confirmedImport(world, peopleFile(3), 1);
      await s.start();
      const event = nextEvent(s);
      const request = z.string().parse(event.data.dispatchRequestId);

      const broken = failingOnce(
        world.work,
        "complete_workflow_chunk",
        "before",
      );

      await expect(deliver(broken, s.job, s.box, event)).rejects.toThrow(
        "complete_workflow_chunk_failed",
      );
      await age(db, s.id, 31);
      await sweeps.startDeleting("run_staging");
      await sweeps.sweep();
      await expect(stagingOf(s.id)).resolves.toBe(0);
      await world.work.expireLeases();

      const claimed = await world.work.rpc(
        "claim_workflow_chunk",
        claimArgs(world.A, request),
      );

      const { fencing_token: token } = z
        .object({ fencing_token: z.number() })
        .parse(dataOf(claimed));

      const read = async (fence: number) =>
        await world.work.rpc(
          "record_import_outcomes",
          recordArgs(request, fence, []),
        );

      await expect(read(token - 1)).resolves.toEqual(LEASE_LOST);
      await expect(read(token)).resolves.toMatchObject({
        data: { chunk_counts: { added: 3, not_added: 0 } },
      });
      await world.endAssignment(world.A);
      await expect(read(token)).resolves.toEqual({
        data: { outcome: "ended" },
      });
      await expect(world.outcomes(s.id)).resolves.toHaveLength(3);
      expect(s.asked).toHaveLength(3);
    });

    it.each([
      { cleanup: "partial", rows: 3, preceding: 0, added: 3, refused: 0 },
      { cleanup: "full", rows: 3, preceding: 0, added: 3, refused: 0 },
      { cleanup: "full", rows: 205, preceding: 2, added: 4, refused: 1 },
    ])(
      "recovers the lost completion of $rows rows after $cleanup staging cleanup",
      async ({ cleanup, rows, preceding, added, refused }) => {
        const { world, sweeps } = await setup();
        const s = await confirmedImport(world, peopleFile(rows), 1);
        s.answers.next = ({ origin }) =>
          origin.row === 205
            ? { outcome: "refused", code: "owner_refused" }
            : undefined;
        await s.start();

        for (let chunk = 0; chunk < preceding; chunk += 1) {
          await expect(s.run(nextEvent(s))).resolves.toMatchObject({
            outcome: "completed",
            result: { added: 100, notAdded: 0 },
          });
        }

        const event = nextEvent(s);

        const broken = failingOnce(
          world.work,
          "complete_workflow_chunk",
          "before",
        );

        await expect(deliver(broken, s.job, s.box, event)).rejects.toThrow(
          "complete_workflow_chunk_failed",
        );

        const savedRows = await world.outcomes(s.id);
        expect(savedRows).toHaveLength(rows);

        const summary = {
          status: { code: refused === 0 ? "done" : "needs_attention" },
          outcomes: { written: rows - refused, notWritten: refused },
        };

        await expect(s.view()).resolves.toMatchObject(summary);

        await age(db, s.id, 31);
        await sweeps.startDeleting("run_staging");

        await (cleanup === "partial"
          ? stopHalfway(world, sweeps)
          : sweeps.sweep());

        const left = cleanup === "partial" ? 1 : 0;

        await expect(
          countOf(db, T("staged_rows"), "import_id = $1", [s.id]),
        ).resolves.toBe(left);
        await expect(
          countOf(db, T("plan_revisions"), "import_id = $1", [s.id]),
        ).resolves.toBe(left);
        await world.work.expireLeases();

        const completion = {
          outcome: "completed",
          result: { added, notAdded: refused },
          next: "none",
        };

        await expect(s.run(event)).resolves.toEqual({
          ...completion,
          replayed: false,
        });
        await expect(s.run(event)).resolves.toEqual({
          ...completion,
          replayed: true,
        });
        await expect(s.view()).resolves.toMatchObject(summary);
        await expect(world.outcomes(s.id)).resolves.toEqual(savedRows);
        expect(s.asked).toHaveLength(rows);

        const thisImport = z.object({ importId: z.literal(s.id) });

        expect(
          s.telemetry
            .lines()
            .filter(
              ([name, facts]) =>
                name === "[imports-migration] progress_recorded" &&
                thisImport.safeParse(facts).success,
            ),
        ).toMatchObject([
          ...Array.from({ length: preceding }, () => [
            "[imports-migration] progress_recorded",
            { rowCount: 100, changedCount: 100 },
          ]),
          [
            "[imports-migration] progress_recorded",
            {
              rowCount: added + refused,
              changedCount: added,
              stage: summary.status.code,
            },
          ],
        ]);
      },
    );

    it("deletes the rows of a finished import once, logs it once and keeps the evidence", async () => {
      const { world, sweeps } = await setup();
      const s = await finishedImport(world);
      const before = await s.view();
      await age(db, s.id, 31);
      await sweeps.startDeleting("run_staging");

      await sweeps.sweep();

      await expect(stagingOf(s.id)).resolves.toBe(0);
      await expect(answersOf(db, s.id)).resolves.toEqual([
        "would_delete",
        "to_delete",
        "deleted",
      ]);

      const [entry, ...others] = await logOf(db, s.id);
      const [finding] = await findingsOf(db, s.id);
      expect(others).toEqual([]);
      expect(entry).toEqual({
        artifact_retention_class: "run_staging",
        size_bytes: finding?.size_bytes,
        rule_version: REVIEWED_RULES.version,
        verification_result: "confirmed_absent",
      });
      await expect(world.outcomes(s.id)).resolves.toHaveLength(3);
      await expect(
        countOf(db, T("import_steps"), "import_id = $1", [s.id]),
      ).resolves.toBeGreaterThan(0);

      const after = await s.view();
      expect(before).toMatchObject({ outcome: "found", notice: undefined });
      expect(after).toMatchObject({
        outcome: "found",
        status: { code: "done" },
        outcomes: { written: 3, notWritten: 0 },
        notice:
          "The rows of this import are no longer stored. The counts stay.",
      });

      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(logOf(db, s.id)).resolves.toHaveLength(1);
      await expect(answersOf(db, s.id)).resolves.toHaveLength(3);
      await expect(runsOf(db, world.A)).resolves.toMatchObject([
        { deleted_count: 0 },
        { deleted_count: 1 },
        { deleted_count: 0, due_count: 1 },
      ]);
    });

    it("deletes in pieces, and logs nothing while a stop leaves a part behind", async () => {
      const { world, sweeps } = await setup();
      const { id } = await finishedImport(world, 5);
      await age(db, id, 31);
      await sweeps.startDeleting("run_staging");
      const whole = await stagingOf(id);
      await stopHalfway(world, sweeps);

      await expect(stagingOf(id)).resolves.toBe(whole - 2);
      await expect(logOf(db, id)).resolves.toEqual([]);
      await expect(answersOf(db, id)).resolves.toEqual([
        "would_delete",
        "to_delete",
        "partly_deleted",
        "paused",
      ]);

      await sweeps.set("sweep", "running");
      await sweeps.nextDay();
      await sweeps.sweep();

      await expect(stagingOf(id)).resolves.toBe(0);
      await expect(answersOf(db, id)).resolves.toEqual([
        "would_delete",
        "to_delete",
        "partly_deleted",
        "paused",
        "to_delete",
        "deleted",
      ]);

      const findings = await findingsOf(db, id);
      const size = findings[0]?.size_bytes ?? 0;
      expect(findings[3]?.size_bytes).toBeLessThan(size);
      await expect(
        logOf(db, id),
        "the size from before the first piece",
      ).resolves.toMatchObject([{ size_bytes: size }]);
      expect(findings.at(-1)?.size_bytes).toBe(size);
    });

    it("takes the plan of a draft away with its first rows, so that nobody confirms what is left", async () => {
      const { world, sweeps } = await setup();
      const s = stage(world);
      const ready = await toReview(s, peopleFile(5), 1);
      await age(db, ready.id, 15);
      await sweeps.startDeleting("import_draft", "run_staging");
      await stopHalfway(world, sweeps);

      await expect(stagingOf(ready.id)).resolves.toBeGreaterThan(0);
      await expect(logOf(db, ready.id)).resolves.toEqual([]);
      await expect(
        pressConfirm(s, ready.id, { planRevision: 1 }),
      ).resolves.toMatchObject({
        outcome: "refused",
        code: "changed_elsewhere",
      });

      const { rows } = await db.query(
        `select revision > $2 as changed, status, plan_revision, mapping_version, row_count
           from ${T("imports")} where id = $1`,
        [ready.id, ready.revision],
      );

      expect(rows).toEqual([
        {
          changed: true,
          status: "discarded",
          plan_revision: null,
          mapping_version: null,
          row_count: 5,
        },
      ]);

      await sweeps.set("sweep", "running");
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(stagingOf(ready.id)).resolves.toBe(0);
      await expect(logOf(db, ready.id)).resolves.toHaveLength(1);
    });

    it("verifies custody before removing a discarded draft's uploads and keeps a held file", async () => {
      const { world, sweeps } = await setup();
      const s = stage(world);
      const ready = await toReview(s, peopleFile(2), 1);
      const { id } = ready;
      await upload(s, ready, peopleFile(3));
      const holds = holding(db, world, sweeps);

      await db.query(
        `
        create temporary table files_in_custody on commit drop as
          select tenant_id, environment, id, generation, true as present, false as can_remove
            from ${T("uploads")} where import_id=$1`,
        [id],
      );
      await db.query(`
        grant select,update on pg_temp.files_in_custody to tenant_guard;
        create or replace function private.remove_discarded_import_file(p_tenant_id uuid,p_environment text,p_file_id uuid,p_generation text)
        returns boolean language plpgsql set search_path='' as $$
        begin
          update pg_temp.files_in_custody f set present=false
           where (f.tenant_id,f.environment,f.id,f.generation)=(p_tenant_id,p_environment,p_file_id,p_generation)
             and f.can_remove;
          return (select not f.present from pg_temp.files_in_custody f
             where (f.tenant_id,f.environment,f.id,f.generation)=(p_tenant_id,p_environment,p_file_id,p_generation));
        end;
        $$;`);

      const files = z
        .array(z.object({ id: z.guid() }))
        .parse(
          (await db.query("select id from pg_temp.files_in_custody")).rows,
        );

      const stillHeld = async () =>
        await countOf(db, "pg_temp.files_in_custody", "present");

      const uploads = async () =>
        await countOf(db, T("uploads"), "import_id=$1", [id]);

      expect(files).toHaveLength(2);
      await sweeps.startDeleting("import_draft");
      await age(db, id, 15);
      await sweeps.sweep();
      await expect(stillHeld()).resolves.toBe(2);
      await expect(uploads()).resolves.toBe(2);

      for (const file of files) {
        await expect(answersOf(db, file.id)).resolves.toEqual(["to_delete"]);
        await expect(logOf(db, file.id)).resolves.toEqual([]);
      }

      const hold = holdOf(await holds.placeOn(id));
      await db.query("update pg_temp.files_in_custody set can_remove=true");
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(stillHeld()).resolves.toBe(2);
      await expect(uploads()).resolves.toBe(2);
      await holds.release(hold.id);
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(stillHeld()).resolves.toBe(0);
      await expect(uploads()).resolves.toBe(0);
      await sweeps.nextDay();
      await sweeps.sweep();

      for (const file of files) {
        await expect(answersOf(db, file.id)).resolves.toEqual([
          "to_delete",
          "held",
          "to_delete",
          "deleted",
        ]);
        await expect(logOf(db, file.id)).resolves.toMatchObject([
          {
            artifact_retention_class: "import_draft",
            verification_result: "confirmed_absent",
          },
        ]);
      }

      await expect(
        countOf(db, T("imports"), "id=$1 and status='discarded'", [id]),
      ).resolves.toBe(1);
    });

    it("discards a draft after 14 days and deletes its rows only when both classes allow it", async () => {
      const { world, sweeps } = await setup();
      const s = stage(world);
      const { id } = await toReview(s, peopleFile(2), 1);
      await age(db, id, 13);
      await sweeps.startDeleting("import_draft");
      await expect(answersOf(db, id)).resolves.toEqual([]);

      await age(db, id, 2);
      await sweeps.sweep();
      await expect(
        countOf(db, T("imports"), "id = $1", [id]),
        "its rows are staging, and staging is still report-only",
      ).resolves.toBe(1);
      await expect(answersOf(db, id)).resolves.toEqual(["would_delete"]);

      await sweeps.nextDay();
      await sweeps.startDeleting("run_staging");
      await sweeps.sweep();
      await expect(
        countOf(
          db,
          T("imports"),
          "id = $1 and status = 'discarded' and row_count = 2",
          [id],
        ),
      ).resolves.toBe(1);
      await expect(stagingOf(id)).resolves.toBe(0);
      await expect(logOf(db, id)).resolves.toMatchObject([
        { artifact_retention_class: "import_draft" },
      ]);
    });

    it("counts a draft from its last step and not from what a job wrote on it", async () => {
      const { world, sweeps } = await setup();
      const s = stage(world);
      const { id } = await toColumns(s, peopleFile(2), 1);
      await age(db, id, 15);

      const { rows } = await db.query(
        `select updated_at > now() - interval '1 hour' as moved from ${T("imports")} where id = $1`,
        [id],
      );

      expect(rows).toEqual([{ moved: true }]);
      await sweeps.sweep();
      await expect(answersOf(db, id)).resolves.toEqual(["would_delete"]);
    });

    it("discards a draft just once in report-only, keeping the summary and file in custody", async () => {
      const { world, sweeps } = await setup();
      const s = stage(world);
      const ready = await toReview(s, peopleFile(2), 1);
      const { id } = ready;
      const file = ready.file?.id;

      if (!file) {
        throw new Error("The draft needs an upload");
      }

      const staging = await stagingOf(id);

      const state = async () =>
        (
          await db.query<{
            status: string;
            revision: number;
            row_count: number;
            retention_class: string;
          }>(
            `select status, revision, row_count, retention_class from ${T("imports")} where id = $1`,
            [id],
          )
        ).rows;

      await age(db, id, 15);
      await sweeps.sweep();

      const discarded = [
        {
          status: "discarded",
          revision: ready.revision + 1,
          row_count: 2,
          retention_class: "run_evidence",
        },
      ];

      await expect(state()).resolves.toEqual(discarded);

      const expired = await s.queries.readImport(s.caller(), id);

      expect(expired).toMatchObject({
        outcome: "found",
        status: { code: "discarded" },
        mayDiscard: false,
        discard: { state: "expired", rows: 2 },
      });

      if (expired.outcome !== "found") {
        throw new Error(expired.code);
      }

      expect(expired.discard?.when).toBeTruthy();
      expect(expired.history[0]).toMatchObject({
        who: "Asym",
        did: "Discarded the draft after 14 days without changes",
        when: expired.discard?.when,
      });
      expect(expired.prepared).toBeUndefined();

      const done = async () =>
        (
          await db.query<{
            step: string;
            actor_id: string | null;
            dated: boolean;
          }>(
            `select s.step, s.actor_id, s.recorded_at = i.discarded_at as dated
              from ${T("import_steps")} s
              join ${T("imports")} i on i.id = s.import_id
             where s.import_id = $1 and s.revision > $2`,
            [id, ready.revision],
          )
        ).rows;

      const evidence = [{ step: "draft_expired", actor_id: null, dated: true }];
      await expect(done()).resolves.toEqual(evidence);
      await expect(answersOf(db, file)).resolves.toEqual(["would_delete"]);
      await expect(logOf(db, file)).resolves.toEqual([]);
      await expect(stagingOf(id)).resolves.toBe(staging);
      await expect(
        pressConfirm(s, id, { planRevision: 1 }),
      ).resolves.toMatchObject({ outcome: "refused" });
      await expect(
        refusal(`update ${T("imports")} set name = 'New draft' where id = $1`, [
          id,
        ]),
      ).resolves.toBe("23514");
      await expect(
        refusal(`delete from ${T("imports")} where id = $1`, [id]),
      ).resolves.toBe("23514");
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(state()).resolves.toEqual(discarded);
      await expect(done()).resolves.toEqual(evidence);
      await expect(answersOf(db, file)).resolves.toEqual(["would_delete"]);
      await expect(countOf(db, T("uploads"), "id = $1", [file])).resolves.toBe(
        1,
      );
    });

    it("restarts the draft clock for a saved choice before the sweep", async () => {
      const { world, sweeps } = await setup();
      const s = stage(world);
      const draft = await toColumns(s, peopleFile(2), 1);
      await age(db, draft.id, 15);
      const asked = { ...target(draft), columns: MATCHES };
      await expect(
        s.commands.confirmColumns(s.caller(), asked),
      ).resolves.toMatchObject({ outcome: "recorded" });
      await sweeps.sweep();
      await expect(answersOf(db, draft.id)).resolves.toEqual([]);
      await age(db, draft.id, 15);
      await expect(
        s.commands.confirmColumns(s.caller(), asked),
      ).resolves.toMatchObject({ outcome: "existing" });
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(answersOf(db, draft.id)).resolves.toEqual(["would_delete"]);
    });

    it.each([
      ["the first rename", []],
      ["a second rename", ["Winter letter"]],
    ])("counts the 14 days before discard from %s", async (_name, earlier) => {
      const { world, sweeps } = await setup();
      const s = stage(world);
      const { id } = await toColumns(s, peopleFile(2), 1);
      s.permissions.grantLevel(world.personOf(world.A), "manage", {
        tenantId: world.A,
      });

      const rename = async (name: string, expectedVersion: number) => {
        await expect(
          s.commands.rename(s.caller(), {
            operationId: randomUUID(),
            importId: id,
            expectedVersion,
            name,
          }),
        ).resolves.toMatchObject({ outcome: "recorded" });
      };

      for (const [version, name] of earlier.entries()) {
        await rename(name, version);
      }

      await age(db, id, 8);
      await rename("Spring letter", earlier.length);
      await age(db, id, 8);
      await sweeps.sweep();
      await expect(answersOf(db, id)).resolves.toEqual([]);
      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          outcome: "found",
          mayDiscard: true,
        },
      );

      await age(db, id, 7);
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(answersOf(db, id)).resolves.toEqual(["would_delete"]);
      await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject(
        {
          outcome: "found",
          status: { code: "discarded" },
          discard: { state: "expired" },
        },
      );
    });

    it("restarts the clock once for a rename and refuses another name after discard", async () => {
      const { world, sweeps } = await setup();
      const s = stage(world);
      const { id } = await toColumns(s, peopleFile(2), 1);
      await age(db, id, 15);
      s.permissions.grantLevel(world.personOf(world.A), "manage", {
        tenantId: world.A,
      });

      const request = {
        operationId: randomUUID(),
        importId: id,
        expectedVersion: 0,
        name: "Spring letter",
      };

      await expect(
        s.commands.rename(s.caller(), request),
      ).resolves.toMatchObject({ outcome: "recorded" });
      await sweeps.sweep();
      await expect(answersOf(db, id)).resolves.toEqual([]);
      await age(db, id, 15);
      await expect(
        s.commands.rename(s.caller(), request),
      ).resolves.toMatchObject({ outcome: "existing" });
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(answersOf(db, id)).resolves.toEqual(["would_delete"]);
      await expect(
        s.commands.rename(s.caller(), {
          ...request,
          expectedVersion: 1,
          operationId: randomUUID(),
          name: "New name",
        }),
      ).resolves.toMatchObject({ outcome: "refused" });
    });
  });

  describe("what is still needed stays, however old", () => {
    it("keeps an import that is importing", async () => {
      const { world, sweeps } = await setup();
      const { id } = await confirmedImport(world, peopleFile(3), 1);
      await age(db, id, 400);
      await sweeps.startDeleting("run_staging");
      await sweeps.sweep();

      await expect(stagingOf(id)).resolves.toBeGreaterThan(0);
      await expect(logOf(db, id)).resolves.toEqual([]);
    });

    it("keeps an import that waits to start, and deletes its rows and its held rows 30 days after it stopped", async () => {
      const { world, sweeps } = await setup();
      await confirmedImport(world, peopleFile(3), 1);
      const s = stage(world);
      const people = knownPeople(s);
      const mapped = await toColumns(s, fileOf(["Filled", "Fresh"]), 1);

      const columns = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      people.hide("Filled2x");
      await checkRows(s, target(columns));
      const { id } = mapped;

      await expect(
        pressConfirm(s, id, { planRevision: 1 }),
      ).resolves.toMatchObject({ import: { status: "waiting_to_start" } });

      await age(db, id, 400);
      await sweeps.startDeleting("run_staging");
      await sweeps.sweep();
      await expect(stagingOf(id)).resolves.toBeGreaterThan(0);
      await expect(logOf(db, id)).resolves.toEqual([]);

      await expect(
        countOf(db, T("held_rows"), "import_id = $1 and state = 'held'", [id]),
      ).resolves.toBe(1);

      await db.query(
        `select tenant_guard.ask_import_to_stop(i, 'check_out_of_date') from ${T("imports")} i where i.id = $1`,
        [id],
      );
      await age(db, id, 29);
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(stagingOf(id)).resolves.toBeGreaterThan(0);

      await age(db, id, 2);
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(stagingOf(id)).resolves.toBe(0);
      await expect(logOf(db, id)).resolves.toHaveLength(1);
    });

    it("refuses a late check after the person has discarded the draft", async () => {
      const { world } = await setup();
      const s = stage(world);
      const mapped = await toColumns(s, peopleFile(2), 1);

      const columns = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      const checking = await startCheck(s, target(columns));

      const closed = saved(
        await s.commands.discard(s.caller(), target(checking)),
      );

      expect(closed.status).toBe("discarded");
      await drain(world.work, s.planJob, s.planBox);
      await expect(
        s.queries.readImport(s.caller(), mapped.id),
      ).resolves.toMatchObject({
        status: { code: "discarded" },
        revision: closed.revision,
        mayDiscard: false,
      });
      await expect(
        countOf(db, T("staged_rows"), "import_id=$1", [mapped.id]),
      ).resolves.toBe(0);
    });

    it("keeps a draft whose check is running", async () => {
      const { world, sweeps } = await setup();
      const s = stage(world);
      const mapped = await toColumns(s, peopleFile(2), 1);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      await startCheck(s, target(confirmed));
      await age(db, mapped.id, 400);
      await sweeps.startDeleting("run_staging", "import_draft");
      await sweeps.sweep();

      await expect(answersOf(db, mapped.id)).resolves.toEqual(["in_use"]);
      await expect(answersOf(db, mapped.file?.id ?? "")).resolves.toEqual([
        "in_use",
      ]);
      await expect(
        countOf(db, T("imports"), "id = $1", [mapped.id]),
      ).resolves.toBe(1);
    });

    it("keeps the rows of an import while a held row waits for review", async () => {
      const { world, sweeps } = await setup();
      const s = stage(world);
      const people = knownPeople(s);

      const mapped = await toColumns(s, fileOf(["Filled", "Fresh"]), 1);

      const columns = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: MATCHES,
        }),
      );

      people.hide("Filled2x");
      await checkRows(s, target(columns));
      const { id } = mapped;

      const confirmed = await pressConfirm(s, id, { planRevision: 1 });

      expect(confirmed.outcome).toBe("recorded");

      await db.query(
        `insert into ${T("row_outcomes")} (tenant_id, environment, import_id, row_number, outcome, added_record_id, retention_class)
         select tenant_id, environment, import_id, row_number, 'added', gen_random_uuid(), 'run_evidence'
           from ${T("staged_rows")} where import_id = $1 and planned = 'new'`,
        [id],
      );
      await db.query(
        `update ${T("imports")} set status = 'needs_attention', written_count = new_count,
                finished_at = clock_timestamp(), revision = revision + 1 where id = $1`,
        [id],
      );
      await age(db, id, 31);
      await sweeps.startDeleting("run_staging");
      await sweeps.sweep();

      await expect(answersOf(db, id)).resolves.toEqual(["waiting_for_review"]);
      await expect(answersOf(db, mapped.file?.id ?? "")).resolves.toEqual([
        "waiting_for_review",
      ]);
      await expect(stagingOf(id)).resolves.toBeGreaterThan(0);

      await db.query(
        `update ${T("held_rows")} set state = 'expired' where import_id = $1`,
        [id],
      );
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(stagingOf(id)).resolves.toBe(0);
      await expect(logOf(db, id)).resolves.toHaveLength(1);
    });
  });

  describe("the settings", () => {
    it("start as running and report-only, and nothing is set to deleting", async () => {
      const { sweeps } = await setup();
      const settings = [...(await sweeps.settings()).values()];

      expect(settings).toHaveLength(9);
      expect(settings.map(({ state }) => state)).toEqual([
        "running",
        ...Array.from({ length: 8 }, () => "report_only"),
      ]);
      expect(settings.every(({ revision }) => revision === 0)).toBe(true);
    });

    it("refuse deleting without a finished report-only run of the class", async () => {
      const { world, sweeps } = await setup();

      await expect(sweeps.set("run_staging", "deleting")).resolves.toEqual({
        outcome: "refused",
        code: "report_only_run_needed",
      });
      await sweeps.sweep(world.A);
      await expect(
        sweeps.set("run_staging", "deleting"),
        "a ministry without imports proves nothing",
      ).resolves.toMatchObject({ code: "report_only_run_needed" });

      await finishedImport(world);
      await sweeps.nextDay();
      await sweeps.sweep(world.A);
      await expect(sweeps.set("run_staging", "deleting")).resolves.toEqual({
        outcome: "changed",
        revision: 1,
      });
      await expect(
        sweeps.set("import_draft", "deleting"),
        "the run saw no draft",
      ).resolves.toMatchObject({ code: "report_only_run_needed" });
      await expect(
        sweeps.set("final_export", "deleting"),
        "no source holds this class yet",
      ).resolves.toMatchObject({ code: "report_only_run_needed" });
      await expect(
        sweeps.set("run_evidence", "deleting"),
      ).resolves.toMatchObject({ outcome: "refused" });
    });

    it("stay report-only for a stored word that no report covers", async () => {
      const { world, sweeps } = await setup();
      await db.query(
        `insert into ${T("sweep_settings")} (environment, target, revision, old_state, new_state, reason_reference, rule_version, operator_id)
         values (private.imports_environment(), 'run_staging', 1, 'report_only', 'deleting', 'AL-2555', private.imports_deletion_rule_version(), $1)`,
        [world.operatorId],
      );

      expect((await sweeps.settings()).get("run_staging")).toMatchObject({
        state: "report_only",
        revision: 1,
      });
    });

    it("fall back to report-only when the date rules change, until the class is set again", async () => {
      const { world, sweeps } = await setup();
      const { id } = await finishedImport(world);
      await age(db, id, 31);
      await sweeps.startDeleting("run_staging");
      await db.query(
        `create or replace function private.imports_deletion_rule_version() returns integer language sql immutable set search_path = '' as 'select ${REVIEWED_RULES.version + 1}'`,
      );
      const staging = async () => (await sweeps.settings()).get("run_staging");

      await expect(staging()).resolves.toMatchObject({
        state: "report_only",
        reported: false,
        revision: 1,
      });
      await expect(
        sweeps.set("run_staging", "deleting"),
      ).resolves.toMatchObject({ code: "report_only_run_needed" });
      await sweeps.sweep();

      await expect(stagingOf(id)).resolves.toBeGreaterThan(0);
      await expect(findingsOf(db, id)).resolves.toMatchObject([
        { answer: "would_delete", rule_version: REVIEWED_RULES.version },
        {
          answer: "would_delete",
          rule_version: REVIEWED_RULES.version + 1,
        },
      ]);

      await expect(staging()).resolves.toMatchObject({
        state: "report_only",
        reported: true,
        revision: 1,
      });
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(
        stagingOf(id),
        "the report alone doesn't bring the old setting back",
      ).resolves.toBeGreaterThan(0);

      await expect(sweeps.set("run_staging", "deleting")).resolves.toEqual({
        outcome: "changed",
        revision: 2,
      });
      await sweeps.nextDay();
      await sweeps.sweep();
      await expect(stagingOf(id)).resolves.toBe(0);
    });

    it("read as paused and report-only when they can't be read", async () => {
      const { world, sweeps } = await setup();
      const { id } = await finishedImport(world);
      await age(db, id, 31);
      await sweeps.startDeleting("run_staging");
      await db.query(
        `alter table ${T("sweep_settings")} rename to sweep_settings_away`,
      );

      const { rows } = await db.query(
        "select private.imports_sweep_state() as state",
      );

      expect(rows).toEqual([{ state: { paused: true, deleting: [] } }]);
      await sweeps.sweep();
      await expect(stagingOf(id)).resolves.toBeGreaterThan(0);
    });

    it("delete nothing while paused, and still report", async () => {
      const { world, sweeps } = await setup();
      const { id } = await finishedImport(world);
      await age(db, id, 31);
      await sweeps.startDeleting("run_staging");
      await sweeps.set("sweep", "paused");
      await sweeps.sweep();

      await expect(stagingOf(id)).resolves.toBeGreaterThan(0);
      await expect(answersOf(db, id)).resolves.toEqual([
        "would_delete",
        "paused",
      ]);
      await expect(runsOf(db, world.A)).resolves.toMatchObject([
        {},
        { state: "finished", due_count: 2, deleted_count: 0 },
      ]);
    });

    it("keep who, when, why and both states of every change, and refuse an edit", async () => {
      const { world, sweeps } = await setup();
      await sweeps.set("sweep", "paused");
      await sweeps.set("sweep", "running");

      const { rows } = await db.query(
        `select revision, old_state, new_state, reason_reference, operator_id, changed_at is not null as dated
           from ${T("sweep_settings")} order by revision`,
      );

      const row = {
        reason_reference: "AL-2555",
        operator_id: world.operatorId,
        dated: true,
      };

      expect(rows).toEqual([
        { ...row, revision: 1, old_state: "running", new_state: "paused" },
        { ...row, revision: 2, old_state: "paused", new_state: "running" },
      ]);

      for (const table of [
        "sweep_settings",
        "sweep_findings",
        "deletion_log",
      ]) {
        await expect(
          refusal(`truncate ${T(table)} cascade`),
          table,
        ).resolves.not.toBe("");
      }

      await expect(
        refusal(`update ${T("sweep_settings")} set reason_reference = 'x'`),
      ).resolves.toBe("23514");
      await expect(refusal(`delete from ${T("sweep_settings")}`)).resolves.toBe(
        "23514",
      );
    });

    it("refuse a stale revision, a reason with spaces and anybody but an operator", async () => {
      const { world, sweeps } = await setup();

      const call = async (caller: Parameters<typeof world.backend>[0]) =>
        await world.backend(caller, "change_imports_sweep", {
          p_target: "sweep",
          p_state: "paused",
          p_reason: "AL-2555",
          p_expected_revision: 0,
        });

      await expect(call({ staffOf: world.A })).resolves.toMatchObject({
        code: "42501",
      });
      await expect(call("operator")).resolves.toMatchObject({
        data: { outcome: "changed" },
      });
      await expect(call("operator")).resolves.toMatchObject({
        data: { outcome: "stale" },
      });
      await expect(
        world.backend("operator", "change_imports_sweep", {
          p_target: "sweep",
          p_state: "running",
          p_reason: "Ana Reyes asked",
          p_expected_revision: 1,
        }),
      ).resolves.toMatchObject({ code: "23514" });
      await expect(
        world.backend({ staffOf: world.A }, "imports_sweep_settings", {}),
      ).resolves.toMatchObject({ code: "42501" });
      expect((await sweeps.settings()).get("sweep")?.state).toBe("paused");
    });
  });
});
