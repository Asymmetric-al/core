import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { expect, test } from "vitest";
import { z } from "zod";

import { T } from "../issue-2555/sweep-world";
import { readImport } from "../issue-2557/harness";
import { callAs, inOrder, withoutTriggers } from "../issue-2557/real-world";
import type { Step } from "../issue-2557/real-world";
import { recordIdOf } from "../issue-2561/people";
import { committed, heldDecision, service } from "../issue-2571/steps";
import {
  finishedWithHeld,
  resumeRemaining,
  stoppedWithHeld,
  viewOf,
} from "../issue-2579/expiry-scenarios";
import { giveLevel, LEAVE_OUT, leavingOut } from "../issue-2579/held-review";
import {
  addEffects,
  addReviews,
  EFFECTS,
  IMPORTS,
  personAt,
  preparing,
  recordOf,
  REVERSALS,
  TURNS,
  wrote,
} from "../issue-2586/stored-reversals";
import { claimChunkRpc, describeRun } from "./run-world";
import type { RunSuite } from "./run-world";
import { ask, confirmableImport } from "./turns";

const HELD = T("held_rows");
const HELD_ROW = 104;

const answered = (outcome: string) => ({ data: { outcome } });
const CLOSED = answered("import_reversal_confirmed");

type Finished = Awaited<ReturnType<typeof finishedWithHeld>>;

interface Prepared {
  readonly importId: string;
  readonly reversalId: string;
  readonly revision: number;
}

const originals = (suite: RunSuite) => {
  const tried = async (step: Step) => {
    const { db } = suite;
    await db.query("begin");
    const answer = await step(db);
    await db.query("rollback");

    return answer;
  };

  const prepared = async (s: Finished): Promise<Prepared> => {
    const { world } = suite;
    const { revision } = await readImport(s, s.id);
    const { reversalId } = await preparing(world, s.id).publish(revision);

    return { importId: s.id, reversalId, revision };
  };

  const who = (importId: string) => {
    const { world } = suite;
    const { assignmentId, userId } = world.assignmentOf(world.A);

    return {
      p_membership_id: assignmentId,
      p_actor_user_id: userId,
      p_import_id: importId,
    };
  };

  const resume =
    (importId: string, revision: number): Step =>
    async (client) => {
      const { world } = suite;

      return await callAs(
        client,
        world.staffOf(world.A),
        "resume_data_import",
        {
          p_tenant_id: world.A,
          p_operation_id: randomUUID(),
          p_import_id: importId,
          p_expected_revision: revision,
          p_left_out_fields: [],
        },
      );
    };

  const leaveOut = (importId: string, row: number) => {
    const { world } = suite;

    return service(
      LEAVE_OUT,
      leavingOut(importId, world.assignmentOf(world.A), {
        p_row_number: row,
        p_record_id: recordIdOf(`Held${row}x`),
      }),
    );
  };

  const bringIn = (importId: string, row: number) =>
    service("bring_in_held_import_row", {
      ...who(importId),
      p_operation_id: randomUUID(),
      p_plan_revision: 1,
      p_probe: false,
      p_items: [
        {
          row_number: row,
          record_id: recordIdOf(`Held${row}x`),
          prior_request_id: null,
          changes: [],
          household_rows: 0,
          may_replace: false,
        },
      ],
    });

  const heldRows = (importId: string, row: number | null) =>
    service("read_held_import_rows", {
      ...who(importId),
      p_plan_revision: 1,
      p_row_number: row,
      p_after_row: 1,
      p_limit: 50,
    });

  const confirming = async ({ importId, reversalId }: Prepared) => {
    const { r } = suite;
    const { version, revision, confirm } = await r.page(importId);

    return (changes: JsonObject = {}) =>
      service("confirm_import_reversal", {
        ...who(importId),
        p_operation_id: randomUUID(),
        p_reversal_id: reversalId,
        p_expected_version: version,
        p_expected_import_revision: revision,
        p_counts: confirm?.counts ?? null,
        ...changes,
      });
  };

  const claimed = async (request: string, size: number) => {
    const { db, world } = suite;
    const claim = await claimChunkRpc(db, world.A, request, size);
    const token = z.number().parse(claim.fencing_token);

    return {
      values: [world.A, request, token] as const,
      fence: { p_dispatch_request_id: request, p_fencing_token: token },
    };
  };

  const closing =
    (importId: string, late: Step): Step =>
    async (client) => {
      const { world } = suite;
      const { userId } = world.assignmentOf(world.A);

      await withoutTriggers(client, [TURNS], async () => {
        await client.query(
          `insert into ${TURNS} (tenant_id, environment, import_id, job_id, turn_no, kind, generation, first_chunk,
             actor_profile, confirmed_user, queued_at, retention_class)
           select tenant_id, environment, id, gen_random_uuid(), 1, 'import_reversal', 2, 1, $2, $2, clock_timestamp(),
                  'run_evidence' from ${IMPORTS} where id = $1`,
          [importId, userId],
        );
      });

      return await late(client);
    };

  const turnsOf = async (importId: string) =>
    await recordOf(suite.db, TURNS, "t.import_id = $1", [importId]);

  return {
    tried,
    prepared,
    resume,
    leaveOut,
    bringIn,
    heldRows,
    confirming,
    claimed,
    closing,
    turnsOf,
  };
};

