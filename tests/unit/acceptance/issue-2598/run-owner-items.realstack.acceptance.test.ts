import { expect, test } from "vitest";

import { withoutTriggers } from "../issue-2557/real-world";
import {
  ITEMS,
  recordOf,
  RESULTS,
  REVERSALS,
} from "../issue-2586/stored-reversals";
import { importedBy } from "../issue-2594/correction-world";
import { describeRun } from "./run-world";
import type { RunSuite } from "./run-world";

const RECEIPTS = "people_owner.receipts";

const giftWork = ({ db }: RunSuite) => ({
  addTo: async (reversalId: string, batches: number) => {
    await withoutTriggers(db, [REVERSALS, ITEMS], async () => {
      await db.query(
        `insert into ${ITEMS} (tenant_id, environment, import_id, reversal_id, item_no, page_key, family, bucket,
             reason, empties, work_rank, covered, external_id, retention_class)
         select a.tenant_id, a.environment, a.import_id, a.reversal_id, a.total + n, gen_random_uuid(),
                'gift_batches', 'owner', 'batch', false, 0, 1, gen_random_uuid(), a.retention_class
           from ${REVERSALS} a cross join generate_series(1, ${batches}) n
          where a.reversal_id = $1`,
        [reversalId],
      );
      await db.query(
        `update ${REVERSALS}
            set total = total + ${batches}, effects = effects + ${batches}, owner_count = owner_count + ${batches}
          where reversal_id = $1`,
        [reversalId],
      );
    });
  },
  of: async (table: string, reversalId: string) =>
    await recordOf(db, table, "t.reversal_id = $1", [reversalId]),
});

describeRun(
  "#2598 what an Import reversal leaves to its owner, on a real database",
  (suite) => {
    const { addTo, of } = giftWork(suite);

    test("confirms a page that holds only batches of gifts, and changes nothing", async () => {
      const { db, world, r } = suite;
      const imported = await importedBy(db, world, r.people);
      await imported.wrote();
      const reversalId = await imported.prepared(imported.revision);
      await addTo(reversalId, 2);

      await expect(r.press("confirm", imported.id)).resolves.toMatchObject({
        outcome: "recorded",
      });
      await r.work();

      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "finished_left",
        owner: 2,
        examined: 0,
        applied: 0,
        skipped: 0,
      });
      await expect(of(RESULTS, reversalId)).resolves.toEqual([]);
      await expect(of(RECEIPTS, reversalId)).resolves.toEqual([]);
      await expect(
        r.open("import_reversal_notice", reversalId),
      ).resolves.toHaveLength(1);
    });

    test("corrects the people of a page and leaves its batch of gifts, and keeps no result for the batch", async () => {
      const { db, r } = suite;
      const { importId, reversalId } = await r.prepared(1);
      await addTo(reversalId, 1);
      await r.press("confirm", importId);

      await expect(
        db.query(
          `insert into ${RESULTS} (tenant_id, environment, import_id, reversal_id, item_no, generation, chunk,
               actor_id, happened_at, code, retention_class)
           select a.tenant_id, a.environment, a.import_id, a.reversal_id, i.item_no, a.generation, a.next_chunk,
                  a.acting_user, clock_timestamp(), 'edited', a.retention_class
             from ${REVERSALS} a join ${ITEMS} i using (tenant_id, environment, import_id, reversal_id)
            where a.reversal_id = $1 and i.bucket = 'owner'`,
          [reversalId],
        ),
      ).rejects.toThrow("imports: the outcome does not fit its correction");

      await r.work();

      await expect(r.header(reversalId)).resolves.toMatchObject({
        state: "finished_left",
        owner: 1,
        examined: 1,
        applied: 1,
        skipped: 0,
      });
      await expect(of(RESULTS, reversalId)).resolves.toMatchObject([
        { item_no: 1, code: "restored" },
      ]);
      await expect(of(RECEIPTS, reversalId)).resolves.toMatchObject([
        { item_no: 1 },
      ]);
      expect((await r.page(importId)).counts?.groups).toMatchObject([
        { bucket: "now", count: 1 },
        { bucket: "owner", count: 1 },
        { bucket: "stays", count: 0 },
      ]);
    });
  },
);
