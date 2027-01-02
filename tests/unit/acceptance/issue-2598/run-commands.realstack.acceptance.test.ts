import { randomUUID } from "node:crypto";

import { expect, test } from "vitest";

import { LEDGER } from "../issue-2547/database-world";
import { committed } from "../issue-2571/steps";
import { addReviews, recordOf } from "../issue-2586/stored-reversals";
import { describeRun } from "./run-world";
import { confirmableImport } from "./turns";

describeRun(
  "#2598 the buttons of an Import reversal on a real database",
  (suite) => {
    test("starts the job that each press stored, and runs it to its end", async () => {
      const { r } = suite;
      const { importId, reversalId } = await r.prepared();

      await expect(r.press("confirm", importId)).resolves.toMatchObject({
        outcome: "recorded",
        reversalId,
        version: 3,
        job: {
          subject: { type: "import_reversal", id: reversalId },
          facts: { planRevision: 2, chunk: 1 },
        },
      });
      await expect(r.press("stop", importId)).resolves.toMatchObject({
        outcome: "stopped",
        reversalId,
        version: 5,
      });
      await expect(r.press("resume", importId)).resolves.toMatchObject({
        outcome: "resumed",
        reversalId,
        version: 6,
        job: {
          subject: { type: "import_reversal", id: reversalId },
          facts: { planRevision: 3, chunk: 1 },
        },
      });

      await r.work();

      await expect(r.page(importId)).resolves.toMatchObject({
        state: "finished",
        results: [{ code: "restored", count: 3 }],
      });
    });

    test("answers a Resume that comes twice the same way, and starts one run", async () => {
      const { db, r } = suite;
      const { importId, reversalId } = await r.confirmed();
      await r.press("stop", importId);
      const { version, revision } = await r.page(importId);

      const resume = {
        importId,
        operationId: randomUUID(),
        reversalId,
        expectedVersion: version,
        expectedImportRevision: revision,
      };

      const press = async (operationId = resume.operationId) =>
        await r.commands.resume(r.s.caller(), { ...resume, operationId });

      const first = await press();

      expect(first).toMatchObject({
        outcome: "resumed",
        job: { facts: { planRevision: 3, chunk: 1 } },
      });
      await expect(press()).resolves.toEqual({ ...first, job: undefined });
      await expect(press(randomUUID())).resolves.toMatchObject({
        outcome: "refused",
        code: "changed_elsewhere",
      });
      await expect(
        recordOf(
          db,
          LEDGER,
          "t.subject_id = $1 and t.context ->> 'planRevision' = '3'",
          [reversalId],
        ),
      ).resolves.toHaveLength(1);
    });

    test("starts the import that waited, when a person stops the Import reversal in front of it", async () => {
      const { db, world, r } = suite;
      const { importId, reversalId } = await r.prepared(1);
      await r.press("confirm", importId);
      const next = await confirmableImport(world, r.s);
      await committed(db, next.confirm);
      await expect(r.open("import", next.id)).resolves.toEqual([]);

      const { stopVersion, revision } = await r.page(importId);

      const stop = {
        importId,
        operationId: randomUUID(),
        reversalId,
        expectedVersion: stopVersion,
        expectedImportRevision: revision,
      };

      const stopped = await r.commands.stop(r.s.caller(), stop);
      const [request] = await r.open("import", next.id);

      expect(stopped).toMatchObject({
        outcome: "stopped",
        job: {
          workflowName: "workflows/chunk.requested",
          tenantId: world.A,
          subject: { type: "import", id: next.id },
          dispatchRequestId: request,
          facts: {
            planRevision: 1,
            chunk: 1,
            actorId: world.personOf(world.A),
          },
        },
      });
      await expect(r.commands.stop(r.s.caller(), stop)).resolves.toMatchObject({
        outcome: "stopped",
        job: undefined,
      });
    });

    test("asks for a new preparation when a held row was written meanwhile and nobody stored what that changed", async () => {
      const { db, r } = suite;
      const { importId, reversalId, imported } = await r.prepared(1);
      await addReviews(db, importId, [{ row: 3, said: null }]);

      await expect(r.press("confirm", importId)).resolves.toMatchObject({
        outcome: "refused",
        code: "reversal_out_of_date",
      });
      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "expired",
        cause: "superseded",
      });
      await expect(
        r.commands.prepare(r.s.caller(), {
          importId,
          operationId: randomUUID(),
          expectedRevision: imported.revision,
        }),
      ).resolves.toMatchObject({
        outcome: "refused",
        code: "reversal_evidence_missing",
      });
    });
  },
);
