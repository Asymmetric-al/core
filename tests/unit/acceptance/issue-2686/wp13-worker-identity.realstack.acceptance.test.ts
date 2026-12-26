import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type {
  FileRow,
  ImportDonorFileRow,
  ImportFundFileRow,
  ImportGiftFileRow,
  ImportWorkerFileRow,
  Status,
} from "@asym/database/types";

import {
  importClaimSchema,
  importStatusSchema,
  importTickSchema,
  importUploadSchema,
} from "../../../../packages/api/src/admin/crm/imports/contract";
import { parseImportChunk } from "../../../../packages/api/src/admin/crm/imports/parse";
import { readColumn, readRowId, readRows } from "../../../fixtures/pg-results";
import {
  asCaller,
  attempt,
  enterAs,
  inTx,
  role,
} from "../issue-2681/wp8a-rest1-harness";
import type { Attempt } from "../issue-2681/wp8a-rest1-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  addSecondAdminAssignment,
  seedImportWorld,
} from "./wp13-0-harness";
import type { ImportActor, ImportTenantFixture } from "./wp13-0-harness";

const SOURCE = "legacy-crm";

const COMMIT_REASON = "Reviewed the dry run totals with the field office";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

function worker(
  externalId: string,
  extra: Partial<ImportWorkerFileRow> = {},
): ImportWorkerFileRow {
  return {
    kind: "worker",
    source: SOURCE,
    external_id: externalId,
    legal_name: `Legal ${externalId}`,
    ...extra,
  };
}

const donor: ImportDonorFileRow = {
  kind: "donor",
  source: SOURCE,
  external_id: "giver",
  name: "Pat Giver",
  email: null,
};

const fund: ImportFundFileRow = {
  kind: "fund",
  source: SOURCE,
  external_id: "wells",
  name: "Clean water",
  restriction_class: "purpose_restricted",
};

const gift: ImportGiftFileRow = {
  kind: "gift",
  source: SOURCE,
  external_id: "gift-1",
  donor_ref: "ext:giver",
  gift_date: "2024-03-15",
  currency: "usd",
  amount: "2500",
  is_anonymous: false,
  lines: [{ kind: "fund", target_ref: "ext:wells", amount: "2500" }],
};

