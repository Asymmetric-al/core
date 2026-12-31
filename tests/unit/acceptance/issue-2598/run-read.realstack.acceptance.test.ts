import { expect, test } from "vitest";
import { z } from "zod";

import { waitingFor } from "../../../../packages/api/src/admin/imports-migration/import-words";
import { change as changeSwitch } from "../issue-2552/harness";
import { withoutTriggers } from "../issue-2557/real-world";
import { committed } from "../issue-2571/steps";
import { viewOf } from "../issue-2579/expiry-scenarios";
import {
  preparing,
  recordOf,
  STEPS,
  TURNS,
} from "../issue-2586/stored-reversals";
import { text } from "../issue-2594/people-owner";
import {
  describeRun,
  readReversalsRpc,
  readSummaries,
  runBatch,
} from "./run-world";
import type { RunSuite } from "./run-world";
import { confirmableImport } from "./turns";

const NEXT = "Waiting to start.";
const AFTER_REVERSAL = "Waiting to start, after an import reversal.";
const AFTER_ANOTHER = "Waiting for another job to finish.";

const UNTOUCHED = "Nobody changed this after the import.";
const DONE = ["Reversed", "Is empty again", UNTOUCHED];
const TO_DO = ["Still to do", "Becomes empty again", UNTOUCHED];

const LEFT = [
  "Stays as it is",
  "Stays as it is",
  "Someone changed this after the import.",
];

const BY_REVERSAL = new Set([
  "Started to prepare an import reversal",
  "Confirmed the import reversal",
  "Stopped the import reversal",
  "Resumed the import reversal",
  "Finished the import reversal",
]);

const readings = (suite: RunSuite) => {
  const items = async (
    importId: string,
    reversalId: string,
    version: number | null,
    filter: { readonly bucket?: string; readonly reason?: string } = {},
  ) => {
    const { r } = suite;

    const answer = await r.queries.items(
      r.s.caller(),
      { importId, reversalId, version, ...filter },
      { hidden: false },
    );

    return answer.outcome === "refused"
      ? answer.code
      : answer.items.map(({ group, happens, reason }) => [
          group,
          happens,
          reason,
        ]);
  };

  const historyOf = async (importId: string) =>
    (await viewOf(suite.r.s, importId)).history.flatMap(({ who, did }) =>
      BY_REVERSAL.has(did) ? [[did, who]] : [],
    );

  const nameFirst = async (name: string) => {
    const { db, world } = suite;
    const { userId } = world.assignmentOf(world.A);

    await db.query(
      "update public.profiles set display_name = $2 where user_id = $1",
      [userId, name],
    );

    return userId;
  };

  return { items, historyOf, nameFirst };
};

