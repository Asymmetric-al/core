import { randomUUID } from "node:crypto";

import { expect, test } from "vitest";
import { z } from "zod";

import { LEDGER } from "../issue-2547/database-world";
import { change as changeSwitch } from "../issue-2552/harness";
import { withoutTriggers } from "../issue-2557/real-world";
import {
  changeImport,
  preparing,
  recordOf,
  RESULTS,
  REVERSALS,
  STEPS,
  TURNS,
} from "../issue-2586/stored-reversals";
import {
  ackNoticeRpc,
  claimChunkRpc,
  confirmRpc,
  describeRun,
  readNoticeRpc,
  resumeRpc,
  runBatch,
  startWaitingRpc,
  stopRpc,
} from "./run-world";
import type { RunSuite } from "./run-world";

const LOST = "workflow_chunk_lease_lost";

const LOSSES = [
  {
    code: "authority_lost",
    loss: "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
    from: ({ r }: RunSuite) => r.actor.assignmentId,
  },
  {
    code: "organization_suspended",
    loss: "update public.tenants set status = 'suspended' where id = $1",
    from: ({ world }: RunSuite) => world.A,
  },
];

const LATE_LOSSES = [
  {
    code: "import_reversal_off",
    lose: async ({ world }: RunSuite) => {
      await changeSwitch(world, world.A, "import_reversal", false);
    },
  },
  ...LOSSES.map(({ code, loss, from }) => ({
    code,
    lose: async (suite: RunSuite) => {
      await suite.db.query(loss, [from(suite)]);
    },
  })),
];

const WRONG_ENDS = [
  {
    wrong: "an outcome is missing",
    change: `delete from ${RESULTS} where reversal_id = $1`,
  },
  {
    wrong: "an outcome says something else",
    change: `update ${RESULTS} set code = 'edited', receipt_id = null where reversal_id = $1`,
  },
];

const OUTSIDE = [
  {
    when: "after the time to reverse the import",
    spoil: async ({ db }: RunSuite, importId: string) => {
      await changeImport(
        db,
        importId,
        `reversal_deadline = (select a.confirmed_at from ${REVERSALS} a where a.import_id = imports_migration_imports.id)`,
      );
    },
  },
  {
    when: "without a place in the queue",
    spoil: async ({ db }: RunSuite, importId: string) => {
      await withoutTriggers(db, [TURNS], async () => {
        await db.query(`delete from ${TURNS} where import_id = $1`, [importId]);
      });
    },
  },
];

const limits = (suite: RunSuite) => {
  const outcomes = async (reversalId: string) =>
    await recordOf(suite.db, RESULTS, "t.reversal_id = $1", [reversalId]);

  const turns = async (reversalId: string) =>
    (
      await recordOf(suite.db, TURNS, "t.job_id = $1 order by t.turn_no", [
        reversalId,
      ])
    ).map(({ started_at: started, release_code: code }) => [
      started === null ? "waited" : "started",
      code,
    ]);

  const steps = async (reversalId: string) =>
    (
      await recordOf(suite.db, STEPS, "t.reversal_id = $1 order by t.seq", [
        reversalId,
      ])
    ).map(({ step }) => step);

  const batch = async (request: string, size = 1) => {
    const { db, world } = suite;

    return await runBatch(db, world.A, request, size);
  };

  const oneOf = async (request: string) =>
    z.object({ request_id: z.guid() }).parse(await batch(request)).request_id;

  const start = async (request: string, token: number | null = null) => {
    const { db, world } = suite;
    const { outcome } = await startWaitingRpc(db, world.A, request, token);

    return outcome;
  };

  const both = async () => {
    const { r } = suite;
    const first = await r.prepared(1);
    const second = await r.prepared(1);
    const requests: string[] = [];

    for (const { importId, reversalId } of [first, second]) {
      await r.press("confirm", importId);
      const [request = ""] = await r.open("import_reversal", reversalId);
      requests.push(request);
    }

    const [one = "", two = ""] = requests;

    return {
      first: { ...first, request: one },
      second: { ...second, request: two },
    };
  };

  return { outcomes, turns, steps, batch, oneOf, start, both };
};

