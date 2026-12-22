import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import type {
  FileRow,
  ImportDonorFileRow,
  ImportFundFileRow,
} from "@asym/database/types";

import { parseImportChunk } from "../../../../packages/api/src/admin/crm/imports/parse";
import { readColumn, readRows } from "../../../fixtures/pg-results";
import { openMailReplay as openMigrationReplay } from "../issue-2681/wp8b-mail-migration-replay";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  applyImportChunkRpc,
  commitImportRpc,
  connectImportSuite,
  issueImportUploadRpc,
  readImportBatchRpc,
  resetRole,
  reverseImportChunkRpc,
  reverseImportRpc,
  seedImportWorld,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "./wp13-0-harness";
import type { ImportTenantFixture } from "./wp13-0-harness";
import { claimFor, giftRow, ok, seedGiftTargets } from "./wp13-3-harness";

const MIGRATION = "20270268120000_al3544_imported_donor_type.sql";

const PATCHED = [
  "tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)",
  "private.import_create_person_or_fund(uuid,uuid,bigint)",
  "public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)",
];

const church: ImportDonorFileRow = {
  kind: "donor",
  source: "legacy-crm",
  external_id: "church",
  name: "Hillside",
  email: null,
  type: "church",
};

const fund: ImportFundFileRow = {
  kind: "fund",
  source: "legacy-crm",
  external_id: "fund",
  name: "Water wells",
  restriction_class: "purpose_restricted",
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3544: the rollback to an import that does not store a donor's type",
  () => {
    const rollback = readFileSync(
      `supabase/migrations/rollback_${MIGRATION}`,
      "utf-8",
    );

    let replay: Awaited<ReturnType<typeof openMigrationReplay>>;
    let db: Client;
    let operator: Client;
    let before: unknown[];
    let after: unknown[];

    async function functions() {
      const result = await operator.query(
        `SELECT f::text AS name, pg_catalog.md5(pg_catalog.pg_get_functiondef(f)) AS text
           FROM pg_catalog.unnest($1::regprocedure[]) AS f`,
        [PATCHED],
      );

      return readRows(result.rows);
    }

    beforeAll(async () => {
      replay = await openMigrationReplay(ADMIN_URL, MIGRATION);
      db = new Client({ connectionString: replay.url });
      operator = new Client({ connectionString: replay.url });
      await connectImportSuite(db);
      await operator.connect();
      before = await functions();
      replay.apply(MIGRATION);
      after = await functions();
    }, 240_000);

    afterEach(async () => {
      await resetRole(db);
      await db.query(
        `UPDATE private.import_batches
            SET state = 'rejected', phase = NULL, lease_until = NULL, next_at = NULL
          WHERE state IN ('validating', 'ready', 'committing', 'reversing', 'paused')`,
      );
      replay.apply(MIGRATION);
    });

    afterAll(async () => {
      try {
        await db?.end();
        await operator?.end();
      } finally {
        await replay?.close();
      }
    });

    async function rollBack() {
      try {
        await operator.query(rollback);
      } catch (error) {
        await operator.query("ROLLBACK");
        throw error;
      }
    }

    async function expectRefusal(imports: number) {
      const message: unknown = expect.stringMatching(
        new RegExp(
          `^AL-3544 rollback refused: ${imports} open import.*finish.*stop.*forward fix`,
        ),
      );

      await expect(rollBack()).rejects.toMatchObject({
        code: "55000",
        message,
      });
    }

    async function processId(client: Client) {
      const { rows } = await client.query("SELECT pg_backend_pid() AS pid");

      return readColumn(rows[0], "pid");
    }

    const expectBlocked = (holder: Client, pid: unknown) =>
      expect
        .poll(
          async () => {
            const { rows } = await holder.query(
              "SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked",
              [pid],
            );

            return readColumn(rows[0], "blocked");
          },
          { timeout: 4000 },
        )
        .toBe(true);

    const tenant = async () => (await seedImportWorld(db)).A;

    async function open(t: ImportTenantFixture) {
      const { batch_id } = ok(
        await issueImportUploadRpc(db, t.admin, {
          p_source: "legacy-crm",
          p_request_id: randomUUID(),
        }),
      );

      ok(await startImportDryRunRpc(db, t.admin, { p_batch_id: batch_id }));

      return batch_id;
    }

    async function nextChunk(batch: string, rows: FileRow[], eof: boolean) {
      const bytes = Buffer.from(
        rows.map((row) => `${JSON.stringify(row)}\n`).join(""),
      );

      return parseImportChunk(await claimFor(db, "validate", batch), {
        bytes,
        eof,
      });
    }

    async function check(t: ImportTenantFixture, rows: FileRow[], eof = true) {
      const batch = await open(t);
      ok(await stageImportChunkRpc(db, await nextChunk(batch, rows, eof)));

      return batch;
    }

    const read = async (t: ImportTenantFixture, batch: string) =>
      ok(
        await readImportBatchRpc(db, t.admin, {
          p_batch_id: batch,
          p_after: 0,
        }),
      );

    async function confirm(t: ImportTenantFixture, rows: FileRow[]) {
      const batch = await check(t, rows);
      const { digest, expected } = await read(t, batch);
      ok(
        await commitImportRpc(db, t.admin, {
          p_batch_id: batch,
          p_digest: digest,
          p_expected: expected,
          p_reason: "Reviewed the dry run totals",
        }),
      );

      return batch;
    }

    async function importChunk(t: ImportTenantFixture, rows: FileRow[]) {
      const batch = await confirm(t, rows);
      const { attempt } = await claimFor(db, "apply", batch);
      ok(
        await applyImportChunkRpc(db, {
          p_batch_id: batch,
          p_attempt: attempt,
        }),
      );

      return batch;
    }

    async function startReversal(t: ImportTenantFixture) {
      const batch = await importChunk(t, [church]);
      ok(
        await reverseImportRpc(db, t.admin, {
          p_batch_id: batch,
          p_action: "reverse",
          p_reason: "Wrong file",
        }),
      );

      return batch;
    }

    async function reverse(t: ImportTenantFixture) {
      const batch = await startReversal(t);
      const { attempt } = await claimFor(db, "reverse", batch);
      ok(
        await reverseImportChunkRpc(db, {
          p_batch_id: batch,
          p_attempt: attempt,
        }),
      );

      return batch;
    }

    async function pause(batch: string) {
      await db.query(
        `UPDATE private.import_batches
            SET state = 'paused', lease_until = NULL, next_at = NULL, problem = 'authority_revoked'
          WHERE id = $1`,
        [batch],
      );

      return batch;
    }

    it.each<{
      name: string;
      state: string;
      phase: string | null;
      arrange: (t: ImportTenantFixture) => Promise<string>;
    }>([
      {
        name: "is being checked",
        state: "validating",
        phase: "validate",
        arrange: (t) => check(t, [church], false),
      },
      {
        name: "is paused in its check",
        state: "paused",
        phase: "validate",
        arrange: async (t) => await pause(await check(t, [church], false)),
      },
      {
        name: "is checked and waits for staff",
        state: "ready",
        phase: null,
        arrange: (t) => check(t, [church]),
      },
      {
        name: "is confirmed and not written yet",
        state: "committing",
        phase: "apply",
        arrange: (t) => confirm(t, [church]),
      },
      {
        name: "is paused before the donor is written",
        state: "paused",
        phase: "apply",
        arrange: async (t) => await pause(await confirm(t, [church])),
      },
    ])(
      "refuses and changes no function while an import with a donor $name",
      async ({ state, phase, arrange }) => {
        const t = await tenant();
        const batch = await arrange(t);
        await expect(read(t, batch)).resolves.toMatchObject({ state, phase });

        await expectRefusal(1);
        await expect(functions()).resolves.toEqual(after);
      },
    );

    it("counts the open imports of every organization, whatever type the donor has", async () => {
      await check(await tenant(), [church]);
      await check(await tenant(), [
        { ...church, external_id: "untyped", type: null },
      ]);

      await expectRefusal(2);
      await expect(functions()).resolves.toEqual(after);
    });

    it("runs when there is no import", async () => {
      expect(after).not.toEqual(before);
      await rollBack();
      await expect(functions()).resolves.toEqual(before);
    });

    it.each<{
      name: string;
      state: string;
      arrange: (t: ImportTenantFixture) => Promise<string>;
    }>([
      {
        name: "is finished",
        state: "committed",
        arrange: (t) => importChunk(t, [church]),
      },
      {
        name: "is being reversed",
        state: "reversing",
        arrange: startReversal,
      },
      {
        name: "is paused in its reversal",
        state: "paused",
        arrange: async (t) => await pause(await startReversal(t)),
      },
      { name: "is reversed", state: "reversed", arrange: reverse },
      {
        name: "has written its last donor and still has a gift to write",
        state: "committing",
        arrange: async (t) =>
          await importChunk(t, [
            church,
            giftRow("legacy-crm", "gift", await seedGiftTargets(db, t)),
          ]),
      },
      {
        name: "already holds a refused row, so it can never be confirmed",
        state: "validating",
        arrange: (t) =>
          check(t, [church, { ...church, external_id: "" }], false),
      },
      {
        name: "holds no donor",
        state: "ready",
        arrange: (t) => check(t, [fund]),
      },
    ])(
      "runs when the only import with rows $name",
      async ({ state, arrange }) => {
        const t = await tenant();
        const batch = await arrange(t);
        await expect(read(t, batch)).resolves.toMatchObject({ state });

        await rollBack();
        await expect(functions()).resolves.toEqual(before);
      },
    );

    it("waits for a chunk that is being checked, then refuses the import it belongs to", async () => {
      const batch = await open(await tenant());
      const chunk = await nextChunk(batch, [church], true);
      const pid = await processId(operator);
      await db.query("BEGIN");
      await db.query("SET LOCAL ROLE service_role");
      await db.query(
        `SELECT public.stage_import_chunk(p_batch_id => $1, p_attempt => $2, p_offset => $3,
                                          p_next => $4, p_rows => $5::jsonb, p_eof => $6)`,
        [
          chunk.p_batch_id,
          chunk.p_attempt,
          chunk.p_offset,
          chunk.p_next,
          JSON.stringify(chunk.p_rows),
          chunk.p_eof,
        ],
      );
      const refused = expectRefusal(1);

      try {
        await expectBlocked(db, pid);
      } finally {
        await db.query("COMMIT");
      }

      await refused;
      await expect(functions()).resolves.toEqual(after);
    });

    it("holds back a chunk that arrives while it runs, and the restored check then refuses the type", async () => {
      const t = await tenant();
      const batch = await check(t, [fund], false);
      const chunk = await nextChunk(batch, [church], true);
      const pid = await processId(db);
      await operator.query(rollback.slice(0, rollback.lastIndexOf("COMMIT;")));
      const staged = stageImportChunkRpc(db, chunk);

      try {
        await expectBlocked(operator, pid);
      } finally {
        await operator.query("COMMIT");
      }

      ok(await staged);
      await expect(functions()).resolves.toEqual(before);
      await expect(read(t, batch)).resolves.toMatchObject({
        state: "rejected",
        errors: [{ row_no: 2, code: "invalid_row" }],
      });
    });
  },
);