describeRun(
  "#2598 what staff read about an Import reversal on a real database",
  (suite) => {
    const { items, historyOf, nameFirst } = readings(suite);

    test("shows an item that was left as it is among those that stay, under the reason it has now", async () => {
      const { world, r } = suite;
      const { importId, reversalId, people } = await r.prepared(3);
      const person = await r.personWith(importId, "field_2");
      await r.press("confirm", importId);
      await people.write(person, "field_2", text("Own words"));
      await r.work();
      const { version, counts, results } = await r.page(importId);

      const list = async (filter: Parameters<typeof items>[3]) =>
        await items(importId, reversalId, version, filter);

      const all = await list({});

      expect(counts?.groups).toMatchObject([
        { bucket: "now", count: 2 },
        { bucket: "owner", count: 0 },
        { bucket: "stays", count: 1 },
      ]);
      expect(results).toMatchObject([
        { code: "restored", count: 2 },
        { code: "skipped", count: 1 },
      ]);
      expect(all).toHaveLength(3);
      expect(all).toContainEqual(LEFT);
      await expect(list({ bucket: "now" })).resolves.toEqual([DONE, DONE]);
      await expect(list({ bucket: "stays" })).resolves.toEqual([LEFT]);
      await expect(list({ reason: "edited" })).resolves.toEqual([LEFT]);
      await expect(list({ reason: "last_write" })).resolves.toEqual([
        DONE,
        DONE,
      ]);
      await expect(
        preparing(world, importId).items(reversalId, version ?? 0, {
          p_bucket: "stays",
        }),
      ).resolves.toMatchObject({
        data: {
          items: [
            { bucket: "stays", reason: "edited", outcome_code: "edited" },
          ],
        },
      });
    });

    test("goes on with the list of items while batches run, but not with a page from before Confirm", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId } = await r.prepared(3);
      const { version: before } = await r.page(importId);
      await r.press("confirm", importId);
      const { version: confirmed } = await r.page(importId);
      const [request = ""] = await r.open("import_reversal", reversalId);
      await runBatch(db, world.A, request, 1);
      const { version: now } = await r.page(importId);

      const list = async (version: number | null) =>
        await items(importId, reversalId, version);

      expect(now).toBeGreaterThan(confirmed ?? 0);
      await expect(list(confirmed)).resolves.toEqual([DONE, TO_DO, TO_DO]);
      await expect(list(now)).resolves.toEqual([DONE, TO_DO, TO_DO]);
      await expect(list(before)).resolves.toBe("changed_elsewhere");
      await expect(list((now ?? 0) + 1)).resolves.toBe("changed_elsewhere");
    });

    test("names what a waiting Import reversal waits for, and nothing when it is the next one", async () => {
      const { db, world, r } = suite;
      const first = await r.prepared(1);
      const second = await r.prepared(1);
      const third = await r.prepared(1);
      await r.press("confirm", first.importId);
      const between = await confirmableImport(world, r.s);
      await committed(db, between.confirm);
      await r.press("confirm", second.importId);
      await r.press("confirm", third.importId);

      const waiting = async () =>
        await Promise.all(
          [first, second, third].map(
            async ({ importId }) => (await r.page(importId)).waiting,
          ),
        );

      await expect(waiting()).resolves.toEqual([
        null,
        AFTER_REVERSAL,
        AFTER_REVERSAL,
      ]);

      await r.press("stop", first.importId);
      await expect(waiting()).resolves.toEqual([
        null,
        AFTER_ANOTHER,
        AFTER_ANOTHER,
      ]);

      await changeSwitch(world, world.A, "people_import", false);
      await expect(waiting()).resolves.toEqual([null, NEXT, AFTER_ANOTHER]);
    });

    test("says that it waits for a People import that runs", async () => {
      const { db, world, r } = suite;
      const { importId } = await r.prepared(1);
      const front = await confirmableImport(world, r.s);
      await committed(db, front.confirm);
      await r.press("confirm", importId);

      expect((await r.page(importId)).waiting).toBe(
        "Waiting to start, after a People import.",
      );
    });

    test("tells an import that waits who confirmed the Import reversal in front of it, and when that started", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId } = await r.prepared(1);
      await r.seat("Ada Moss");
      await r.press("confirm", importId);
      await r.press("stop", importId);
      await r.seat("Grace Field");
      await r.press("resume", importId);
      await withoutTriggers(db, [TURNS], async () => {
        await db.query(
          `update ${TURNS} set queued_at = queued_at - interval '1 day' where job_id = $1`,
          [reversalId],
        );
      });
      const next = await confirmableImport(world, r.s);
      await committed(db, next.confirm);

      const [turn] = await recordOf(
        db,
        TURNS,
        "t.job_id = $1 and t.released_at is null",
        [reversalId],
      );

      const { rows } = await db.query(
        "select private.imports_ministry_time_zone($1) as zone",
        [world.A],
      );

      const { zone } = z.object({ zone: z.string() }).parse(rows[0]);
      const { notice } = await viewOf(r.s, next.id);

      const waiting = waitingFor(
        {
          in_front: "import_reversal",
          kind: null,
          started_at: z.string().parse(turn?.started_at),
          started_by: "Ada Moss",
        },
        zone,
      );

      expect(notice).toBe(`${waiting} You can leave this page.`);
      expect(notice).toContain(
        "Waiting to start, after Ada Moss's import reversal (started ",
      );
    });

    test("names the person of each step, on the page of the Import reversal and in the history of its import", async () => {
      const { db, world, r } = suite;
      const { importId } = await r.prepared(1);
      const first = await nameFirst("Noah Lane");
      await r.seat("Ada Moss");
      await r.press("confirm", importId);
      await r.seat(null);
      const { userId: unnamed } = world.assignmentOf(world.A);
      await r.press("stop", importId);
      await r.seat("Grace Field");
      await r.press("resume", importId);
      await r.work();

      const people = async () =>
        (await r.page(importId)).steps.flatMap(({ label, by }) =>
          by === null ? [] : [[label, by]],
        );

      const after = [
        ["Confirmed the import reversal", "Ada Moss"],
        ["Stopped the import reversal", "A colleague"],
        ["Resumed the import reversal", "You"],
      ];

      await expect(people()).resolves.toEqual([
        ["Started to prepare", "Noah Lane"],
        ...after,
      ]);
      await expect(historyOf(importId)).resolves.toEqual([
        ["Finished the import reversal", "Grace Field"],
        ["Resumed the import reversal", "Grace Field"],
        ["Stopped the import reversal", "Name not available"],
        ["Confirmed the import reversal", "Ada Moss"],
        ["Started to prepare an import reversal", "Noah Lane"],
      ]);

      await db.query(
        `update public.profiles
            set display_name = null, full_name = null, first_name = null, last_name = null
          where user_id = $1`,
        [first],
      );
      await expect(people()).resolves.toEqual([
        ["Started to prepare", "A colleague"],
        ...after,
      ]);

      await db.query(
        "update authz.memberships set is_active = false, revoked_at = now() where user_id = any ($1)",
        [[first, unnamed]],
      );
      await expect(people()).resolves.toEqual([
        ["Started to prepare", "A former staff member"],
        ...after,
      ]);
    });

    test("tells the history of the import when each step happened, to the moment", async () => {
      const { db, r } = suite;
      const { importId } = await r.prepared(1);
      await r.press("confirm", importId);
      await r.press("stop", importId);
      await r.press("resume", importId);
      await r.work();

      const stored = await recordOf(
        db,
        STEPS,
        `t.import_id = $1 and (t.step in ('prepare', 'confirm', 'resume', 'finish')
           or t.step = 'stop' and t.cause = 'asked') order by t.seq desc`,
        [importId],
      );

      const { history } = await viewOf(r.s, importId);

      const told = history.flatMap(({ did, at }) =>
        BY_REVERSAL.has(did) ? [at] : [],
      );

      expect(told).toHaveLength(BY_REVERSAL.size);
      expect(told.map((at) => new Date(at))).toEqual(
        stored.map(({ at }) => new Date(z.string().parse(at))),
      );
      expect(told.filter((at) => !/(?:Z|\+00:00)$/.test(at))).toEqual([]);
    });

    test("says who lost the right to reverse, and not who prepared", async () => {
      const { db, world, r } = suite;
      const { importId } = await r.prepared(1);
      await nameFirst("Noah Lane");
      await r.seat("Ada Moss");
      await r.press("confirm", importId);
      await db.query(
        "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
        [world.assignmentOf(world.A).assignmentId],
      );
      await r.work();
      await r.seat("Grace Field");

      await expect(r.page(importId)).resolves.toMatchObject({
        state: "stopped",
        problem: { happened: "Stopped. Ada Moss no longer has permission." },
      });
    });

    test("keeps every press in the steps of a long outage, and only its newest starts and pauses", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId } = await r.confirmed();

      await withoutTriggers(db, [STEPS], async () => {
        await db.query(
          `insert into ${STEPS} (tenant_id, environment, import_id, reversal_id, step, actor_id, at, generation,
               version, cause, result, retention_class)
           select s.tenant_id, s.environment, s.import_id, s.reversal_id, k.step, s.actor_id, clock_timestamp(),
                  s.generation, s.version, k.cause, k.result, s.retention_class
             from ${STEPS} s cross join generate_series(1, 15) n
            cross join (values (1, 'pause', 'owner_unavailable', 'paused'), (2, 'start', null, 'running'))
                    as k (place, step, cause, result)
            where s.reversal_id = $1 and s.step = 'confirm' order by n, k.place`,
          [reversalId],
        );
      });
      await r.press("stop", importId);

      const { reversals } = z
        .object({
          reversals: z.array(
            z.object({ steps: z.array(z.object({ step: z.string() })) }),
          ),
        })
        .parse(
          await readReversalsRpc(db, world.assignmentOf(world.A), [importId]),
        );

      expect(reversals[0]?.steps.map(({ step }) => step)).toEqual([
        "prepare",
        "prepared",
        "confirm",
        ...Array.from({ length: 10 }, () => ["pause", "start"]).flat(),
        "stop",
        "stopped",
      ]);
    });

    test("leaves a stop that nobody pressed out of the history, and says on the page why it stopped", async () => {
      const { world, r } = suite;
      const { importId } = await r.prepared(1);
      await r.press("confirm", importId);
      await changeSwitch(world, world.A, "import_reversal", false);
      await r.work();
      const { state, steps } = await r.page(importId);

      expect(state).toBe("stopped");
      expect(steps.at(-1)).toMatchObject({
        label: "Stopped because import reversal was switched off",
        by: null,
      });
      expect((await historyOf(importId)).map(([did]) => did)).toEqual([
        "Confirmed the import reversal",
        "Started to prepare an import reversal",
      ]);
    });

    test("gives the results only at the end, and nothing about persons or steps in a list", async () => {
      const { db, world, r } = suite;
      await nameFirst("Noah Lane");
      const { importId, reversalId } = await r.prepared(3);
      const other = await r.prepared(1);
      await r.press("confirm", importId);
      const [request = ""] = await r.open("import_reversal", reversalId);
      await runBatch(db, world.A, request, 1);

      const running = await r.page(importId);

      expect(running).toMatchObject({
        state: "running",
        progress: { text: "1 of 3 items checked. 1 changed." },
        results: [],
      });

      await r.press("stop", importId);
      await expect(r.page(importId)).resolves.toMatchObject({
        state: "stopped",
        results: [{ code: "restored", count: 1 }],
      });

      const listed = await readReversalsRpc(db, world.assignmentOf(world.A), [
        importId,
        other.importId,
      ]);

      expect(listed.reversals).toMatchObject([
        {
          state: "stopped",
          steps: [],
          final_counts: null,
          acting_user_name: null,
        },
        {
          state: "prepared",
          steps: [],
          final_counts: null,
          acting_user_name: null,
        },
      ]);
    });

    test("closes the time to reverse an import with Confirm, and keeps the notice off the page of jobs", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId } = await r.prepared(1);
      await world.finishAt(importId, r.s.permissions.ports.now());
      const before = await viewOf(r.s, importId);
      expect(before.reversalHint).toBe("in 30 days");
      await r.press("confirm", importId);
      const after = await viewOf(r.s, importId);
      expect(after.reversalHint).toBeNull();
      expect(after.reversalDeadline).toBe(before.reversalDeadline);

      await r.work();
      await expect(r.page(importId)).resolves.toMatchObject({
        state: "finished",
      });

      const jobs = await readSummaries(db, world.staffOf(world.A));
      const own = jobs.filter(({ subject_id: id }) => id === reversalId);

      expect(own.length).toBeGreaterThan(0);
      expect(new Set(own.map(({ subject_type: type }) => type))).toEqual(
        new Set(["import_reversal"]),
      );
    });
  },
);
