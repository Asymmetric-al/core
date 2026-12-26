import { randomUUID } from "node:crypto";

import { assert, describe, expect, it, test } from "vitest";

import type { ImportGiftFileRow } from "@asym/database/types";

import type {
  ImportStore,
  WorkerImports,
} from "../../../../packages/api/src/admin/crm/imports/contract";
import { runImports } from "../../../../packages/api/src/admin/crm/imports/run";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  applyImportChunkRpc,
  claimImportChunkRpc,
  issueImportUploadRpc,
  readImportBatchRpc,
  resetRole,
  reverseImportChunkRpc,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "./wp13-0-harness";
import type { ImportTenantFixture } from "./wp13-0-harness";
import {
  batchRow,
  commitSealed,
  giftRow,
  ok,
  setupPostingSuite,
} from "./wp13-3-harness";
import type { GiftTargets } from "./wp13-3-harness";

const SOURCE = "legacy_crm";
const LARGE_FILE = 150;
const LARGE_TOTAL = "168675";
const FAILING_FILE = 12;
const FAILING_TOTAL = "12666";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-33: one run works through waiting imports in turns",
  () => {
    const { db, fresh, giftTotals } = setupPostingSuite();
    const files = new Map<string, Buffer>();

    const store: ImportStore = {
      sign: () => Promise.reject(new Error("The worker signs nothing")),
      remove: () => Promise.reject(new Error("The worker removes nothing")),
      read: async ({ object_key, byte_offset }, maxBytes) => {
        const file = files.get(object_key ?? "");
        assert.isDefined(file, "An import of another suite is still active");
        const end = byte_offset + maxBytes;

        return {
          bytes: file.subarray(byte_offset, end),
          eof: end >= file.length,
        };
      },
    };

    const worker: WorkerImports = {
      claim_import_chunk: async (args) =>
        ok(await claimImportChunkRpc(db, args)),
      stage_import_chunk: async (args) =>
        ok(await stageImportChunkRpc(db, args)),
      apply_import_chunk: async (args) =>
        ok(await applyImportChunkRpc(db, args)),
      reverse_import_chunk: async (args) =>
        ok(await reverseImportChunkRpc(db, args)),
    };

    const gifts = (count: number, targets: GiftTargets): ImportGiftFileRow[] =>
      Array.from({ length: count }, (_, index) =>
        giftRow(SOURCE, `g-${index + 1}`, targets, {
          lines: [{ kind: "fund", amount: String(1050 + index) }],
        }),
      );

    async function startCheck(
      { admin }: ImportTenantFixture,
      rows: ImportGiftFileRow[],
    ) {
      const { batch_id, object_key } = ok(
        await issueImportUploadRpc(db, admin, {
          p_source: SOURCE,
          p_request_id: randomUUID(),
        }),
      );

      files.set(
        object_key,
        Buffer.from(rows.map((row) => `${JSON.stringify(row)}\n`).join("")),
      );
      ok(await startImportDryRunRpc(db, admin, { p_batch_id: batch_id }));

      return batch_id;
    }

    async function commit({ admin }: ImportTenantFixture, batchId: string) {
      const status = ok(
        await readImportBatchRpc(db, admin, {
          p_batch_id: batchId,
          p_after: 0,
        }),
      );

      expect(status).toMatchObject({ state: "ready", rejected: 0 });
      ok(await commitSealed(db, admin, { batchId, status, stageMs: [] }));
    }

    async function lease(batchId: string) {
      await resetRole(db);

      const { rows } = await db.query<{ failures: number; held: boolean }>(
        `SELECT failures::int AS failures,
                lease_until IS NOT NULL AND lease_until > clock_timestamp() AS held
           FROM private.import_batches WHERE id = $1`,
        [batchId],
      );

      return rows[0];
    }

    async function endLease(batchId: string) {
      await resetRole(db);
      await db.query(
        "UPDATE private.import_batches SET lease_until = clock_timestamp() - INTERVAL '1 second' WHERE id = $1",
        [batchId],
      );
    }

    it("checks, then imports, a file of 150 gifts in one run each, and a single gift of another organization does not wait behind it", async () => {
      const { w, targets, targetsB } = await fresh();
      const large = await startCheck(w.A, gifts(LARGE_FILE, targets));
      const small = await startCheck(w.B, gifts(1, targetsB));

      await expect(runImports(worker, store)).resolves.toEqual({
        chunks: 31,
        failed: 0,
      });

      await commit(w.A, large);
      await commit(w.B, small);

      const applied: string[] = [];

      await expect(
        runImports(
          {
            ...worker,
            apply_import_chunk: async (args) => {
              applied.push(args.p_batch_id);

              return await worker.apply_import_chunk(args);
            },
          },
          store,
        ),
      ).resolves.toEqual({ chunks: 31, failed: 0 });

      expect(applied.slice(0, 3)).toEqual([large, small, large]);
      expect((await batchRow(db, large)).state).toBe("committed");
      expect((await batchRow(db, small)).state).toBe("committed");
      await expect(giftTotals(w.A.tenant)).resolves.toEqual({
        gifts: LARGE_FILE,
        keys: LARGE_FILE,
        amount: LARGE_TOTAL,
        lines: LARGE_TOTAL,
      });
      await expect(giftTotals(w.B.tenant)).resolves.toEqual({
        gifts: 1,
        keys: 1,
        amount: "1050",
        lines: "1050",
      });
      await expect(runImports(worker, store)).resolves.toEqual({
        chunks: 0,
        failed: 0,
      });
    }, 120_000);

    it("costs a failing import one lease a run, finishes the other organization's, and imports every gift once when it works again", async () => {
      const { w, targets, targetsB } = await fresh();
      const failing = await startCheck(w.A, gifts(FAILING_FILE, targets));
      const other = await startCheck(w.B, gifts(FAILING_FILE, targetsB));

      await runImports(worker, store);
      await commit(w.A, failing);
      await commit(w.B, other);

      let tried = 0;

      const broken: WorkerImports = {
        ...worker,
        apply_import_chunk: async (args) => {
          if (args.p_batch_id === failing) {
            tried++;
            throw new Error("The connection was lost");
          }

          return await worker.apply_import_chunk(args);
        },
      };

      await expect(runImports(broken, store)).resolves.toEqual({
        chunks: 3,
        failed: 1,
      });
      expect(tried).toBe(1);
      await expect(lease(failing)).resolves.toEqual({
        failures: 0,
        held: true,
      });
      expect((await giftTotals(w.A.tenant)).gifts).toBe(0);
      expect((await batchRow(db, other)).state).toBe("committed");

      await expect(runImports(broken, store)).resolves.toEqual({
        chunks: 0,
        failed: 0,
      });
      expect(tried).toBe(1);

      await endLease(failing);
      await runImports(broken, store);
      expect(tried).toBe(2);
      await expect(lease(failing)).resolves.toEqual({
        failures: 1,
        held: true,
      });

      await endLease(failing);

      let lost = 0;

      await expect(
        runImports(
          {
            ...worker,
            apply_import_chunk: async (args) => {
              const tick = await worker.apply_import_chunk(args);

              if (lost++ === 0) {
                throw new Error("The answer was lost after the write");
              }

              return tick;
            },
          },
          store,
        ),
      ).resolves.toEqual({ chunks: 2, failed: 1 });
      await expect(batchRow(db, failing)).resolves.toMatchObject({
        state: "committed",
        cursor: String(FAILING_FILE),
        problem: null,
      });
      await expect(giftTotals(w.A.tenant)).resolves.toEqual({
        gifts: FAILING_FILE,
        keys: FAILING_FILE,
        amount: FAILING_TOTAL,
        lines: FAILING_TOTAL,
      });
      expect((await giftTotals(w.B.tenant)).amount).toBe(FAILING_TOTAL);
    }, 120_000);
  },
);
