import { randomUUID } from "node:crypto";

import { expect, test, vi } from "vitest";
import { z } from "zod";

import type { ImportNotices } from "../../../../packages/api/src/admin/imports-migration/import-notices";
import { createReversalNoticeJob } from "../../../../packages/api/src/admin/imports-migration/reversal-notice-job";
import { deliver, drainOwn, subjectOf } from "../issue-2547/harness";
import { committed } from "../issue-2571/steps";
import { preparing, recordOf, REVERSALS } from "../issue-2586/stored-reversals";
import { importedBy } from "../issue-2594/correction-world";
import { text } from "../issue-2594/people-owner";
import {
  ackNoticeRpc,
  claimChunkRpc,
  describeRun,
  readSummaries,
  runBatch,
  startWaitingRpc,
} from "./run-world";
import type { RunStage, RunSuite } from "./run-world";
import { confirmableImport } from "./turns";

type Confirmed = Awaited<ReturnType<RunStage["confirmed"]>>;

const leaveOne = async ({ r }: RunSuite, { importId, people }: Confirmed) => {
  const person = await r.personWith(importId, "field_1");
  await people.write(person, "field_1", text("Own words"));
  await r.work();
};

const ENDS = [
  {
    end: "a Stop",
    shown: { state: "stopped", last_error_code: "stopped" },
    reach: async ({ r }: RunSuite, { importId }: Confirmed) => {
      await r.press("stop", importId);
    },
  },
  {
    end: "a failure",
    shown: { state: "failed", last_error_code: "repeated_failure" },
    reach: async (
      { db, world }: RunSuite,
      { importId, request }: Confirmed,
    ) => {
      const claim = await claimChunkRpc(db, world.A, request, 1);
      await preparing(world, importId).giveUp(
        request,
        z.number().parse(claim.fencing_token),
      );
    },
  },
  {
    end: "a run that changed every item",
    shown: { state: "completed", last_error_code: null },
    reach: async ({ r }: RunSuite) => {
      await r.work();
    },
  },
  {
    end: "a run that left an item as it is",
    shown: { state: "completed", last_error_code: "finished_left" },
    reach: leaveOne,
  },
];

const DONE = { state: "completed", last_error_code: null };

type Preparation = ReturnType<typeof preparing>;

const PREPARATION_ENDS = [
  {
    end: "its last page",
    shown: DONE,
    reach: async ({ step }: Preparation, request: string) => {
      await step(request, 1000);
    },
  },
  {
    end: "a failure",
    shown: { state: "failed", last_error_code: "repeated_failure" },
    reach: async ({ claim, giveUp }: Preparation, request: string) => {
      const { token } = await claim(request);
      await giveUp(request, token);
    },
  },
  {
    end: "the loss of the right to reverse",
    shown: { state: "stopped", last_error_code: "authority_lost" },
    reach: async ({ claim, interrupt }: Preparation, request: string) => {
      await interrupt(await claim(request), "authority_lost");
    },
  },
];

