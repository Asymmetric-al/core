import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { afterEach, assert, beforeEach, expect, test } from "vitest";
import { z } from "zod";

import { LEDGER, TABLE } from "../issue-2547/database-world";
import { holding, holdOf } from "../issue-2555/hold-world";
import {
  addCorrection,
  countOf,
  finishedImport,
  logOf,
  sweeping,
  T,
} from "../issue-2555/sweep-world";
import { withoutTriggers } from "../issue-2557/real-world";
import {
  changeImport,
  EARLIER,
  EFFECTS,
  preparing,
  recordOf,
  REVERSALS,
} from "../issue-2586/stored-reversals";
import { importedBy } from "../issue-2594/correction-world";
import { text } from "../issue-2594/people-owner";
import { committedReview } from "../issue-2579/committed-review";
import { endReviewIn } from "../issue-2579/expiry-scenarios";
import { reviewStage } from "../issue-2579/review-stage";
import {
  claimChunkRpc,
  countsFrom,
  describeRun,
  runBatch,
} from "../issue-2598/run-world";
import type { RunSuite } from "../issue-2598/run-world";
import { refuseEveryone, startedImport, storedOf } from "./window-scenarios";

const CLASS = "reversal_prior_values";
const CORRECTED = "plan_edit_cell_values";
const CORRECTED_SOURCE = "plan_edit_values";
const CORRECTIONS = T("plan_edits");
const CORRECTED_VALUES = T("plan_edit_values");
const REPORTS = T("sweep_class_reports");
const FINDINGS = T("sweep_findings");
const LOG = T("deletion_log");

const EARLIER_WORDS = ["Oriole Lane 7", "Quillfeather", "+66 2 555 0199"];

interface Started {
  readonly importId: string;
  readonly reversalId: string;
  readonly request: string;
}

const isTrue = async (db: Client, sql: string, value: string) => {
  let answer = false;

  while (!answer) {
    await db.query("select pg_sleep(0.02)");
    const { rows } = await db.query(sql, [value]);
    answer = z.object({ yes: z.boolean() }).parse(rows[0]).yes;
  }
};

const workOn = async ({ r }: RunSuite) => {
  await r.work();
};

const goOn = async ({ r }: RunSuite, { importId }: Started) => {
  await r.press("resume", importId);
  await r.work();
};

const ALL_BACK = { state: "finished", applied: EARLIER_WORDS.length };

const UNFINISHED = [
  {
    when: "has changed nothing yet",
    reach: async () => {
      await Promise.resolve();
    },
    finish: workOn,
    ended: ALL_BACK,
  },
  {
    when: "will leave what somebody has changed since",
    reach: async ({ r }: RunSuite, { importId }: Started) => {
      const person = await r.personWith(importId, "field_1");
      await r.people.write(person, "field_1", text("Own words"));
    },
    finish: workOn,
    ended: { state: "finished_left", applied: EARLIER_WORDS.length - 1 },
  },
  {
    when: "is between two batches",
    reach: async ({ db, world }: RunSuite, { request }: Started) => {
      await expect(runBatch(db, world.A, request, 1)).resolves.toMatchObject({
        applied: 1,
        ended: false,
      });
    },
    finish: workOn,
    ended: ALL_BACK,
  },
  {
    when: "was stopped by a person",
    reach: async ({ r }: RunSuite, { importId }: Started) => {
      await r.press("stop", importId);
      await r.work();
    },
    finish: goOn,
    ended: ALL_BACK,
  },
  {
    when: "failed",
    reach: async ({ db, world }: RunSuite, { importId, request }: Started) => {
      const claim = await claimChunkRpc(db, world.A, request, 1);
      await preparing(world, importId).giveUp(
        request,
        z.number().parse(claim.fencing_token),
      );
    },
    finish: goOn,
    ended: ALL_BACK,
  },
];

