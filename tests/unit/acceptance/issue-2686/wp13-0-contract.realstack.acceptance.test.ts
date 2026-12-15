import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  addSecondAdminAssignment,
  callAsActor,
  callAsAnon,
  callAsService,
  chainImportDigest,
  deactivateTestBatches,
  demoteAssignment,
  resetRole,
  revokeAssignment,
  seedImportWorld,
  setImportsEnabled,
  sha256Hex,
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

    beforeAll(async () => {
      await db.connect();
    });

    afterEach(async () => {
      await resetRole(db).catch(() => undefined);
      await deactivateTestBatches(db, createdTenants).catch(() => undefined);
      await setImportsEnabled(db, false).catch(() => undefined);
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
        v_kind TEXT := p_input->>'kind';
        v_external_id TEXT := p_input->>'external_id';
        v_row_hash TEXT := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_input::text, 'UTF8')), 'hex');
      BEGIN
        IF p_input ? 'force_reject' THEN
          RETURN pg_catalog.jsonb_build_object(
            'kind', NULL,
            'external_id', NULL,
            'payload', NULL,
            'row_hash', v_row_hash,
            'code', p_input->>'force_reject'
          );
        END IF;

        RETURN pg_catalog.jsonb_build_object(
          'kind', v_kind,
          'external_id', v_external_id,
          'payload', p_input || pg_catalog.jsonb_build_object('id', COALESCE(p_input->>'id', gen_random_uuid()::text)),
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

    async function restoreRaisingStubs() {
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
      BEGIN
        RAISE EXCEPTION 'validate_import_row_not_implemented' USING ERRCODE = '0A000';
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
      BEGIN
        RAISE EXCEPTION 'apply_import_person_or_fund_not_implemented' USING ERRCODE = '0A000';
      END;
      $fn$;
      ALTER FUNCTION tenant_guard.apply_import_person_or_fund(UUID, UUID, BIGINT) OWNER TO postgres;
      REVOKE ALL ON FUNCTION tenant_guard.apply_import_person_or_fund(UUID, UUID, BIGINT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
      GRANT EXECUTE ON FUNCTION tenant_guard.apply_import_person_or_fund(UUID, UUID, BIGINT) TO tenant_guard;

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
      BEGIN
        RAISE EXCEPTION 'archive_import_person_not_implemented' USING ERRCODE = '0A000';
      END;
      $fn$;
      ALTER FUNCTION tenant_guard.archive_import_person(UUID, UUID, BIGINT) OWNER TO postgres;
      REVOKE ALL ON FUNCTION tenant_guard.archive_import_person(UUID, UUID, BIGINT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
      GRANT EXECUTE ON FUNCTION tenant_guard.archive_import_person(UUID, UUID, BIGINT) TO tenant_guard;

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
      BEGIN
        RAISE EXCEPTION 'post_import_gift_not_implemented' USING ERRCODE = '0A000';
      END;
      $fn$;
      ALTER FUNCTION tenant_guard.post_import_gift(UUID, UUID, BIGINT) OWNER TO postgres;
      REVOKE ALL ON FUNCTION tenant_guard.post_import_gift(UUID, UUID, BIGINT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
      GRANT EXECUTE ON FUNCTION tenant_guard.post_import_gift(UUID, UUID, BIGINT) TO tenant_guard;
    `);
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

      const serviceDiscovery = await callAsService(
        db,
        "SELECT id, tenant_id, phase, state, lease_until, next_at FROM private.import_batches LIMIT 1",
      );

      expect(serviceDiscovery.ok).toBe(true);

      const serviceSecretCol = await callAsService(
        db,
        "SELECT object_key FROM private.import_batches LIMIT 1",
      );

      expect(serviceSecretCol.ok).toBe(false);
      expect(serviceSecretCol.code).toBe("42501");

      const serviceRows = await callAsService(
        db,
        "SELECT count(*) FROM private.import_rows",
      );

      expect(serviceRows.ok).toBe(false);
      expect(serviceRows.code).toBe("42501");
    });

    it("gates starts on tenant_guard.import_enabled() defaulting to false and installs raising owner stubs", async () => {
      const w = await world();

      const disabledIssue = await callAsActor(
        db,
        w.A.admin,
        "SELECT public.issue_import_upload($1, $2) AS r",
        ["sitestacker-1", randomUUID()],
      );

      expect(disabledIssue.ok).toBe(false);
      expect(disabledIssue.code).toBe("0A000");

      await setImportsEnabled(db, true);

      const issued = await callAsActor<{
        r: { batch_id: string; object_key: string };
      }>(db, w.A.admin, "SELECT public.issue_import_upload($1, $2) AS r", [
        "sitestacker-1",
        randomUUID(),
      ]);

      expect(issued.ok).toBe(true);

      if (!issued.ok) {
        throw new Error(issued.message);
      }

      const batchId = issued.rows[0]!.r.batch_id;

      const started = await callAsActor(
        db,
        w.A.admin,
        "SELECT public.start_import_dry_run($1) AS r",
        [batchId],
      );

      expect(started.ok).toBe(true);

      const claimed = await callAsService<{
        r: { batch_id: string; attempt: number } | null;
      }>(db, "SELECT public.claim_import_chunk($1) AS r", ["validate"]);

      expect(claimed.ok).toBe(true);

      if (!claimed.ok) {
        throw new Error(claimed.message);
      }

      expect(claimed.rows[0]!.r?.batch_id).toBe(batchId);

      const rawRow = {
        kind: "donor",
        source: "sitestacker-1",
        external_id: "d-1",
        name: "Ada",
      };

      const stageWithRaisingStub = await callAsService(
        db,
        "SELECT public.stage_import_chunk($1, $2, $3, $4, $5::jsonb, $6) AS r",
        [
          batchId,
          claimed.rows[0]!.r!.attempt,
          0,
          40,
          JSON.stringify([
            {
              row_no: 1,
              raw_hash: sha256Hex(JSON.stringify(rawRow)),
              row: rawRow,
              code: null,
            },
          ]),
          true,
        ],
      );

      expect(stageWithRaisingStub.ok).toBe(false);
      expect(stageWithRaisingStub.code).toBe("0A000");
      expect(stageWithRaisingStub.message).toContain(
        "validate_import_row_not_implemented",
      );
    });

    it("proves 'The other tenant' and 'A dry-run command': foreign batches are refused identically to unknown batches and non-admins are refused", async () => {
      const w = await world();
      await setImportsEnabled(db, true);

      const reqId = randomUUID();

      const financeDenied = await callAsActor(
        db,
        w.A.finance,
        "SELECT public.issue_import_upload($1, $2) AS r",
        ["legacy-src", reqId],
      );

      expect(financeDenied.ok).toBe(false);
      expect(financeDenied.code).toBe("42501");

      const donorDenied = await callAsActor(
        db,
        w.A.donor,
        "SELECT public.issue_import_upload($1, $2) AS r",
        ["legacy-src", reqId],
      );

      expect(donorDenied.ok).toBe(false);
      expect(donorDenied.code).toBe("42501");

      const missingAssignment = await callAsActor(
        db,
        w.A.admin,
        "SELECT public.issue_import_upload($1, $2) AS r",
        ["legacy-src", reqId],
        { "x-asym-tenant": w.A.tenant },
      );

      expect(missingAssignment.ok).toBe(false);
      expect(missingAssignment.code).toBe("42501");

      const issued = await callAsActor<{
        r: { batch_id: string; object_key: string };
      }>(db, w.A.admin, "SELECT public.issue_import_upload($1, $2) AS r", [
        "legacy-src",
        reqId,
      ]);

      expect(issued.ok).toBe(true);

      if (!issued.ok) {
        throw new Error(issued.message);
      }

      const upload = issued.rows[0]!.r;
      expect(upload.object_key).toBe(
        `${w.A.tenant}/${upload.batch_id}/input.ndjson`,
      );

      const replay = await callAsActor<{
        r: { batch_id: string; object_key: string };
      }>(db, w.A.admin, "SELECT public.issue_import_upload($1, $2) AS r", [
        "legacy-src",
        reqId,
      ]);

      expect(replay.ok).toBe(true);

      if (!replay.ok) {
        throw new Error(replay.message);
      }

      expect(replay.rows[0]!.r).toEqual(upload);

      const wrongSourceReplay = await callAsActor(
        db,
        w.A.admin,
        "SELECT public.issue_import_upload($1, $2) AS r",
        ["other-src", reqId],
      );

      expect(wrongSourceReplay.ok).toBe(false);
      expect(wrongSourceReplay.code).toBe("23505");

      const otherAdminReplay = await callAsActor(
        db,
        w.A.secondAdmin,
        "SELECT public.issue_import_upload($1, $2) AS r",
        ["legacy-src", reqId],
      );

      expect(otherAdminReplay.ok).toBe(false);
      expect(otherAdminReplay.code).toBe("23505");

      const unknownId = randomUUID();

      const expectedSummary = {
        counts: { worker: 0, fund: 0, donor: 0, gift: 0 },
        totals: {},
        created: 0,
        unchanged: 0,
      };

      const checks: [string, unknown[], unknown[]][] = [
        [
          "SELECT public.read_import_batch($1, $2) AS r",
          [upload.batch_id, 0],
          [unknownId, 0],
        ],
        [
          "SELECT public.start_import_dry_run($1) AS r",
          [upload.batch_id],
          [unknownId],
        ],
        [
          "SELECT public.commit_import($1, $2, $3::jsonb, $4) AS r",
          [
            upload.batch_id,
            "0".repeat(64),
            JSON.stringify(expectedSummary),
            "go",
          ],
          [unknownId, "0".repeat(64), JSON.stringify(expectedSummary), "go"],
        ],
        [
          "SELECT public.reverse_import($1, $2) AS r",
          [upload.batch_id, "undo"],
          [unknownId, "undo"],
        ],
        [
          "SELECT public.resume_import($1, $2, $3) AS r",
          [upload.batch_id, "validate", "resume"],
          [unknownId, "validate", "resume"],
        ],
      ];

      for (const [sql, foreignParams, unknownParams] of checks) {
        const foreignRes = await callAsActor(db, w.B.admin, sql, foreignParams);
        const unknownRes = await callAsActor(db, w.B.admin, sql, unknownParams);
        expect(foreignRes.ok).toBe(false);
        expect(unknownRes.ok).toBe(false);

        if (!foreignRes.ok && !unknownRes.ok) {
          expect(foreignRes.code).toBe("P0002");
          expect(foreignRes.code).toBe(unknownRes.code);
          expect(foreignRes.message).toBe(unknownRes.message);
        }
      }

      const dryRunStarted = await callAsActor<{
        r: { state: string; phase: string | null };
      }>(db, w.A.admin, "SELECT public.start_import_dry_run($1) AS r", [
        upload.batch_id,
      ]);

      expect(dryRunStarted.ok).toBe(true);

      if (!dryRunStarted.ok) {
        throw new Error(dryRunStarted.message);
      }

      expect(dryRunStarted.rows[0]!.r.state).toBe("validating");
      expect(dryRunStarted.rows[0]!.r.phase).toBe("validate");

      const replayAfterStart = await callAsActor(
        db,
        w.A.admin,
        "SELECT public.issue_import_upload($1, $2) AS r",
        ["legacy-src", reqId],
      );

      expect(replayAfterStart.ok).toBe(false);
      expect(replayAfterStart.code).toBe("23505");
    });

    it("proves 'Revoking the administrator' during dry run pauses with nothing further staged and allows a second admin to resume", async () => {
      const w = await world();
      await setImportsEnabled(db, true);
      await installTestOwnerStubs();

      try {
        const issued = await callAsActor<{ r: { batch_id: string } }>(
          db,
          w.A.admin,
          "SELECT public.issue_import_upload($1, $2) AS r",
          ["rev-dry", randomUUID()],
        );

        expect(issued.ok).toBe(true);

        if (!issued.ok) {
          throw new Error(issued.message);
        }

        const batchId = issued.rows[0]!.r.batch_id;

        const started = await callAsActor(
          db,
          w.A.admin,
          "SELECT public.start_import_dry_run($1) AS r",
          [batchId],
        );

        expect(started.ok).toBe(true);

        const claim1 = await callAsService<{
          r: {
            batch_id: string;
            attempt: number;
            byte_offset: number;
            object_key: string | null;
            cursor: number;
          } | null;
        }>(db, "SELECT public.claim_import_chunk($1) AS r", ["validate"]);

        expect(claim1.ok).toBe(true);

        if (!claim1.ok || !claim1.rows[0]!.r) {
          throw new Error("expected claim 1");
        }

        expect(claim1.rows[0]!.r.object_key).toBe(
          `${w.A.tenant}/${batchId}/input.ndjson`,
        );

        const row1 = {
          kind: "donor",
          source: "rev-dry",
          external_id: "d-1",
          name: "First Donor",
          id: randomUUID(),
        };

        const stage1 = await callAsService<{
          r: { state: string; cursor: number; problem: string | null };
        }>(
          db,
          "SELECT public.stage_import_chunk($1, $2, $3, $4, $5::jsonb, $6) AS r",
          [
            batchId,
            claim1.rows[0]!.r.attempt,
            0,
            100,
            JSON.stringify([
              {
                row_no: 1,
                raw_hash: sha256Hex(JSON.stringify(row1)),
                row: row1,
                code: null,
              },
            ]),
            false,
          ],
        );

        expect(stage1.ok).toBe(true);

        if (!stage1.ok) {
          throw new Error(stage1.message);
        }

        expect(stage1.rows[0]!.r).toEqual({
          state: "validating",
          cursor: 1,
          problem: null,
        });

        const claim2 = await callAsService<{
          r: { batch_id: string; attempt: number; byte_offset: number } | null;
        }>(db, "SELECT public.claim_import_chunk($1) AS r", ["validate"]);

        expect(claim2.ok).toBe(true);

        if (!claim2.ok || !claim2.rows[0]!.r) {
          throw new Error("expected claim 2");
        }

        const staleAttempt = claim2.rows[0]!.r.attempt;
        await addSecondAdminAssignment(db, w.A.admin, "development");
        await revokeAssignment(db, w.A.admin.assignment);

        const row2 = {
          kind: "donor",
          source: "rev-dry",
          external_id: "d-2",
          name: "Second Donor",
          id: randomUUID(),
        };

        const stageAfterRevoke = await callAsService<{
          r: { state: string; cursor: number; problem: string | null };
        }>(
          db,
          "SELECT public.stage_import_chunk($1, $2, $3, $4, $5::jsonb, $6) AS r",
          [
            batchId,
            staleAttempt,
            100,
            200,
            JSON.stringify([
              {
                row_no: 2,
                raw_hash: sha256Hex(JSON.stringify(row2)),
                row: row2,
                code: null,
              },
            ]),
            true,
          ],
        );

        expect(stageAfterRevoke.ok).toBe(true);

        if (!stageAfterRevoke.ok) {
          throw new Error(stageAfterRevoke.message);
        }

        expect(stageAfterRevoke.rows[0]!.r).toEqual({
          state: "paused",
          cursor: 1,
          problem: "authority_revoked",
        });

        const rowCount = await db.query(
          "SELECT count(*)::int AS n FROM private.import_rows WHERE tenant_id = $1 AND batch_id = $2",
          [w.A.tenant, batchId],
        );

        expect(rowCount.rows[0]!.n).toBe(1);

        const wrongPhaseResume = await callAsActor(
          db,
          w.A.secondAdmin,
          "SELECT public.resume_import($1, $2, $3) AS r",
          [batchId, "apply", "Wrong phase"],
        );

        expect(wrongPhaseResume.ok).toBe(false);
        expect(wrongPhaseResume.code).toBe("55000");

        const resumed = await callAsActor<{
          r: { state: string; phase: string | null; cursor: number };
        }>(
          db,
          w.A.secondAdmin,
          "SELECT public.resume_import($1, $2, $3) AS r",
          [batchId, "validate", "Second admin continuing dry run"],
        );

        expect(resumed.ok).toBe(true);

        if (!resumed.ok) {
          throw new Error(resumed.message);
        }

        expect(resumed.rows[0]!.r.state).toBe("validating");
        expect(resumed.rows[0]!.r.phase).toBe("validate");
        expect(resumed.rows[0]!.r.cursor).toBe(1);

        const staleAttemptAfterResume = await callAsService(
          db,
          "SELECT public.stage_import_chunk($1, $2, $3, $4, $5::jsonb, $6) AS r",
          [
            batchId,
            staleAttempt,
            100,
            200,
            JSON.stringify([
              {
                row_no: 2,
                raw_hash: sha256Hex(JSON.stringify(row2)),
                row: row2,
                code: null,
              },
            ]),
            true,
          ],
        );

        expect(staleAttemptAfterResume.ok).toBe(false);
        expect(staleAttemptAfterResume.code).toBe("40001");

        const claim3 = await callAsService<{
          r: { batch_id: string; attempt: number; byte_offset: number } | null;
        }>(db, "SELECT public.claim_import_chunk($1) AS r", ["validate"]);

        expect(claim3.ok).toBe(true);

        if (!claim3.ok || !claim3.rows[0]!.r) {
          throw new Error("expected claim 3");
        }

        expect(claim3.rows[0]!.r.byte_offset).toBe(100);

        const stageFinal = await callAsService<{
          r: { state: string; cursor: number; problem: string | null };
        }>(
          db,
          "SELECT public.stage_import_chunk($1, $2, $3, $4, $5::jsonb, $6) AS r",
          [
            batchId,
            claim3.rows[0]!.r.attempt,
            100,
            200,
            JSON.stringify([
              {
                row_no: 2,
                raw_hash: sha256Hex(JSON.stringify(row2)),
                row: row2,
                code: null,
              },
            ]),
            true,
          ],
        );

        expect(stageFinal.ok).toBe(true);

        if (!stageFinal.ok) {
          throw new Error(stageFinal.message);
        }

        expect(stageFinal.rows[0]!.r).toEqual({
          state: "ready",
          cursor: 2,
          problem: null,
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

        const status = await callAsActor<{
          r: { digest: string; expected: unknown; state: string };
        }>(
          db,
          w.A.secondAdmin,
          "SELECT public.read_import_batch($1, $2) AS r",
          [batchId, 0],
        );

        expect(status.ok).toBe(true);

        if (!status.ok) {
          throw new Error(status.message);
        }

        expect(status.rows[0]!.r.digest).toBe(expectedDigest);
        expect(status.rows[0]!.r.expected).toEqual({
          counts: { worker: 0, fund: 0, donor: 2, gift: 0 },
          totals: {},
          created: 2,
          unchanged: 0,
        });
      } finally {
        await restoreRaisingStubs();
      }
    });

    it("proves 'Revoking the committing administrator' pauses between chunks, ignores another assignment of the same person, and lets a second admin resume to committed", async () => {
      const w = await world();
      await setImportsEnabled(db, true);
      await installTestOwnerStubs();

      try {
        const issued = await callAsActor<{ r: { batch_id: string } }>(
          db,
          w.A.admin,
          "SELECT public.issue_import_upload($1, $2) AS r",
          ["rev-commit", randomUUID()],
        );

        if (!issued.ok) {
          throw new Error(issued.message);
        }

        const batchId = issued.rows[0]!.r.batch_id;
        await callAsActor(
          db,
          w.A.admin,
          "SELECT public.start_import_dry_run($1) AS r",
          [batchId],
        );

        const vClaim = await callAsService<{ r: { attempt: number } | null }>(
          db,
          "SELECT public.claim_import_chunk($1) AS r",
          ["validate"],
        );

        if (!vClaim.ok || !vClaim.rows[0]!.r) {
          throw new Error("expected validate claim");
        }

        const donorRow = {
          kind: "donor",
          source: "rev-commit",
          external_id: "d-10",
          name: "Grace",
          id: randomUUID(),
        };

        const giftRow = {
          kind: "gift",
          source: "rev-commit",
          external_id: "g-10",
          donor_ref: "ext:d-10",
          gift_date: "2026-01-15",
          currency: "usd",
          amount: "5000",
          is_anonymous: false,
          legal_entity_id: w.A.entity,
          lines: [],
          id: randomUUID(),
        };

        const staged = await callAsService<{ r: { state: string } }>(
          db,
          "SELECT public.stage_import_chunk($1, $2, $3, $4, $5::jsonb, $6) AS r",
          [
            batchId,
            vClaim.rows[0]!.r.attempt,
            0,
            250,
            JSON.stringify([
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
            ]),
            true,
          ],
        );

        expect(staged.ok).toBe(true);

        if (!staged.ok) {
          throw new Error(staged.message);
        }

        expect(staged.rows[0]!.r.state).toBe("ready");

        const readyStatus = await callAsActor<{
          r: { digest: string; expected: Record<string, unknown> };
        }>(db, w.A.admin, "SELECT public.read_import_batch($1, $2) AS r", [
          batchId,
          0,
        ]);

        if (!readyStatus.ok) {
          throw new Error(readyStatus.message);
        }

        const { digest, expected } = readyStatus.rows[0]!.r;

        const wrongDigest = await callAsActor(
          db,
          w.A.admin,
          "SELECT public.commit_import($1, $2, $3::jsonb, $4) AS r",
          [batchId, "f".repeat(64), JSON.stringify(expected), "Confirm"],
        );

        expect(wrongDigest.ok).toBe(false);
        expect(wrongDigest.code).toBe("40001");

        const blankReason = await callAsActor(
          db,
          w.A.admin,
          "SELECT public.commit_import($1, $2, $3::jsonb, $4) AS r",
          [batchId, digest, JSON.stringify(expected), "   \t\n "],
        );

        expect(blankReason.ok).toBe(false);
        expect(blankReason.code).toBe("22023");

        const committedStart = await callAsActor<{
          r: { state: string; phase: string | null; cursor: number };
        }>(
          db,
          w.A.admin,
          "SELECT public.commit_import($1, $2, $3::jsonb, $4) AS r",
          [batchId, digest, JSON.stringify(expected), "Approved first import"],
        );

        expect(committedStart.ok).toBe(true);

        if (!committedStart.ok) {
          throw new Error(committedStart.message);
        }

        expect(committedStart.rows[0]!.r.state).toBe("committing");
        expect(committedStart.rows[0]!.r.cursor).toBe(0);

        const aClaim1 = await callAsService<{
          r: {
            batch_id: string;
            attempt: number;
            object_key: string | null;
          } | null;
        }>(db, "SELECT public.claim_import_chunk($1) AS r", ["apply"]);

        expect(aClaim1.ok).toBe(true);

        if (!aClaim1.ok || !aClaim1.rows[0]!.r) {
          throw new Error("expected apply claim 1");
        }

        expect(aClaim1.rows[0]!.r.object_key).toBeNull();

        const apply1 = await callAsService<{
          r: { state: string; cursor: number; problem: string | null };
        }>(db, "SELECT public.apply_import_chunk($1, $2) AS r", [
          batchId,
          aClaim1.rows[0]!.r.attempt,
        ]);

        expect(apply1.ok).toBe(true);

        if (!apply1.ok) {
          throw new Error(apply1.message);
        }

        expect(apply1.rows[0]!.r).toEqual({
          state: "committing",
          cursor: 1,
          problem: null,
        });

        await addSecondAdminAssignment(db, w.A.admin, "hr");
        await demoteAssignment(db, w.A.admin.assignment);

        const aClaimAfterDemote = await callAsService<{ r: unknown }>(
          db,
          "SELECT public.claim_import_chunk($1) AS r",
          ["apply"],
        );

        expect(aClaimAfterDemote.ok).toBe(true);

        if (!aClaimAfterDemote.ok) {
          throw new Error(aClaimAfterDemote.message);
        }

        expect(aClaimAfterDemote.rows[0]!.r).toBeNull();

        const pausedStatus = await callAsActor<{
          r: {
            state: string;
            phase: string | null;
            cursor: number;
            problem: string | null;
          };
        }>(
          db,
          w.A.secondAdmin,
          "SELECT public.read_import_batch($1, $2) AS r",
          [batchId, 0],
        );

        expect(pausedStatus.ok).toBe(true);

        if (!pausedStatus.ok) {
          throw new Error(pausedStatus.message);
        }

        expect(pausedStatus.rows[0]!.r.state).toBe("paused");
        expect(pausedStatus.rows[0]!.r.phase).toBe("apply");
        expect(pausedStatus.rows[0]!.r.cursor).toBe(1);
        expect(pausedStatus.rows[0]!.r.problem).toBe("authority_revoked");

        const outcomesBeforeResume = await db.query(
          "SELECT count(*)::int AS n FROM private.import_outcomes WHERE tenant_id = $1 AND batch_id = $2",
          [w.A.tenant, batchId],
        );

        expect(outcomesBeforeResume.rows[0]!.n).toBe(1);

        const resumed = await callAsActor<{ r: { state: string } }>(
          db,
          w.A.secondAdmin,
          "SELECT public.resume_import($1, $2, $3) AS r",
          [batchId, "apply", "Second admin resumes commit"],
        );

        expect(resumed.ok).toBe(true);

        const aClaim2 = await callAsService<{ r: { attempt: number } | null }>(
          db,
          "SELECT public.claim_import_chunk($1) AS r",
          ["apply"],
        );

        if (!aClaim2.ok || !aClaim2.rows[0]!.r) {
          throw new Error("expected apply claim 2");
        }

        const apply2 = await callAsService<{
          r: { state: string; cursor: number; problem: string | null };
        }>(db, "SELECT public.apply_import_chunk($1, $2) AS r", [
          batchId,
          aClaim2.rows[0]!.r.attempt,
        ]);

        expect(apply2.ok).toBe(true);

        if (!apply2.ok) {
          throw new Error(apply2.message);
        }

        expect(apply2.rows[0]!.r).toEqual({
          state: "committed",
          cursor: 2,
          problem: null,
        });

        const finalStatus = await callAsActor<{
          r: {
            state: string;
            reverse_until: string | null;
            actual: Record<string, unknown>;
          };
        }>(
          db,
          w.A.secondAdmin,
          "SELECT public.read_import_batch($1, $2) AS r",
          [batchId, 0],
        );

        expect(finalStatus.ok).toBe(true);

        if (!finalStatus.ok) {
          throw new Error(finalStatus.message);
        }

        expect(finalStatus.rows[0]!.r.state).toBe("committed");
        expect(finalStatus.rows[0]!.r.reverse_until).toBeTruthy();
        expect(finalStatus.rows[0]!.r.actual).toEqual(expected);
      } finally {
        await restoreRaisingStubs();
      }
    });

    it("enforces import_rows immutability, lease loss pause after 5 consecutive expiries, per-tenant commit serialization, and reversal window", async () => {
      const w = await world();
      await setImportsEnabled(db, true);
      await installTestOwnerStubs();

      try {
        const issued = await callAsActor<{ r: { batch_id: string } }>(
          db,
          w.A.admin,
          "SELECT public.issue_import_upload($1, $2) AS r",
          ["laws-src", randomUUID()],
        );

        if (!issued.ok) {
          throw new Error(issued.message);
        }

        const batchId = issued.rows[0]!.r.batch_id;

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

        await callAsActor(
          db,
          w.A.admin,
          "SELECT public.start_import_dry_run($1) AS r",
          [batchId],
        );

        for (let loss = 0; loss < 5; loss += 1) {
          const c = await callAsService<{ r: { batch_id: string } | null }>(
            db,
            "SELECT public.claim_import_chunk($1) AS r",
            ["validate"],
          );

          expect(c.ok).toBe(true);

          if (!c.ok) {
            throw new Error(c.message);
          }

          expect(c.rows[0]!.r?.batch_id).toBe(batchId);
          await db.query(
            "UPDATE private.import_batches SET lease_until = clock_timestamp() - INTERVAL '5 seconds', next_at = clock_timestamp() - INTERVAL '5 seconds' WHERE id = $1",
            [batchId],
          );
        }

        const sixthClaim = await callAsService<{ r: unknown }>(
          db,
          "SELECT public.claim_import_chunk($1) AS r",
          ["validate"],
        );

        expect(sixthClaim.ok).toBe(true);

        if (!sixthClaim.ok) {
          throw new Error(sixthClaim.message);
        }

        expect(sixthClaim.rows[0]!.r).toBeNull();

        const pausedByLosses = await callAsActor<{
          r: { state: string; problem: string | null };
        }>(db, w.A.admin, "SELECT public.read_import_batch($1, $2) AS r", [
          batchId,
          0,
        ]);

        expect(pausedByLosses.ok).toBe(true);

        if (!pausedByLosses.ok) {
          throw new Error(pausedByLosses.message);
        }

        expect(pausedByLosses.rows[0]!.r.state).toBe("paused");
        expect(pausedByLosses.rows[0]!.r.problem).toBe("lease_losses_exceeded");

        await callAsActor(
          db,
          w.A.admin,
          "SELECT public.resume_import($1, $2, $3) AS r",
          [batchId, "validate", "Resume after transient losses"],
        );

        const claimReady = await callAsService<{
          r: { attempt: number } | null;
        }>(db, "SELECT public.claim_import_chunk($1) AS r", ["validate"]);

        if (!claimReady.ok || !claimReady.rows[0]!.r) {
          throw new Error("expected claim after resume");
        }

        const donorId = randomUUID();

        const donorRow = {
          kind: "donor",
          source: "laws-src",
          external_id: "d-ok",
          name: "Valid Donor",
          id: donorId,
        };

        await callAsService(
          db,
          "SELECT public.stage_import_chunk($1, $2, $3, $4, $5::jsonb, $6) AS r",
          [
            batchId,
            claimReady.rows[0]!.r.attempt,
            0,
            90,
            JSON.stringify([
              {
                row_no: 1,
                raw_hash: sha256Hex(JSON.stringify(donorRow)),
                row: donorRow,
                code: null,
              },
            ]),
            true,
          ],
        );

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

        const ready = await callAsActor<{
          r: { digest: string; expected: Record<string, unknown> };
        }>(db, w.A.admin, "SELECT public.read_import_batch($1, $2) AS r", [
          batchId,
          0,
        ]);

        if (!ready.ok) {
          throw new Error(ready.message);
        }

        await callAsActor(
          db,
          w.A.admin,
          "SELECT public.commit_import($1, $2, $3::jsonb, $4) AS r",
          [
            batchId,
            ready.rows[0]!.r.digest,
            JSON.stringify(ready.rows[0]!.r.expected),
            "Commit batch 1",
          ],
        );

        const issued2 = await callAsActor<{ r: { batch_id: string } }>(
          db,
          w.A.admin,
          "SELECT public.issue_import_upload($1, $2) AS r",
          ["laws-src-2", randomUUID()],
        );

        if (!issued2.ok) {
          throw new Error(issued2.message);
        }

        const batch2Id = issued2.rows[0]!.r.batch_id;
        await db.query(
          `UPDATE private.import_batches
            SET state = 'ready', phase = NULL, digest = $2, expected = $3::jsonb, rejected = 0
          WHERE id = $1`,
          [
            batch2Id,
            ready.rows[0]!.r.digest,
            JSON.stringify(ready.rows[0]!.r.expected),
          ],
        );

        const secondCommitWhileFirstActive = await callAsActor(
          db,
          w.A.admin,
          "SELECT public.commit_import($1, $2, $3::jsonb, $4) AS r",
          [
            batch2Id,
            ready.rows[0]!.r.digest,
            JSON.stringify(ready.rows[0]!.r.expected),
            "Serialized second commit",
          ],
        );

        expect(secondCommitWhileFirstActive.ok).toBe(false);
        expect(secondCommitWhileFirstActive.code).toBe("23505");

        const applyClaim = await callAsService<{
          r: { attempt: number } | null;
        }>(db, "SELECT public.claim_import_chunk($1) AS r", ["apply"]);

        if (!applyClaim.ok || !applyClaim.rows[0]!.r) {
          throw new Error("expected apply claim");
        }

        const applyDone = await callAsService<{ r: { state: string } }>(
          db,
          "SELECT public.apply_import_chunk($1, $2) AS r",
          [batchId, applyClaim.rows[0]!.r.attempt],
        );

        expect(applyDone.ok).toBe(true);

        if (!applyDone.ok) {
          throw new Error(applyDone.message);
        }

        expect(applyDone.rows[0]!.r.state).toBe("committed");

        const partyId = randomUUID();
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Valid Donor')",
          [partyId, w.A.tenant],
        );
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

        const reversedStart = await callAsActor<{
          r: { state: string; phase: string | null; cursor: number };
        }>(db, w.A.admin, "SELECT public.reverse_import($1, $2) AS r", [
          batchId,
          "Reverse mistaken batch",
        ]);

        expect(reversedStart.ok).toBe(true);

        if (!reversedStart.ok) {
          throw new Error(reversedStart.message);
        }

        expect(reversedStart.rows[0]!.r.state).toBe("reversing");
        expect(reversedStart.rows[0]!.r.cursor).toBe(0);

        await db.query(
          "UPDATE private.import_batches SET reverse_until = clock_timestamp() - INTERVAL '1 day' WHERE id = $1",
          [batchId],
        );

        const revClaim = await callAsService<{ r: { attempt: number } | null }>(
          db,
          "SELECT public.claim_import_chunk($1) AS r",
          ["reverse"],
        );

        if (!revClaim.ok || !revClaim.rows[0]!.r) {
          throw new Error("expected reverse claim");
        }

        const revDone = await callAsService<{
          r: { state: string; cursor: number };
        }>(db, "SELECT public.reverse_import_chunk($1, $2) AS r", [
          batchId,
          revClaim.rows[0]!.r.attempt,
        ]);

        expect(revDone.ok).toBe(true);

        if (!revDone.ok) {
          throw new Error(revDone.message);
        }

        expect(revDone.rows[0]!.r).toEqual({
          state: "reversed",
          cursor: 1,
          problem: null,
        });

        const reverseTwice = await callAsActor(
          db,
          w.A.admin,
          "SELECT public.reverse_import($1, $2) AS r",
          [batchId, "Second reverse attempt"],
        );

        expect(reverseTwice.ok).toBe(false);
        expect(reverseTwice.code).toBe("55000");
      } finally {
        await restoreRaisingStubs();
      }
    });
  },
);