describeRun(
  "#2598 the import behind an Import reversal on a real database",
  (suite, connect) => {
    const o = originals(suite);

    test("takes no Resume, Leave out or Bring in from Confirm on, also after Stop and after a failure", async () => {
      const { db, world, r } = suite;

      const { importId, reversalId, revision } = await o.prepared(
        await stoppedWithHeld(world),
      );

      const presses = [
        o.resume(importId, revision),
        o.leaveOut(importId, HELD_ROW),
        o.bringIn(importId, HELD_ROW),
      ];

      const stored = async () => [
        await recordOf(db, IMPORTS, "t.id = $1", [importId]),
        await recordOf(db, HELD, "t.import_id = $1", [importId]),
      ];

      const refuseAll = async (state: string) => {
        await expect(r.header(reversalId)).resolves.toMatchObject({ state });

        for (const press of presses) {
          await expect(committed(db, press), state).resolves.toMatchObject(
            CLOSED,
          );
        }
      };

      for (const press of presses) {
        await expect(o.tried(press)).resolves.toMatchObject(
          answered("recorded"),
        );
      }

      const before = await stored();
      await r.press("confirm", importId);
      await refuseAll("running");
      await r.press("stop", importId);
      await refuseAll("stopped");
      const again = await r.press("resume", importId);

      const { job } = z
        .object({ job: z.object({ dispatchRequestId: z.guid() }) })
        .parse(again);

      const { fence } = await o.claimed(job.dispatchRequestId, 200);
      await expect(
        preparing(world, importId).giveUp(
          job.dispatchRequestId,
          fence.p_fencing_token,
        ),
      ).resolves.toMatchObject(answered("given_up"));
      await refuseAll("failed");
      await expect(stored()).resolves.toEqual(before);
    });

    test("shows no held row from Confirm on, but still answers for a row that was decided", async () => {
      const { db, world, r } = suite;
      const s = await finishedWithHeld(world);
      giveLevel(s);
      const leave = o.leaveOut(s.id, 3);
      await expect(committed(db, leave)).resolves.toMatchObject(
        answered("recorded"),
      );
      const { importId } = await o.prepared(s);

      await expect(
        committed(db, o.heldRows(importId, null)),
      ).resolves.toMatchObject({ data: { rows: [{ row: 5, state: "held" }] } });
      await expect(viewOf(s, importId)).resolves.toMatchObject({
        reviewsHeld: true,
        reviewDeadline: expect.any(String) as unknown,
      });

      await r.press("confirm", importId);

      for (const row of [null, 5]) {
        await expect(
          committed(db, o.heldRows(importId, row)),
        ).resolves.toMatchObject(CLOSED);
      }

      await expect(
        committed(db, o.heldRows(importId, 3)),
      ).resolves.toMatchObject({
        data: { outcome: "found", rows: [{ row: 3, state: "reviewed" }] },
      });
      await expect(committed(db, leave)).resolves.toMatchObject(
        answered("existing"),
      );

      const after = await viewOf(s, importId);
      expect(after).not.toHaveProperty("reviewsHeld");
      expect(after).toMatchObject({ reviewDeadline: null });
    });

    test("refuses a late write of the import, even with a live token", async () => {
      const { db, world, r } = suite;
      const next = await confirmableImport(world, r.s);
      await committed(db, next.confirm);
      const [request = ""] = await r.open("import", next.id);
      const batch = await o.claimed(request, 100);
      await expect(
        committed(db, service("read_import_chunk", batch.fence)),
      ).resolves.toMatchObject(answered("found"));

      const write = ask(
        world.A,
        "select to_jsonb(tenant_guard.hold_import_write($1, $2, $3, $4, 1, $5, 3)) as answer",
        [...batch.values, next.id, world.personOf(world.A)],
      );

      await expect(o.tried(write)).resolves.toEqual({ data: "held" });
      await expect(o.tried(o.closing(next.id, write))).resolves.toEqual({
        data: "refused",
      });
    });

    test("ends a late review of a held row, even with a live token", async () => {
      const { db, world, r } = suite;
      const decision = await heldDecision(world);

      const { data } = z
        .object({ data: z.object({ review_id: z.guid() }) })
        .parse(await committed(db, decision.open));

      const [review] = await recordOf(
        db,
        T("held_review_requests"),
        "t.request_id = $1",
        [data.review_id],
      );

      const [request = ""] = await r.open("import_review", data.review_id);
      const row = await o.claimed(request, 1);

      const hold = ask(
        world.A,
        "select to_jsonb(h.outcome) as answer from tenant_guard.hold_held_review($1, $2, $3, true) h",
        row.values,
      );

      await expect(o.tried(hold)).resolves.toEqual({ data: "held" });
      await expect(
        o.tried(o.closing(z.guid().parse(review?.import_id), hold)),
      ).resolves.toEqual({ data: "ended" });
    });

    const racing = [
      { press: "Resume", late: "changed_elsewhere", step: o.resume },
      {
        press: "Bring in",
        late: "still_writing",
        step: (importId: string) => o.bringIn(importId, HELD_ROW),
      },
    ];

    test.each(racing)(
      "closes the import to a $press that waited for Confirm",
      async ({ step }) => {
        const { db, world } = suite;
        const one = await o.prepared(await stoppedWithHeld(world));
        const confirm = await o.confirming(one);

        await expect(
          inOrder(
            {
              first: await connect(),
              second: await connect(),
              watcher: db,
            },
            confirm(),
            step(one.importId, one.revision),
          ),
        ).resolves.toMatchObject([answered("recorded"), CLOSED]);
        await expect(o.turnsOf(one.importId)).resolves.toHaveLength(1);
      },
    );

    test.each(racing)(
      "refuses a Confirm that waited for $press, and keeps what was prepared",
      async ({ step, late }) => {
        const { db, world, r } = suite;
        const one = await o.prepared(await stoppedWithHeld(world));
        const confirm = await o.confirming(one);

        await expect(
          inOrder(
            {
              first: await connect(),
              second: await connect(),
              watcher: db,
            },
            step(one.importId, one.revision),
            confirm(),
          ),
        ).resolves.toMatchObject([answered("recorded"), answered(late)]);
        await expect(r.header(one.reversalId)).resolves.toMatchObject({
          state: "prepared",
        });
        await expect(o.turnsOf(one.importId)).resolves.toEqual([]);
      },
    );

    test("takes no Confirm whose page expires while it waits for the import", async () => {
      const { db, world, r } = suite;
      const one = await o.prepared(await finishedWithHeld(world));
      const confirm = await o.confirming(one);

      const holding: Step = async (client) => {
        await client.query(`select from ${IMPORTS} where id = $1 for update`, [
          one.importId,
        ]);

        return { data: null };
      };

      const waiting: Step = async (client) => {
        await withoutTriggers(db, [REVERSALS], async () => {
          await db.query(
            `update ${REVERSALS} set expires_at = clock_timestamp() where reversal_id = $1`,
            [one.reversalId],
          );
        });

        return await confirm()(client);
      };

      const [, late] = await inOrder(
        { first: await connect(), second: await connect(), watcher: db },
        holding,
        waiting,
      );

      expect(late).toMatchObject(answered("expired"));
      await expect(r.header(one.reversalId)).resolves.toMatchObject({
        state: "expired",
        cause: "expired",
      });
      await expect(o.turnsOf(one.importId)).resolves.toEqual([]);
    });

    test("asks for a new preparation when a held row was written since Prepare", async () => {
      const { db, world, r } = suite;
      const one = await o.prepared(await finishedWithHeld(world));
      const confirm = await o.confirming(one);
      await addEffects(db, one.importId, [
        {
          row: 3,
          place: "held_review",
          effects: [wrote(personAt(3), "city")],
        },
      ]);
      await addReviews(db, one.importId, [{ row: 3, said: 1 }]);

      await expect(committed(db, confirm())).resolves.toMatchObject(
        answered("refresh_required"),
      );
      await expect(r.header(one.reversalId)).resolves.toMatchObject({
        state: "expired",
        cause: "superseded",
      });
      await expect(o.turnsOf(one.importId)).resolves.toEqual([]);
    });

    test("asks for a new preparation after a Resume that wrote nothing", async () => {
      const { db, world, r } = suite;
      const s = await stoppedWithHeld(world);
      const one = await o.prepared(s);
      const confirm = await o.confirming(one);

      const written = async () =>
        await recordOf(db, EFFECTS, "t.import_id = $1", [s.id]);

      const before = await written();
      await resumeRemaining(s);

      const stopped = await s.commands.end(s.caller(), {
        operationId: randomUUID(),
        importId: s.id,
        wish: "stop",
      });

      const { revision } = await readImport(s, s.id);

      expect(stopped.outcome).toBe("recorded");
      await expect(written()).resolves.toEqual(before);
      await expect(
        committed(db, confirm({ p_expected_import_revision: revision })),
      ).resolves.toMatchObject(answered("refresh_required"));
      await expect(r.header(one.reversalId)).resolves.toMatchObject({
        state: "expired",
        cause: "superseded",
      });
      await expect(o.turnsOf(one.importId)).resolves.toEqual([]);
    });

    test("takes no Confirm while a resumed import writes, and asks for a new preparation when it is done", async () => {
      const { db, world, r } = suite;
      const s = await stoppedWithHeld(world);
      const one = await o.prepared(s);
      const confirm = await o.confirming(one);
      await resumeRemaining(s);

      const said = async (step: Step, outcome: string, state: string) => {
        await expect(committed(db, step)).resolves.toMatchObject(
          answered(outcome),
        );
        await expect(r.header(one.reversalId)).resolves.toMatchObject({
          state,
        });
      };

      const now = async () => {
        const { revision } = await readImport(s, s.id);

        return confirm({ p_expected_import_revision: revision });
      };

      await said(confirm(), "changed_elsewhere", "prepared");
      await said(await now(), "still_writing", "prepared");
      await s.drain();
      await said(await now(), "refresh_required", "expired");
      await expect(o.turnsOf(one.importId)).resolves.toEqual([]);
    });
  },
);
