import { randomUUID } from "node:crypto";

import { expect, test } from "vitest";
import { z } from "zod";

import { deliver } from "../issue-2547/harness";
import { inOrder } from "../issue-2557/real-world";
import { committed, service } from "../issue-2571/steps";
import { preparing, recordOf, RESULTS } from "../issue-2586/stored-reversals";
import { claimChunkRpc, describeRun, startWaitingRpc } from "./run-world";
import type { RunSuite } from "./run-world";

const LOST = { code: "55000", message: "workflow_chunk_lease_lost" };
const NOTHING = { receipts: [], outcomes: 0, changes: 0 };
const WHOLE = 200;

const recorded = z.object({
  data: z.object({
    outcome: z.literal("recorded"),
    request_id: z.guid().nullable(),
  }),
});

const workers = (suite: RunSuite) => {
  const claim = async (request: string, size = WHOLE) => {
    const { db, world } = suite;
    const claimed = await claimChunkRpc(db, world.A, request, size);

    return z.number().parse(claimed.fencing_token);
  };

  const applying = (request: string, token: number) =>
    service("apply_reversal_chunk", {
      p_expected_tenant_id: suite.world.A,
      p_dispatch_request_id: request,
      p_fencing_token: token,
    });

  const apply = async (request: string, token: number) =>
    await committed(suite.db, applying(request, token));

  const giveIn = async (request: string, token: number) =>
    await committed(
      suite.db,
      service("interrupt_reversal", {
        p_expected_tenant_id: suite.world.A,
        p_dispatch_request_id: request,
        p_fencing_token: token,
        p_code: "owner_unavailable",
      }),
    );

  const stopping = async (importId: string) => {
    const { r } = suite;
    const { reversalId, stopVersion, revision } = await r.page(importId);

    return service("stop_import_reversal", {
      p_membership_id: r.actor.assignmentId,
      p_actor_user_id: r.actor.userId,
      p_operation_id: randomUUID(),
      p_import_id: importId,
      p_reversal_id: reversalId,
      p_expected_version: z.number().parse(stopVersion),
      p_expected_import_revision: revision,
    });
  };

  const delivery = () => {
    const { world, r } = suite;
    const event = r.box.events.shift();

    if (event === undefined) {
      throw new Error("Confirm sent nothing");
    }

    return async (attempt = 0) =>
      await deliver(world.work, r.job, r.box, event, attempt);
  };

  const corrected = async (reversalId: string) => {
    const of = async (table: string) =>
      await recordOf(suite.db, table, "t.reversal_id = $1", [reversalId]);

    const receipts = await of("people_owner.receipts");
    const outcomes = await of(RESULTS);
    const changes = await of("people_owner.history");

    return {
      receipts: receipts.map(({ generation, token }) => [generation, token]),
      outcomes: outcomes.length,
      changes: changes.length,
    };
  };

  return { claim, applying, apply, giveIn, stopping, delivery, corrected };
};

const onceBy = (generation: number, token: number, items: number) => ({
  receipts: Array.from({ length: items }, () => [generation, token]),
  outcomes: items,
  changes: items,
});