describeRun(
  "#2598 where an Import reversal has to stop on a real database",
  (suite) => {
    const { outcomes, turns, steps, batch, oneOf, start, both } = limits(suite);

    test.each(LOSSES)(
      "stops between two batches for $code, and keeps what was done",
      async ({ code, loss, from }) => {
        const { db, r } = suite;
        const { reversalId, request } = await r.confirmed(3);
        const next = await oneOf(request);
        await db.query(loss, [from(suite)]);

        await expect(batch(next)).resolves.toMatchObject({
          outcome: "stopped",
          code,
        });
        await expect(r.header(reversalId)).resolves.toMatchObject({
          state: "stopped",
          cause: code,
          examined: 1,
          applied: 1,
        });
        await expect(outcomes(reversalId)).resolves.toHaveLength(1);
        await expect(turns(reversalId)).resolves.toEqual([
          ["started", "stopped"],
        ]);
      },
    );

    test.each(LATE_LOSSES)(
      "does not start after its wait for $code",
      async ({ code, lose }) => {
        const { r } = suite;
        const { first, second } = await both();
        await lose(suite);

        await expect(start(second.request)).resolves.toBe("stopped");
        await expect(r.header(second.reversalId)).resolves.toMatchObject({
          state: "stopped",
          cause: code,
        });
        await expect(turns(second.reversalId)).resolves.toEqual([
          ["waited", "stopped"],
        ]);
        await expect(steps(second.reversalId)).resolves.not.toContain("start");
        await expect(r.header(first.reversalId)).resolves.toMatchObject({
          state: "running",
        });
      },
    );

    test("corrects nothing while it waits for its place, even for a worker that holds its batch", async () => {
      const { second } = await both();

      await expect(batch(second.request)).rejects.toThrow(LOST);
      await expect(outcomes(second.reversalId)).resolves.toEqual([]);
      await expect(turns(second.reversalId)).resolves.toEqual([
        ["waited", null],
      ]);
    });

    test("takes no Confirm in the database when Import reversal is off by then", async () => {
      const { db, world, r } = suite;

      const { importId, reversalId, imported, counts, header } =
        await r.prepared(1);

      await changeSwitch(world, world.A, "import_reversal", false);

      await expect(
        confirmRpc(db, r.actor, {
          operationId: randomUUID(),
          importId,
          reversalId,
          expectedVersion: header.version,
          expectedImportRevision: imported.revision,
          counts,
        }),
      ).resolves.toMatchObject({ outcome: "import_reversal_off" });
      await expect(r.header(reversalId)).resolves.toEqual(header);
      await expect(turns(reversalId)).resolves.toEqual([]);
    });

    test("stops when nobody can say whether Import reversal is on", async () => {
      const { world, r } = suite;
      const { importId, reversalId, request } = await r.confirmed(2);
      const { claim, interrupt } = preparing(world, importId);
      const held = await claim(await oneOf(request));

      await expect(interrupt(held, "switch_unknown")).resolves.toMatchObject({
        data: { outcome: "stopped", code: "switch_unknown" },
      });
      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "stopped",
        cause: "switch_unknown",
        examined: 1,
      });
      await expect(turns(reversalId)).resolves.toEqual([
        ["started", "stopped"],
      ]);
    });

    test("goes on after a failure with the items that are left", async () => {
      const { world, r } = suite;
      const { importId, reversalId, request } = await r.confirmed(3);
      const next = await oneOf(request);
      const { claim, giveUp } = preparing(world, importId);
      const { token } = await claim(next);
      await giveUp(next, token);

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
      await expect(outcomes(reversalId)).resolves.toHaveLength(3);
    });

    test("lets a colleague go on after the person who confirmed lost the right", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId, request } = await r.confirmed(2);
      const next = await oneOf(request);
      await db.query(
        "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
        [r.actor.assignmentId],
      );
      await batch(next);
      await r.seat("Grace Field");
      await r.press("resume", importId);
      await r.work();

      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "finished",
        applied: 2,
        confirmed_by: r.actor.userId,
        acting_user: world.assignmentOf(world.A).userId,
      });
    });

    test("gives up its place while the owner of people is away, and goes on behind the one that waited", async () => {
      const { world } = suite;
      const { first, second } = await both();
      const { claim, interrupt } = preparing(world, first.importId);
      const held = await claim(first.request);

      await expect(start(second.request)).resolves.toBe("waiting");
      await interrupt(held, "owner_unavailable");
      await expect(start(second.request)).resolves.toBe("started");
      await expect(start(first.request, held.token)).resolves.toBe("waiting");
      await batch(second.request, 200);
      await expect(start(first.request, held.token)).resolves.toBe("started");
      await expect(turns(first.reversalId)).resolves.toEqual([
        ["started", "paused"],
        ["started", null],
      ]);
      await expect(turns(second.reversalId)).resolves.toEqual([
        ["started", "finished"],
      ]);
    });

    test("does not stop a resumed run with a Stop from before", async () => {
      const { db, r } = suite;
      const { importId, reversalId } = await r.confirmed(2);
      const { stopVersion, revision } = await r.page(importId);
      await r.press("stop", importId);
      await r.press("resume", importId);

      await expect(
        stopRpc(db, r.actor, {
          operationId: randomUUID(),
          importId,
          reversalId,
          expectedVersion: z.number().parse(stopVersion),
          expectedImportRevision: revision,
        }),
      ).resolves.toMatchObject({ outcome: "changed_elsewhere" });
      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "running",
      });
    });

    test.each(WRONG_ENDS)("does not end when $wrong", async ({ change }) => {
      const { db, r } = suite;
      const { reversalId, request } = await r.confirmed(2);
      const next = await oneOf(request);
      await withoutTriggers(db, [RESULTS], async () => {
        await db.query(change, [reversalId]);
      });
      const before = await r.header(reversalId);

      await expect(batch(next)).rejects.toThrow(
        "imports: reversal outcomes do not match prepared items",
      );
      await expect(r.header(reversalId)).resolves.toEqual(before);
      await expect(
        r.open("import_reversal_notice", reversalId),
      ).resolves.toEqual([]);
    });

    test("gives its notice only to the delivery that holds it, and only for the person who confirmed", async () => {
      const { db, world, r } = suite;
      const { reversalId, request } = await r.confirmed();

      const { notice_request_id: notice } = z
        .object({ notice_request_id: z.guid() })
        .parse(await batch(request));

      const claim = await claimChunkRpc(db, world.A, notice, 1);
      const token = z.number().parse(claim.fencing_token);
      const uses = [readNoticeRpc, ackNoticeRpc];

      await expect(
        readNoticeRpc(db, world.A, notice, token),
      ).resolves.toMatchObject({
        outcome: "found",
        recipient_user_id: r.actor.userId,
      });

      for (const use of uses) {
        await expect(use(db, world.A, notice, token + 1)).rejects.toThrow(LOST);
      }

      await withoutTriggers(db, [LEDGER], async () => {
        await db.query(
          `update ${LEDGER} set context = context || jsonb_build_object('actorId', gen_random_uuid()) where id = $1`,
          [notice],
        );
      });

      for (const use of uses) {
        await expect(use(db, world.A, notice, token)).resolves.toEqual({
          outcome: "not_found",
        });
      }

      await expect(r.header(reversalId)).resolves.toMatchObject({
        notice_accepted_at: null,
      });
    });

    test.each(OUTSIDE)(
      "neither goes on nor resumes when it was confirmed $when",
      async ({ spoil }) => {
        const { db, r } = suite;
        const { importId, reversalId, request } = await r.confirmed(2);
        await spoil(suite, importId);

        await expect(batch(request)).rejects.toThrow(LOST);
        await expect(outcomes(reversalId)).resolves.toEqual([]);

        await r.press("stop", importId);
        await spoil(suite, importId);
        const { version, revision } = await r.page(importId);

        await expect(
          resumeRpc(db, r.actor, {
            operationId: randomUUID(),
            importId,
            reversalId,
            expectedVersion: z.number().parse(version),
            expectedImportRevision: revision,
          }),
        ).resolves.toMatchObject({ outcome: "changed_elsewhere" });
        await expect(r.header(reversalId)).resolves.toMatchObject({
          state: "stopped",
        });
      },
    );
  },
);
