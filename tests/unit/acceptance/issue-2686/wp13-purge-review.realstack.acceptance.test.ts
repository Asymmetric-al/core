import { randomUUID } from "node:crypto";

import { getAdminClient } from "@asym/database/supabase/admin";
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
import { z } from "zod";

import type {
  FileRow,
  HumanImports,
  PurgeImports,
  WorkerImports,
} from "../../../../packages/api/src/admin/crm/imports/contract";
import { parseImportChunk } from "../../../../packages/api/src/admin/crm/imports/parse";
import { purgeImports } from "../../../../packages/api/src/admin/crm/imports/run";
import { changeImport } from "../../../../packages/api/src/admin/crm/imports/service";
import { importStore } from "../../../../packages/api/src/storage/import-store";
import { importScheduleHandler } from "../../../../packages/api/src/workflows/functions/import-schedule";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  applyImportChunkRpc,
  claimImportChunkRpc,
  claimImportPurgeRpc,
  commitImportRpc,
  connectImportSuite,
  deactivateTestBatches,
  issueImportUploadRpc,
  purgeImportChunkRpc,
  readImportBatchRpc,
  reportImportPurgeRpc,
  resetRole,
  reverseImportChunkRpc,
  seedImportWorld,
  setImportPurgeDeletes,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "./wp13-0-harness";
import type { ImportTenantFixture, ImportWorld } from "./wp13-0-harness";
import { batchRow, claimFor, ok } from "./wp13-3-harness";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-imports");
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

const SOURCE = "legacy-crm";
const SIGN_PATH = "/storage/v1/object/upload/sign/core-imports/";
const SIGNED_UPLOAD_LIFETIME_MS = 7_200_000;

const RUNBOOK = `SELECT tenant_id, id, state, purge_at, purge_problem
  FROM private.import_batches
 WHERE purged_at IS NULL
   AND NOT held
   AND (purge_problem IS NOT NULL
        OR (purge_at < now() - INTERVAL '1 day'
            AND state IN ('uploading', 'ready', 'rejected', 'committed', 'reversed', 'stopped')))
 ORDER BY purge_at`;

const signedUpload = z.object({ batch_id: z.uuid(), signedUrl: z.string() });

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

