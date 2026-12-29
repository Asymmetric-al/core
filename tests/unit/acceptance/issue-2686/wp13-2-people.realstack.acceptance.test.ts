import { randomUUID } from "node:crypto";

import { Client, DatabaseError } from "pg";
import type { QueryResultRow } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import type {
  FileRow,
  ImportWorkerFileRow,
  ImportFundFileRow,
  ImportDonorFileRow,
  ImportGiftFileRow,
  Summary,
} from "@asym/database/types";

import type { UnvalidatedFields } from "../../../../packages/api/src/shared/json-coerce";
import { parseImportChunk } from "../../../../packages/api/src/admin/crm/imports/parse";
import {
  readRequiredRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  applyImportChunkRpc,
  callAsActor,
  commitImportRpc,
  connectImportSuite,
  deactivateTestBatches,
  issueImportUploadRpc,
  readImportBatchRpc,
  resetRole,
  resumeImportRpc,
  reverseImportChunkRpc,
  reverseImportRpc,
  seedImportWorld,
  sha256Hex,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "./wp13-0-harness";
import type { ImportTenantFixture, ImportWorld } from "./wp13-0-harness";
import { claimFor, ok, seedGiftTargets } from "./wp13-3-harness";

type StagedRow<Row extends FileRow = FileRow> = { row: Row; id: string };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)(
  "AL-2686 WP13 lane 2: imported people, funds and reversal",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const createdTenants: string[] = [];

    beforeAll(() => connectImportSuite(db));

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

    function summaryOf(rows: StagedRow[], unchanged: number): Summary {
      const counts = { worker: 0, fund: 0, donor: 0, gift: 0 };

      for (const { row } of rows) {
        counts[row.kind] += 1;
      }

      return {
        counts,
        totals: {},
        created: rows.length - unchanged,
        unchanged,
      };
    }

    async function seedCommittingBatch(
      t: ImportTenantFixture,
      source: string,
      rows: StagedRow[],
      unchanged = 0,
    ): Promise<string> {
      await resetRole(db);
      const batchId = randomUUID();
      await db.query(
        `INSERT INTO private.import_batches
           (tenant_id, id, source, request_id, object_key, created_by, actor_id, assignment_id, state, phase)
         VALUES ($1::uuid, $2::uuid, $3, $4, $1::text || '/' || $2::text || '/input.ndjson', $5, $5, $6, 'validating', 'validate')`,
        [
          t.tenant,
          batchId,
          source,
          randomUUID(),
          t.admin.user,
          t.admin.assignment,
        ],
      );

      for (const [index, staged] of rows.entries()) {
        await db.query(
          `INSERT INTO private.import_rows (tenant_id, batch_id, row_no, kind, external_id, payload, row_hash, code)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, NULL)`,
          [
            t.tenant,
            batchId,
            index + 1,
            staged.row.kind,
            staged.row.external_id,
            JSON.stringify({ ...staged.row, id: staged.id }),
            sha256Hex(JSON.stringify(staged.row)),
          ],
        );
      }

      await db.query(
        `UPDATE private.import_batches
            SET state = 'committing', phase = 'apply', digest = $2,
                expected = $3::jsonb, rejected = 0, cursor = 0
          WHERE id = $1`,
        [batchId, "0".repeat(64), JSON.stringify(summaryOf(rows, unchanged))],
      );

      return batchId;
    }

    async function lease(batchId: string): Promise<number> {
      await resetRole(db);

      const res = await db.query<{ attempt: string }>(
        `UPDATE private.import_batches
            SET attempt = attempt + 1,
                lease_until = clock_timestamp() + INTERVAL '60 seconds',
                next_at = clock_timestamp() + INTERVAL '60 seconds'
          WHERE id = $1
          RETURNING attempt`,
        [batchId],
      );

      return Number(readRequiredRow(res.rows[0]).attempt);
    }

    async function applyAll(batchId: string) {
      for (let i = 0; i < 10; i += 1) {
        const tick = await applyImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: await lease(batchId),
        });

        expect(tick).toMatchObject({ ok: true });

        if (!tick.ok) {
          throw new Error(tick.message);
        }

        if (tick.value.state !== "committing") {
          return tick.value;
        }
      }

      throw new Error("apply did not finish");
    }

    async function reverseAll(batchId: string) {
      await resetRole(db);
      await db.query(
        `UPDATE private.import_batches
            SET state = 'reversing', phase = 'reverse', cursor = 0,
                reverse_started_at = clock_timestamp()
          WHERE id = $1`,
        [batchId],
      );

      for (let i = 0; i < 10; i += 1) {
        const tick = await reverseImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: await lease(batchId),
        });

        expect(tick).toMatchObject({ ok: true });

        if (!tick.ok) {
          throw new Error(tick.message);
        }

        if (tick.value.state !== "reversing") {
          return tick.value;
        }
      }

      throw new Error("reverse did not finish");
    }

    async function one<T extends QueryResultRow = UnvalidatedFields>(
      sql: string,
      params: unknown[],
    ): Promise<T | undefined> {
      await resetRole(db);

      return (await db.query<T>(sql, params)).rows[0];
    }

    async function attempt(
      sql: string,
      params: unknown[],
    ): Promise<{ ok: boolean; code?: string; hint?: string }> {
      await resetRole(db);

      return await db
        .query(sql, params)
        .then(() => ({ ok: true }))
        .catch((error: unknown) => {
          if (!(error instanceof DatabaseError)) {
            throw error;
          }

          return { ok: false, code: error.code, hint: error.hint };
        });
    }

    function worker(
      externalId: string,
      extra: Partial<ImportWorkerFileRow> = {},
    ): StagedRow<ImportWorkerFileRow> {
      return {
        id: randomUUID(),
        row: {
          kind: "worker",
          source: "legacy-crm",
          external_id: externalId,
          legal_name: `Legal ${externalId}`,
          ...extra,
        },
      };
    }

    function donor(
      externalId: string,
      email: string | null,
      name = `Donor ${externalId}`,
    ): StagedRow<ImportDonorFileRow> {
      return {
        id: randomUUID(),
        row: {
          kind: "donor",
          source: "legacy-crm",
          external_id: externalId,
          name,
          email,
        },
      };
    }

    function fund(
      externalId: string,
      extra: Partial<ImportFundFileRow> = {},
    ): StagedRow<ImportFundFileRow> {
      return {
        id: randomUUID(),
        row: {
          kind: "fund",
          source: "legacy-crm",
          external_id: externalId,
          name: `Fund ${externalId}`,
          restriction_class: "purpose_restricted",
          ...extra,
        },
      };
    }

    async function stageRows(
      t: ImportTenantFixture,
      batchId: string,
      rows: FileRow[],
      eof: boolean,
    ) {
      const claim = await claimFor(db, "validate", batchId);

      const bytes = Buffer.from(
        rows.map((row) => `${JSON.stringify(row)}\n`).join(""),
      );

      ok(
        await stageImportChunkRpc(db, parseImportChunk(claim, { bytes, eof })),
      );

      return ok(
        await readImportBatchRpc(db, t.admin, {
          p_batch_id: batchId,
          p_after: 0,
        }),
      );
    }

    async function dryRun(t: ImportTenantFixture, rows: FileRow[], eof = true) {
      const { batch_id } = ok(
        await issueImportUploadRpc(db, t.admin, {
          p_source: "legacy-crm",
          p_request_id: randomUUID(),
        }),
      );

      ok(await startImportDryRunRpc(db, t.admin, { p_batch_id: batch_id }));

      return await stageRows(t, batch_id, rows, eof);
    }

    async function queueApply(t: ImportTenantFixture, rows: FileRow[]) {
      const status = await dryRun(t, rows);
      expect(status).toMatchObject({ state: "ready", rejected: 0 });
      ok(
        await commitImportRpc(db, t.admin, {
          p_batch_id: status.batch_id,
          p_digest: status.digest,
          p_expected: status.expected,
          p_reason: "Reviewed the dry run totals",
        }),
      );

      return status.batch_id;
    }

    async function importRows(t: ImportTenantFixture, rows: FileRow[]) {
      const batchId = await queueApply(t, rows);
      await expect(applyAll(batchId)).resolves.toMatchObject({
        state: "committed",
      });

      return batchId;
    }

    it("keeps the bound worker and fund entity on an exact repeat after a second entity is added", async () => {
      const { A } = await world();
      const person = worker("worker").row;
      const project = fund("fund").row;
      await importRows(A, [person, project]);
      const second = randomUUID();
      await db.query(
        `INSERT INTO public.legal_entities (tenant_id, id, name, legal_name, country_code, currency)
         VALUES ($1, $2, 'Second', 'Second', 'US', 'usd')`,
        [A.tenant, second],
      );

      await expect(
        dryRun(A, [
          worker("new-worker").row,
          { ...person, legal_entity_id: second },
          fund("new-fund").row,
          { ...project, legal_entity_id: second },
        ]),
      ).resolves.toMatchObject({
        state: "rejected",
        errors: [
          { row_no: 1, code: "invalid_entity" },
          { row_no: 2, code: "binding_conflict" },
          { row_no: 3, code: "invalid_entity" },
          { row_no: 4, code: "binding_conflict" },
        ],
      });

      const repeat = await dryRun(A, [person, project]);
      expect(repeat).toMatchObject({
        state: "ready",
        expected: { created: 0, unchanged: 2 },
      });
      await expect(
        one(
          `SELECT array_agg(payload->>'legal_entity_id' ORDER BY row_no) AS entities
             FROM private.import_rows WHERE tenant_id = $1 AND batch_id = $2`,
          [A.tenant, repeat.batch_id],
        ),
      ).resolves.toEqual({ entities: [A.entity, A.entity] });
    });

    it.each(["worker", "fund", "donor"] as const)(
      "rejects a gift when the repeated %s becomes unavailable between validation chunks",
      async (kind) => {
        const { A } = await world();
        const rows = [worker("W").row, fund("F").row, donor("D", null).row];
        const original = await importRows(A, rows);

        const gift: ImportGiftFileRow = {
          kind: "gift",
          source: "legacy-crm",
          external_id: "G",
          donor_ref: "ext:D",
          gift_date: "2024-03-15",
          currency: "usd",
          amount: "300",
          is_anonymous: false,
          lines: [
            { kind: "worker", target_ref: "ext:W", amount: "100" },
            { kind: "fund", target_ref: "ext:F", amount: "200" },
          ],
        };

        const first = await dryRun(A, [...rows, gift], false);
        expect(first).toMatchObject({
          state: "validating",
          rejected: 0,
          cursor: 4,
        });

        const close = {
          worker: `UPDATE public.parties p SET import_archived_at = now()
                    FROM public.missionaries m
                   WHERE m.tenant_id = $1 AND m.import_batch_id = $2
                     AND p.tenant_id = m.tenant_id AND p.id = m.party_id`,
          fund: `UPDATE public.funds SET is_active = false
                  WHERE tenant_id = $1 AND import_batch_id = $2`,
          donor: `UPDATE public.donors SET status = 'inactive'
                   WHERE tenant_id = $1 AND import_batch_id = $2`,
        };

        expect(
          (await db.query(close[kind], [A.tenant, original])).rowCount,
        ).toBe(1);

        await expect(
          stageRows(
            A,
            first.batch_id,
            [{ ...gift, external_id: "later" }],
            true,
          ),
        ).resolves.toMatchObject({
          state: "rejected",
          rejected: 1,
          errors: [{ row_no: 5, code: "target_unavailable" }],
        });
      },
    );

    it("pauses a repeated fund closed after validation and resumes unchanged once eligible", async () => {
      const { A } = await world();
      const rows = [fund("F").row];
      const original = await importRows(A, rows);
      const repeat = await queueApply(A, rows);

      const setActive = `UPDATE public.funds SET is_active = $3
                          WHERE tenant_id = $1 AND import_batch_id = $2 RETURNING id`;

      const closed = await one<{ id: string }>(setActive, [
        A.tenant,
        original,
        false,
      ]);

      expect(closed).toBeDefined();
      await expect(applyAll(repeat)).resolves.toEqual({
        state: "paused",
        cursor: 0,
        problem: "binding_archived",
      });

      const outcomes = `SELECT result, target_id FROM private.import_outcomes
                         WHERE tenant_id = $1 AND batch_id = $2 AND phase = 'apply'`;

      await expect(one(outcomes, [A.tenant, repeat])).resolves.toBeUndefined();

      await one(setActive, [A.tenant, original, true]);
      ok(
        await resumeImportRpc(db, A.admin, {
          p_batch_id: repeat,
          p_phase: "apply",
          p_reason: "Fund reopened",
        }),
      );
      await expect(applyAll(repeat)).resolves.toEqual({
        state: "committed",
        cursor: 1,
        problem: null,
      });
      expect((await db.query(outcomes, [A.tenant, repeat])).rows).toEqual([
        { result: "unchanged", target_id: readRequiredRow(closed).id },
      ]);
    });

    it("rejects oversized names and unsafe fund text by row before the batch can be committed", async () => {
      const { A } = await world();
      const long = "A".repeat(201);
      const funds = ["F".repeat(161), "Food\u202EAid", "Food\nAid", "FoodAid"];

      const status = await dryRun(A, [
        worker("legal", { legal_name: long }).row,
        worker("alias", { security_level: "restricted", alias: long }).row,
        worker("standard", { alias: long }).row,
        ...funds.map((name, i) => fund(`fund-${i}`, { name }).row),
        donor("giver", null, long).row,
      ]);

      expect(status).toMatchObject({
        state: "rejected",
        rejected: 7,
        errors: [
          { row_no: 1, code: "invalid_name" },
          { row_no: 2, code: "invalid_name" },
          { row_no: 3, code: "invalid_name" },
          { row_no: 4, code: "invalid_name" },
          { row_no: 5, code: "fund_text_invalid_characters" },
          { row_no: 6, code: "fund_text_invalid_characters" },
          { row_no: 8, code: "invalid_name" },
        ],
      });
      await expect(
        one(
          `SELECT count(*)::int AS rejected_without_payload FROM private.import_rows
            WHERE tenant_id = $1 AND batch_id = $2 AND code IS NOT NULL
              AND payload IS NULL AND external_id IS NULL AND kind IS NULL`,
          [A.tenant, status.batch_id],
        ),
      ).resolves.toEqual({ rejected_without_payload: 7 });
    });

    it("commits normalized names at the limits, leaves donors unassigned and preserves a worker linked after import", async () => {
      const { A } = await world();
      const alias = "A".repeat(200);
      const fundName = "F".repeat(160);
      const donorName = "D".repeat(200);

      const status = await dryRun(A, [
        worker("worker", {
          legal_name: "e\u0301".repeat(200),
          alias: ` ${alias} `,
          security_level: "restricted",
        }).row,
        fund("fund", { name: `\u200B${fundName} ` }).row,
        donor("donor", null, ` ${donorName} `).row,
      ]);

      expect(status).toMatchObject({ state: "ready", rejected: 0 });
      const batch = status.batch_id;
      ok(
        await commitImportRpc(db, A.admin, {
          p_batch_id: batch,
          p_digest: status.digest,
          p_expected: status.expected,
          p_reason: "Reviewed names and totals",
        }),
      );
      await expect(applyAll(batch)).resolves.toEqual({
        state: "committed",
        cursor: 3,
        problem: null,
      });

      const importedNames = await one(
        `SELECT r.legal_name, p.public_alias, f.name AS fund_name,
                  d.name AS donor_name, d.ministry_assignment_id
             FROM public.parties p
             JOIN private.party_restricted r ON r.tenant_id = p.tenant_id AND r.party_id = p.id
             JOIN public.funds f ON f.tenant_id = p.tenant_id AND f.import_batch_id = p.import_batch_id
             JOIN public.donors d ON d.tenant_id = p.tenant_id AND d.import_batch_id = p.import_batch_id
            WHERE p.tenant_id = $1 AND p.import_batch_id = $2`,
        [A.tenant, batch],
      );

      expect(importedNames).toEqual({
        legal_name: "é".repeat(200),
        public_alias: alias,
        fund_name: fundName,
        donor_name: donorName,
        ministry_assignment_id: null,
      });

      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         SELECT tenant_id, $3, party_id, 'account_claim' FROM public.missionaries
          WHERE tenant_id = $1 AND import_batch_id = $2`,
        [A.tenant, batch, A.donor.user],
      );
      await expect(reverseAll(batch)).resolves.toMatchObject({
        state: "reversed",
      });
      await expect(
        one(
          `SELECT array_agg(result ORDER BY row_no) AS results FROM private.import_outcomes
            WHERE tenant_id = $1 AND batch_id = $2 AND phase = 'reverse'`,
          [A.tenant, batch],
        ),
      ).resolves.toEqual({ results: ["skipped", "archived"] });
    });

    it("pauses safely if an older sealed fund row contains forbidden text", async () => {
      const { A } = await world();
      const unsafe = fund("unsafe", { name: "Food\u202EAid" });
      const batch = await seedCommittingBatch(A, "legacy-crm", [unsafe]);
      await expect(applyAll(batch)).resolves.toEqual({
        state: "paused",
        cursor: 0,
        problem: "fund_text_invalid_characters",
      });
      await expect(
        one("SELECT id FROM public.funds WHERE tenant_id = $1 AND id = $2", [
          A.tenant,
          unsafe.id,
        ]),
      ).resolves.toBeUndefined();
    });

    it("proves 'A worker row' and 'An imported donor': workers, funds and donors are written through the owner with their batch and external identifier", async () => {
      const w = await world();
      const plain = worker("w-plain");

      const restricted = worker("w-restricted", {
        security_level: "restricted",
        alias: "Field Friend",
      });

      const general = fund("f-general");
      const email = `wp13-import-${randomUUID().slice(0, 8)}@example.test`;
      const giver = donor("d-giver", email);
      const rows = [plain, restricted, general, giver];
      const batchId = await seedCommittingBatch(w.A, "legacy-crm", rows);

      const done = await applyAll(batchId);

      expect(done).toEqual({ state: "committed", cursor: 4, problem: null });

      const status = await one<{ actual: Summary; expected: Summary }>(
        "SELECT actual, expected FROM private.import_batches WHERE id = $1",
        [batchId],
      );

      expect(status?.actual).toEqual(status?.expected);

      const plainWorker = await one(
        `SELECT m.import_batch_id, m.legal_entity_id, m.profile_id, p.display_name, p.public_alias,
                p.security_level, p.security_level_source, p.import_batch_id AS party_batch,
                r.legal_name
           FROM public.missionaries AS m
           JOIN public.parties AS p ON p.id = m.party_id
           JOIN private.party_restricted AS r ON r.party_id = p.id
          WHERE m.tenant_id = $1 AND m.id = $2`,
        [w.A.tenant, plain.id],
      );

      expect(plainWorker).toEqual({
        import_batch_id: batchId,
        legal_entity_id: w.A.entity,
        profile_id: null,
        display_name: "Imported worker",
        public_alias: null,
        security_level: "standard",
        security_level_source: "unreviewed_default",
        party_batch: batchId,
        legal_name: "Legal w-plain",
      });

      const restrictedWorker = await one(
        `SELECT p.display_name, p.public_alias, p.security_level, p.security_level_source
           FROM public.missionaries AS m JOIN public.parties AS p ON p.id = m.party_id
          WHERE m.tenant_id = $1 AND m.id = $2`,
        [w.A.tenant, restricted.id],
      );

      expect(restrictedWorker).toEqual({
        display_name: "Field Friend",
        public_alias: "Field Friend",
        security_level: "restricted",
        security_level_source: "manual",
      });

      const signal = await callAsActor<{ missionary_id: string }>(
        db,
        w.A.admin,
        "SELECT missionary_id FROM public.unreviewed_worker_security_levels()",
      );

      assert.isTrue(signal.ok);
      const ids = signal.rows.map((r) => r.missionary_id);
      expect(ids).toContain(plain.id);
      expect(ids).not.toContain(restricted.id);

      const release = await attempt(
        "SELECT private.check_publish_worker_safety($1, ARRAY[$2]::uuid[], NULL, 'unlisted')",
        [w.A.tenant, plain.id],
      );

      expect(release).toMatchObject({
        ok: false,
        code: "42501",
        hint: "worker_unreviewed_security_level",
      });

      const importedFund = await one(
        `SELECT fund_kind, public_visibility, restriction_class, currency, legal_entity_id,
                import_batch_id, is_active, missionary_id, name, fund_code
           FROM public.funds WHERE tenant_id = $1 AND id = $2`,
        [w.A.tenant, general.id],
      );

      expect(importedFund).toEqual({
        fund_kind: "organization",
        public_visibility: "hidden",
        restriction_class: "purpose_restricted",
        currency: "usd",
        legal_entity_id: w.A.entity,
        import_batch_id: batchId,
        is_active: true,
        missionary_id: null,
        name: "Fund f-general",
        fund_code: `fund-${readText(general.id).replaceAll("-", "")}`,
      });

      const importedDonor = await one(
        `SELECT d.name, d.email, d.status, d.import_batch_id, p.display_name,
                p.import_batch_id AS party_batch, prov.email_source
           FROM public.donors AS d
           JOIN public.parties AS p ON p.id = d.party_id
           JOIN private.donor_email_provenance AS prov
             ON prov.tenant_id = d.tenant_id AND prov.donor_id = d.id
          WHERE d.tenant_id = $1 AND d.id = $2`,
        [w.A.tenant, giver.id],
      );

      expect(importedDonor).toEqual({
        name: "Donor d-giver",
        email,
        status: "active",
        import_batch_id: batchId,
        display_name: "Donor d-giver",
        party_batch: batchId,
        email_source: "unproven",
      });

      const claimMatch = await one<{ donor_id: string; email_source: string }>(
        "SELECT donor_id, email_source FROM private.account_claim_donor($1, public.normalize_email($2), $3)",
        [w.A.tenant, email, w.A.donor.user],
      );

      expect(claimMatch).toEqual({
        donor_id: giver.id,
        email_source: "unproven",
      });

      await db.query(
        `INSERT INTO private.import_address_confirmations
           (tenant_id, batch_id, statement, confirmed_by, confirmed_assignment_id, confirmed_at)
         VALUES ($1, $2, 'donor_addresses_v1', $3, $4, now())`,
        [w.A.tenant, batchId, w.A.admin.user, w.A.admin.assignment],
      );

      await expect(
        one(
          "SELECT donor_id, email_source FROM private.account_claim_donor($1, public.normalize_email($2), $3)",
          [w.A.tenant, email, w.A.donor.user],
        ),
      ).resolves.toEqual({ donor_id: giver.id, email_source: "staff" });

      await expect(
        one(
          "SELECT email_source FROM private.donor_email_provenance WHERE tenant_id = $1 AND donor_id = $2",
          [w.A.tenant, giver.id],
        ),
      ).resolves.toEqual({ email_source: "unproven" });

      const identifiers = await db.query<{
        external_id: string;
        target_type: string;
        target_id: string;
        import_batch_id: string;
      }>(
        `SELECT external_id, target_type, target_id, import_batch_id
           FROM public.external_identifiers
          WHERE tenant_id = $1 AND source = 'legacy-crm'
          ORDER BY external_id`,
        [w.A.tenant],
      );

      expect(identifiers.rows).toEqual([
        {
          external_id: "d-giver",
          target_type: "donor",
          target_id: giver.id,
          import_batch_id: batchId,
        },
        {
          external_id: "f-general",
          target_type: "fund",
          target_id: general.id,
          import_batch_id: batchId,
        },
        {
          external_id: "w-plain",
          target_type: "missionary",
          target_id: plain.id,
          import_batch_id: batchId,
        },
        {
          external_id: "w-restricted",
          target_type: "missionary",
          target_id: restricted.id,
          import_batch_id: batchId,
        },
      ]);

      const outcomes = await db.query<{ row_no: string; result: string }>(
        `SELECT row_no, result FROM private.import_outcomes
          WHERE tenant_id = $1 AND batch_id = $2 AND phase = 'apply' ORDER BY row_no`,
        [w.A.tenant, batchId],
      );

      expect(outcomes.rows.map((r) => r.result)).toEqual([
        "created",
        "created",
        "created",
        "created",
      ]);

      const otherTenant = await callAsActor<{ n: string }>(
        db,
        w.B.admin,
        "SELECT count(*) AS n FROM public.donors WHERE id = $1",
        [giver.id],
      );

      expect(otherTenant.ok && otherTenant.rows[0]?.n).toBe("0");
    });

    it("keeps the type a donor row carries, stores a missing type as not known, and repeats and reverses unchanged (AL-3544)", async () => {
      const { A } = await world();

      const rows: ImportDonorFileRow[] = [
        { ...donor("person", null).row, type: "individual" },
        { ...donor("church", null).row, type: "church" },
        { ...donor("foundation", null).row, type: "foundation" },
        { ...donor("organization", null).row, type: "organization" },
        donor("missing", null).row,
        { ...donor("empty", null).row, type: null },
      ];

      const storedTypes = async () =>
        await one(
          `SELECT jsonb_object_agg(x.external_id, d.type) AS types,
                  array_agg(DISTINCT d.status) AS statuses
             FROM public.donors d
             JOIN public.external_identifiers x
               ON x.tenant_id = d.tenant_id AND x.donor_id = d.id
            WHERE d.tenant_id = $1`,
          [A.tenant],
        );

      const types = {
        person: "individual",
        church: "church",
        foundation: "foundation",
        organization: "organization",
        missing: null,
        empty: null,
      };

      const batch = await importRows(A, rows);
      await expect(storedTypes()).resolves.toEqual({
        types,
        statuses: ["active"],
      });

      await expect(dryRun(A, rows)).resolves.toMatchObject({
        state: "ready",
        expected: { created: 0, unchanged: 6 },
      });
      await expect(
        dryRun(A, [{ ...donor("missing", null).row, type: "church" }]),
      ).resolves.toMatchObject({
        state: "rejected",
        errors: [{ row_no: 1, code: "binding_conflict" }],
      });

      await expect(reverseAll(batch)).resolves.toMatchObject({
        state: "reversed",
      });
      await expect(
        one(
          `SELECT array_agg(DISTINCT result) AS results, count(*)::int AS people
             FROM private.import_outcomes
            WHERE tenant_id = $1 AND batch_id = $2 AND phase = 'reverse'`,
          [A.tenant, batch],
        ),
      ).resolves.toEqual({ results: ["archived"], people: 6 });
      await expect(storedTypes()).resolves.toMatchObject({ types });
    });

    it("pauses before writing if a sealed donor row carries a type the CRM does not use (AL-3544)", async () => {
      const { A } = await world();
      const staged = donor("sealed", null);

      const batch = await seedCommittingBatch(A, "legacy-crm", [
        { ...staged, row: Object.assign(staged.row, { type: "household" }) },
      ]);

      await expect(applyAll(batch)).resolves.toEqual({
        state: "paused",
        cursor: 0,
        problem: "invalid_staged_row",
      });
      await expect(
        one("SELECT id FROM public.donors WHERE tenant_id = $1 AND id = $2", [
          A.tenant,
          staged.id,
        ]),
      ).resolves.toBeUndefined();
    });

    it("proves 'A re-run creates nothing': an exact repeat is unchanged, and a changed row pauses without writing", async () => {
      const w = await world();
      const plain = worker("w-again");
      const general = fund("f-again");
      const giver = donor("d-again", null);

      const first = await seedCommittingBatch(w.A, "legacy-crm", [
        plain,
        general,
        giver,
      ]);

      await applyAll(first);

      const before = await one<{ parties: string; donors: string }>(
        `SELECT (SELECT count(*) FROM public.parties WHERE tenant_id = $1) AS parties,
                (SELECT count(*) FROM public.donors WHERE tenant_id = $1) AS donors`,
        [w.A.tenant],
      );

      const again = await seedCommittingBatch(
        w.A,
        "legacy-crm",
        [plain, general, giver],
        3,
      );

      await expect(applyAll(again)).resolves.toEqual({
        state: "committed",
        cursor: 3,
        problem: null,
      });

      const unchanged = await db.query<{ result: string; target_id: string }>(
        `SELECT result, target_id FROM private.import_outcomes
          WHERE tenant_id = $1 AND batch_id = $2 ORDER BY row_no`,
        [w.A.tenant, again],
      );

      expect(unchanged.rows).toEqual([
        { result: "unchanged", target_id: plain.id },
        { result: "unchanged", target_id: general.id },
        { result: "unchanged", target_id: giver.id },
      ]);

      const changed: StagedRow = {
        id: giver.id,
        row: { ...giver.row, name: "Someone else" },
      };

      const third = await seedCommittingBatch(w.A, "legacy-crm", [changed]);

      await expect(applyAll(third)).resolves.toEqual({
        state: "paused",
        cursor: 0,
        problem: "binding_conflict",
      });

      const after = await one<{ parties: string; donors: string }>(
        `SELECT (SELECT count(*) FROM public.parties WHERE tenant_id = $1) AS parties,
                (SELECT count(*) FROM public.donors WHERE tenant_id = $1) AS donors`,
        [w.A.tenant],
      );

      expect(after).toEqual(before);

      const name = await one<{ name: string }>(
        "SELECT name FROM public.donors WHERE id = $1",
        [giver.id],
      );

      expect(name?.name).toBe("Donor d-again");
    });

    it("pauses on an external identifier that another record already holds, and writes nothing for it", async () => {
      const w = await world();
      const existingParty = randomUUID();
      const existingDonor = randomUUID();
      await resetRole(db);
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Existing')",
        [existingParty, w.A.tenant],
      );
      await db.query(
        "INSERT INTO public.donors (id, tenant_id, party_id, name) VALUES ($1, $2, $3, 'Existing')",
        [existingDonor, w.A.tenant, existingParty],
      );
      await db.query(
        `INSERT INTO public.external_identifiers (tenant_id, source, external_id, target_type, target_id, donor_id)
         VALUES ($1, 'legacy-crm', 'd-taken', 'donor', $2, $2)`,
        [w.A.tenant, existingDonor],
      );

      const taken = donor("d-taken", null);
      const batchId = await seedCommittingBatch(w.A, "legacy-crm", [taken]);

      await expect(applyAll(batchId)).resolves.toEqual({
        state: "paused",
        cursor: 0,
        problem: "external_identifier_conflict",
      });

      await expect(
        one("SELECT 1 FROM public.donors WHERE id = $1", [taken.id]),
      ).resolves.toBeUndefined();
    });

    it("pauses a row that names another organization's donor, worker, fund or legal entity, and leaves that organization's records unchanged", async () => {
      const w = await world();
      const theirs = await seedGiftTargets(db, w.B);

      async function snapshot() {
        return await one<{ rows: unknown }>(
          `SELECT jsonb_build_object(
                    'donors', (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM public.donors AS d WHERE d.tenant_id = $1),
                    'missionaries', (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM public.missionaries AS m WHERE m.tenant_id = $1),
                    'funds', (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) FROM public.funds AS f WHERE f.tenant_id = $1),
                    'parties', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public.parties AS p WHERE p.tenant_id = $1),
                    'entities', (SELECT jsonb_agg(to_jsonb(le) ORDER BY le.id) FROM public.legal_entities AS le WHERE le.tenant_id = $1)
                  ) AS rows`,
          [w.B.tenant],
        );
      }

      const before = await snapshot();

      const cases: [StagedRow, string][] = [
        [{ ...donor("d-theirs", null), id: theirs.donor }, "target_conflict"],
        [{ ...worker("w-theirs"), id: theirs.worker }, "target_conflict"],
        [{ ...fund("f-theirs"), id: theirs.fund }, "target_conflict"],
        [
          worker("w-entity", { legal_entity_id: w.B.entity }),
          "legal_entity_not_found",
        ],
        [
          fund("f-entity", { legal_entity_id: w.B.entity }),
          "legal_entity_not_found",
        ],
      ];

      for (const [staged, problem] of cases) {
        const batchId = await seedCommittingBatch(w.A, "legacy-crm", [staged]);

        await expect(applyAll(batchId)).resolves.toEqual({
          state: "paused",
          cursor: 0,
          problem,
        });
        await expect(
          one(
            "SELECT count(*)::int AS n FROM private.import_bindings WHERE batch_id = $1",
            [batchId],
          ),
        ).resolves.toEqual({ n: 0 });
        await resetRole(db);
        await db.query(
          "UPDATE private.import_batches SET state = 'rejected', phase = NULL WHERE id = $1",
          [batchId],
        );
      }

      await expect(snapshot()).resolves.toEqual(before);
    });

    async function pausedDonorImport() {
      const { A } = await world();
      const giver = donor("d-paused", null);
      const batchId = await seedCommittingBatch(A, "legacy-crm", [giver]);
      await db.query(
        `UPDATE private.import_batches SET state = 'paused', problem = 'lease_losses_exceeded'
          WHERE tenant_id = $1 AND id = $2`,
        [A.tenant, batchId],
      );

      return { A, batchId, giver };
    }

    it("refuses a stale Stop after another administrator resumes apply and the donor is committed", async () => {
      const { A, batchId, giver } = await pausedDonorImport();
      await expect(
        readImportBatchRpc(db, A.admin, {
          p_batch_id: batchId,
          p_after: 0,
        }),
      ).resolves.toMatchObject({
        ok: true,
        value: { state: "paused", phase: "apply", cursor: 0 },
      });

      await expect(
        resumeImportRpc(db, A.secondAdmin, {
          p_batch_id: batchId,
          p_phase: "apply",
          p_reason: "Continue the import",
        }),
      ).resolves.toMatchObject({ ok: true, value: { state: "committing" } });
      await expect(applyAll(batchId)).resolves.toMatchObject({
        state: "committed",
      });

      await expect(
        reverseImportRpc(db, A.admin, {
          p_batch_id: batchId,
          p_action: "stop",
          p_reason: "Stop before applying",
        }),
      ).resolves.toMatchObject({ ok: false, code: "55000" });
      await expect(
        one(
          `SELECT b.state, b.reverse_started_at, d.status, p.import_archived_at
             FROM private.import_batches b
             JOIN public.donors d ON d.tenant_id = b.tenant_id AND d.import_batch_id = b.id
             JOIN public.parties p ON p.tenant_id = d.tenant_id AND p.id = d.party_id
            WHERE b.tenant_id = $1 AND b.id = $2 AND d.id = $3`,
          [A.tenant, batchId, giver.id],
        ),
      ).resolves.toEqual({
        state: "committed",
        reverse_started_at: null,
        status: "active",
        import_archived_at: null,
      });
    });

    it("refuses Reverse on paused apply and only treats another Stop as a retry while stopping", async () => {
      const { A, batchId } = await pausedDonorImport();
      const args = { p_batch_id: batchId, p_reason: "Wrong file" };

      const reverse = () =>
        reverseImportRpc(db, A.admin, { ...args, p_action: "reverse" });

      const stop = () =>
        reverseImportRpc(db, A.admin, { ...args, p_action: "stop" });

      await expect(reverse()).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      const started = await stop();
      expect(started).toMatchObject({
        ok: true,
        value: { state: "reversing" },
      });
      await expect(stop()).resolves.toEqual(started);
      await expect(reverse()).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      expect(
        (
          await db.query(
            `SELECT action FROM public.audit_logs
            WHERE tenant_id = $1 AND resource_id = $2
              AND action IN ('import.stop_confirmed', 'import.reversal_confirmed')`,
            [A.tenant, batchId],
          )
        ).rows,
      ).toEqual([{ action: "import.stop_confirmed" }]);
    });

    it("proves 'Reversing a batch': only people nothing else touched are archived, never erased, and archived people are refused as claim, assignment or gift targets", async () => {
      const w = await world();
      const quietDonor = donor("d-quiet", null);
      const editedDonor = donor("d-edited", null);
      const notedDonor = donor("d-noted", null);
      const quietWorker = worker("w-quiet");
      const busyWorker = worker("w-busy");
      const general = fund("f-kept");

      const batchId = await seedCommittingBatch(w.A, "legacy-crm", [
        quietWorker,
        busyWorker,
        general,
        quietDonor,
        editedDonor,
        notedDonor,
      ]);

      await applyAll(batchId);

      await resetRole(db);
      await db.query("UPDATE public.donors SET name = 'Edited' WHERE id = $1", [
        editedDonor.id,
      ]);

      const note = readRowId(
        (
          await db.query<{ id: string }>(
            `INSERT INTO public.donor_activities (tenant_id, donor_id, type, title)
           VALUES ($1, $2, 'note', 'Called') RETURNING id`,
            [w.A.tenant, notedDonor.id],
          )
        ).rows[0],
      );

      await db.query("DELETE FROM public.donor_activities WHERE id = $1", [
        note,
      ]);
      await db.query(
        `INSERT INTO public.member_care_goals (tenant_id, missionary_id, title)
         VALUES ($1, $2, 'Check in')`,
        [w.A.tenant, busyWorker.id],
      );

      await expect(reverseAll(batchId)).resolves.toMatchObject({
        state: "reversed",
        problem: null,
      });

      const reversed = await db.query<{ target_id: string; result: string }>(
        `SELECT target_id, result FROM private.import_outcomes
          WHERE tenant_id = $1 AND batch_id = $2 AND phase = 'reverse' ORDER BY row_no`,
        [w.A.tenant, batchId],
      );

      expect(reversed.rows).toEqual([
        { target_id: quietWorker.id, result: "archived" },
        { target_id: busyWorker.id, result: "skipped" },
        { target_id: quietDonor.id, result: "archived" },
        { target_id: editedDonor.id, result: "skipped" },
        { target_id: notedDonor.id, result: "skipped" },
      ]);

      const donors = await db.query<{
        id: string;
        status: string;
        archived: boolean;
      }>(
        `SELECT d.id, d.status, p.import_archived_at IS NOT NULL AS archived
           FROM public.donors AS d JOIN public.parties AS p ON p.id = d.party_id
          WHERE d.id = ANY($1::uuid[]) ORDER BY d.name`,
        [[quietDonor.id, editedDonor.id, notedDonor.id]],
      );

      expect(
        Object.fromEntries(
          donors.rows.map((r) => [r.id, [r.status, r.archived]]),
        ),
      ).toEqual({
        [quietDonor.id]: ["archived", true],
        [editedDonor.id]: ["active", false],
        [notedDonor.id]: ["active", false],
      });

      const archivedWorker = await one(
        `SELECT p.import_archived_at IS NOT NULL AS archived, r.legal_name
           FROM public.missionaries AS m
           JOIN public.parties AS p ON p.id = m.party_id
           JOIN private.party_restricted AS r ON r.party_id = p.id
          WHERE m.id = $1`,
        [quietWorker.id],
      );

      expect(archivedWorker).toEqual({
        archived: true,
        legal_name: "Legal w-quiet",
      });

      await expect(
        one<{ active: boolean; batch: string }>(
          "SELECT is_active AS active, import_batch_id AS batch FROM public.funds WHERE id = $1",
          [general.id],
        ),
      ).resolves.toEqual({ active: true, batch: batchId });

      const signal = await callAsActor<{ missionary_id: string }>(
        db,
        w.A.admin,
        "SELECT missionary_id FROM public.unreviewed_worker_security_levels()",
      );

      assert.isTrue(signal.ok);
      const ids = signal.rows.map((r) => r.missionary_id);
      expect(ids).toContain(busyWorker.id);
      expect(ids).not.toContain(quietWorker.id);

      const quietParty = readRequiredRow(
        await one<{ party_id: string }>(
          "SELECT party_id FROM public.donors WHERE id = $1",
          [quietDonor.id],
        ),
      ).party_id;

      await expect(
        attempt(
          `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
           VALUES ($1, $2, $3, 'account_claim')`,
          [w.A.tenant, w.A.donor.user, quietParty],
        ),
      ).resolves.toMatchObject({ ok: false, code: "55000" });

      await expect(
        attempt(
          "UPDATE public.donors SET ministry_assignment_id = $2 WHERE id = $1",
          [editedDonor.id, quietWorker.id],
        ),
      ).resolves.toMatchObject({ ok: false, code: "55000" });

      await expect(
        attempt(
          `INSERT INTO public.member_care_goals (tenant_id, missionary_id, title)
           VALUES ($1, $2, 'After archive')`,
          [w.A.tenant, quietWorker.id],
        ),
      ).resolves.toMatchObject({ ok: false, code: "55000" });

      await expect(
        attempt(
          "UPDATE public.donors SET ministry_assignment_id = $2 WHERE id = $1",
          [editedDonor.id, busyWorker.id],
        ),
      ).resolves.toEqual({ ok: true });
    });
  },
);