const WINDOWS = [
  {
    began: "with the first save from a held row",
    dates: `finished_at = clock_timestamp() - interval '31 days',
            reversal_deadline = clock_timestamp() + interval '20 days'`,
  },
  {
    began: "with a second run, after a first one that saved nothing",
    dates: `first_finished_at = clock_timestamp() - interval '45 days',
            finished_at = clock_timestamp() - interval '25 days',
            reversal_deadline = clock_timestamp() + interval '5 days'`,
  },
];

describeRun(
  "#2601 the earlier values of an import on a real database",
  (suite, connect) => {
    let sweeps: ReturnType<typeof sweeping>;
    let reports: readonly string[];

    const reportsNow = async () => {
      const { rows } = await suite.db.query(
        `select artifact_class::text || ' ' || rule_version as name from ${REPORTS}`,
      );

      return z
        .array(z.object({ name: z.string() }))
        .parse(rows)
        .map(({ name }) => name);
    };

    beforeEach(async () => {
      reports = await reportsNow();
      sweeps = sweeping(suite.db, suite.world);
    });

    afterEach(async () => {
      const { db } = suite;
      await db.query("rollback");

      for (const table of [TABLE, LEDGER]) {
        await db.query(
          `delete from ${table} where subject_type = 'import_sweep'`,
        );
      }

      await withoutTriggers(db, [REPORTS], async () => {
        await db.query(
          `delete from ${REPORTS} where artifact_class::text || ' ' || rule_version <> all ($1::text[])`,
          [[...reports]],
        );
      });
    });

    const importedOver = async () => {
      const { db, r, world } = suite;
      const imported = await importedBy(db, world, r.people);
      const effects: JsonObject[] = [];

      for (const [index, word] of EARLIER_WORDS.entries()) {
        const person = await r.people.record("person");
        const field = `field_${index + 1}`;
        await r.people.write(person, field, text(word));
        effects.push(
          await imported.writes.field(person, field, text(`New ${index}`)),
        );
      }

      await imported.wrote(...effects);

      return imported;
    };

    const started = async (): Promise<Started> => {
      const { r } = suite;
      const imported = await importedOver();
      const reversalId = await imported.prepared(imported.revision);
      await r.press("confirm", imported.id);
      const [request] = await r.open("import_reversal", reversalId);
      assert.isDefined(request);

      return { importId: imported.id, reversalId, request };
    };

    const endWindow = async (importId: string) => {
      await changeImport(
        suite.db,
        importId,
        `reversal_deadline = coalesce(
           (select a.confirmed_at + interval '1 millisecond' from ${REVERSALS} a
             where a.import_id = imports_migration_imports.id and a.confirmed_at is not null),
           clock_timestamp() - interval '1 minute')`,
      );
    };

    const kept = async (importId: string) =>
      await countOf(suite.db, EARLIER, "import_id = $1", [importId]);

    const said = async (importId: string, name = CLASS) =>
      (
        await recordOf(
          suite.db,
          FINDINGS,
          "t.artifact_id = $1 and t.artifact_class::text = $2 order by t.place",
          [importId, name],
        )
      ).map(({ answer }) => answer);

    const correctionOf = async (importId: string) => {
      const [correction] = await recordOf(
        suite.db,
        CORRECTIONS,
        "t.import_id = $1",
        [importId],
      );

      const [values] = await recordOf(
        suite.db,
        CORRECTED_VALUES,
        "t.import_id = $1",
        [importId],
      );

      assert.isDefined(correction);

      return {
        correction,
        values: values && [values.old_value, values.new_value],
      };
    };

    const nextSweep = async () => {
      await sweeps.nextDay();
      await sweeps.sweep();
    };

    const listed = async ({ importId, reversalId }: Started) => {
      const { r } = suite;
      const { counts, results, version } = await r.page(importId);

      const answer = await r.queries.items(
        r.s.caller(),
        { importId, reversalId, version },
        { hidden: false },
      );

      assert(answer.outcome === "found");

      return { counts, results, items: answer.items };
    };

    const logged = async (importId: string) =>
      (await logOf(suite.db, importId)).map(
        ({ artifact_retention_class: name, verification_result: result }) => [
          name,
          result,
        ],
      );

    test("are listed as due from the end of the window, and stay while the sweep only reports", async () => {
      const { db } = suite;
      const { id } = await importedOver();
      await sweeps.sweep();
      await expect(said(id)).resolves.toEqual([]);

      await endWindow(id);
      await nextSweep();
      await nextSweep();
      await expect(said(id)).resolves.toEqual(["would_delete"]);

      const { rows } = await db.query(
        `select f.due_at = i.reversal_deadline as fits from ${FINDINGS} f
           join ${T("imports")} i on i.id = f.artifact_id
          where i.id = $1 and f.artifact_class::text = $2`,
        [id, CLASS],
      );

      expect(rows).toEqual([{ fits: true }]);
      await expect(kept(id)).resolves.toBe(EARLIER_WORDS.length);
      await expect(logged(id)).resolves.toEqual([]);
    });

    test("go on the first sweep after the window, and the log names no person and no value", async () => {
      const { db, world } = suite;
      const { id } = await importedOver();
      await addCorrection(db, id);
      await sweeps.startDeleting(CLASS, CORRECTED);
      const { rpc } = sweeps.work;
      const pieces: string[] = [];

      Object.assign(sweeps.work, {
        rpc: async (name: string, args: Parameters<typeof rpc>[1]) => {
          if (!("p_piece" in args)) {
            return await rpc(name, args);
          }

          pieces.push(z.string().parse(args.p_source));

          return await rpc(name, { ...args, p_piece: 2 });
        },
      });
      await sweeps.sweep();
      await expect(kept(id)).resolves.toBe(EARLIER_WORDS.length);
      expect(pieces).toEqual([]);

      const staged = await countOf(db, T("staged_rows"), "import_id = $1", [
        id,
      ]);

      await endWindow(id);
      await nextSweep();
      await expect(kept(id)).resolves.toBe(0);
      await expect(correctionOf(id)).resolves.toMatchObject({
        values: undefined,
      });
      await expect(
        countOf(db, T("staged_rows"), "import_id = $1", [id]),
      ).resolves.toBe(staged);
      expect(pieces).toEqual([CORRECTED_SOURCE, CLASS, CLASS]);
      await expect(logged(id)).resolves.toEqual([
        [CORRECTED, "confirmed_absent"],
        [CLASS, "confirmed_absent"],
      ]);
      await expect(said(id)).resolves.toEqual([
        "to_delete",
        "partly_deleted",
        "deleted",
      ]);

      const effects = await recordOf(db, EFFECTS, "t.import_id = $1", [id]);
      expect(effects).toHaveLength(EARLIER_WORDS.length);

      const told = JSON.stringify([
        await recordOf(db, LOG, "t.tenant_id = $1", [world.A]),
        await recordOf(db, FINDINGS, "t.tenant_id = $1", [world.A]),
        await recordOf(db, T("sweep_runs"), "t.tenant_id = $1", [world.A]),
        await recordOf(db, LEDGER, "t.tenant_id = $1", [world.A]),
        await recordOf(db, TABLE, "t.tenant_id = $1", [world.A]),
        sweeps.telemetry.emitted,
      ]);

      expect(told).toContain(id);

      const people = effects.map(({ record_id: person }) =>
        z.string().parse(person),
      );

      for (const word of [...EARLIER_WORDS, "Reyes", ...people]) {
        expect(told).not.toContain(word);
      }
    });

    test.each(UNFINISHED)(
      "stay while an Import reversal confirmed in time $when, and go once it has finished",
      async ({ reach, finish, ended }) => {
        const { r } = suite;
        const run = await started();
        const { importId, reversalId } = run;
        await reach(suite, run);
        await sweeps.startDeleting(CLASS);
        await endWindow(importId);
        await nextSweep();
        await nextSweep();
        await expect(kept(importId)).resolves.toBe(EARLIER_WORDS.length);
        await expect(said(importId)).resolves.toEqual([]);
        await expect(logged(importId)).resolves.toEqual([]);

        await finish(suite, run);
        await expect(r.header(reversalId)).resolves.toMatchObject(ended);
        await expect(kept(importId)).resolves.toBe(EARLIER_WORDS.length);
        await nextSweep();
        await expect(kept(importId)).resolves.toBe(0);
        await expect(logged(importId)).resolves.toEqual([
          [CLASS, "confirmed_absent"],
        ]);
      },
    );

    test("don't wait for an Import reversal that nobody confirmed in time", async () => {
      const { r } = suite;
      const imported = await importedOver();
      await imported.prepared(imported.revision);
      await sweeps.startDeleting(CLASS);
      await endWindow(imported.id);
      await nextSweep();
      await expect(kept(imported.id)).resolves.toBe(0);
      await expect(r.press("confirm", imported.id)).resolves.toMatchObject({
        outcome: "refused",
      });
    });

    test("stay under a Legal hold that extends no window, and go after a named release", async () => {
      const { db, r, world } = suite;
      const holds = holding(db, world, sweeps);
      const imported = await importedOver();
      const { id, revision } = imported;
      const reversalId = await imported.prepared(revision);
      const header = await r.header(reversalId);
      const hold = holdOf(await holds.placeOn(id));
      await sweeps.startDeleting(CLASS);
      await endWindow(id);
      await nextSweep();
      await expect(kept(id)).resolves.toBe(EARLIER_WORDS.length);
      await expect(said(id)).resolves.toEqual(["held"]);

      const late = { outcome: "refused", code: "reversal_window_closed" };

      await expect(
        r.commands.confirm(r.s.caller(), {
          importId: id,
          operationId: randomUUID(),
          reversalId,
          expectedVersion: header.version,
          expectedImportRevision: revision,
          counts: countsFrom(header),
        }),
      ).resolves.toMatchObject(late);
      await expect(
        r.commands.prepare(r.s.caller(), {
          importId: id,
          operationId: randomUUID(),
          expectedRevision: revision,
        }),
      ).resolves.toMatchObject(late);

      const released = holdOf(await holds.release(hold.id));
      expect(released.released).toMatchObject({ reason: "matter_ended" });
      await expect(kept(id)).resolves.toBe(EARLIER_WORDS.length);
      await nextSweep();
      await expect(kept(id)).resolves.toBe(0);
      await expect(said(id)).resolves.toEqual(["held", "to_delete", "deleted"]);
    });

    test("leave a page that shows the finished Import reversal as before", async () => {
      const { r } = suite;
      const run = await started();
      await r.work();
      const before = await listed(run);
      expect(before.items).toHaveLength(EARLIER_WORDS.length);
      await sweeps.startDeleting(CLASS);
      await endWindow(run.importId);
      await nextSweep();
      await expect(kept(run.importId)).resolves.toBe(0);
      await expect(listed(run)).resolves.toEqual(before);
    });

    test("stay when Confirm was pressed in time and is saved while the sweep is under way", async () => {
      const { db, r } = suite;
      const imported = await importedOver();
      const { id, revision } = imported;
      const reversalId = await imported.prepared(revision);
      const header = await r.header(reversalId);
      await sweeps.startDeleting(CLASS);
      await sweeps.nextDay();
      const [other, watcher] = [await connect(), await connect()];
      await changeImport(
        db,
        id,
        "reversal_deadline = clock_timestamp() + interval '1500 milliseconds'",
      );
      await other.query("begin");
      await other.query("set local role service_role");

      const { rows } = await other.query(
        `select public.confirm_import_reversal($1, $2, $3, $4, $5, $6, $7, $8::jsonb) ->> 'outcome' as outcome`,
        [
          r.actor.assignmentId,
          r.actor.userId,
          randomUUID(),
          id,
          reversalId,
          header.version,
          revision,
          JSON.stringify(countsFrom(header)),
        ],
      );

      expect(rows).toEqual([{ outcome: "recorded" }]);
      await isTrue(
        watcher,
        `select clock_timestamp() > reversal_deadline as yes from ${T("imports")} where id = $1`,
        id,
      );

      const { rows: own } = await db.query(
        "select pg_backend_pid()::text as pid",
      );

      const sweep = sweeps.sweep();
      await isTrue(
        watcher,
        "select cardinality(pg_blocking_pids($1::integer)) > 0 as yes",
        z.object({ pid: z.string() }).parse(own[0]).pid,
      );
      await other.query("commit");
      await sweep;
      await expect(kept(id)).resolves.toBe(EARLIER_WORDS.length);
      await expect(said(id)).resolves.toEqual(["to_delete", "no_longer_due"]);
      await expect(logged(id)).resolves.toEqual([]);
    });

    test.each(WINDOWS)(
      "keep the old and new value of a correction until the window ends when it began $began",
      async ({ dates }) => {
        const { db, world } = suite;
        const { id } = await finishedImport(world);
        await addCorrection(db, id);
        await changeImport(db, id, dates);
        const before = await correctionOf(id);
        expect(before.values).toEqual(["", "Reyes"]);
        await sweeps.startDeleting(CORRECTED);
        await sweeps.sweep();
        await expect(correctionOf(id)).resolves.toEqual(before);
        await expect(said(id, CORRECTED)).resolves.toEqual([]);

        await endWindow(id);
        await nextSweep();
        await expect(correctionOf(id)).resolves.toEqual({
          correction: before.correction,
          values: undefined,
        });
        await expect(logged(id)).resolves.toEqual([
          [CORRECTED, "confirmed_absent"],
        ]);
      },
    );

    test.each([
      { end: "saves it", saves: true, answers: ["no_longer_due"] },
      { end: "saves nothing", saves: false, answers: ["to_delete", "deleted"] },
    ])(
      "keep the old and new value of a correction while a held row is being brought in, until that $end",
      async ({ saves, answers }) => {
        const { db, world } = suite;
        const { id: other } = await finishedImport(world);
        await addCorrection(db, other);
        await changeImport(
          db,
          other,
          "finished_at = clock_timestamp() - interval '31 days', reversal_deadline = null",
        );
        const s = await startedImport(world, ["Held", "Fresh"]);
        refuseEveryone(s);
        await s.drain();
        await addCorrection(db, s.id);
        const before = await correctionOf(s.id);
        const review = await reviewStage(world, s, committedReview(db));
        await review.start(await review.select(2));
        await endReviewIn(world, s.id, -10_000);

        await sweeps.startDeleting(CORRECTED);
        await sweeps.sweep();
        await expect(correctionOf(s.id)).resolves.toEqual(before);
        await expect(correctionOf(other)).resolves.toMatchObject({
          values: undefined,
        });

        if (!saves) {
          s.answers.mayEdit = () => false;
        }

        await review.drain();
        await nextSweep();
        const { deadline } = await storedOf(s, s.id);
        expect(deadline !== null).toBe(saves);
        await expect(correctionOf(s.id)).resolves.toEqual(
          saves ? before : { correction: before.correction, values: undefined },
        );
        await expect(said(s.id, CORRECTED)).resolves.toEqual([
          "in_use",
          ...answers,
        ]);
      },
    );

    test("let the old and new value of a correction go 30 days after the end of an import that saved nothing", async () => {
      const { db, world } = suite;
      const { id } = await finishedImport(world);
      await addCorrection(db, id);

      const ended = async (days: number) => {
        await changeImport(
          db,
          id,
          `finished_at = clock_timestamp() - interval '${days} days', reversal_deadline = null`,
        );
      };

      await ended(29);
      const before = await correctionOf(id);
      await sweeps.sweep();
      await expect(said(id, CORRECTED)).resolves.toEqual([]);

      await ended(30);
      await nextSweep();
      await expect(said(id, CORRECTED)).resolves.toEqual(["would_delete"]);
      await expect(correctionOf(id)).resolves.toEqual(before);

      await sweeps.nextDay();
      await sweeps.startDeleting(CORRECTED);
      await sweeps.sweep();
      await expect(correctionOf(id)).resolves.toEqual({
        correction: before.correction,
        values: undefined,
      });
    });
  },
);