interface BatchFacts {
  state: string;
  problem: string | null;
  purge_problem: string | null;
  purged_at: Date | null;
  purge_at: Date;
  cursor: string;
  object_key: string;
  rows: number;
}

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-06 review: late uploads, stalled Storage and failing batches",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const locker = new Client({ connectionString: ADMIN_URL });
    const createdTenants: string[] = [];

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("no request leaves this suite");
      });
      await connectImportSuite(db);
      await locker.connect();
      await setImportPurgeDeletes(
        db,
        true,
        "Test: the owner turned deletion on for the review cases",
      );
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await deactivateTestBatches(db, createdTenants);
    });

    afterAll(async () => {
      try {
        await deactivateTestBatches(db, createdTenants);
        await setImportPurgeDeletes(db, false, "Test: back to report-only");
      } finally {
        vi.unstubAllGlobals();
        await locker.end();
        await db.end();
      }
    });

    const worker: WorkerImports & PurgeImports = {
      claim_import_chunk: async (args) =>
        ok(await claimImportChunkRpc(db, args)),
      stage_import_chunk: async (args) =>
        ok(await stageImportChunkRpc(db, args)),
      apply_import_chunk: async (args) =>
        ok(await applyImportChunkRpc(db, args)),
      reverse_import_chunk: async (args) =>
        ok(await reverseImportChunkRpc(db, args)),
      report_import_purge: async () => ok(await reportImportPurgeRpc(db)),
      claim_import_purge: async () => ok(await claimImportPurgeRpc(db)),
      purge_import_chunk: async (args) =>
        ok(await purgeImportChunkRpc(db, args)),
    };

    async function world(): Promise<ImportWorld> {
      const w = await seedImportWorld(db);
      createdTenants.push(w.A.tenant, w.B.tenant);
      await resetRole(db);
      await db.query(
        `UPDATE private.import_batches
            SET held = TRUE
          WHERE NOT held
            AND purged_at IS NULL
            AND tenant_id <> ALL($1::uuid[])`,
        [[w.A.tenant, w.B.tenant]],
      );

      return w;
    }

    function storage() {
      const objects = new Set<string>();
      const failing = new Set<string>();
      const links = new Map<string, { key: string; expires: number }>();
      const removed: string[] = [];
      const stalled = { call: "" };
      const never = new Promise<never>(() => {});
      const { client } = getAdminClient();
      assert.isNotNull(client);
      const files = client.storage.from("core-imports");

      vi.spyOn(client.storage, "from").mockReturnValue(files);
      vi.spyOn(files, "createSignedUploadUrl").mockImplementation(
        async (key) => {
          const token = randomUUID();

          links.set(token, {
            key,
            expires: Date.now() + SIGNED_UPLOAD_LIFETIME_MS,
          });

          return {
            data: {
              signedUrl: `https://storage.invalid${SIGN_PATH}${key}?token=${token}`,
              token,
              path: key,
            },
            error: null,
          };
        },
      );
      vi.spyOn(files, "remove").mockImplementation(async (entries) => {
        const keys = z.array(z.string()).parse(entries);
        removed.push(...keys);

        if (stalled.call === "remove") {
          return await never;
        }

        if (keys.some((key) => failing.has(key))) {
          throw new Error("storage is unavailable");
        }

        for (const key of keys) {
          objects.delete(key);
        }

        return { data: [], error: null };
      });
      vi.spyOn(files, "exists").mockImplementation(async (key) => {
        if (stalled.call === "exists") {
          return await never;
        }

        return { data: objects.has(key), error: null };
      });

      function put(signedUrl: string) {
        const url = new URL(signedUrl);
        const link = links.get(url.searchParams.get("token") ?? "");
        const key = decodeURIComponent(url.pathname.slice(SIGN_PATH.length));

        if (link?.key !== key) {
          return "invalid";
        }

        if (Date.now() >= link.expires) {
          return "expired";
        }

        if (objects.has(key)) {
          return "duplicate";
        }

        objects.add(key);

        return "created";
      }

      function expireLinks() {
        for (const link of links.values()) {
          link.expires = Date.now() - 1;
        }
      }

      return { objects, failing, removed, stalled, put, expireLinks };
    }

    async function facts(batchId: string): Promise<BatchFacts> {
      await resetRole(db);

      const res = await db.query<BatchFacts>(
        `SELECT b.state, b.problem, b.purge_problem, b.purged_at, b.purge_at,
                b.cursor::text AS cursor, b.object_key,
                (SELECT count(*)::int FROM private.import_rows AS r WHERE r.batch_id = b.id) AS rows
           FROM private.import_batches AS b
          WHERE b.id = $1`,
        [batchId],
      );

      const row = res.rows[0];
      assert.isDefined(row);

      return row;
    }

    async function dueMinutesAgo(batchId: string, minutes: number) {
      await resetRole(db);
      await db.query(
        "UPDATE private.import_batches SET purge_at = clock_timestamp() - make_interval(mins => $2) WHERE id = $1",
        [batchId, minutes],
      );
    }

    function human(t: ImportTenantFixture): HumanImports {
      return {
        issue_import_upload: async (args) =>
          ok(await issueImportUploadRpc(db, t.admin, args)),
        start_import_dry_run: vi.fn(),
        read_import_batch: vi.fn(),
        read_active_import: vi.fn(),
        commit_import: vi.fn(),
        reverse_import: vi.fn(),
        resume_import: vi.fn(),
        confirm_import_addresses: vi.fn(),
      };
    }

    async function upload(t: ImportTenantFixture) {
      return ok(
        await issueImportUploadRpc(db, t.admin, {
          p_source: SOURCE,
          p_request_id: randomUUID(),
        }),
      );
    }

    function donors(tag: string, count: number): FileRow[] {
      return Array.from({ length: count }, (_, i) => ({
        kind: "donor",
        source: SOURCE,
        external_id: `donor-${tag}-${i}`,
        name: `Donor ${tag} ${i}`,
        email: `donor-${tag}-${i}@example.test`,
      }));
    }

    async function checked(t: ImportTenantFixture, rows: FileRow[]) {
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

    it("keeps an upload whose link was signed again until 24 hours after that signing, so a file that arrives late is still deleted", async () => {
      const w = await world();
      const disk = storage();

      const request = {
        method: "issue_import_upload",
        args: { p_source: SOURCE, p_request_id: randomUUID() },
      };

      const issue = async () =>
        signedUpload.parse(
          await changeImport(human(w.B), importStore.sign, request),
        );

      const first = await issue();
      const key = (await facts(first.batch_id)).object_key;
      const early = await issue();

      expect(early.batch_id).toBe(first.batch_id);
      await expect(facts(first.batch_id)).resolves.toMatchObject({
        object_key: key,
      });

      disk.expireLinks();
      await resetRole(db);
      await db.query(
        `UPDATE private.import_batches
            SET created_at = clock_timestamp() - INTERVAL '23 hours 59 minutes 55 seconds',
                purge_at = clock_timestamp() + INTERVAL '5 seconds'
          WHERE id = $1`,
        [first.batch_id],
      );
      const firstDate = (await facts(first.batch_id)).purge_at;
      const retry = await issue();

      expect(retry.batch_id).toBe(first.batch_id);

      const moved = await db.query<{ later: boolean }>(
        "SELECT purge_at >= clock_timestamp() + INTERVAL '23 hours 59 minutes' AS later FROM private.import_batches WHERE id = $1",
        [first.batch_id],
      );

      expect.soft(moved.rows[0]?.later).toBe(true);

      while (Date.now() <= firstDate.getTime() + 500) {
        await sleep(250);
      }

      expect.soft(await purgeImports(worker, importStore)).toMatchObject({
        chunks: 0,
        unremoved: 0,
        failed: 0,
      });
      expect.soft((await facts(first.batch_id)).purged_at).toBeNull();

      expect(disk.put(retry.signedUrl)).toBe("created");

      disk.expireLinks();
      await dueMinutesAgo(first.batch_id, 1);
      await purgeImports(worker, importStore);

      expect(disk.objects.has(key)).toBe(false);

      const after = await facts(first.batch_id);
      expect(after).toMatchObject({ state: "rejected", problem: "expired" });
      expect(after.purged_at).toBeInstanceOf(Date);

      await expect(
        issueImportUploadRpc(db, w.B.admin, request.args),
      ).resolves.toMatchObject({ ok: false, code: "23505" });
    }, 120_000);

    it.each(["remove", "exists"])(
      "ends the tick when Storage never answers %s: imports advance first, and the stalled file and its rows are kept for the next try",
      async (call) => {
        const w = await world();
        const disk = storage();
        const commit = await checked(w.A, donors(`c2-${call}`, 40));

        ok(
          await commitImportRpc(db, w.A.admin, {
            p_batch_id: commit.batchId,
            p_digest: commit.status.digest,
            p_expected: commit.status.expected,
            p_reason: "Reviewed the dry run totals",
          }),
        );

        const before = await facts(commit.batchId);
        expect(before.state).toBe("committing");

        const due = await checked(w.B, donors(`c2-${call}-due`, 3));
        disk.objects.add(due.objectKey);
        await dueMinutesAgo(due.batchId, 1);
        disk.stalled.call = call;

        const started = Date.now();

        const outcome = await Promise.race([
          importScheduleHandler({ db: worker, store: importStore }).then(
            (value) => ({ value }),
          ),
          sleep(90_000).then(() => "still running"),
        ]);

        expect(outcome).not.toBe("still running");
        expect(Date.now() - started).toBeLessThan(60_000);
        expect(outcome).toMatchObject({
          value: { purge: { chunks: 0, unremoved: 1, failed: 0 } },
        });

        const after = await facts(commit.batchId);
        expect(Number(after.cursor)).toBeGreaterThan(Number(before.cursor));

        await expect(facts(due.batchId)).resolves.toMatchObject({
          purged_at: null,
          purge_problem: "file_not_removed",
          rows: 3,
        });
        expect(disk.objects.has(due.objectKey)).toBe(call === "remove");
      },
      180_000,
    );

    it.each([10, 20])(
      "purges another organization's due batch in the first run while %i of one organization's older files cannot be removed, and tries those again an hour later",
      async (failing) => {
        const w = await world();
        const disk = storage();
        const a: { batch_id: string; object_key: string }[] = [];

        for (let i = 0; i < failing; i++) {
          const batch = await upload(w.A);
          a.push(batch);
          disk.failing.add(batch.object_key);
          await dueMinutesAgo(batch.batch_id, 100 - i);
        }

        const b = await upload(w.B);
        await dueMinutesAgo(b.batch_id, 1);

        const first = await purgeImports(worker, importStore);

        expect.soft(first).toMatchObject({
          chunks: 1,
          unremoved: 9,
          failed: 0,
        });
        expect((await facts(b.batch_id)).purged_at).toBeInstanceOf(Date);
        expect(disk.removed).toHaveLength(10);
        expect(new Set(disk.removed).size).toBe(10);

        const tried = new Set(disk.removed);
        disk.removed.length = 0;

        const second = await purgeImports(worker, importStore);

        expect(second).toMatchObject({
          chunks: 0,
          unremoved: Math.min(failing - 9, 10),
          failed: 0,
        });
        expect(disk.removed.filter((key) => tried.has(key))).toEqual([]);

        await resetRole(db);
        await db.query(
          "UPDATE private.import_batches SET purge_tried_at = purge_tried_at - INTERVAL '61 minutes' WHERE tenant_id = $1",
          [w.A.tenant],
        );
        disk.removed.length = 0;

        await expect(purgeImports(worker, importStore)).resolves.toMatchObject({
          chunks: 0,
          unremoved: 10,
          failed: 0,
        });
        expect(disk.removed.every((key) => disk.failing.has(key))).toBe(true);

        const listed = await db.query<{ id: string; purge_problem: string }>(
          RUNBOOK,
        );

        const shown = listed.rows.filter((row) =>
          a.some((batch) => batch.batch_id === row.id),
        );

        expect(shown).toHaveLength(failing);
        expect(new Set(shown.map((row) => row.purge_problem))).toEqual(
          new Set(["file_not_removed"]),
        );
      },
      300_000,
    );

    it("purges another organization's due batch in the same run while one organization's oldest due batch is row-locked", async () => {
      const w = await world();
      storage();
      const locked = await upload(w.A);
      const b = await upload(w.B);
      await dueMinutesAgo(locked.batch_id, 100);
      await dueMinutesAgo(b.batch_id, 1);

      await locker.query("BEGIN");

      try {
        await locker.query(
          "SELECT 1 FROM private.import_batches WHERE id = $1 FOR UPDATE",
          [locked.batch_id],
        );

        await expect(purgeImports(worker, importStore)).resolves.toMatchObject({
          chunks: 1,
          unremoved: 0,
          failed: 0,
        });
      } finally {
        await locker.query("ROLLBACK");
      }

      expect((await facts(b.batch_id)).purged_at).toBeInstanceOf(Date);
      await expect(facts(locked.batch_id)).resolves.toMatchObject({
        purged_at: null,
        state: "uploading",
      });
    });

    it("purges another organization's due batch between the steps of one organization's large batch", async () => {
      const w = await world();
      const disk = storage();
      const large = await checked(w.A, donors("large", 1001));
      disk.objects.add(large.objectKey);
      await dueMinutesAgo(large.batchId, 100);

      const b = await upload(w.B);
      await dueMinutesAgo(b.batch_id, 1);

      await expect(purgeImports(worker, importStore)).resolves.toMatchObject({
        chunks: 3,
        unremoved: 0,
        failed: 0,
      });
      expect(disk.removed).toEqual([
        large.objectKey,
        b.object_key,
        large.objectKey,
      ]);
      await expect(facts(large.batchId)).resolves.toMatchObject({ rows: 0 });
      expect((await facts(large.batchId)).purged_at).toBeInstanceOf(Date);
      expect((await facts(b.batch_id)).purged_at).toBeInstanceOf(Date);
    }, 300_000);
  },
);