describeRun(
  "#2598 the end of an Import reversal on a real database",
  (suite) => {
    const jobsOf = async (reversalId: string) => {
      const { db, world } = suite;
      const jobs = await readSummaries(db, world.staffOf(world.A));

      return jobs.filter(({ subject_id: id }) => id === reversalId);
    };

    test.each(ENDS)(
      "shows $end on the page of jobs as what it is",
      async ({ shown, reach }) => {
        const { r } = suite;
        const one = await r.confirmed(2);
        await reach(suite, one);

        await expect(jobsOf(one.reversalId)).resolves.toMatchObject([
          shown,
          DONE,
        ]);
      },
    );

    test.each(ENDS)(
      "takes no second Import reversal after $end",
      async ({ reach }) => {
        const { db, r } = suite;
        const one = await r.confirmed(2);
        const { importId, reversalId, imported, counts } = one;
        await reach(suite, one);
        const { version } = await r.page(importId);
        const used = { outcome: "refused", code: "reversal_already_confirmed" };

        await expect(
          r.commands.prepare(r.s.caller(), {
            importId,
            operationId: randomUUID(),
            expectedRevision: imported.revision,
          }),
        ).resolves.toMatchObject(used);
        await expect(
          r.commands.confirm(r.s.caller(), {
            importId,
            operationId: randomUUID(),
            reversalId,
            expectedVersion: version,
            expectedImportRevision: imported.revision,
            counts: { ...counts },
          }),
        ).resolves.toMatchObject(used);
        await expect(
          recordOf(db, REVERSALS, "t.import_id = $1", [importId]),
        ).resolves.toHaveLength(1);
      },
    );

    test.each(PREPARATION_ENDS)(
      "shows a preparation as work until $end, and then as what it came to",
      async ({ shown, reach }) => {
        const { db, world, r } = suite;
        const { id, revision } = await importedBy(db, world, r.people);
        const preparation = preparing(world, id);

        const { reversal_id: reversalId, request_id: request } =
          await preparation.started(revision);

        await expect(jobsOf(reversalId)).resolves.toMatchObject([
          { state: "dispatching", last_error_code: null },
        ]);
        await reach(preparation, request);
        await expect(jobsOf(reversalId)).resolves.toMatchObject([shown]);
      },
    );

    test("shows an Import reversal that waits for its place as queued", async () => {
      const { r } = suite;
      const first = await r.prepared(1);
      const second = await r.prepared(1);
      await r.press("confirm", first.importId);
      await r.press("confirm", second.importId);

      expect((await r.page(second.importId)).waiting).not.toBeNull();
      await expect(jobsOf(second.reversalId)).resolves.toMatchObject([
        { state: "dispatching", last_error_code: null },
        DONE,
      ]);
    });

    test("shows a batch as done while the next one is still to come", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId, request } = await r.confirmed(2);
      await runBatch(db, world.A, request, 1);
      const before = [{ ...DONE, dispatch_request_id: request }, DONE];

      await expect(jobsOf(reversalId)).resolves.toMatchObject([
        { state: "processing", last_error_code: null },
        ...before,
      ]);

      await r.press("stop", importId);

      await expect(jobsOf(reversalId)).resolves.toMatchObject([
        { state: "stopped", last_error_code: "stopped" },
        ...before,
      ]);
    });

    test("shows a run as work again once the owner of people answers again", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId, request } = await r.confirmed();
      const { claim, interrupt } = preparing(world, importId);
      const held = await claim(request);
      await interrupt(held, "owner_unavailable");

      await expect(jobsOf(reversalId)).resolves.toMatchObject([
        { state: "retrying", last_error_code: "paused" },
        DONE,
      ]);

      await expect(
        startWaitingRpc(db, world.A, request, held.token),
      ).resolves.toMatchObject({ outcome: "started" });
      await expect(jobsOf(reversalId)).resolves.toMatchObject([
        { state: "processing", last_error_code: null },
        DONE,
      ]);
    });

    test("keeps the run that somebody stopped as stopped when the resumed one ends", async () => {
      const { r } = suite;
      const { importId, reversalId, request } = await r.confirmed(2);

      const stopped = {
        dispatch_request_id: request,
        state: "stopped",
        last_error_code: "stopped",
      };

      await r.press("stop", importId);
      await r.press("resume", importId);

      await expect(jobsOf(reversalId)).resolves.toMatchObject([
        { last_error_code: null },
        stopped,
        DONE,
      ]);
      await r.work();
      await expect(jobsOf(reversalId)).resolves.toMatchObject([
        DONE,
        stopped,
        DONE,
      ]);
    });

    test("starts the import that waited", async () => {
      const { db, world, r } = suite;
      const { importId } = await r.confirmed();
      const next = await confirmableImport(world, r.s);
      await committed(db, next.confirm);
      await expect(r.open("import", next.id)).resolves.toEqual([]);

      await r.work();

      await expect(r.page(importId)).resolves.toMatchObject({
        state: "finished",
      });
      await expect(r.open("import", next.id)).resolves.toHaveLength(1);
    });

    test("is told once, with the end that it had, to the person who confirmed", async () => {
      const { world, r } = suite;
      const one = await r.confirmed(2);
      const { importId, reversalId } = one;
      await leaveOne(suite, one);

      const accept = vi
        .fn<ImportNotices["accept"]>()
        .mockResolvedValue("accepted");

      const job = createReversalNoticeJob({ notices: { accept } });

      const event = r.box.events.find(
        (sent) => subjectOf(sent).type === job.subjectType,
      );

      if (event === undefined) {
        throw new Error("The end sent no notice");
      }

      await drainOwn(world.work, job, r.box);
      const told = await r.header(reversalId);
      await deliver(world.work, job, r.box, event);

      expect(accept.mock.calls).toEqual([
        [
          {
            tenantId: world.A,
            occurrence: `import_reversal:${reversalId}:finished_left`,
            recipientUserId: r.actor.userId,
            importId,
            kind: "finished",
            inApp: true,
            email: "if_unread",
          },
        ],
      ]);
      expect(told.notice_accepted_at).not.toBeNull();
      await expect(r.header(reversalId)).resolves.toEqual(told);
    });

    test("keeps the first time when the same notice is taken twice", async () => {
      const { db, world, r } = suite;
      const { reversalId } = await r.confirmed();
      await r.work();
      const [notice = ""] = await r.open("import_reversal_notice", reversalId);
      const claim = await claimChunkRpc(db, world.A, notice, 1);
      const token = z.number().parse(claim.fencing_token);

      const take = async () => await ackNoticeRpc(db, world.A, notice, token);

      await expect(take()).resolves.toMatchObject({ outcome: "accepted" });
      const first = await r.header(reversalId);
      await expect(
        r.open("import_reversal_notice", reversalId),
      ).resolves.toEqual([]);
      await expect(take()).resolves.toMatchObject({ outcome: "accepted" });
      await expect(r.header(reversalId)).resolves.toEqual(first);
    });
  },
);