describeRun(
  "#2598 a worker that dies while an Import reversal runs, on a real database",
  (suite, connect) => {
    const { claim, applying, apply, giveIn, stopping, delivery, corrected } =
      workers(suite);

    test("gives a batch to one worker at a time, and takes nothing from one whose time has run out", async () => {
      const { db, world, r } = suite;
      const { reversalId, request } = await r.confirmed(2);
      const dead = await claim(request);

      await expect(
        claimChunkRpc(db, world.A, request, WHOLE),
      ).resolves.toMatchObject({ outcome: "not_acquired" });

      await world.work.expireLeases();
      await expect(apply(request, dead)).resolves.toEqual(LOST);
      await expect(giveIn(request, dead)).resolves.toEqual(LOST);
      const next = await claim(request);

      await expect(apply(request, dead)).resolves.toEqual(LOST);
      await expect(giveIn(request, dead)).resolves.toEqual(LOST);
      await expect(corrected(reversalId)).resolves.toEqual(NOTHING);
      await expect(apply(request, next)).resolves.toMatchObject({
        data: { outcome: "recorded", applied: 2, ended: true },
      });
      await expect(apply(request, dead)).resolves.toEqual(LOST);
      await expect(corrected(reversalId)).resolves.toEqual(onceBy(2, next, 2));
    });

    test("leaves nothing of a batch whose worker dies while it writes, and does it once after that", async () => {
      const { db, world, r } = suite;
      const { reversalId, request } = await r.confirmed(2);
      const dead = await claim(request);
      const before = await r.header(reversalId);

      await db.query("begin");
      await applying(request, dead)(db);
      await expect(corrected(reversalId)).resolves.toEqual(onceBy(2, dead, 2));
      await db.query("rollback");

      await expect(corrected(reversalId)).resolves.toEqual(NOTHING);
      await expect(r.header(reversalId)).resolves.toEqual(before);

      await world.work.expireLeases();
      const next = await claim(request);
      await apply(request, next);

      await expect(corrected(reversalId)).resolves.toEqual(onceBy(2, next, 2));
      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "finished",
        examined: 2,
        applied: 2,
      });
    });

    test("says again what it stored when the answer to a batch was lost, also after the worker's time", async () => {
      const { db, world, r } = suite;
      const { reversalId, request } = await r.confirmed(2);
      const token = await claim(request, 1);
      const { data } = recorded.parse(await apply(request, token));
      const before = await r.header(reversalId);
      await world.work.expireLeases();

      await expect(apply(request, token)).resolves.toMatchObject({
        data: {
          outcome: "replayed",
          processed: 1,
          applied: 1,
          skipped: 0,
          has_next: true,
          request_id: data.request_id,
        },
      });
      await expect(
        startWaitingRpc(db, world.A, request),
      ).resolves.toMatchObject({ outcome: "replay" });
      await expect(
        claimChunkRpc(db, world.A, request, WHOLE),
      ).resolves.toMatchObject({ outcome: "completed" });
      await expect(r.header(reversalId)).resolves.toEqual(before);
      await expect(corrected(reversalId)).resolves.toEqual(onceBy(2, token, 1));
    });

    test("does the work of a delivery that comes twice once", async () => {
      const { r } = suite;
      const { reversalId } = await r.confirmed(2);
      const run = delivery();
      const first = await run();
      const before = await r.header(reversalId);

      expect(first).toMatchObject({
        outcome: "completed",
        result: { processed: 2, applied: 2, skipped: 0, ended: true },
        next: "none",
      });
      await expect(run(1)).resolves.toEqual(first);
      await expect(r.header(reversalId)).resolves.toEqual(before);
      await expect(corrected(reversalId)).resolves.toEqual(onceBy(2, 1, 2));
      await expect(
        r.open("import_reversal_notice", reversalId),
      ).resolves.toHaveLength(1);
    });

    test("leaves a batch to the worker that holds it, and takes it over when that worker is silent", async () => {
      const { world, r } = suite;
      const { reversalId, request } = await r.confirmed(2);
      const run = delivery();
      const dead = await claim(request);

      await expect(run()).resolves.toEqual({ outcome: "not_acquired" });
      await expect(run(1)).rejects.toThrow("workflow_chunk_lease_held");
      await expect(corrected(reversalId)).resolves.toEqual(NOTHING);

      await world.work.expireLeases();
      await expect(run(1)).resolves.toMatchObject({ outcome: "completed" });
      await expect(corrected(reversalId)).resolves.toEqual(
        onceBy(2, dead + 1, 2),
      );
    });

    test("takes nothing from a worker of the run before Stop, also after Resume", async () => {
      const { r } = suite;
      const { importId, reversalId, request } = await r.confirmed(2);
      const old = await claim(request);

      await r.press("stop", importId);
      await expect(apply(request, old)).resolves.toEqual(LOST);
      await r.press("resume", importId);
      await expect(apply(request, old)).resolves.toEqual(LOST);
      await expect(corrected(reversalId)).resolves.toEqual(NOTHING);

      await r.work();
      await expect(apply(request, old)).resolves.toEqual(LOST);
      await expect(corrected(reversalId)).resolves.toEqual(onceBy(3, 1, 2));
      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "finished",
        examined: 2,
        applied: 2,
      });
    });

    test("takes nothing from a worker after the Import reversal has failed", async () => {
      const { world, r } = suite;
      const { importId, reversalId, request } = await r.confirmed(2);
      const old = await claim(request);
      await preparing(world, importId).giveUp(request, old);

      await expect(apply(request, old)).resolves.toEqual(LOST);
      await expect(corrected(reversalId)).resolves.toEqual(NOTHING);
      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "failed",
        examined: 0,
      });
    });

    test("goes on after a failure with the items that are left, and touches the others no more", async () => {
      const { world, r } = suite;
      const { importId, reversalId, request } = await r.confirmed(3);
      const token = await claim(request, 1);
      const batch = await apply(request, token);
      const next = z.guid().parse(recorded.parse(batch).data.request_id);
      await preparing(world, importId).giveUp(next, await claim(next, 1));
      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "failed",
        examined: 1,
      });

      await r.press("resume", importId);
      await r.work();
      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "finished",
        examined: 3,
        applied: 3,
      });
      const { receipts, outcomes, changes } = await corrected(reversalId);

      expect({ outcomes, changes }).toEqual({ outcomes: 3, changes: 3 });
      expect(
        receipts.map((receipt) => JSON.stringify(receipt)).toSorted(),
      ).toEqual([`[2,${token}]`, "[3,1]", "[3,1]"]);
    });

    test("lets the batch that runs end, and then stops", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId, request } = await r.confirmed(2);
      const token = await claim(request, 1);

      const [batch, stopped] = await inOrder(
        { first: await connect(), second: await connect(), watcher: db },
        applying(request, token),
        await stopping(importId),
      );

      expect(stopped).toMatchObject({
        data: { outcome: "stopped", state: "stopped" },
      });
      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "stopped",
        cause: "asked",
        examined: 1,
        applied: 1,
      });

      const { request_id: next } = recorded.parse(batch).data;

      await expect(
        startWaitingRpc(db, world.A, z.guid().parse(next)),
      ).resolves.toMatchObject({ outcome: "replaced" });
      await expect(corrected(reversalId)).resolves.toEqual(onceBy(2, token, 1));
    });

    test("says that the Import reversal is finished to a Stop that waited for its last batch", async () => {
      const { db, r } = suite;
      const { importId, reversalId, request } = await r.confirmed(2);
      const token = await claim(request);

      await expect(
        inOrder(
          { first: await connect(), second: await connect(), watcher: db },
          applying(request, token),
          await stopping(importId),
        ),
      ).resolves.toMatchObject([
        { data: { outcome: "recorded", ended: true } },
        { data: { outcome: "already_finished" } },
      ]);
      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "finished",
        stopped_by: null,
        applied: 2,
      });
    });

    test("writes nothing in a batch that waited for Stop", async () => {
      const { db, r } = suite;
      const { importId, reversalId, request } = await r.confirmed(2);
      const token = await claim(request, 1);

      await expect(
        inOrder(
          { first: await connect(), second: await connect(), watcher: db },
          await stopping(importId),
          applying(request, token),
        ),
      ).resolves.toMatchObject([{ data: { outcome: "stopped" } }, LOST]);
      await expect(corrected(reversalId)).resolves.toEqual(NOTHING);
      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "stopped",
        examined: 0,
      });
    });
  },
);
