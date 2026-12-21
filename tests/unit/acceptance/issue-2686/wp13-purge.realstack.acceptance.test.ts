import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import type {
  Claim,
  FileRow,
  ImportStore,
  PurgeImports,
  WorkerImports,
} from "../../../../packages/api/src/admin/crm/imports/contract";
import { parseImportChunk } from "../../../../packages/api/src/admin/crm/imports/parse";
import {
  purgeImports,
  runImports,
} from "../../../../packages/api/src/admin/crm/imports/run";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  applyImportChunkRpc,
  callAsActor,
  callAsService,
  claimImportChunkRpc,
  claimImportPurgeRpc,
  commitImportRpc,
  connectImportSuite,
  deactivateTestBatches,
  issueImportUploadRpc,
  purgeImportChunkRpc,
  readImportBatchRpc,
  resetRole,
  reverseImportChunkRpc,
  reverseImportRpc,
  seedImportWorld,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "./wp13-0-harness";
import type { ImportTenantFixture, ImportWorld } from "./wp13-0-harness";
import { applyUntilSettled, batchRow, claimFor, ok } from "./wp13-3-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

const SOURCE = "legacy-crm";

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-06: the import worker purges expired files and staged rows",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const createdTenants: string[] = [];

    beforeAll(() => connectImportSuite(db));

    afterEach(async () => {
      await deactivateTestBatches(db, createdTenants);
    });

    afterAll(async () => {
      try {
        await deactivateTestBatches(db, createdTenants);
      } finally {
        await db.end();
      }
    });

    async function world(): Promise<ImportWorld> {
      const w = await seedImportWorld(db);
      createdTenants.push(w.A.tenant, w.B.tenant);

      return w;
    }

    const worker: WorkerImports & PurgeImports = {
      claim_import_chunk: async (args) =>
        ok(await claimImportChunkRpc(db, args)),
      stage_import_chunk: async (args) =>
        ok(await stageImportChunkRpc(db, args)),
      apply_import_chunk: async (args) =>
        ok(await applyImportChunkRpc(db, args)),
      reverse_import_chunk: async (args) =>
        ok(await reverseImportChunkRpc(db, args)),
      claim_import_purge: async () => ok(await claimImportPurgeRpc(db)),
      purge_import_chunk: async (args) =>
        ok(await purgeImportChunkRpc(db, args)),
    };

    async function tick(store: ImportStore) {
      const purge = await purgeImports(worker, store);
      await runImports(worker, store);

      return purge;
    }

    function storage(...keys: string[]) {
      const files = new Set(keys);
      const failing = new Set<string>();
      const removed: string[] = [];

      const store: ImportStore = {
        sign: () => Promise.reject(new Error("sign is not used by the worker")),
        read: () => Promise.reject(new Error("no batch is validating here")),
        remove: vi.fn(async (claim: Claim) => {
          const key = claim.object_key;
          expect(claim.phase).toBe("purge");
          assert.isNotNull(key);

          if (failing.has(key)) {
            throw new Error("storage is unavailable");
          }

          files.delete(key);
          removed.push(key);
        }),
      };

      return { store, files, failing, removed };
    }

    function stoppingWorker(): PurgeImports {
      return {
        ...worker,
        purge_import_chunk: () =>
          Promise.reject(
            new Error("worker stopped after the file was removed"),
          ),
      };
    }

    async function expireLease(batchId: string) {
      await resetRole(db);
      await db.query(
        "UPDATE private.import_batches SET lease_until = clock_timestamp() - INTERVAL '1 second' WHERE id = $1",
        [batchId],
      );
    }

    function fileRows(tag: string): FileRow[] {
      return [
        {
          kind: "worker",
          source: SOURCE,
          external_id: `worker-${tag}`,
          legal_name: `Legal Name ${tag}`,
        },
        {
          kind: "fund",
          source: SOURCE,
          external_id: `fund-${tag}`,
          name: `Imported fund ${tag}`,
          restriction_class: "purpose_restricted",
        },
        {
          kind: "donor",
          source: SOURCE,
          external_id: `donor-${tag}`,
          name: `Donor ${tag}`,
          email: `donor-${tag}@example.test`,
        },
        {
          kind: "gift",
          source: SOURCE,
          external_id: `gift-${tag}`,
          donor_ref: `ext:donor-${tag}`,
          gift_date: "2024-03-15",
          currency: "usd",
          amount: "2500",
          is_anonymous: false,
          lines: [
            { kind: "fund", target_ref: `ext:fund-${tag}`, amount: "2500" },
          ],
        },
      ];
    }

    async function upload(t: ImportTenantFixture) {
      return ok(
        await issueImportUploadRpc(db, t.admin, {
          p_source: SOURCE,
          p_request_id: randomUUID(),
        }),
      );
    }

    async function dryRun(t: ImportTenantFixture, rows: FileRow[]) {
      const { batch_id, object_key } = await upload(t);
      ok(await startImportDryRunRpc(db, t.admin, { p_batch_id: batch_id }));
      const claim = await claimFor(db, "validate", batch_id);

      const bytes = Buffer.from(
        rows.map((row) => `${JSON.stringify(row)}\n`).join(""),
      );

      ok(
        await stageImportChunkRpc(
          db,
          parseImportChunk(claim, { bytes, eof: true }),
        ),
      );

      const status = ok(
        await readImportBatchRpc(db, t.admin, {
          p_batch_id: batch_id,
          p_after: 0,
        }),
      );

      return { batchId: batch_id, objectKey: object_key, status };
    }

    async function dryRunAll(t: ImportTenantFixture, rows: FileRow[]) {
      const { batch_id, object_key } = await upload(t);
      ok(await startImportDryRunRpc(db, t.admin, { p_batch_id: batch_id }));

      const bytes = Buffer.from(
        rows.map((row) => `${JSON.stringify(row)}\n`).join(""),
      );

      while ((await batchRow(db, batch_id)).state === "validating") {
        const claim = await claimFor(db, "validate", batch_id);
        ok(
          await stageImportChunkRpc(
            db,
            parseImportChunk(claim, {
              bytes: bytes.subarray(claim.byte_offset),
              eof: true,
            }),
          ),
        );
      }

      const status = ok(
        await readImportBatchRpc(db, t.admin, {
          p_batch_id: batch_id,
          p_after: 0,
        }),
      );

      return { batchId: batch_id, objectKey: object_key, status };
    }

    async function committed(t: ImportTenantFixture, tag: string) {
      const draft = await dryRun(t, fileRows(tag));
      expect(draft.status).toMatchObject({
        state: "ready",
        rejected: 0,
        errors: [],
      });
      ok(
        await commitImportRpc(db, t.admin, {
          p_batch_id: draft.batchId,
          p_digest: draft.status.digest,
          p_expected: draft.status.expected,
          p_reason: "Reviewed the dry run totals",
        }),
      );
      await applyUntilSettled(db, draft.batchId);
      expect((await batchRow(db, draft.batchId)).state).toBe("committed");

      return draft;
    }

    async function age(batchId: string, days: number) {
      await resetRole(db);
      await db.query(
        `UPDATE private.import_batches
            SET created_at = created_at - make_interval(days => $2),
                committed_at = committed_at - make_interval(days => $2),
                reverse_until = reverse_until - make_interval(days => $2),
                purge_at = purge_at - make_interval(days => $2)
          WHERE id = $1`,
        [batchId, days],
      );
    }

    async function staged(batchId: string) {
      await resetRole(db);

      const res = await db.query<{ rows: number; deltas: number }>(
        `SELECT (SELECT count(*)::int FROM private.import_rows WHERE batch_id = $1) AS rows,
                (SELECT count(*)::int FROM private.import_gift_deltas WHERE batch_id = $1) AS deltas`,
        [batchId],
      );

      return res.rows[0];
    }

    async function purgedAt(batchId: string) {
      await resetRole(db);

      const res = await db.query<{ purged_at: Date | null }>(
        "SELECT purged_at FROM private.import_batches WHERE id = $1",
        [batchId],
      );

      return res.rows[0]?.purged_at ?? null;
    }

    async function survivors(batchId: string) {
      await resetRole(db);

      const res = await db.query<{ snapshot: unknown }>(
        `SELECT jsonb_build_object(
           'batch', (SELECT to_jsonb(b) - 'purged_at' - 'attempt' - 'lease_until' - 'next_at'
                       FROM private.import_batches AS b WHERE b.id = $1),
           'outcomes', (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.phase, o.row_no)
                          FROM private.import_outcomes AS o WHERE o.batch_id = $1),
           'bindings', (SELECT jsonb_agg(to_jsonb(ib) ORDER BY ib.row_no)
                          FROM private.import_bindings AS ib WHERE ib.batch_id = $1),
           'identifiers', (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.external_id)
                             FROM public.external_identifiers AS e WHERE e.import_batch_id = $1),
           'parties', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id)
                         FROM public.parties AS p WHERE p.import_batch_id = $1),
           'legal_names', (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.party_id)
                             FROM private.party_restricted AS r
                             JOIN public.parties AS p ON p.id = r.party_id
                            WHERE p.import_batch_id = $1),
           'donors', (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id)
                        FROM public.donors AS d WHERE d.import_batch_id = $1),
           'workers', (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id)
                         FROM public.missionaries AS m WHERE m.import_batch_id = $1),
           'funds', (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id)
                       FROM public.funds AS f WHERE f.import_batch_id = $1),
           'gifts', (SELECT jsonb_agg(to_jsonb(g) ORDER BY g.id)
                       FROM public.posted_gifts AS g WHERE g.import_batch_id = $1),
           'gift_lines', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.posted_gift_id, l.line_number)
                            FROM public.posted_gift_lines AS l
                            JOIN public.posted_gifts AS g ON g.id = l.posted_gift_id
                           WHERE g.import_batch_id = $1)
         ) AS snapshot`,
        [batchId],
      );

      return res.rows[0]?.snapshot;
    }

    async function hold(batchId: string, held: boolean) {
      await resetRole(db);
      await db.query(
        "UPDATE private.import_batches SET held = $2 WHERE id = $1",
        [batchId, held],
      );
    }

    it("keeps a committed import's file and rows until 30 days after commit, then removes them and keeps every record of the import", async () => {
      const w = await world();
      const a = await committed(w.A, "a1");
      const b = await committed(w.B, "b1");
      const disk = storage(a.objectKey, b.objectKey);

      const before = await staged(a.batchId);
      expect(before).toEqual({ rows: 4, deltas: 1 });

      const kept = await survivors(a.batchId);
      expect(kept).toMatchObject({
        batch: { state: "committed", cursor: 4, rejected: 0 },
        parties: [expect.anything(), expect.anything()],
        legal_names: [{ legal_name: "Legal Name a1" }],
        gifts: [
          expect.objectContaining({
            source_occurrence_key: `${SOURCE}:gift-a1`,
          }),
        ],
      });

      await age(a.batchId, 29);
      await tick(disk.store);
      expect(disk.files).toEqual(new Set([a.objectKey, b.objectKey]));
      await expect(staged(a.batchId)).resolves.toEqual(before);
      await expect(purgedAt(a.batchId)).resolves.toBeNull();

      await age(a.batchId, 2);
      const aged = await survivors(a.batchId);
      await tick(disk.store);

      expect(disk.files).toEqual(new Set([b.objectKey]));
      await expect(staged(a.batchId)).resolves.toEqual({ rows: 0, deltas: 0 });
      await expect(purgedAt(a.batchId)).resolves.toBeInstanceOf(Date);
      await expect(survivors(a.batchId)).resolves.toEqual(aged);

      await expect(staged(b.batchId)).resolves.toEqual({ rows: 4, deltas: 1 });
      await expect(purgedAt(b.batchId)).resolves.toBeNull();
      expect(disk.removed).not.toContain(b.objectKey);

      const status = ok(
        await readImportBatchRpc(db, w.A.admin, {
          p_batch_id: a.batchId,
          p_after: 0,
        }),
      );

      expect(status).toMatchObject({
        state: "committed",
        cursor: 4,
        digest: a.status.digest,
        expected: a.status.expected,
        rejected: 0,
      });

      await resetRole(db);

      const audit = await db.query<{ details: unknown }>(
        `SELECT details FROM public.audit_logs
          WHERE tenant_id = $1 AND resource_id = $2 AND action = 'import.purged'`,
        [w.A.tenant, a.batchId],
      );

      expect(audit.rows).toHaveLength(1);
      expect(JSON.stringify(audit.rows)).not.toContain("Legal Name");
      expect(JSON.stringify(audit.rows)).not.toContain("@example.test");

      const purged = await purgedAt(a.batchId);
      vi.mocked(disk.store.remove).mockClear();
      await tick(disk.store);
      expect(disk.store.remove).not.toHaveBeenCalled();
      await expect(purgedAt(a.batchId)).resolves.toEqual(purged);
      await expect(survivors(a.batchId)).resolves.toEqual(aged);
    });

    it("never purges a held batch, and purges it once the hold is released", async () => {
      const w = await world();
      const a = await committed(w.A, "h1");
      const disk = storage(a.objectKey);
      await age(a.batchId, 31);
      await hold(a.batchId, true);

      await tick(disk.store);
      expect(disk.files).toEqual(new Set([a.objectKey]));
      await expect(staged(a.batchId)).resolves.toEqual({ rows: 4, deltas: 1 });
      await expect(purgedAt(a.batchId)).resolves.toBeNull();

      await hold(a.batchId, false);
      await tick(disk.store);
      expect(disk.files).toEqual(new Set());
      await expect(staged(a.batchId)).resolves.toEqual({ rows: 0, deltas: 0 });
      await expect(purgedAt(a.batchId)).resolves.toBeInstanceOf(Date);
    });

    it("leaves a batch that is still in progress whole, however old its date", async () => {
      const w = await world();
      const draft = await dryRun(w.A, fileRows("p1"));
      const disk = storage(draft.objectKey);
      await resetRole(db);
      await db.query(
        `UPDATE private.import_batches
            SET state = 'paused', phase = 'validate', problem = 'authority_revoked'
          WHERE id = $1`,
        [draft.batchId],
      );
      await age(draft.batchId, 60);

      await tick(disk.store);
      expect(disk.files).toEqual(new Set([draft.objectKey]));
      await expect(staged(draft.batchId)).resolves.toEqual({
        rows: 4,
        deltas: 1,
      });
      await expect(purgedAt(draft.batchId)).resolves.toBeNull();
    });

    it("finishes a purge on the next run when the worker stopped after removing the file", async () => {
      const w = await world();
      const a = await committed(w.A, "i1");
      const disk = storage(a.objectKey);
      await age(a.batchId, 31);

      await expect(purgeImports(stoppingWorker(), disk.store)).resolves.toEqual(
        { chunks: 0, unremoved: 0, failed: 1 },
      );
      expect(disk.files).toEqual(new Set());
      await expect(staged(a.batchId)).resolves.toEqual({ rows: 4, deltas: 1 });
      await expect(purgedAt(a.batchId)).resolves.toBeNull();

      await expect(tick(disk.store)).resolves.toEqual({
        chunks: 0,
        unremoved: 0,
        failed: 0,
      });
      await expect(staged(a.batchId)).resolves.toEqual({ rows: 4, deltas: 1 });

      await expireLease(a.batchId);
      await expect(tick(disk.store)).resolves.toEqual({
        chunks: 1,
        unremoved: 0,
        failed: 0,
      });
      await expect(staged(a.batchId)).resolves.toEqual({ rows: 0, deltas: 0 });
      await expect(purgedAt(a.batchId)).resolves.toBeInstanceOf(Date);
      expect(disk.removed).toEqual([a.objectKey, a.objectKey]);
    });

    it("records a file that cannot be removed on its batch for staff to see, purges the other batches in the same run, and finishes once storage answers", async () => {
      const w = await world();
      const a = await committed(w.A, "f1");
      const b = await committed(w.B, "f2");
      const disk = storage(a.objectKey, b.objectKey);
      await age(a.batchId, 32);
      await age(b.batchId, 31);
      disk.failing.add(a.objectKey);

      await expect(tick(disk.store)).resolves.toEqual({
        chunks: 1,
        unremoved: 1,
        failed: 0,
      });

      expect(disk.files).toEqual(new Set([a.objectKey]));
      await expect(purgedAt(b.batchId)).resolves.toBeInstanceOf(Date);
      await expect(staged(b.batchId)).resolves.toEqual({ rows: 0, deltas: 0 });

      await expect(staged(a.batchId)).resolves.toEqual({ rows: 4, deltas: 1 });
      await expect(purgedAt(a.batchId)).resolves.toBeNull();
      expect(
        ok(
          await readImportBatchRpc(db, w.A.admin, {
            p_batch_id: a.batchId,
            p_after: 0,
          }),
        ),
      ).toMatchObject({ state: "committed", problem: "file_not_removed" });
      expect((await batchRow(db, a.batchId)).problem).toBeNull();

      disk.failing.clear();
      await expireLease(a.batchId);
      await expect(tick(disk.store)).resolves.toEqual({
        chunks: 1,
        unremoved: 0,
        failed: 0,
      });
      expect(disk.files).toEqual(new Set());
      await expect(staged(a.batchId)).resolves.toEqual({ rows: 0, deltas: 0 });
      await expect(purgedAt(a.batchId)).resolves.toBeInstanceOf(Date);
      expect(
        ok(
          await readImportBatchRpc(db, w.A.admin, {
            p_batch_id: a.batchId,
            p_after: 0,
          }),
        ),
      ).toMatchObject({ state: "committed", problem: null });
    });

    it("deletes a large file's staged rows 1,000 at a time and records purged_at with the last step", async () => {
      const w = await world();

      const rows: FileRow[] = Array.from({ length: 1001 }, (_, i) => ({
        kind: "donor",
        source: SOURCE,
        external_id: `bulk-${i}`,
        name: `Bulk donor ${i}`,
      }));

      const draft = await dryRunAll(w.A, rows);
      expect(draft.status).toMatchObject({ state: "ready", rejected: 0 });
      await expect(staged(draft.batchId)).resolves.toEqual({
        rows: 1001,
        deltas: 0,
      });
      await age(draft.batchId, 15);

      const first = ok(await claimImportPurgeRpc(db));
      assert.isNotNull(first);
      expect(first).toMatchObject({
        batch_id: draft.batchId,
        phase: "purge",
        object_key: draft.objectKey,
      });
      ok(
        await purgeImportChunkRpc(db, {
          p_batch_id: draft.batchId,
          p_attempt: first.attempt,
          p_problem: null,
        }),
      );
      await expect(staged(draft.batchId)).resolves.toEqual({
        rows: 1,
        deltas: 0,
      });
      await expect(purgedAt(draft.batchId)).resolves.toBeNull();

      const second = ok(await claimImportPurgeRpc(db));
      assert.isNotNull(second);
      expect(second).toMatchObject({
        batch_id: draft.batchId,
        attempt: first.attempt + 1,
      });
      ok(
        await purgeImportChunkRpc(db, {
          p_batch_id: draft.batchId,
          p_attempt: second.attempt,
          p_problem: null,
        }),
      );
      await expect(staged(draft.batchId)).resolves.toEqual({
        rows: 0,
        deltas: 0,
      });
      await expect(purgedAt(draft.batchId)).resolves.toBeInstanceOf(Date);
      expect(ok(await claimImportPurgeRpc(db))).toBeNull();
    });

    it("purges a batch whose file is already gone from storage", async () => {
      const w = await world();
      const a = await committed(w.A, "m1");
      const disk = storage();
      await age(a.batchId, 31);

      await tick(disk.store);
      expect(disk.removed).toEqual([a.objectKey]);
      await expect(staged(a.batchId)).resolves.toEqual({ rows: 0, deltas: 0 });
      await expect(purgedAt(a.batchId)).resolves.toBeInstanceOf(Date);
    });

    it("purges reversed, rejected and stopped batches at their date", async () => {
      const w = await world();

      const reversed = await committed(w.A, "r1");
      ok(
        await reverseImportRpc(db, w.A.admin, {
          p_batch_id: reversed.batchId,
          p_action: "reverse",
          p_reason: "Wrong file",
        }),
      );

      for (let i = 0; i < 10; i += 1) {
        if ((await batchRow(db, reversed.batchId)).state !== "reversing") {
          break;
        }

        const claim = await claimFor(db, "reverse", reversed.batchId);
        ok(
          await reverseImportChunkRpc(db, {
            p_batch_id: reversed.batchId,
            p_attempt: claim.attempt,
          }),
        );
      }

      expect((await batchRow(db, reversed.batchId)).state).toBe("reversed");

      const rejected = await dryRun(w.A, [
        ...fileRows("j1"),
        { kind: "donor", source: SOURCE, external_id: "bad id!", name: "X" },
      ]);

      expect(rejected.status.state).toBe("rejected");

      const stopped = await dryRun(w.B, fileRows("s1"));
      await resetRole(db);
      await db.query(
        `UPDATE private.import_batches
            SET state = 'stopped', phase = NULL, reversed_at = clock_timestamp()
          WHERE id = $1`,
        [stopped.batchId],
      );

      const disk = storage(
        reversed.objectKey,
        rejected.objectKey,
        stopped.objectKey,
      );

      await tick(disk.store);
      expect(disk.files.size).toBe(3);

      await age(reversed.batchId, 31);
      await age(rejected.batchId, 15);
      await age(stopped.batchId, 15);
      const before = await survivors(reversed.batchId);

      await tick(disk.store);
      expect(disk.files).toEqual(new Set());

      for (const batch of [reversed, rejected, stopped]) {
        await expect(staged(batch.batchId)).resolves.toEqual({
          rows: 0,
          deltas: 0,
        });
        await expect(purgedAt(batch.batchId)).resolves.toBeInstanceOf(Date);
      }

      await expect(survivors(reversed.batchId)).resolves.toEqual(before);
      expect((await batchRow(db, rejected.batchId)).state).toBe("rejected");
      expect((await batchRow(db, stopped.batchId)).state).toBe("stopped");
    });

    it("discards a checked file left unimported for 14 days and an upload left unfinished for 24 hours, and neither can be used again", async () => {
      const w = await world();
      const draft = await dryRun(w.A, fileRows("d1"));
      const requestId = randomUUID();

      const unfinished = ok(
        await issueImportUploadRpc(db, w.A.admin, {
          p_source: SOURCE,
          p_request_id: requestId,
        }),
      );

      const disk = storage(draft.objectKey, unfinished.object_key);

      await age(draft.batchId, 13);
      await resetRole(db);
      await db.query(
        "UPDATE private.import_batches SET purge_at = purge_at - INTERVAL '23 hours' WHERE id = $1",
        [unfinished.batch_id],
      );
      await tick(disk.store);
      expect(disk.files.size).toBe(2);

      await age(draft.batchId, 2);
      await db.query(
        "UPDATE private.import_batches SET purge_at = purge_at - INTERVAL '2 hours' WHERE id = $1",
        [unfinished.batch_id],
      );
      await tick(disk.store);

      expect(disk.files).toEqual(new Set());
      await expect(staged(draft.batchId)).resolves.toEqual({
        rows: 0,
        deltas: 0,
      });

      for (const id of [draft.batchId, unfinished.batch_id]) {
        await expect(purgedAt(id)).resolves.toBeInstanceOf(Date);
        await expect(batchRow(db, id)).resolves.toMatchObject({
          state: "rejected",
          problem: "expired",
        });
      }

      const commit = await commitImportRpc(db, w.A.admin, {
        p_batch_id: draft.batchId,
        p_digest: draft.status.digest,
        p_expected: draft.status.expected,
        p_reason: "Reviewed the dry run totals",
      });

      expect(commit).toMatchObject({ ok: false, code: "55000" });

      const start = await startImportDryRunRpc(db, w.A.admin, {
        p_batch_id: unfinished.batch_id,
      });

      expect(start).toMatchObject({ ok: false, code: "55000" });

      const reissue = await issueImportUploadRpc(db, w.A.admin, {
        p_source: SOURCE,
        p_request_id: requestId,
      });

      expect(reissue).toMatchObject({ ok: false, code: "23505" });
    });

    it("refuses every other way to delete staged rows or run the purge step", async () => {
      const w = await world();
      const a = await committed(w.A, "g1");
      const b = await committed(w.B, "g2");
      await age(b.batchId, 31);
      await resetRole(db);

      await expect(
        db.query("DELETE FROM private.import_rows WHERE batch_id = $1", [
          a.batchId,
        ]),
      ).rejects.toMatchObject({ code: "23514" });

      const direct = await callAsService(
        db,
        "DELETE FROM private.import_rows WHERE batch_id = $1",
        [b.batchId],
      );

      expect(direct).toMatchObject({ ok: false, code: "42501" });

      for (const sql of [
        "SELECT public.claim_import_purge()",
        "SELECT public.purge_import_chunk(p_batch_id => $1, p_attempt => 1, p_problem => NULL)",
      ]) {
        const signedIn = await callAsActor(
          db,
          w.B.admin,
          sql,
          sql.includes("$1") ? [b.batchId] : [],
        );

        expect(signedIn).toMatchObject({ ok: false, code: "42501" });
      }

      const unclaimed = await purgeImportChunkRpc(db, {
        p_batch_id: b.batchId,
        p_attempt: 1,
        p_problem: null,
      });

      expect(unclaimed).toMatchObject({ ok: false, code: "40001" });
      await expect(staged(b.batchId)).resolves.toEqual({ rows: 4, deltas: 1 });

      expect(
        ok(await claimImportChunkRpc(db, { p_phase: "purge" })),
      ).toBeNull();

      const claim = ok(await claimImportPurgeRpc(db));
      expect(claim).toMatchObject({
        batch_id: b.batchId,
        phase: "purge",
        object_key: b.objectKey,
      });
      assert.isNotNull(claim);

      await expect(
        purgeImportChunkRpc(db, {
          p_batch_id: b.batchId,
          p_attempt: claim.attempt - 1,
          p_problem: null,
        }),
      ).resolves.toMatchObject({ ok: false, code: "40001" });
      await expect(
        purgeImportChunkRpc(db, {
          p_batch_id: b.batchId,
          p_attempt: claim.attempt,
          p_problem: "Legal Name g2",
        }),
      ).resolves.toMatchObject({ ok: false, code: "22023" });

      const grants = await db.query<{ role: string; fn: string; ok: boolean }>(
        `SELECT r.role, f.fn, has_function_privilege(r.role, f.fn, 'EXECUTE') AS ok
           FROM unnest(ARRAY['public', 'anon', 'authenticated', 'service_role', 'tenant_guard']) AS r(role)
          CROSS JOIN unnest(ARRAY[
            'public.claim_import_purge()',
            'public.purge_import_chunk(uuid,bigint,text)',
            'tenant_guard.claim_import_purge(uuid,uuid)',
            'tenant_guard.purge_import_chunk(uuid,uuid,bigint,text)'
          ]) AS f(fn)
          ORDER BY 1, 2`,
      );

      expect(
        grants.rows.filter((row) => row.ok).map((row) => [row.role, row.fn]),
      ).toEqual([
        ["service_role", "public.claim_import_purge()"],
        ["service_role", "public.purge_import_chunk(uuid,bigint,text)"],
        ["service_role", "tenant_guard.claim_import_purge(uuid,uuid)"],
        [
          "service_role",
          "tenant_guard.purge_import_chunk(uuid,uuid,bigint,text)",
        ],
      ]);

      ok(
        await purgeImportChunkRpc(db, {
          p_batch_id: b.batchId,
          p_attempt: claim.attempt,
          p_problem: null,
        }),
      );
      await expect(purgedAt(b.batchId)).resolves.toBeInstanceOf(Date);
    });
  },
);