function accepted(result: Attempt) {
  if (!result.ok) {
    throw new Error(`${result.code} ${result.message}`);
  }

  return readColumn(result.rows[0], "r");
}

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-38: an import sets worker identity through the identity command's writer",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inWorld = (
      run: (
        side: ImportTenantFixture,
        other: ImportTenantFixture,
      ) => Promise<void>,
    ) =>
      inTx(db, async () => {
        const { A, B } = await seedImportWorld(db);
        await run(A, B);
      });

    async function asService(sql: string, params: unknown[]) {
      await role(db, null);
      await db.query(
        `SELECT set_config('request.jwt.claims', '', true),
                set_config('request.headers', '', true),
                set_config('app.current_tenant_id', '', true)`,
      );
      await role(db, "service_role");
      const result = await attempt(db, sql, params);
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id', '', true)");

      return result;
    }

    async function rowsOf(sql: string, params: unknown[]) {
      await role(db, null);

      return readRows((await db.query(sql, params)).rows);
    }

    async function claim(
      side: ImportTenantFixture,
      batchId: string,
      phase: "validate" | "apply" | "reverse",
    ) {
      return importClaimSchema.parse(
        accepted(
          await asService(
            "SELECT tenant_guard.claim_import_chunk($1, $2, $3) AS r",
            [side.tenant, phase, batchId],
          ),
        ),
      );
    }

    async function dryRun(
      side: ImportTenantFixture,
      rows: FileRow[],
    ): Promise<Status> {
      const { batch_id } = importUploadSchema.parse(
        accepted(
          await asCaller(
            db,
            side.admin,
            "SELECT public.issue_import_upload($1, $2) AS r",
            [SOURCE, randomUUID()],
          ),
        ),
      );

      accepted(
        await asCaller(
          db,
          side.admin,
          "SELECT public.start_import_dry_run($1) AS r",
          [batch_id],
        ),
      );

      const file = Buffer.from(
        rows.map((row) => `${JSON.stringify(row)}\n`).join(""),
      );

      let staged = false;

      while (!staged) {
        const lease = await claim(side, batch_id, "validate");

        const chunk = parseImportChunk(lease, {
          bytes: file.subarray(lease.byte_offset),
          eof: true,
        });

        accepted(
          await asService(
            "SELECT public.stage_import_chunk($1, $2, $3, $4, $5::jsonb, $6) AS r",
            [
              chunk.p_batch_id,
              chunk.p_attempt,
              chunk.p_offset,
              chunk.p_next,
              JSON.stringify(chunk.p_rows),
              chunk.p_eof,
            ],
          ),
        );
        staged = chunk.p_eof;
      }

      return importStatusSchema.parse(
        accepted(
          await asCaller(
            db,
            side.admin,
            "SELECT public.read_import_batch($1, 0) AS r",
            [batch_id],
          ),
        ),
      );
    }

    const commit = (actor: ImportActor, status: Status) =>
      asCaller(
        db,
        actor,
        "SELECT public.commit_import($1, $2, $3::jsonb, $4) AS r",
        [
          status.batch_id,
          status.digest,
          JSON.stringify(status.expected),
          COMMIT_REASON,
        ],
      );

    async function applyOnce(side: ImportTenantFixture, batchId: string) {
      const { attempt: lease } = await claim(side, batchId, "apply");

      return importTickSchema.parse(
        accepted(
          await asService("SELECT public.apply_import_chunk($1, $2) AS r", [
            batchId,
            lease,
          ]),
        ),
      );
    }

    async function applyAll(side: ImportTenantFixture, batchId: string) {
      let tick = await applyOnce(side, batchId);

      while (tick.state === "committing") {
        tick = await applyOnce(side, batchId);
      }

      return tick;
    }

    async function queued(side: ImportTenantFixture, rows: FileRow[]) {
      const status = await dryRun(side, rows);
      expect(status).toMatchObject({ state: "ready", rejected: 0 });
      accepted(await commit(side.admin, status));

      return status.batch_id;
    }

    async function imported(side: ImportTenantFixture, rows: FileRow[]) {
      const batchId = await queued(side, rows);
      await expect(applyAll(side, batchId)).resolves.toMatchObject({
        state: "committed",
        problem: null,
      });

      return batchId;
    }

    const identityAudit = (side: ImportTenantFixture) =>
      rowsOf(
        `SELECT x.external_id, a.user_id, a.resource_type, a.details
           FROM public.audit_logs AS a
           JOIN public.missionaries AS m ON m.party_id::text = a.resource_id
           JOIN public.external_identifiers AS x ON x.missionary_id = m.id
          WHERE a.tenant_id = $1 AND a.action = 'worker_identity_set'
          ORDER BY (a.details ->> 'import_row_no')::bigint`,
        [side.tenant],
      );

    async function letSafetyRightLapse() {
      await role(db, null);
      await db.query(
        "ALTER FUNCTION authz.assignment_capabilities(uuid) RENAME TO fixture_capabilities",
      );
      await db.query(
        `CREATE FUNCTION authz.assignment_capabilities(p_id uuid) RETURNS text[]
         LANGUAGE sql STABLE SET search_path = '' AS
         $$ SELECT CASE
              WHEN p_id::text = pg_catalog.current_setting('fixture.without_safety_right', true)
              THEN pg_catalog.array_remove(authz.fixture_capabilities(p_id), 'safety.restrict_publication')
              ELSE authz.fixture_capabilities(p_id)
            END $$`,
      );
      await db.query(
        "GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard",
      );
    }

    async function takeSafetyRight(actor: ImportActor) {
      await role(db, null);
      await db.query(
        "SELECT set_config('fixture.without_safety_right', $1, true)",
        [actor.assignment],
      );
    }

    async function writtenIn(side: ImportTenantFixture) {
      const [written] = await rowsOf(
        `SELECT (SELECT count(*)::int FROM public.parties WHERE tenant_id = $1) AS parties,
                (SELECT count(*)::int FROM private.party_restricted WHERE tenant_id = $1) AS legal_names,
                (SELECT count(*)::int FROM private.worker_pseudonym_confirmations WHERE tenant_id = $1) AS confirmations,
                (SELECT count(*)::int FROM public.missionaries WHERE tenant_id = $1) AS workers,
                (SELECT count(*)::int FROM public.external_identifiers WHERE tenant_id = $1) AS identifiers,
                (SELECT count(*)::int FROM public.audit_logs
                  WHERE tenant_id = $1 AND action = 'worker_identity_set') AS audits`,
        [side.tenant],
      );

      return written;
    }

    it("records each imported worker once, naming who confirmed the file and the batch row", () =>
      inWorld(async (side) => {
        const batch = await imported(side, [
          worker("plain"),
          worker("hidden", {
            legal_name: "Miriam Okafor",
            alias: "Desert Friend",
            security_level: "restricted",
          }),
        ]);

        const before = {
          security_level: "standard",
          security_level_source: "unreviewed_default",
          alias_set: false,
          do_not_publish: false,
        };

        const shared = {
          user_id: side.admin.user,
          resource_type: "party",
        };

        await expect(identityAudit(side)).resolves.toStrictEqual([
          {
            ...shared,
            external_id: "plain",
            details: {
              import_batch_id: batch,
              import_row_no: 1,
              assignment_id: side.admin.assignment,
              created: true,
              security_level: "standard",
              security_level_source: "unreviewed_default",
              before,
              after: before,
              alias_changed: false,
            },
          },
          {
            ...shared,
            external_id: "hidden",
            details: {
              import_batch_id: batch,
              import_row_no: 2,
              assignment_id: side.admin.assignment,
              created: true,
              security_level: "restricted",
              security_level_source: "manual",
              before,
              after: {
                security_level: "restricted",
                security_level_source: "manual",
                alias_set: true,
                do_not_publish: false,
              },
              alias_changed: true,
            },
          },
        ]);
      }));

    it("writes nothing for a worker once the confirming assignment lost the safety right", () =>
      inWorld(async (side) => {
        const batch = await queued(side, [
          worker("hidden", {
            legal_name: "Miriam Okafor",
            alias: "Desert Friend",
            security_level: "restricted",
          }),
          fund,
          donor,
        ]);

        await letSafetyRightLapse();
        await takeSafetyRight(side.admin);

        await expect(applyAll(side, batch)).resolves.toMatchObject({
          state: "paused",
          problem: "authority_revoked",
          cursor: 0,
        });
        await expect(writtenIn(side)).resolves.toStrictEqual({
          parties: 0,
          legal_names: 0,
          confirmations: 0,
          workers: 0,
          identifiers: 0,
          audits: 0,
        });
      }));

    it("asks the stored assignment again in each chunk, and records who resumed the rest", () =>
      inWorld(async (side) => {
        const other = await addSecondAdminAssignment(db, side.admin);

        const batch = await queued(
          side,
          Array.from({ length: 27 }, (_, index) => worker(`w-${index + 1}`)),
        );

        await letSafetyRightLapse();
        await takeSafetyRight(other);
        await expect(applyOnce(side, batch)).resolves.toMatchObject({
          state: "committing",
          cursor: 25,
        });

        await takeSafetyRight(side.admin);
        await expect(applyOnce(side, batch)).resolves.toMatchObject({
          state: "paused",
          problem: "authority_revoked",
          cursor: 25,
        });
        await expect(writtenIn(side)).resolves.toMatchObject({
          parties: 25,
          workers: 25,
          audits: 25,
        });

        accepted(
          await asCaller(
            db,
            side.secondAdmin,
            "SELECT public.resume_import($1, 'apply', 'Continue the import') AS r",
            [batch],
          ),
        );
        await expect(applyAll(side, batch)).resolves.toMatchObject({
          state: "committed",
        });

        const audits = await identityAudit(side);

        const by = (actor: ImportActor) => ({
          user_id: actor.user,
          details: { assignment_id: actor.assignment, import_batch_id: batch },
        });

        expect(audits).toHaveLength(27);
        expect(audits[24]).toMatchObject(by(side.admin));
        expect(audits[25]).toMatchObject(by(side.secondAdmin));
        expect(audits[26]).toMatchObject(by(side.secondAdmin));
      }));

    it("refuses to confirm a file that names workers without the safety right, and leaves it ready", () =>
      inWorld(async (side) => {
        const status = await dryRun(side, [worker("plain"), fund, donor]);
        expect(status).toMatchObject({ state: "ready", rejected: 0 });

        await letSafetyRightLapse();
        await takeSafetyRight(side.admin);

        await expect(commit(side.admin, status)).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
        await expect(
          rowsOf(
            `SELECT b.state, b.phase,
                    (SELECT count(*)::int FROM public.audit_logs AS a
                      WHERE a.resource_id = b.id::text
                        AND a.action = 'import.commit_confirmed') AS confirmations
               FROM private.import_batches AS b WHERE b.id = $1`,
            [status.batch_id],
          ),
        ).resolves.toStrictEqual([
          { state: "ready", phase: null, confirmations: 0 },
        ]);

        await expect(commit(side.secondAdmin, status)).resolves.toMatchObject({
          ok: true,
        });
      }));

    it("imports donors, funds and gifts without the safety right", () =>
      inWorld(async (side) => {
        await letSafetyRightLapse();
        await takeSafetyRight(side.admin);
        await imported(side, [fund, donor, gift]);

        await expect(
          rowsOf(
            "SELECT count(*)::int AS gifts FROM public.posted_gifts WHERE tenant_id = $1",
            [side.tenant],
          ),
        ).resolves.toStrictEqual([{ gifts: 1 }]);
      }));

    it("stores the level, the alias and the staff name that the file gives", () =>
      inWorld(async (side) => {
        const secret = { security_level: "restricted" } as const;
        await imported(side, [
          worker("reviewed", { security_level: "standard" }),
          worker("nicknamed", { alias: "Desert Friend" }),
          worker("placeholder", {
            ...secret,
            legal_name: "Grace Worker",
            alias: "Imported Worker",
          }),
          worker("shared", {
            ...secret,
            legal_name: "Miriam Okafor",
            alias: "Field Miriam",
          }),
          worker("confirmed", {
            legal_name: "Miriam Okafor",
            alias: "River Guide",
            security_level: "high_risk",
          }),
        ]);

        const stored = await rowsOf(
          `SELECT x.external_id, p.display_name, p.public_alias, p.security_level,
                  p.security_level_source, r.legal_name, c.source AS confirmed
             FROM public.parties AS p
             JOIN private.party_restricted AS r ON r.party_id = p.id
             JOIN public.missionaries AS m ON m.party_id = p.id
             JOIN public.external_identifiers AS x ON x.missionary_id = m.id
             LEFT JOIN private.worker_pseudonym_confirmations AS c ON c.party_id = p.id
             JOIN private.import_rows AS i
               ON i.batch_id = p.import_batch_id AND i.external_id = x.external_id
            WHERE p.tenant_id = $1 ORDER BY i.row_no`,
          [side.tenant],
        );

        expect(stored.map((row) => Object.values(row))).toStrictEqual([
          [
            "reviewed",
            "Imported worker",
            null,
            "standard",
            "manual",
            "Legal reviewed",
            null,
          ],
          [
            "nicknamed",
            "Desert Friend",
            "Desert Friend",
            "standard",
            "unreviewed_default",
            "Legal nicknamed",
            null,
          ],
          [
            "placeholder",
            "Imported Worker",
            "Imported Worker",
            "restricted",
            "manual",
            "Grace Worker",
            null,
          ],
          [
            "shared",
            "Field Miriam",
            "Field Miriam",
            "restricted",
            "manual",
            "Miriam Okafor",
            null,
          ],
          [
            "confirmed",
            "River Guide",
            "River Guide",
            "high_risk",
            "manual",
            "Miriam Okafor",
            "import",
          ],
        ]);
      }));

    it("still archives an untouched restricted worker when the import is reversed", () =>
      inWorld(async (side) => {
        const batch = await imported(side, [
          worker("hidden", {
            legal_name: "Miriam Okafor",
            alias: "Field Miriam",
            security_level: "restricted",
          }),
        ]);

        accepted(
          await asCaller(
            db,
            side.admin,
            "SELECT public.reverse_import($1, 'reverse', 'Wrong file') AS r",
            [batch],
          ),
        );
        const { attempt: lease } = await claim(side, batch, "reverse");
        expect(
          importTickSchema.parse(
            accepted(
              await asService(
                "SELECT public.reverse_import_chunk($1, $2) AS r",
                [batch, lease],
              ),
            ),
          ),
        ).toMatchObject({ state: "reversed", problem: null });

        await expect(
          rowsOf(
            `SELECT o.result, p.import_archived_at IS NOT NULL AS archived
               FROM private.import_outcomes AS o
               JOIN public.missionaries AS m ON m.id = o.target_id
               JOIN public.parties AS p ON p.id = m.party_id
              WHERE o.batch_id = $1 AND o.phase = 'reverse'`,
            [batch],
          ),
        ).resolves.toStrictEqual([{ result: "archived", archived: true }]);
      }));

    it("writes no worker and no audit row again for an exact repeat of the file", () =>
      inWorld(async (side) => {
        const rows = [worker("plain"), fund];
        await imported(side, rows);
        const before = await writtenIn(side);
        await imported(side, rows);

        expect(before).toMatchObject({ workers: 1, audits: 1 });
        await expect(writtenIn(side)).resolves.toStrictEqual(before);
      }));

    describe("the writer itself", () => {
      const WRITER =
        "private.write_worker_identity(uuid,uuid,uuid,uuid,text,text,text,text,text,text,text,uuid,bigint)";

      const write = (
        side: ImportTenantFixture,
        party: string,
        because: { reason?: string; batch?: string; row?: number },
      ) =>
        attempt(
          db,
          `SELECT private.write_worker_identity(
             $1, $2, $3, $4, 'Miriam Okafor', NULL, NULL, NULL, NULL, NULL, $5, $6, $7) AS r`,
          [
            side.tenant,
            side.admin.user,
            side.admin.assignment,
            party,
            because.reason ?? null,
            because.batch ?? null,
            because.row ?? null,
          ],
        );

      async function partyIn(side: ImportTenantFixture) {
        await role(db, null);

        return readRowId(
          (
            await db.query<{ id: string }>(
              "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Someone') RETURNING id",
              [side.tenant],
            )
          ).rows[0],
        );
      }

      it("is the only function that adds a legal identity, and no request may call it", async () => {
        await expect(
          rowsOf(
            `SELECT p.oid::regprocedure::text AS writer, p.prosecdef AS definer, r.rolname AS owner,
                    (SELECT array_agg(COALESCE(g.rolname, 'PUBLIC')::text ORDER BY g.rolname)
                       FROM pg_catalog.aclexplode(p.proacl) AS a
                       LEFT JOIN pg_catalog.pg_roles AS g ON g.oid = a.grantee) AS callers
               FROM pg_catalog.pg_proc AS p
               JOIN pg_catalog.pg_roles AS r ON r.oid = p.proowner
              WHERE p.prosrc ~* 'insert[[:space:]]+into[[:space:]]+private[.]party_restricted'`,
            [],
          ),
        ).resolves.toStrictEqual([
          {
            writer: WRITER,
            definer: false,
            owner: "postgres",
            callers: ["postgres", "tenant_guard"],
          },
        ]);
      });

      it("refuses another organization's Party and a transaction that did not enter the organization", () =>
        inWorld(async (side, other) => {
          const foreign = await partyIn(other);
          const own = await partyIn(side);
          const reason = "Field office confirmed";

          await enterAs(db, "tenant_guard", side.tenant);
          await expect(write(side, foreign, { reason })).resolves.toMatchObject(
            { code: "P0002" },
          );
          await role(db, null);
          await expect(write(side, foreign, { reason })).resolves.toMatchObject(
            { code: "P0002" },
          );

          await enterAs(db, "tenant_guard", other.tenant);
          await expect(write(side, own, { reason })).resolves.toMatchObject({
            code: "42501",
          });
          await expect(writtenIn(side)).resolves.toMatchObject({
            legal_names: 0,
            audits: 0,
          });
        }));

      it("needs a reason, or an import batch together with its row", () =>
        inWorld(async (side) => {
          const party = await partyIn(side);
          const batch = randomUUID();
          await enterAs(db, "tenant_guard", side.tenant);

          for (const because of [
            {},
            { reason: "  " },
            { batch },
            { row: 1 },
            { reason: "Known", row: 1 },
            { reason: "Known", batch, row: 1 },
          ]) {
            await expect(write(side, party, because)).resolves.toMatchObject({
              code: "22023",
            });
          }

          await expect(
            write(side, party, { reason: "Known" }),
          ).resolves.toMatchObject({ ok: true });
        }));
    });
  },
);
