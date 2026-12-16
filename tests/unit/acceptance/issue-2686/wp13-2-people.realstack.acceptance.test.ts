import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  FileRow,
  ImportWorkerFileRow,
  ImportFundFileRow,
  ImportDonorFileRow,
  Summary,
} from "@asym/database/types";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  applyImportChunkRpc,
  callAsActor,
  deactivateTestBatches,
  readImportBatchRpc,
  resetRole,
  resumeImportRpc,
  reverseImportChunkRpc,
  reverseImportRpc,
  seedImportWorld,
  sha256Hex,
} from "./wp13-0-harness";
import type { ImportTenantFixture, ImportWorld } from "./wp13-0-harness";
import { seedGiftTargets } from "./wp13-3-harness";

const MIGRATION = join(
  process.cwd(),
  "supabase/migrations/20270242010000_al2686_wp13_people.sql",
);

type StagedRow<Row extends FileRow = FileRow> = { row: Row; id: string };

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)(
  "AL-2686 WP13 lane 2: imported people, funds and reversal",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const createdTenants: string[] = [];

    beforeAll(async () => {
      await db.connect();

      const owner = await db.query<{ src: string }>(
        "SELECT prosrc AS src FROM pg_proc WHERE oid = 'tenant_guard.apply_import_person_or_fund(uuid,uuid,bigint)'::regprocedure",
      );

      if (
        owner.rows[0]?.src.includes("not_implemented") &&
        existsSync(MIGRATION)
      ) {
        await db.query(readFileSync(MIGRATION, "utf-8"));
      }
    });

    afterAll(async () => {
      await resetRole(db).catch(() => undefined);
      await deactivateTestBatches(db, createdTenants).catch(() => undefined);
      await db.end();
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

      return Number(res.rows[0]!.attempt);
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

    async function one<T extends pg.QueryResultRow = Record<string, unknown>>(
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

      return await db.query(sql, params).then(
        () => ({ ok: true }),
        (error: { code?: string; hint?: string }) => ({
          ok: false,
          code: error.code,
          hint: error.hint,
        }),
      );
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
    ): StagedRow<ImportDonorFileRow> {
      return {
        id: randomUUID(),
        row: {
          kind: "donor",
          source: "legacy-crm",
          external_id: externalId,
          name: `Donor ${externalId}`,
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

      expect(signal.ok).toBe(true);

      if (signal.ok) {
        const ids = signal.rows.map((r) => r.missionary_id);
        expect(ids).toContain(plain.id);
        expect(ids).not.toContain(restricted.id);
      }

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
                import_batch_id, is_active, missionary_id, name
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

      expect(await applyAll(again)).toEqual({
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

      expect(await applyAll(third)).toEqual({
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

      expect(await applyAll(batchId)).toEqual({
        state: "paused",
        cursor: 0,
        problem: "external_identifier_conflict",
      });

      expect(
        await one("SELECT 1 FROM public.donors WHERE id = $1", [taken.id]),
      ).toBeUndefined();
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

        expect(await applyAll(batchId)).toEqual({
          state: "paused",
          cursor: 0,
          problem,
        });
        expect(
          await one(
            "SELECT count(*)::int AS n FROM private.import_bindings WHERE batch_id = $1",
            [batchId],
          ),
        ).toEqual({ n: 0 });
        await resetRole(db);
        await db.query(
          "UPDATE private.import_batches SET state = 'rejected', phase = NULL WHERE id = $1",
          [batchId],
        );
      }

      expect(await snapshot()).toEqual(before);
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
      expect(
        await readImportBatchRpc(db, A.admin, {
          p_batch_id: batchId,
          p_after: 0,
        }),
      ).toMatchObject({
        ok: true,
        value: { state: "paused", phase: "apply", cursor: 0 },
      });

      expect(
        await resumeImportRpc(db, A.secondAdmin, {
          p_batch_id: batchId,
          p_phase: "apply",
          p_reason: "Continue the import",
        }),
      ).toMatchObject({ ok: true, value: { state: "committing" } });
      expect(await applyAll(batchId)).toMatchObject({ state: "committed" });

      expect(
        await reverseImportRpc(db, A.admin, {
          p_batch_id: batchId,
          p_action: "stop",
          p_reason: "Stop before applying",
        }),
      ).toMatchObject({ ok: false, code: "55000" });
      expect(
        await one(
          `SELECT b.state, b.reverse_started_at, d.status, p.import_archived_at
             FROM private.import_batches b
             JOIN public.donors d ON d.tenant_id = b.tenant_id AND d.import_batch_id = b.id
             JOIN public.parties p ON p.tenant_id = d.tenant_id AND p.id = d.party_id
            WHERE b.tenant_id = $1 AND b.id = $2 AND d.id = $3`,
          [A.tenant, batchId, giver.id],
        ),
      ).toEqual({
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

      expect(await reverse()).toMatchObject({ ok: false, code: "55000" });
      const started = await stop();
      expect(started).toMatchObject({
        ok: true,
        value: { state: "reversing" },
      });
      expect(await stop()).toEqual(started);
      expect(await reverse()).toMatchObject({ ok: false, code: "55000" });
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

      const note = (
        await db.query<{ id: string }>(
          `INSERT INTO public.donor_activities (tenant_id, donor_id, type, title)
           VALUES ($1, $2, 'note', 'Called') RETURNING id`,
          [w.A.tenant, notedDonor.id],
        )
      ).rows[0]!.id;

      await db.query("DELETE FROM public.donor_activities WHERE id = $1", [
        note,
      ]);
      await db.query(
        `INSERT INTO public.member_care_goals (tenant_id, missionary_id, title)
         VALUES ($1, $2, 'Check in')`,
        [w.A.tenant, busyWorker.id],
      );

      expect(await reverseAll(batchId)).toMatchObject({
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

      expect(
        await one<{ active: boolean; batch: string }>(
          "SELECT is_active AS active, import_batch_id AS batch FROM public.funds WHERE id = $1",
          [general.id],
        ),
      ).toEqual({ active: true, batch: batchId });

      const signal = await callAsActor<{ missionary_id: string }>(
        db,
        w.A.admin,
        "SELECT missionary_id FROM public.unreviewed_worker_security_levels()",
      );

      expect(signal.ok).toBe(true);

      if (signal.ok) {
        const ids = signal.rows.map((r) => r.missionary_id);
        expect(ids).toContain(busyWorker.id);
        expect(ids).not.toContain(quietWorker.id);
      }

      const quietParty = (await one<{ party_id: string }>(
        "SELECT party_id FROM public.donors WHERE id = $1",
        [quietDonor.id],
      ))!.party_id;

      expect(
        await attempt(
          `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
           VALUES ($1, $2, $3, 'account_claim')`,
          [w.A.tenant, w.A.donor.user, quietParty],
        ),
      ).toMatchObject({ ok: false, code: "55000" });

      expect(
        await attempt(
          "UPDATE public.donors SET ministry_assignment_id = $2 WHERE id = $1",
          [editedDonor.id, quietWorker.id],
        ),
      ).toMatchObject({ ok: false, code: "55000" });

      expect(
        await attempt(
          `INSERT INTO public.member_care_goals (tenant_id, missionary_id, title)
           VALUES ($1, $2, 'After archive')`,
          [w.A.tenant, quietWorker.id],
        ),
      ).toMatchObject({ ok: false, code: "55000" });

      expect(
        await attempt(
          "UPDATE public.donors SET ministry_assignment_id = $2 WHERE id = $1",
          [editedDonor.id, busyWorker.id],
        ),
      ).toEqual({ ok: true });
    });
  },
);
