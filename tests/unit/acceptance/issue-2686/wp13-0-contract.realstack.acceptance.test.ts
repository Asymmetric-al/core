import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { Parsed, Summary } from "@asym/database/types";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  addSecondAdminAssignment,
  applyImportChunkRpc,
  callAsActor,
  callAsAnon,
  callAsService,
  chainImportDigest,
  claimImportChunkRpc,
  commitImportRpc,
  deactivateTestBatches,
  demoteAssignment,
  issueImportUploadRpc,
  readImportBatchRpc,
  resetRole,
  resumeImportRpc,
  reverseImportChunkRpc,
  reverseImportRpc,
  revokeAssignment,
  seedImportWorld,
  setImportsEnabled,
  sha256Hex,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "./wp13-0-harness";
import type { ImportWorld } from "./wp13-0-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)(
  "AL-2686 WP13 lane 0: import contract and authority",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const createdTenants: string[] = [];

    let owners: string[] = [];
    let installedGate: boolean;

    beforeAll(async () => {
      await db.connect();
      installedGate = (
        await db.query<{ enabled: boolean }>(
          "select tenant_guard.import_enabled() as enabled",
        )
      ).rows[0]!.enabled;
      owners = (
        await db.query<{ def: string }>(
          "SELECT pg_catalog.pg_get_functiondef(f::regprocedure) AS def FROM unnest($1::text[]) AS f",
          [
            [
              "tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)",
              "tenant_guard.apply_import_person_or_fund(uuid,uuid,bigint)",
              "tenant_guard.archive_import_person(uuid,uuid,bigint)",
              "tenant_guard.post_import_gift(uuid,uuid,bigint)",
            ],
          ],
        )
      ).rows.map((row) => row.def);
    });

    afterEach(async () => {
      await resetRole(db).catch(() => undefined);
      await deactivateTestBatches(db, createdTenants).catch(() => undefined);
      await setImportsEnabled(db, installedGate).catch(() => undefined);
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

    async function installTestOwnerStubs(
      behavior: {
        applyResult?: "created" | "unchanged" | "conflict";
        reverseResult?: "archived" | "skipped";
      } = {},
    ) {
      const applyResult = behavior.applyResult ?? "created";
      const reverseResult = behavior.reverseResult ?? "archived";

      await resetRole(db);
      await db.query(`
      CREATE OR REPLACE FUNCTION tenant_guard.validate_import_row(
        p_tenant_id UUID,
        p_batch_id UUID,
        p_row_no BIGINT,
        p_input JSONB
      )
      RETURNS JSONB
      LANGUAGE plpgsql
      VOLATILE
      PARALLEL UNSAFE
      SECURITY INVOKER
      SET search_path = ''
      AS $fn$
      DECLARE
        v_kind TEXT;
        v_external_id TEXT;
        v_row_hash TEXT;
        v_payload JSONB;
      BEGIN
        v_kind := p_input->>'kind';
        v_external_id := p_input->>'external_id';
        v_row_hash := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_input::text, 'UTF8')), 'hex');

        IF p_input ? 'force_reject' THEN
          RETURN pg_catalog.jsonb_build_object(
            'kind', NULL,
            'external_id', NULL,
            'payload', NULL,
            'row_hash', v_row_hash,
            'code', p_input->>'force_reject'
          );
        END IF;

        v_payload := p_input || pg_catalog.jsonb_build_object('id', COALESCE(p_input->>'id', pg_catalog.gen_random_uuid()::text));

        IF v_kind = 'gift' AND NOT (v_payload ? 'legal_entity_id') THEN
          v_payload := v_payload || pg_catalog.jsonb_build_object(
            'legal_entity_id',
            (SELECT le.id::text FROM public.legal_entities AS le WHERE le.tenant_id = p_tenant_id LIMIT 1)
          );
        END IF;

        RETURN pg_catalog.jsonb_build_object(
          'kind', v_kind,
          'external_id', v_external_id,
          'payload', v_payload,
          'row_hash', v_row_hash,
          'code', NULL
        );
      END;
      $fn$;
      ALTER FUNCTION tenant_guard.validate_import_row(UUID, UUID, BIGINT, JSONB) OWNER TO postgres;
      REVOKE ALL ON FUNCTION tenant_guard.validate_import_row(UUID, UUID, BIGINT, JSONB) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
      GRANT EXECUTE ON FUNCTION tenant_guard.validate_import_row(UUID, UUID, BIGINT, JSONB) TO tenant_guard;

      CREATE OR REPLACE FUNCTION tenant_guard.apply_import_person_or_fund(
        p_tenant_id UUID,
        p_batch_id UUID,
        p_row_no BIGINT
      )
      RETURNS JSONB
      LANGUAGE plpgsql
      VOLATILE
      PARALLEL UNSAFE
      SECURITY INVOKER
      SET search_path = ''
      AS $fn$
      DECLARE
        v_row private.import_rows%ROWTYPE;
      BEGIN
        SELECT * INTO STRICT v_row
          FROM private.import_rows AS r
         WHERE r.tenant_id = p_tenant_id
           AND r.batch_id = p_batch_id
           AND r.row_no = p_row_no;
        IF '${applyResult}' = 'conflict' THEN
          RETURN pg_catalog.jsonb_build_object('result', 'paused', 'problem', 'binding_conflict');
        END IF;
        RETURN pg_catalog.jsonb_build_object(
          'result', '${applyResult}',
          'target_id', (v_row.payload->>'id')::uuid
        );
      END;
      $fn$;
      ALTER FUNCTION tenant_guard.apply_import_person_or_fund(UUID, UUID, BIGINT) OWNER TO postgres;
      REVOKE ALL ON FUNCTION tenant_guard.apply_import_person_or_fund(UUID, UUID, BIGINT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
      GRANT EXECUTE ON FUNCTION tenant_guard.apply_import_person_or_fund(UUID, UUID, BIGINT) TO tenant_guard;

      CREATE OR REPLACE FUNCTION tenant_guard.post_import_gift(
        p_tenant_id UUID,
        p_batch_id UUID,
        p_row_no BIGINT
      )
      RETURNS JSONB
      LANGUAGE plpgsql
      VOLATILE
      PARALLEL UNSAFE
      SECURITY INVOKER
      SET search_path = ''
      AS $fn$
      DECLARE
        v_row private.import_rows%ROWTYPE;
      BEGIN
        SELECT * INTO STRICT v_row
          FROM private.import_rows AS r
         WHERE r.tenant_id = p_tenant_id
           AND r.batch_id = p_batch_id
           AND r.row_no = p_row_no;
        RETURN pg_catalog.jsonb_build_object(
          'result', '${applyResult}',
          'target_id', (v_row.payload->>'id')::uuid
        );
      END;
      $fn$;
      ALTER FUNCTION tenant_guard.post_import_gift(UUID, UUID, BIGINT) OWNER TO postgres;
      REVOKE ALL ON FUNCTION tenant_guard.post_import_gift(UUID, UUID, BIGINT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
      GRANT EXECUTE ON FUNCTION tenant_guard.post_import_gift(UUID, UUID, BIGINT) TO tenant_guard;

      CREATE OR REPLACE FUNCTION tenant_guard.archive_import_person(
        p_tenant_id UUID,
        p_batch_id UUID,
        p_row_no BIGINT
      )
      RETURNS JSONB
      LANGUAGE plpgsql
      VOLATILE
      PARALLEL UNSAFE
      SECURITY INVOKER
      SET search_path = ''
      AS $fn$
      DECLARE
        v_binding private.import_bindings%ROWTYPE;
      BEGIN
        SELECT * INTO STRICT v_binding
          FROM private.import_bindings AS b
         WHERE b.tenant_id = p_tenant_id
           AND b.batch_id = p_batch_id
           AND b.row_no = p_row_no;
        RETURN pg_catalog.jsonb_build_object(
          'result', '${reverseResult}',
          'target_id', v_binding.target_id
        );
      END;
      $fn$;
      ALTER FUNCTION tenant_guard.archive_import_person(UUID, UUID, BIGINT) OWNER TO postgres;
      REVOKE ALL ON FUNCTION tenant_guard.archive_import_person(UUID, UUID, BIGINT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
      GRANT EXECUTE ON FUNCTION tenant_guard.archive_import_person(UUID, UUID, BIGINT) TO tenant_guard;
    `);
    }

    async function restoreOwners() {
      await resetRole(db);

      for (const def of owners) {
        await db.query(def);
      }
    }

    it("provisions private tables with forced RLS, core-imports bucket with no client policies, parties.import_archived_at, and minimal grants", async () => {
      const tables = await db.query(
        `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class AS c
         JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname = 'private'
          AND c.relname IN ('import_batches', 'import_rows', 'import_bindings', 'import_outcomes')
        ORDER BY c.relname`,
      );

      expect(tables.rows).toEqual([
        {
          relname: "import_batches",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
        {
          relname: "import_bindings",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
        {
          relname: "import_outcomes",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
        {
          relname: "import_rows",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
      ]);

      const partyCol = await db.query(
        `SELECT data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'parties'
          AND column_name = 'import_archived_at'`,
      );

      expect(partyCol.rows).toEqual([
        {
          data_type: "timestamp with time zone",
          is_nullable: "YES",
          column_default: null,
        },
      ]);

      const bucket = await db.query(
        `SELECT id, public FROM storage.buckets WHERE id = 'core-imports'`,
      );

      expect(bucket.rows).toEqual([{ id: "core-imports", public: false }]);

      const bucketPolicies = await db.query(
        `SELECT policyname FROM pg_policies
        WHERE schemaname = 'storage'
          AND tablename = 'objects'
          AND (COALESCE(qual, '') ILIKE '%core-imports%' OR COALESCE(with_check, '') ILIKE '%core-imports%')`,
      );

      expect(bucketPolicies.rows).toEqual([]);

      const w = await world();

      const anonRead = await callAsAnon(
        db,
        "SELECT count(*) FROM private.import_batches",
      );

      expect(anonRead.ok).toBe(false);
      expect(anonRead.code).toBe("42501");

      const authRead = await callAsActor(
        db,
        w.A.admin,
        "SELECT count(*) FROM private.import_batches",
      );

      expect(authRead.ok).toBe(false);
      expect(authRead.code).toBe("42501");

      const directRead = await callAsService(
        db,
        "SELECT id FROM private.import_batches LIMIT 1",
      );

      expect(directRead.ok).toBe(false);
      expect(directRead.code).toBe("42501");

      const serviceDiscovery = await callAsService(
        db,
        "SELECT id, tenant_id, phase, state, lease_until, next_at FROM tenant_guard.import_batch_anchors LIMIT 1",
      );

      expect(serviceDiscovery.ok).toBe(true);

      const serviceSecretCol = await callAsService(
        db,
        "SELECT object_key FROM tenant_guard.import_batch_anchors LIMIT 1",
      );

      expect(serviceSecretCol.ok).toBe(false);
      expect(serviceSecretCol.code).toBe("42703");

      const serviceRows = await callAsService(
        db,
        "SELECT count(*) FROM private.import_rows",
      );

      expect(serviceRows.ok).toBe(false);
      expect(serviceRows.code).toBe("42501");

      const purgeClaim = await claimImportChunkRpc(db, { p_phase: "purge" });
      expect(purgeClaim).toEqual({ ok: true, value: null });
    });

    it("keeps exact totals beyond bigint for one legal entity and currency", async () => {
      const entity = randomUUID();
      const key = `${entity}/usd`;
      const amount = 999_999_999_999_999n;
      const previous = 9223n * amount;

      const result = await db.query<{ summary: Summary }>(
        `SELECT tenant_guard.accumulate_import_summary(
          $1::jsonb, 'gift', 'created', $2::jsonb
        ) AS summary`,
        [
          {
            counts: { gift: 9223, donor: 1, fund: 1, worker: 0 },
            totals: { [key]: previous.toString() },
            created: 9225,
            unchanged: 0,
          },
          {
            legal_entity_id: entity,
            currency: "usd",
            amount: amount.toString(),
          },
        ],
      );

      expect(result.rows[0]?.summary).toEqual({
        counts: { gift: 9224, donor: 1, fund: 1, worker: 0 },
        totals: { [key]: "9223999999999990776" },
        created: 9226,
        unchanged: 0,
      });
    });

    it("gates starts on tenant_guard.import_enabled()", async () => {
      expect(installedGate).toBe(true);
      const w = await world();
      await setImportsEnabled(db, false);

      const disabledIssue = await issueImportUploadRpc(db, w.A.admin, {
        p_source: "sitestacker-1",
        p_request_id: randomUUID(),
      });

      expect(disabledIssue.ok ? "issued" : disabledIssue.code).toBe("0A000");

      await setImportsEnabled(db, true);

      const issued = await issueImportUploadRpc(db, w.A.admin, {
        p_source: "sitestacker-1",
        p_request_id: randomUUID(),
      });

      expect(issued.ok).toBe(true);
    });

    it("proves 'The other tenant' and 'A dry-run command': foreign batches are refused identically to unknown batches and non-admins are refused", async () => {
      const w = await world();
      await setImportsEnabled(db, true);

      const reqId = randomUUID();

      const financeDenied = await issueImportUploadRpc(db, w.A.finance, {
        p_source: "legacy-src",
        p_request_id: reqId,
      });

      expect(financeDenied.ok).toBe(false);

      if (!financeDenied.ok) {
        expect(financeDenied.code).toBe("42501");
      }

      const donorDenied = await issueImportUploadRpc(db, w.A.donor, {
        p_source: "legacy-src",
        p_request_id: reqId,
      });

      expect(donorDenied.ok).toBe(false);

      if (!donorDenied.ok) {
        expect(donorDenied.code).toBe("42501");
      }

      const missingAssignment = await issueImportUploadRpc(
        db,
        w.A.admin,
        { p_source: "legacy-src", p_request_id: reqId },
        { "x-asym-tenant": w.A.tenant },
      );

      expect(missingAssignment.ok).toBe(false);

      if (!missingAssignment.ok) {
        expect(missingAssignment.code).toBe("42501");
      }

      const issued = await issueImportUploadRpc(db, w.A.admin, {
        p_source: "legacy-src",
        p_request_id: reqId,
      });

      expect(issued.ok).toBe(true);

      if (!issued.ok) {
        throw new Error(issued.message);
      }

      const upload = issued.value;
      await resetRole(db);

      const expiry = await db.query<{ hours: number }>(
        `select (extract(epoch from (purge_at - created_at)) / 3600)::integer as hours
         from private.import_batches
         where tenant_id=$1 and id=$2 and state='uploading'`,
        [w.A.tenant, upload.batch_id],
      );

      expect(expiry.rows).toEqual([{ hours: 24 }]);
      expect(upload.object_key).toBe(
        `${w.A.tenant}/${upload.batch_id}/input.ndjson`,
      );

      const replay = await issueImportUploadRpc(db, w.A.admin, {
        p_source: "legacy-src",
        p_request_id: reqId,
      });

      expect(replay).toEqual({ ok: true, value: upload });

      const wrongSourceReplay = await issueImportUploadRpc(db, w.A.admin, {
        p_source: "other-src",
        p_request_id: reqId,
      });

      expect(wrongSourceReplay.ok).toBe(false);

      if (!wrongSourceReplay.ok) {
        expect(wrongSourceReplay.code).toBe("23505");
      }

      const otherAdminReplay = await issueImportUploadRpc(db, w.A.secondAdmin, {
        p_source: "legacy-src",
        p_request_id: reqId,
      });

      expect(otherAdminReplay.ok).toBe(false);

      if (!otherAdminReplay.ok) {
        expect(otherAdminReplay.code).toBe("23505");
      }

      const unknownId = randomUUID();

      const expectedSummary: Summary = {
        counts: { worker: 0, fund: 0, donor: 0, gift: 0 },
        totals: {},
        created: 0,
        unchanged: 0,
      };

      const crossTenantPairs = [
        [
          await readImportBatchRpc(db, w.B.admin, {
            p_batch_id: upload.batch_id,
            p_after: 0,
          }),
          await readImportBatchRpc(db, w.B.admin, {
            p_batch_id: unknownId,
            p_after: 0,
          }),
        ],
        [
          await startImportDryRunRpc(db, w.B.admin, {
            p_batch_id: upload.batch_id,
          }),
          await startImportDryRunRpc(db, w.B.admin, {
            p_batch_id: unknownId,
          }),
        ],
        [
          await commitImportRpc(db, w.B.admin, {
            p_batch_id: upload.batch_id,
            p_digest: "0".repeat(64),
            p_expected: expectedSummary,
            p_reason: "go",
          }),
          await commitImportRpc(db, w.B.admin, {
            p_batch_id: unknownId,
            p_digest: "0".repeat(64),
            p_expected: expectedSummary,
            p_reason: "go",
          }),
        ],
        [
          await reverseImportRpc(db, w.B.admin, {
            p_batch_id: upload.batch_id,
            p_action: "reverse",
            p_reason: "undo",
          }),
          await reverseImportRpc(db, w.B.admin, {
            p_batch_id: unknownId,
            p_action: "reverse",
            p_reason: "undo",
          }),
        ],
        [
          await resumeImportRpc(db, w.B.admin, {
            p_batch_id: upload.batch_id,
            p_phase: "validate",
            p_reason: "resume",
          }),
          await resumeImportRpc(db, w.B.admin, {
            p_batch_id: unknownId,
            p_phase: "validate",
            p_reason: "resume",
          }),
        ],
      ] as const;

      for (const [foreignRes, unknownRes] of crossTenantPairs) {
        expect(foreignRes.ok).toBe(false);
        expect(unknownRes.ok).toBe(false);

        if (!foreignRes.ok && !unknownRes.ok) {
          expect(foreignRes.code).toBe("P0002");
          expect(foreignRes.code).toBe(unknownRes.code);
          expect(foreignRes.message).toBe(unknownRes.message);
        }
      }

      const dryRunStarted = await startImportDryRunRpc(db, w.A.admin, {
        p_batch_id: upload.batch_id,
      });

      expect(dryRunStarted.ok).toBe(true);

      if (!dryRunStarted.ok) {
        throw new Error(dryRunStarted.message);
      }

      expect(dryRunStarted.value.state).toBe("validating");
      expect(dryRunStarted.value.phase).toBe("validate");

      const replayAfterStart = await issueImportUploadRpc(db, w.A.admin, {
        p_source: "legacy-src",
        p_request_id: reqId,
      });

      expect(replayAfterStart.ok).toBe(false);

      if (!replayAfterStart.ok) {
        expect(replayAfterStart.code).toBe("23505");
      }
    });

    it("proves 'Revoking the administrator' during dry run pauses with nothing further staged and allows a second admin to resume", async () => {
      const w = await world();
      await setImportsEnabled(db, true);
      await installTestOwnerStubs();

      try {
        const issued = await issueImportUploadRpc(db, w.A.admin, {
          p_source: "rev-dry",
          p_request_id: randomUUID(),
        });

        if (!issued.ok) {
          throw new Error(issued.message);
        }

        const batchId = issued.value.batch_id;

        const started = await startImportDryRunRpc(db, w.A.admin, {
          p_batch_id: batchId,
        });

        expect(started.ok).toBe(true);

        const claim1 = await claimImportChunkRpc(db, { p_phase: "validate" });

        if (!claim1.ok || !claim1.value) {
          throw new Error("expected claim 1");
        }

        expect(claim1.value.object_key).toBe(
          `${w.A.tenant}/${batchId}/input.ndjson`,
        );

        const row1 = {
          kind: "donor" as const,
          source: "rev-dry",
          external_id: "d-1",
          name: "First Donor",
        };

        const stage1 = await stageImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: claim1.value.attempt,
          p_offset: 0,
          p_next: 100,
          p_rows: [
            {
              row_no: 1,
              raw_hash: sha256Hex(JSON.stringify(row1)),
              row: row1,
              code: null,
            },
          ],
          p_eof: false,
        });

        expect(stage1).toEqual({
          ok: true,
          value: { state: "validating", cursor: 1, problem: null },
        });

        const claim2 = await claimImportChunkRpc(db, { p_phase: "validate" });

        if (!claim2.ok || !claim2.value) {
          throw new Error("expected claim 2");
        }

        const staleAttempt = claim2.value.attempt;
        await addSecondAdminAssignment(db, w.A.admin, "development");
        await revokeAssignment(db, w.A.admin.assignment);

        const row2 = {
          kind: "donor" as const,
          source: "rev-dry",
          external_id: "d-2",
          name: "Second Donor",
        };

        const stageAfterRevoke = await stageImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: staleAttempt,
          p_offset: 100,
          p_next: 200,
          p_rows: [
            {
              row_no: 2,
              raw_hash: sha256Hex(JSON.stringify(row2)),
              row: row2,
              code: null,
            },
          ],
          p_eof: true,
        });

        expect(stageAfterRevoke).toEqual({
          ok: true,
          value: { state: "paused", cursor: 1, problem: "authority_revoked" },
        });

        const rowCount = await db.query(
          "SELECT count(*)::int AS n FROM private.import_rows WHERE tenant_id = $1 AND batch_id = $2",
          [w.A.tenant, batchId],
        );

        expect(rowCount.rows[0]!.n).toBe(1);

        const wrongPhaseResume = await resumeImportRpc(db, w.A.secondAdmin, {
          p_batch_id: batchId,
          p_phase: "apply",
          p_reason: "Wrong phase",
        });

        expect(wrongPhaseResume.ok).toBe(false);

        if (!wrongPhaseResume.ok) {
          expect(wrongPhaseResume.code).toBe("55000");
        }

        const resumed = await resumeImportRpc(db, w.A.secondAdmin, {
          p_batch_id: batchId,
          p_phase: "validate",
          p_reason: "Second admin continuing dry run",
        });

        expect(resumed.ok).toBe(true);

        if (!resumed.ok) {
          throw new Error(resumed.message);
        }

        expect(resumed.value.state).toBe("validating");
        expect(resumed.value.phase).toBe("validate");
        expect(resumed.value.cursor).toBe(1);

        const staleAttemptAfterResume = await stageImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: staleAttempt,
          p_offset: 100,
          p_next: 200,
          p_rows: [
            {
              row_no: 2,
              raw_hash: sha256Hex(JSON.stringify(row2)),
              row: row2,
              code: null,
            },
          ],
          p_eof: true,
        });

        expect(staleAttemptAfterResume.ok).toBe(false);

        if (!staleAttemptAfterResume.ok) {
          expect(staleAttemptAfterResume.code).toBe("40001");
        }

        const claim3 = await claimImportChunkRpc(db, { p_phase: "validate" });

        if (!claim3.ok || !claim3.value) {
          throw new Error("expected claim 3");
        }

        expect(claim3.value.byte_offset).toBe(100);

        const stageFinal = await stageImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: claim3.value.attempt,
          p_offset: 100,
          p_next: 200,
          p_rows: [
            {
              row_no: 2,
              raw_hash: sha256Hex(JSON.stringify(row2)),
              row: row2,
              code: null,
            },
          ],
          p_eof: true,
        });

        expect(stageFinal).toEqual({
          ok: true,
          value: { state: "ready", cursor: 2, problem: null },
        });

        const stagedRows = await db.query<{
          row_hash: string;
          payload: string;
        }>(
          "SELECT row_hash, payload::text AS payload FROM private.import_rows WHERE tenant_id = $1 AND batch_id = $2 ORDER BY row_no ASC",
          [w.A.tenant, batchId],
        );

        const expectedDigest = chainImportDigest(
          stagedRows.rows.map((r) => ({
            row_hash: r.row_hash,
            body: r.payload,
          })),
        );

        const status = await readImportBatchRpc(db, w.A.secondAdmin, {
          p_batch_id: batchId,
          p_after: 0,
        });

        expect(status.ok).toBe(true);

        if (!status.ok) {
          throw new Error(status.message);
        }

        expect(status.value.digest).toBe(expectedDigest);
        expect(status.value.expected).toEqual({
          counts: { worker: 0, fund: 0, donor: 2, gift: 0 },
          totals: {},
          created: 2,
          unchanged: 0,
        });
      } finally {
        await restoreOwners();
      }
    });

    it("proves 'Revoking the committing administrator' pauses between chunks, ignores another assignment of the same person, and lets a second admin resume to committed", async () => {
      const w = await world();
      await setImportsEnabled(db, true);
      await installTestOwnerStubs();

      try {
        const issued = await issueImportUploadRpc(db, w.A.admin, {
          p_source: "rev-commit",
          p_request_id: randomUUID(),
        });

        if (!issued.ok) {
          throw new Error(issued.message);
        }

        const batchId = issued.value.batch_id;
        await startImportDryRunRpc(db, w.A.admin, { p_batch_id: batchId });

        const vClaim = await claimImportChunkRpc(db, { p_phase: "validate" });

        if (!vClaim.ok || !vClaim.value) {
          throw new Error("expected validate claim");
        }

        const donorRow = {
          kind: "donor" as const,
          source: "rev-commit",
          external_id: "d-10",
          name: "Grace",
        };

        const giftRow = {
          kind: "gift" as const,
          source: "rev-commit",
          external_id: "g-10",
          donor_ref: "ext:d-10",
          gift_date: "2026-01-15",
          currency: "usd",
          amount: "5000",
          is_anonymous: false,
          lines: [],
        };

        const staged = await stageImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: vClaim.value.attempt,
          p_offset: 0,
          p_next: 250,
          p_rows: [
            {
              row_no: 1,
              raw_hash: sha256Hex(JSON.stringify(donorRow)),
              row: donorRow,
              code: null,
            },
            {
              row_no: 2,
              raw_hash: sha256Hex(JSON.stringify(giftRow)),
              row: giftRow,
              code: null,
            },
          ],
          p_eof: true,
        });

        expect(staged.ok).toBe(true);

        if (!staged.ok) {
          throw new Error(staged.message);
        }

        expect(staged.value.state).toBe("ready");

        const readyStatus = await readImportBatchRpc(db, w.A.admin, {
          p_batch_id: batchId,
          p_after: 0,
        });

        if (
          !readyStatus.ok ||
          !readyStatus.value.digest ||
          !readyStatus.value.expected
        ) {
          throw new Error("expected ready status with digest and expected");
        }

        const { digest, expected } = readyStatus.value;

        const wrongDigest = await commitImportRpc(db, w.A.admin, {
          p_batch_id: batchId,
          p_digest: "f".repeat(64),
          p_expected: expected,
          p_reason: "Confirm",
        });

        expect(wrongDigest.ok).toBe(false);

        if (!wrongDigest.ok) {
          expect(wrongDigest.code).toBe("40001");
        }

        const blankReason = await commitImportRpc(db, w.A.admin, {
          p_batch_id: batchId,
          p_digest: digest,
          p_expected: expected,
          p_reason: "   \t\n ",
        });

        expect(blankReason.ok).toBe(false);

        if (!blankReason.ok) {
          expect(blankReason.code).toBe("22023");
        }

        const committedStart = await commitImportRpc(db, w.A.admin, {
          p_batch_id: batchId,
          p_digest: digest,
          p_expected: expected,
          p_reason: "Approved first import",
        });

        expect(committedStart.ok).toBe(true);

        if (!committedStart.ok) {
          throw new Error(committedStart.message);
        }

        expect(committedStart.value.state).toBe("committing");
        expect(committedStart.value.cursor).toBe(0);

        const aClaim1 = await claimImportChunkRpc(db, { p_phase: "apply" });

        if (!aClaim1.ok || !aClaim1.value) {
          throw new Error("expected apply claim 1");
        }

        expect(aClaim1.value.object_key).toBeNull();

        const apply1 = await applyImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: aClaim1.value.attempt,
        });

        expect(apply1).toEqual({
          ok: true,
          value: { state: "committing", cursor: 1, problem: null },
        });

        await addSecondAdminAssignment(db, w.A.admin, "hr");
        await demoteAssignment(db, w.A.admin.assignment);

        const aClaimAfterDemote = await claimImportChunkRpc(db, {
          p_phase: "apply",
        });

        expect(aClaimAfterDemote).toEqual({ ok: true, value: null });

        const pausedStatus = await readImportBatchRpc(db, w.A.secondAdmin, {
          p_batch_id: batchId,
          p_after: 0,
        });

        if (!pausedStatus.ok) {
          throw new Error(pausedStatus.message);
        }

        expect(pausedStatus.value.state).toBe("paused");
        expect(pausedStatus.value.phase).toBe("apply");
        expect(pausedStatus.value.cursor).toBe(1);
        expect(pausedStatus.value.problem).toBe("authority_revoked");

        const outcomesBeforeResume = await db.query(
          "SELECT count(*)::int AS n FROM private.import_outcomes WHERE tenant_id = $1 AND batch_id = $2",
          [w.A.tenant, batchId],
        );

        expect(outcomesBeforeResume.rows[0]!.n).toBe(1);

        const resumed = await resumeImportRpc(db, w.A.secondAdmin, {
          p_batch_id: batchId,
          p_phase: "apply",
          p_reason: "Second admin resumes commit",
        });

        expect(resumed.ok).toBe(true);

        const aClaim2 = await claimImportChunkRpc(db, { p_phase: "apply" });

        if (!aClaim2.ok || !aClaim2.value) {
          throw new Error("expected apply claim 2");
        }

        const apply2 = await applyImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: aClaim2.value.attempt,
        });

        expect(apply2).toEqual({
          ok: true,
          value: { state: "committed", cursor: 2, problem: null },
        });

        const finalStatus = await readImportBatchRpc(db, w.A.secondAdmin, {
          p_batch_id: batchId,
          p_after: 0,
        });

        if (!finalStatus.ok) {
          throw new Error(finalStatus.message);
        }

        expect(finalStatus.value.state).toBe("committed");
        expect(finalStatus.value.reverse_until).toBeTruthy();
        expect(finalStatus.value.actual).toEqual(expected);
      } finally {
        await restoreOwners();
      }
    });

    it("enforces import_rows immutability, import_bindings integrity, lease loss pause, per-tenant commit serialization, and reversal window", async () => {
      const w = await world();
      await setImportsEnabled(db, true);
      await installTestOwnerStubs();

      try {
        const issued = await issueImportUploadRpc(db, w.A.admin, {
          p_source: "laws-src",
          p_request_id: randomUUID(),
        });

        if (!issued.ok) {
          throw new Error(issued.message);
        }

        const batchId = issued.value.batch_id;

        const insertBeforeValidate = await db
          .query(
            `INSERT INTO private.import_rows (tenant_id, batch_id, row_no, kind, external_id, payload, row_hash, code)
           VALUES ($1, $2, 1, 'donor', 'd1', '{"id":"1"}'::jsonb, $3, NULL)`,
            [w.A.tenant, batchId, "a".repeat(64)],
          )
          .then(
            () => ({ ok: true as const }),
            (error: { code?: string }) => ({
              ok: false as const,
              code: error.code,
            }),
          );

        expect(insertBeforeValidate.ok).toBe(false);

        if (!insertBeforeValidate.ok) {
          expect(insertBeforeValidate.code).toBe("23514");
        }

        await startImportDryRunRpc(db, w.A.admin, { p_batch_id: batchId });

        for (let loss = 0; loss < 5; loss += 1) {
          const c = await claimImportChunkRpc(db, { p_phase: "validate" });

          expect(c.ok).toBe(true);

          if (!c.ok) {
            throw new Error(c.message);
          }

          expect(c.value?.batch_id).toBe(batchId);
          await db.query(
            "UPDATE private.import_batches SET lease_until = clock_timestamp() - INTERVAL '5 seconds', next_at = clock_timestamp() - INTERVAL '5 seconds' WHERE id = $1",
            [batchId],
          );
        }

        const sixthClaim = await claimImportChunkRpc(db, {
          p_phase: "validate",
        });

        expect(sixthClaim).toEqual({ ok: true, value: null });

        const pausedByLosses = await readImportBatchRpc(db, w.A.admin, {
          p_batch_id: batchId,
          p_after: 0,
        });

        if (!pausedByLosses.ok) {
          throw new Error(pausedByLosses.message);
        }

        expect(pausedByLosses.value.state).toBe("paused");
        expect(pausedByLosses.value.problem).toBe("lease_losses_exceeded");

        await resumeImportRpc(db, w.A.admin, {
          p_batch_id: batchId,
          p_phase: "validate",
          p_reason: "Resume after transient losses",
        });

        const claimReady = await claimImportChunkRpc(db, {
          p_phase: "validate",
        });

        if (!claimReady.ok || !claimReady.value) {
          throw new Error("expected claim after resume");
        }

        const donorRow = {
          kind: "donor" as const,
          source: "laws-src",
          external_id: "d-ok",
          name: "Valid Donor",
        };

        await stageImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: claimReady.value.attempt,
          p_offset: 0,
          p_next: 90,
          p_rows: [
            {
              row_no: 1,
              raw_hash: sha256Hex(JSON.stringify(donorRow)),
              row: donorRow,
              code: null,
            },
          ],
          p_eof: true,
        });

        const updateRow = await db
          .query(
            "UPDATE private.import_rows SET code = 'bad' WHERE tenant_id = $1 AND batch_id = $2 AND row_no = 1",
            [w.A.tenant, batchId],
          )
          .then(
            () => ({ ok: true as const }),
            (error: { code?: string }) => ({
              ok: false as const,
              code: error.code,
            }),
          );

        expect(updateRow.ok).toBe(false);

        if (!updateRow.ok) {
          expect(updateRow.code).toBe("23514");
        }

        const deleteBeforeExpiry = await db
          .query(
            "DELETE FROM private.import_rows WHERE tenant_id = $1 AND batch_id = $2 AND row_no = 1",
            [w.A.tenant, batchId],
          )
          .then(
            () => ({ ok: true as const }),
            (error: { code?: string }) => ({
              ok: false as const,
              code: error.code,
            }),
          );

        expect(deleteBeforeExpiry.ok).toBe(false);

        if (!deleteBeforeExpiry.ok) {
          expect(deleteBeforeExpiry.code).toBe("23514");
        }

        const ready = await readImportBatchRpc(db, w.A.admin, {
          p_batch_id: batchId,
          p_after: 0,
        });

        if (!ready.ok || !ready.value.digest || !ready.value.expected) {
          throw new Error("expected ready batch");
        }

        await commitImportRpc(db, w.A.admin, {
          p_batch_id: batchId,
          p_digest: ready.value.digest,
          p_expected: ready.value.expected,
          p_reason: "Commit batch 1",
        });

        const issued2 = await issueImportUploadRpc(db, w.A.admin, {
          p_source: "laws-src-2",
          p_request_id: randomUUID(),
        });

        if (!issued2.ok) {
          throw new Error(issued2.message);
        }

        const batch2Id = issued2.value.batch_id;
        await db.query(
          `UPDATE private.import_batches
            SET state = 'ready', phase = NULL, digest = $2, expected = $3::jsonb, rejected = 0
          WHERE id = $1`,
          [batch2Id, ready.value.digest, JSON.stringify(ready.value.expected)],
        );

        const secondCommitWhileFirstActive = await commitImportRpc(
          db,
          w.A.admin,
          {
            p_batch_id: batch2Id,
            p_digest: ready.value.digest,
            p_expected: ready.value.expected,
            p_reason: "Serialized second commit",
          },
        );

        expect(secondCommitWhileFirstActive.ok).toBe(false);

        if (!secondCommitWhileFirstActive.ok) {
          expect(secondCommitWhileFirstActive.code).toBe("23505");
        }

        const applyClaim = await claimImportChunkRpc(db, { p_phase: "apply" });

        if (!applyClaim.ok || !applyClaim.value) {
          throw new Error("expected apply claim");
        }

        const applyDone = await applyImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: applyClaim.value.attempt,
        });

        expect(applyDone.ok).toBe(true);

        if (!applyDone.ok) {
          throw new Error(applyDone.message);
        }

        expect(applyDone.value.state).toBe("committed");

        const partyId = randomUUID();
        const donorId = randomUUID();
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Valid Donor')",
          [partyId, w.A.tenant],
        );

        const badBindingTarget = await db
          .query(
            `INSERT INTO private.import_bindings (tenant_id, source, external_id, kind, row_hash, batch_id, row_no, target_id, party_id)
           VALUES ($1, 'laws-src', 'd-missing', 'donor', $2, $3, 99, $4, $5)`,
            [w.A.tenant, "c".repeat(64), batchId, donorId, partyId],
          )
          .then(
            () => ({ ok: true as const }),
            (error: { code?: string }) => ({
              ok: false as const,
              code: error.code,
            }),
          );

        expect(badBindingTarget.ok).toBe(false);

        if (!badBindingTarget.ok) {
          expect(badBindingTarget.code).toBe("23503");
        }

        await db.query(
          "INSERT INTO public.donors (id, tenant_id, party_id, name) VALUES ($1, $2, $3, 'Valid Donor')",
          [donorId, w.A.tenant, partyId],
        );
        await db.query(
          `INSERT INTO private.import_bindings (tenant_id, source, external_id, kind, row_hash, batch_id, row_no, target_id, party_id)
         VALUES ($1, 'laws-src', 'd-ok', 'donor', $2, $3, 1, $4, $5)`,
          [
            w.A.tenant,
            sha256Hex(JSON.stringify(donorRow)),
            batchId,
            donorId,
            partyId,
          ],
        );

        const deleteBinding = await db
          .query(
            "DELETE FROM private.import_bindings WHERE tenant_id = $1 AND source = 'laws-src' AND external_id = 'd-ok'",
            [w.A.tenant],
          )
          .then(
            () => ({ ok: true as const }),
            (error: { code?: string }) => ({
              ok: false as const,
              code: error.code,
            }),
          );

        expect(deleteBinding.ok).toBe(false);

        if (!deleteBinding.ok) {
          expect(deleteBinding.code).toBe("23514");
        }

        const reversedStart = await reverseImportRpc(db, w.A.admin, {
          p_batch_id: batchId,
          p_action: "reverse",
          p_reason: "Reverse mistaken batch",
        });

        expect(reversedStart.ok).toBe(true);

        if (!reversedStart.ok) {
          throw new Error(reversedStart.message);
        }

        expect(reversedStart.value.state).toBe("reversing");
        expect(reversedStart.value.cursor).toBe(0);

        await db.query(
          "UPDATE private.import_batches SET reverse_until = clock_timestamp() - INTERVAL '1 day' WHERE id = $1",
          [batchId],
        );

        expect(
          await reverseImportRpc(db, w.A.admin, {
            p_batch_id: batchId,
            p_action: "reverse",
            p_reason: "Reverse mistaken batch",
          }),
        ).toMatchObject({ ok: true, value: { state: "reversing" } });
        expect(
          await reverseImportRpc(db, w.A.admin, {
            p_batch_id: batchId,
            p_action: "stop",
            p_reason: "Stop a paused import",
          }),
        ).toMatchObject({ ok: false, code: "55000" });

        const revClaim = await claimImportChunkRpc(db, { p_phase: "reverse" });

        if (!revClaim.ok || !revClaim.value) {
          throw new Error("expected reverse claim");
        }

        const revDone = await reverseImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: revClaim.value.attempt,
        });

        expect(revDone).toEqual({
          ok: true,
          value: { state: "reversed", cursor: 1, problem: null },
        });

        const reverseTwice = await reverseImportRpc(db, w.A.admin, {
          p_batch_id: batchId,
          p_action: "reverse",
          p_reason: "Second reverse attempt",
        });

        expect(reverseTwice.ok).toBe(false);

        if (!reverseTwice.ok) {
          expect(reverseTwice.code).toBe("55000");
        }
      } finally {
        await restoreOwners();
      }
    });

    it("shows why validation ended even when the oversized row is beyond the first reject page", async () => {
      const w = await world();

      const issued = await issueImportUploadRpc(db, w.A.admin, {
        p_source: "long-line",
        p_request_id: randomUUID(),
      });

      if (!issued.ok) {
        throw new Error(issued.message);
      }

      const batch = issued.value.batch_id;
      const problem = "row_too_large_remaining_rows_unchecked";

      expect(
        await startImportDryRunRpc(db, w.A.admin, { p_batch_id: batch }),
      ).toMatchObject({ ok: true });

      for (let chunk = 0; chunk < 3; chunk += 1) {
        const claim = await claimImportChunkRpc(db, { p_phase: "validate" });

        if (!claim.ok || claim.value?.batch_id !== batch) {
          throw new Error("Expected the validation claim for this batch");
        }

        const terminal = chunk === 2;

        const rows: Parsed[] = Array.from(
          { length: terminal ? 1 : 25 },
          (_, index) => ({
            row_no: 25 * chunk + index + 1,
            raw_hash: sha256Hex(`row-${chunk}-${index}`),
            row: null,
            code: terminal ? problem : "invalid_json",
          }),
        );

        expect(
          await stageImportChunkRpc(db, {
            p_batch_id: batch,
            p_attempt: claim.value.attempt,
            p_offset: claim.value.byte_offset,
            p_next: claim.value.byte_offset + (terminal ? 0 : 100),
            p_rows: rows,
            p_eof: terminal,
          }),
        ).toMatchObject({
          ok: true,
          value: {
            state: terminal ? "rejected" : "validating",
            problem: terminal ? problem : null,
          },
        });
      }

      const first = await readImportBatchRpc(db, w.A.admin, {
        p_batch_id: batch,
        p_after: 0,
      });

      if (!first.ok) {
        throw new Error(first.message);
      }

      expect(first.value).toMatchObject({
        state: "rejected",
        rejected: 51,
        problem,
      });
      expect(first.value.errors).toHaveLength(50);
      expect(
        first.value.errors.every((row) => row.code === "invalid_json"),
      ).toBe(true);
      expect(
        await readImportBatchRpc(db, w.A.admin, {
          p_batch_id: batch,
          p_after: 50,
        }),
      ).toMatchObject({
        ok: true,
        value: { errors: [{ row_no: 51, code: problem }] },
      });
    });

    it("rejects empty files, pages rejects 50 at a time with no payload, and pauses on reconciliation mismatch", async () => {
      const w = await world();
      await setImportsEnabled(db, true);
      await installTestOwnerStubs({ applyResult: "unchanged" });

      try {
        const emptyUpload = await issueImportUploadRpc(db, w.A.admin, {
          p_source: "empty-src",
          p_request_id: randomUUID(),
        });

        if (!emptyUpload.ok) {
          throw new Error(emptyUpload.message);
        }

        await startImportDryRunRpc(db, w.A.admin, {
          p_batch_id: emptyUpload.value.batch_id,
        });

        const emptyClaim = await claimImportChunkRpc(db, {
          p_phase: "validate",
        });

        if (!emptyClaim.ok || !emptyClaim.value) {
          throw new Error("expected empty file claim");
        }

        const emptyStage = await stageImportChunkRpc(db, {
          p_batch_id: emptyUpload.value.batch_id,
          p_attempt: emptyClaim.value.attempt,
          p_offset: 0,
          p_next: 0,
          p_rows: [],
          p_eof: true,
        });

        expect(emptyStage).toEqual({
          ok: true,
          value: { state: "rejected", cursor: 0, problem: "empty_file" },
        });

        const rejectUpload = await issueImportUploadRpc(db, w.A.admin, {
          p_source: "reject-page",
          p_request_id: randomUUID(),
        });

        if (!rejectUpload.ok) {
          throw new Error(rejectUpload.message);
        }

        const rejectBatchId = rejectUpload.value.batch_id;
        await startImportDryRunRpc(db, w.A.admin, {
          p_batch_id: rejectBatchId,
        });

        for (let chunk = 0; chunk < 3; chunk += 1) {
          const claim = await claimImportChunkRpc(db, { p_phase: "validate" });

          if (!claim.ok || !claim.value) {
            throw new Error("expected reject chunk claim");
          }

          const count = chunk < 2 ? 25 : 5;
          const startNo = chunk * 25 + 1;

          const rows: Parsed[] = Array.from({ length: count }, (_, idx) => ({
            row_no: startNo + idx,
            raw_hash: sha256Hex(`bad-row-${startNo + idx}`),
            row: null,
            code: "malformed_json",
          }));

          const res = await stageImportChunkRpc(db, {
            p_batch_id: rejectBatchId,
            p_attempt: claim.value.attempt,
            p_offset: chunk * 100,
            p_next: (chunk + 1) * 100,
            p_rows: rows,
            p_eof: chunk === 2,
          });

          expect(res.ok).toBe(true);
        }

        const page1 = await readImportBatchRpc(db, w.A.admin, {
          p_batch_id: rejectBatchId,
          p_after: 0,
        });

        if (!page1.ok) {
          throw new Error(page1.message);
        }

        expect(page1.value.state).toBe("rejected");
        expect(page1.value.rejected).toBe(55);
        expect(page1.value.errors).toHaveLength(50);
        expect(page1.value.errors[0]).toEqual({
          row_no: 1,
          code: "malformed_json",
        });
        expect(page1.value.errors[49]).toEqual({
          row_no: 50,
          code: "malformed_json",
        });
        expect("payload" in page1.value.errors[0]!).toBe(false);

        const page2 = await readImportBatchRpc(db, w.A.admin, {
          p_batch_id: rejectBatchId,
          p_after: 50,
        });

        if (!page2.ok) {
          throw new Error(page2.message);
        }

        expect(page2.value.errors).toHaveLength(5);
        expect(page2.value.errors[0]).toEqual({
          row_no: 51,
          code: "malformed_json",
        });

        const mismatchUpload = await issueImportUploadRpc(db, w.A.admin, {
          p_source: "reconcile-src",
          p_request_id: randomUUID(),
        });

        if (!mismatchUpload.ok) {
          throw new Error(mismatchUpload.message);
        }

        const mismatchId = mismatchUpload.value.batch_id;
        await startImportDryRunRpc(db, w.A.admin, { p_batch_id: mismatchId });

        const mClaim = await claimImportChunkRpc(db, { p_phase: "validate" });

        if (!mClaim.ok || !mClaim.value) {
          throw new Error("expected mismatch validate claim");
        }

        const donorRow = {
          kind: "donor" as const,
          source: "reconcile-src",
          external_id: "d-rec",
          name: "Reconcile Donor",
        };

        await stageImportChunkRpc(db, {
          p_batch_id: mismatchId,
          p_attempt: mClaim.value.attempt,
          p_offset: 0,
          p_next: 80,
          p_rows: [
            {
              row_no: 1,
              raw_hash: sha256Hex(JSON.stringify(donorRow)),
              row: donorRow,
              code: null,
            },
          ],
          p_eof: true,
        });

        const mReady = await readImportBatchRpc(db, w.A.admin, {
          p_batch_id: mismatchId,
          p_after: 0,
        });

        if (!mReady.ok || !mReady.value.digest || !mReady.value.expected) {
          throw new Error("expected ready status");
        }

        await commitImportRpc(db, w.A.admin, {
          p_batch_id: mismatchId,
          p_digest: mReady.value.digest,
          p_expected: mReady.value.expected,
          p_reason: "Commit for reconciliation check",
        });

        const mApplyClaim = await claimImportChunkRpc(db, { p_phase: "apply" });

        if (!mApplyClaim.ok || !mApplyClaim.value) {
          throw new Error("expected mismatch apply claim");
        }

        const mApply = await applyImportChunkRpc(db, {
          p_batch_id: mismatchId,
          p_attempt: mApplyClaim.value.attempt,
        });

        expect(mApply).toEqual({
          ok: true,
          value: {
            state: "paused",
            cursor: 1,
            problem: "reconciliation_mismatch",
          },
        });
      } finally {
        await restoreOwners();
      }
    });
  },
);
