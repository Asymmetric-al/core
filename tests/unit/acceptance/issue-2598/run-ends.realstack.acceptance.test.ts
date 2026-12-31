import { randomUUID } from "node:crypto";

import { expect, test, vi } from "vitest";
import { z } from "zod";

import type { ImportNotices } from "../../../../packages/api/src/admin/imports-migration/import-notices";
import { createReversalNoticeJob } from "../../../../packages/api/src/admin/imports-migration/reversal-notice-job";
import { LEDGER } from "../issue-2547/database-world";
import { deliver, drainOwn, subjectOf } from "../issue-2547/harness";
import { committed } from "../issue-2571/steps";
import { preparing, recordOf, REVERSALS } from "../issue-2586/stored-reversals";
import { text } from "../issue-2594/people-owner";
import {
  ackNoticeRpc,
  claimChunkRpc,
  describeRun,
  readSummaries,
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
        const [newest] = await jobsOf(one.reversalId);

        expect(newest).toMatchObject(shown);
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

    test("shows a preparation there by its own request, and an Import reversal that waits as work", async () => {
      const { db, r } = suite;
      const first = await r.prepared(1);
      const second = await r.prepared(1);

      const [request] = await recordOf(db, LEDGER, "t.subject_id = $1", [
        second.reversalId,
      ]);

      await expect(jobsOf(second.reversalId)).resolves.toMatchObject([
        {
          dispatch_request_id: request?.id,
          state: "dispatching",
          last_error_code: null,
        },
      ]);

      await r.press("confirm", first.importId);
      await r.press("confirm", second.importId);
      const [newest] = await jobsOf(second.reversalId);

      expect((await r.page(second.importId)).waiting).not.toBeNull();
      expect(newest).toMatchObject({
        state: "processing",
        last_error_code: null,
      });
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
