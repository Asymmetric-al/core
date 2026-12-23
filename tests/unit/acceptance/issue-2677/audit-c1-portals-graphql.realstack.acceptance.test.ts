import { readPgFailure } from "../issue-2678/harness";
import type { JsonObject, Tables } from "@asym/database/types";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { mapContributionAdjustmentRow } from "../../../../packages/api/src/admin/contribution-shared/effective-values";
import { toWorkerLegacyGift } from "../../../../packages/api/src/shared/effective-legacy-gifts";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { fixtureSessionId } from "../shared/provider-session";
import {
  readRequiredRow,
  readRow,
  readColumn,
  readText,
  readRowId,
  readRows,
} from "../../../fixtures/pg-results";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const MIGRATION_PATH =
  "supabase/migrations/20270141010000_audit_c1_portal_correctness.sql";

const GRANT_DOC_PATH =
  "docs/security/function-execute-grants/al-2677-audit-c1-portals.md";

const readRepoFile = (rel: string) =>
  readFileSync(path.join(ROOT, rel), "utf-8");

function stripSqlComments(sql: string): string {
  return sql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
}

describe("AL-2677 Audit C1 static migration & grant ledger contract", () => {
  it("ships strictly expand-only migration 20270141010000 with Check/Down blocks, bracketed tenant_guard ownership, and zero retired identity reads", () => {
    expect(existsSync(path.join(ROOT, MIGRATION_PATH))).toBe(true);
    const raw = readRepoFile(MIGRATION_PATH);
    expect(raw).toContain("-- Check begins");
    expect(raw).toContain("-- Check ends");
    expect(raw).toContain("-- Down begins");
    expect(raw).toContain("-- Down ends");

    const body = stripSqlComments(raw);
    expect(body).not.toMatch(
      /\bDROP\s+(?:FUNCTION|TABLE|COLUMN|POLICY|TRIGGER|INDEX|VIEW)\b/i,
    );
    expect(body).not.toMatch(/\bprofiles\.(?:tenant_id|role)\b/i);
    expect(body).not.toMatch(/\b[a-z_]+\.profile_id\b/i);
    expect(body).toMatch(
      /GRANT\s+CREATE\s+ON\s+SCHEMA\s+tenant_guard\s+TO\s+tenant_guard\s*;/i,
    );
    expect(body).toMatch(
      /REVOKE\s+CREATE\s+ON\s+SCHEMA\s+tenant_guard\s+FROM\s+tenant_guard\s*;/i,
    );
    expect(body).toMatch(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+tenant_guard\.update_missionary_partner\s*\(/i,
    );
    expect(body).toMatch(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.update_donor_portal_profile\s*\(/i,
    );
    expect(body).toMatch(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.missionary_own_partners\s*\(/i,
    );
    expect(body).toMatch(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.missionary_own_legacy_adjustments\s*\(/i,
    );
    expect(body).toMatch(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.donor_own_giving_years\s*\(/i,
    );
    expect(body).toMatch(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.worker_is_publishable\s*\(/i,
    );
  });

  it("registers the two new authenticated SECURITY DEFINER readers in tenant-rls-catalog and documents every audit C1 function in the grant fragment", () => {
    const catalog = readRepoFile("scripts/verify/tenant-rls-catalog.mjs");
    expect(catalog).toContain('"public.donor_own_giving_years()"');
    expect(catalog).toContain(
      '"public.missionary_own_legacy_adjustments(p_donation_ids uuid[])"',
    );

    expect(existsSync(path.join(ROOT, GRANT_DOC_PATH))).toBe(true);
    const grantDoc = readRepoFile(GRANT_DOC_PATH);
    expect(grantDoc).toContain(
      "20270141010000_audit_c1_portal_correctness.sql",
    );
    expect(grantDoc).toContain("tenant_guard.update_missionary_partner");
    expect(grantDoc).toContain("public.update_donor_portal_profile");
    expect(grantDoc).toContain("public.missionary_own_partners");
    expect(grantDoc).toContain("public.missionary_own_legacy_adjustments");
    expect(grantDoc).toContain("public.donor_own_giving_years");
    expect(grantDoc).toContain("public.worker_is_publishable");
  });
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate job requires TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2677 Audit C1 real-stack PG17 proofs (H-1, H2, M5, M6, H5, M7)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let savepointSeq = 0;

    const ids = {
      tenantA: randomUUID(),
      tenantB: randomUUID(),
      entityA: randomUUID(),
      entityB: randomUUID(),
      userMissA: randomUUID(),
      userMissOtherA: randomUUID(),
      userMissB: randomUUID(),
      userDonorA: randomUUID(),
      userDonorA2: randomUUID(),
      userDonorNoProfile: randomUUID(),
      userDonorB: randomUUID(),
      memMissA: randomUUID(),
      memMissOtherA: randomUUID(),
      memMissB: randomUUID(),
      memDonorA: randomUUID(),
      memDonorNoProfile: randomUUID(),
      memDonorB: randomUUID(),
      partyMissA: randomUUID(),
      partyMissOtherA: randomUUID(),
      partyMissB: randomUUID(),
      partyDonorA: randomUUID(),
      partyDonorA2: randomUUID(),
      partyDonorNoProfile: randomUUID(),
      partyDonorB: randomUUID(),
      workerA: randomUUID(),
      workerOtherA: randomUUID(),
      workerB: randomUUID(),
      donorA: randomUUID(),
      donorA2: randomUUID(),
      donorNoProfile: randomUUID(),
      donorB: randomUUID(),
      fundA: randomUUID(),
      fundOtherA: randomUUID(),
      fundB: randomUUID(),
      pledgeActiveA: randomUUID(),
      pledgeCancelledA2: randomUUID(),
      pledgeOtherWorkerA2: randomUUID(),
      donLegacyA: randomUUID(),
      donOtherWorkerA: randomUUID(),
      donTenantB: randomUUID(),
      donLegacy2021: randomUUID(),
      donLegacy2022Refunded: randomUUID(),
      donLegacy2020Failed: randomUUID(),
      donLegacy2017OtherDonor: randomUUID(),
      posted2023: randomUUID(),
      posted2019Voided: randomUUID(),
      postedTenantB2018: randomUUID(),
      posted2016OtherDonor: randomUUID(),
      adjAppliedA: randomUUID(),
      adjReversedA: randomUUID(),
      adjOtherWorkerA: randomUUID(),
      adjTenantB: randomUUID(),
    };

    const allUsers = [
      ids.userMissA,
      ids.userMissOtherA,
      ids.userMissB,
      ids.userDonorA,
      ids.userDonorA2,
      ids.userDonorNoProfile,
      ids.userDonorB,
    ];

    const profiledUsers = allUsers.filter((u) => u !== ids.userDonorNoProfile);

    async function asCaller(
      ctx: { userId: string; tenantId: string; assignmentId: string },
      sql: string,
      params: unknown[] = [],
    ): Promise<
      | { ok: true; rows: ReturnType<typeof readRows> }
      | { ok: false; code?: string; hint?: string; message: string }
    > {
      const sp = `sp_audit_c1_${++savepointSeq}`;
      let result;
      await db.query(`SAVEPOINT ${sp}`);

      try {
        const sessionId = await fixtureSessionId(
          db,
          "authenticated",
          ctx.userId,
        );

        await db.query("SET LOCAL ROLE authenticated");
        await db.query(
          "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true), set_config('request.headers', $3, true)",
          [
            ctx.userId,
            JSON.stringify({
              sub: ctx.userId,
              role: "authenticated",
              session_id: sessionId,
            }),
            JSON.stringify({
              "x-asym-tenant": ctx.tenantId,
              "x-asym-assignment": ctx.assignmentId,
            }),
          ],
        );
        result = await db.query(sql, params);
        await db.query("RESET ROLE");
        await db.query(
          "SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true), set_config('request.headers', '', true)",
        );
        await db.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (error) {
        await db.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        await db.query(`RELEASE SAVEPOINT ${sp}`);
        const e = readPgFailure(error);
        const message = e.message ?? String(error);

        if (error === null || error === undefined) {
          throw new TypeError("Expected a PostgreSQL failure", {
            cause: error,
          });
        }

        return {
          ok: false,
          code: e.code,
          hint: e.hint,
          message,
        };
      }

      return { ok: true, rows: readRows(result.rows) };
    }

    async function markAssetReady(
      tenantId: string,
      assetId: string,
      hashHex: string,
    ) {
      const gen = randomUUID();
      const masterKey = `${tenantId}/${hashHex}/${gen}`;

      const variants = {
        w320: {
          key: `${masterKey}-w320`,
          width: 320,
          height: 320,
          byte_size: 4096,
          mime_type: "image/webp",
        },
      };

      await db.query("SET LOCAL ROLE service_role");
      await db.query(
        "SELECT public.declare_media_finalize($1::uuid, $2::uuid, $3::text, $4::text, $5::jsonb, 'image/webp', 8192, 512, 512, now())",
        [tenantId, assetId, hashHex, masterKey, JSON.stringify(variants)],
      );
      await db.query(
        "SELECT public.publish_media_finalize($1::uuid, $2::uuid, $3::text, now(), $4::text)",
        [tenantId, assetId, hashHex, masterKey],
      );
      await db.query("RESET ROLE");
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");

      await db.query(
        `INSERT INTO public.tenants (id, name, slug, status)
         VALUES ($1::uuid, 'AuditC1 A', 'ac1-a-' || $1::text, 'active'),
                ($2::uuid, 'AuditC1 B', 'ac1-b-' || $2::text, 'active')`,
        [ids.tenantA, ids.tenantB],
      );
      await db.query(
        `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         VALUES ($1, $3, 'LE A', 'US', 'usd', 'LE A'),
                ($2, $4, 'LE B', 'US', 'usd', 'LE B')`,
        [ids.entityA, ids.entityB, ids.tenantA, ids.tenantB],
      );
      await db.query(
        "INSERT INTO auth.users (id, email) SELECT u, u::text || '@ac1.test' FROM unnest($1::uuid[]) AS u",
        [allUsers],
      );
      await db.query(
        "DELETE FROM public.profiles WHERE user_id = $1 OR id = $1",
        [ids.userDonorNoProfile],
      );
      await db.query(
        `INSERT INTO public.profiles (id, user_id, email, first_name, last_name, full_name, display_name)
         SELECT u, u, u::text || '@ac1.test', 'Initial', 'Person', 'Initial Person', 'Initial Person'
           FROM unnest($1::uuid[]) AS u
         ON CONFLICT (id) DO UPDATE
           SET user_id = EXCLUDED.user_id,
               first_name = EXCLUDED.first_name,
               last_name = EXCLUDED.last_name,
               full_name = EXCLUDED.full_name,
               display_name = EXCLUDED.display_name`,
        [profiledUsers],
      );
      await db.query(
        `INSERT INTO authz.memberships (id, user_id, tenant_id, role, is_active)
         VALUES ($1, $7, $13, 'missionary', true),
                ($2, $8, $13, 'missionary', true),
                ($3, $9, $14, 'missionary', true),
                ($4, $10, $13, 'donor', true),
                ($5, $11, $13, 'donor', true),
                ($6, $12, $14, 'donor', true)`,
        [
          ids.memMissA,
          ids.memMissOtherA,
          ids.memMissB,
          ids.memDonorA,
          ids.memDonorNoProfile,
          ids.memDonorB,
          ids.userMissA,
          ids.userMissOtherA,
          ids.userMissB,
          ids.userDonorA,
          ids.userDonorNoProfile,
          ids.userDonorB,
          ids.tenantA,
          ids.tenantB,
        ],
      );
      await db.query(
        `INSERT INTO public.parties (id, tenant_id, display_name)
         VALUES ($1, $8, 'Worker A'),
                ($2, $8, 'Worker Other A'),
                ($3, $9, 'Worker B'),
                ($4, $8, 'Donor A'),
                ($5, $8, 'Donor A2'),
                ($6, $8, 'Donor NoProfile'),
                ($7, $9, 'Donor B')`,
        [
          ids.partyMissA,
          ids.partyMissOtherA,
          ids.partyMissB,
          ids.partyDonorA,
          ids.partyDonorA2,
          ids.partyDonorNoProfile,
          ids.partyDonorB,
          ids.tenantA,
          ids.tenantB,
        ],
      );
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $3, $10, 'profile_backfill'),
                ($1, $4, $11, 'profile_backfill'),
                ($2, $5, $12, 'profile_backfill'),
                ($1, $6, $13, 'profile_backfill'),
                ($1, $7, $14, 'profile_backfill'),
                ($1, $8, $15, 'profile_backfill'),
                ($2, $9, $16, 'profile_backfill')`,
        [
          ids.tenantA,
          ids.tenantB,
          ids.userMissA,
          ids.userMissOtherA,
          ids.userMissB,
          ids.userDonorA,
          ids.userDonorA2,
          ids.userDonorNoProfile,
          ids.userDonorB,
          ids.partyMissA,
          ids.partyMissOtherA,
          ids.partyMissB,
          ids.partyDonorA,
          ids.partyDonorA2,
          ids.partyDonorNoProfile,
          ids.partyDonorB,
        ],
      );
      await db.query(
        `INSERT INTO public.missionaries (id, tenant_id, profile_id, party_id, legal_entity_id, bio, location, health_status)
         VALUES ($1, $4, $6, $9, $12, 'Bio A', 'London', 'healthy'),
                ($2, $4, $7, $10, $12, 'Bio Other', 'Paris', 'healthy'),
                ($3, $5, $8, $11, $13, 'Bio B', 'Berlin', 'healthy')`,
        [
          ids.workerA,
          ids.workerOtherA,
          ids.workerB,
          ids.tenantA,
          ids.tenantB,
          ids.userMissA,
          ids.userMissOtherA,
          ids.userMissB,
          ids.partyMissA,
          ids.partyMissOtherA,
          ids.partyMissB,
          ids.entityA,
          ids.entityB,
        ],
      );
      await db.query(
        `INSERT INTO public.donors (
           id, tenant_id, profile_id, party_id, ministry_assignment_id,
           name, email, phone, address, has_active_pledge, giving_preferences
         )
         VALUES
           ($1, $5, $7, $10, $14, 'UK Partner A', 'uka@ac1.test', '555-0100',
            '{"street":"10 Downing St","city":"London","state":"Greater London","zip":"SW1A 2AA","country":"United Kingdom","custom_zone":"W1"}'::jsonb,
            false, '{"defaultAnonymousToRecipient": false}'::jsonb),
           ($2, $5, $8, $11, $14, 'Inactive Pledge Partner A2', 'a2@ac1.test', '555-0200',
            '{}'::jsonb,
            true, '{"defaultAnonymousToRecipient": false}'::jsonb),
           ($3, $5, NULL, $12, $14, 'No Profile Donor', 'noprof@ac1.test', '555-0300',
            '{}'::jsonb,
            false, '{"defaultAnonymousToRecipient": false}'::jsonb),
           ($4, $6, $9, $13, $15, 'Tenant B Donor', 'b@ac1.test', '555-0400',
            '{}'::jsonb,
            false, '{"defaultAnonymousToRecipient": false}'::jsonb)`,
        [
          ids.donorA,
          ids.donorA2,
          ids.donorNoProfile,
          ids.donorB,
          ids.tenantA,
          ids.tenantB,
          ids.userDonorA,
          ids.userDonorA2,
          ids.userDonorB,
          ids.partyDonorA,
          ids.partyDonorA2,
          ids.partyDonorNoProfile,
          ids.partyDonorB,
          ids.workerA,
          ids.workerB,
        ],
      );
      await db.query(
        `INSERT INTO public.funds (id, tenant_id, name, missionary_id, legal_entity_id)
         VALUES ($1, $4, 'Fund A', $6, $9),
                ($2, $4, 'Fund Other A', $7, $9),
                ($3, $5, 'Fund B', $8, $10)`,
        [
          ids.fundA,
          ids.fundOtherA,
          ids.fundB,
          ids.tenantA,
          ids.tenantB,
          ids.workerA,
          ids.workerOtherA,
          ids.workerB,
          ids.entityA,
          ids.entityB,
        ],
      );
      await db.query(
        `INSERT INTO public.donor_pledges (id, tenant_id, donor_id, missionary_id, fund_id, amount, frequency, status, currency)
         VALUES ($1, $4, $5, $7, $9, 5000, 'monthly', 'active', 'usd'),
                ($2, $4, $6, $7, $9, 3000, 'monthly', 'cancelled', 'usd'),
                ($3, $4, $6, $8, $10, 4000, 'monthly', 'active', 'usd')`,
        [
          ids.pledgeActiveA,
          ids.pledgeCancelledA2,
          ids.pledgeOtherWorkerA2,
          ids.tenantA,
          ids.donorA,
          ids.donorA2,
          ids.workerA,
          ids.workerOtherA,
          ids.fundA,
          ids.fundOtherA,
        ],
      );

      await db.query(
        `INSERT INTO public.donations (id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, intake_format, gift_date, is_anonymous)
         VALUES
           ($1, $7, $9, $11, $14, 10000, 'usd', 'completed', 'legacy_header', '2025-03-10T12:00:00Z', NULL),
           ($2, $7, $9, $12, $15, 7000, 'usd', 'completed', 'legacy_header', '2025-03-12T12:00:00Z', NULL),
           ($3, $8, $10, $13, $16, 9000, 'usd', 'completed', 'legacy_header', '2025-03-13T12:00:00Z', NULL),
           ($4, $7, $9, $11, $14, 4500, 'usd', 'completed', 'legacy_header', '2021-05-10T12:00:00Z', NULL),
           ($5, $7, $9, $11, $14, 3500, 'usd', 'refunded', 'legacy_header', '2022-07-01T12:00:00Z', NULL),
           ($6, $7, $9, $11, $14, 2500, 'usd', 'failed', 'legacy_header', '2020-03-01T12:00:00Z', NULL),
           ($17, $7, $18, $11, $14, 1550, 'usd', 'completed', 'legacy_header', '2017-04-10T12:00:00Z', NULL)`,
        [
          ids.donLegacyA,
          ids.donOtherWorkerA,
          ids.donTenantB,
          ids.donLegacy2021,
          ids.donLegacy2022Refunded,
          ids.donLegacy2020Failed,
          ids.tenantA,
          ids.tenantB,
          ids.donorA,
          ids.donorB,
          ids.workerA,
          ids.workerOtherA,
          ids.workerB,
          ids.fundA,
          ids.fundOtherA,
          ids.fundB,
          ids.donLegacy2017OtherDonor,
          ids.donorA2,
        ],
      );
      await db.query(
        `INSERT INTO public.contribution_adjustments (
           id, tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface
         )
         VALUES
           ($1, $5, $7, 'correction', 'applied',
            jsonb_build_object(
              'amountCents', 6000,
              'paymentStatus', 'completed',
              'designationLines', jsonb_build_array(
                jsonb_build_object(
                  'id', 'line-1',
                  'amountCents', 6000,
                  'fundId', $10::text,
                  'missionaryId', $11::text,
                  'memo', 'STAFF ONLY SECRET MEMO'
                )
              )
            ),
            'Internal staff correction reason', 'contribution_hub'),
           ($2, $5, $7, 'correction', 'reversed',
            '{"amountCents": 9999}'::jsonb,
            'Reversed staff adjustment', 'contribution_hub'),
           ($3, $5, $8, 'correction', 'applied',
            '{"amountCents": 3000}'::jsonb,
            'Other worker adjustment', 'contribution_hub'),
           ($4, $6, $9, 'correction', 'applied',
            '{"amountCents": 2000}'::jsonb,
            'Tenant B adjustment', 'contribution_hub')`,
        [
          ids.adjAppliedA,
          ids.adjReversedA,
          ids.adjOtherWorkerA,
          ids.adjTenantB,
          ids.tenantA,
          ids.tenantB,
          ids.donLegacyA,
          ids.donOtherWorkerA,
          ids.donTenantB,
          ids.fundA,
          ids.workerA,
        ],
      );

      await db.query("SET CONSTRAINTS ALL DEFERRED");
      await db.query(
        `INSERT INTO public.posted_gifts (
           id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
           amount, fee_cover_amount_cents, currency, gift_date, receipt_eligibility, posted_by_mode
         )
         VALUES
           ($1::uuid, $4, $1::uuid::text, 'manual', $6, $8, 5000, 0, 'usd', '2023-11-15', 'eligible', 'human'),
           ($2::uuid, $4, $2::uuid::text, 'manual', $6, $8, 4000, 0, 'usd', '2019-08-20', 'eligible', 'human'),
           ($3::uuid, $5, $3::uuid::text, 'manual', $7, $9, 6000, 0, 'usd', '2018-01-05', 'eligible', 'human'),
           ($10::uuid, $4, $10::uuid::text, 'manual', $11, $8, 3050, 0, 'usd', '2016-09-12', 'eligible', 'human')`,
        [
          ids.posted2023,
          ids.posted2019Voided,
          ids.postedTenantB2018,
          ids.tenantA,
          ids.tenantB,
          ids.donorA,
          ids.donorB,
          ids.entityA,
          ids.entityB,
          ids.posted2016OtherDonor,
          ids.donorA2,
        ],
      );
      await db.query(
        `INSERT INTO public.posted_gift_lines (
           tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount
         )
         VALUES
           ($1, $3, $6, 'usd', 1, $8, 5000),
           ($1, $4, $6, 'usd', 1, $8, 4000),
           ($2, $5, $7, 'usd', 1, $9, 6000),
           ($1, $10, $6, 'usd', 1, $8, 3050)`,
        [
          ids.tenantA,
          ids.tenantB,
          ids.posted2023,
          ids.posted2019Voided,
          ids.postedTenantB2018,
          ids.entityA,
          ids.entityB,
          ids.fundA,
          ids.fundB,
          ids.posted2016OtherDonor,
        ],
      );
      await db.query(
        `INSERT INTO public.posted_gift_successors (
           tenant_id, posted_gift_id, revision, command_id, command_digest, action, reason, actor_user_id, actor_assignment_id
         )
         VALUES ($1, $2, 1, $3, decode(repeat('ab', 32), 'hex'), 'imported_void', 'Voided imported gift fixture', $4, $5)`,
        [
          ids.tenantA,
          ids.posted2019Voided,
          randomUUID(),
          ids.userMissA,
          ids.memMissA,
        ],
      );
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
    });

    afterAll(async () => {
      try {
        await db.query("ROLLBACK");
      } finally {
        await db.end();
      }
    });

    const missACtx = {
      userId: ids.userMissA,
      tenantId: ids.tenantA,
      assignmentId: ids.memMissA,
    };

    const missBCtx = {
      userId: ids.userMissB,
      tenantId: ids.tenantB,
      assignmentId: ids.memMissB,
    };

    const donorACtx = {
      userId: ids.userDonorA,
      tenantId: ids.tenantA,
      assignmentId: ids.memDonorA,
    };

    const donorNoProfileCtx = {
      userId: ids.userDonorNoProfile,
      tenantId: ids.tenantA,
      assignmentId: ids.memDonorNoProfile,
    };

    it("H-1: worker_is_publishable admits only published standard and sensitive workers, and only service_role may call it", async () => {
      const cases = [
        { doNotPublish: false, level: "standard", expected: true },
        { doNotPublish: false, level: "sensitive", expected: true },
        { doNotPublish: true, level: "standard", expected: false },
        { doNotPublish: true, level: "sensitive", expected: false },
        { doNotPublish: false, level: "restricted", expected: false },
        { doNotPublish: false, level: "high_risk", expected: false },
      ];

      for (const c of cases) {
        await db.query("SAVEPOINT sp_audit_c1_publishable");
        let publishable: boolean | undefined;

        try {
          await db.query(
            "UPDATE public.parties SET do_not_publish = $2, security_level = $3, public_alias = 'AuditC1 Field Alias' WHERE id = $1",
            [ids.partyMissOtherA, c.doNotPublish, c.level],
          );
          await db.query("SET LOCAL ROLE service_role");

          const res = await db.query<{ publishable: boolean }>(
            "SELECT public.worker_is_publishable(m) AS publishable FROM public.missionaries m WHERE m.id = $1",
            [ids.workerOtherA],
          );

          publishable = res.rows[0]?.publishable;
        } finally {
          await db.query("ROLLBACK TO SAVEPOINT sp_audit_c1_publishable");
          await db.query("RELEASE SAVEPOINT sp_audit_c1_publishable");
        }

        expect(publishable, JSON.stringify(c)).toBe(c.expected);
      }

      const signedIn = await asCaller(
        missACtx,
        "SELECT public.worker_is_publishable(NULL::public.missionaries) AS publishable",
      );

      assert.isFalse(signedIn.ok);
      expect(signedIn.code).toBe("42501");
    });

    it("F1: update_missionary_partner writes only the eleven fields the manifest lets a missionary edit and ignores the seven others in the same call", async () => {
      const staffAddress = {
        street: "10 Downing St",
        city: "London",
        state: "Greater London",
        zip: "SW1A 2AA",
        country: "United Kingdom",
        custom_zone: "W1",
      };

      await db.query(
        `UPDATE public.donors
            SET type = 'Church',
                status = 'At Risk',
                title = 'Staff title',
                notes = 'Staff care note',
                address = $2::jsonb,
                tags = ARRAY['staff-tag-1', 'staff-tag-2'],
                frequency = 'Quarterly'
          WHERE id = $1`,
        [ids.donorA, JSON.stringify(staffAddress)],
      );

      const manifest = z
        .object({
          record_types: z.object({
            donors: z.record(
              z.string(),
              z.object({ missionary: z.string().optional() }),
            ),
          }),
        })
        .parse(
          JSON.parse(
            readRepoFile("docs/security/field-policies/manifest.json"),
          ),
        );

      const donorPolicy = manifest.record_types.donors;

      const sevenIgnored = [
        "type",
        "status",
        "title",
        "notes",
        "address",
        "tags",
        "frequency",
      ];

      for (const field of sevenIgnored) {
        expect(donorPolicy[field]?.missionary ?? "", field).toMatch(
          /^[v-][e-][x-]$/,
        );
        expect(donorPolicy[field]?.missionary?.[1], field).not.toBe("e");
      }

      const mixed = await asCaller(
        missACtx,
        "SELECT public.update_missionary_partner($1::uuid, $2::uuid, $3::jsonb) AS id",
        [
          ids.tenantA,
          ids.donorA,
          JSON.stringify({
            phone: "555-0199",
            type: "Individual",
            status: "Active",
            title: "Missionary title",
            notes: "Missionary note",
            address: { street: "1 Other Rd", city: "Leeds" },
            tags: ["missionary-tag"],
            frequency: "Monthly",
          }),
        ],
      );

      assert.isTrue(mixed.ok, mixed.ok ? "" : mixed.message);
      expect(mixed.rows[0]?.id).toBe(ids.donorA);

      const afterMixed = await db.query<{
        phone: string;
        type: string;
        status: string;
        title: string;
        notes: string;
        address: Record<string, string>;
        tags: string[];
        frequency: string;
      }>(
        "SELECT phone, type, status, title, notes, address, tags, frequency FROM public.donors WHERE id = $1",
        [ids.donorA],
      );

      expect(afterMixed.rows[0]).toEqual({
        phone: "555-0199",
        type: "Church",
        status: "At Risk",
        title: "Staff title",
        notes: "Staff care note",
        address: staffAddress,
        tags: ["staff-tag-1", "staff-tag-2"],
        frequency: "Quarterly",
      });

      const clearing = await asCaller(
        missACtx,
        "SELECT public.update_missionary_partner($1::uuid, $2::uuid, $3::jsonb) AS id",
        [
          ids.tenantA,
          ids.donorA,
          JSON.stringify({
            mobile: "555-0177",
            type: null,
            status: null,
            title: null,
            notes: null,
            address: null,
            tags: null,
            frequency: null,
          }),
        ],
      );

      expect(clearing.ok, clearing.ok ? "" : clearing.message).toBe(true);

      const afterClearing = await db.query<
        Pick<
          Tables<"donors">,
          | "mobile"
          | "type"
          | "status"
          | "title"
          | "notes"
          | "address"
          | "tags"
          | "frequency"
        >
      >(
        "SELECT mobile, type, status, title, notes, address, tags, frequency FROM public.donors WHERE id = $1",
        [ids.donorA],
      );

      expect(afterClearing.rows[0]).toEqual({
        mobile: "555-0177",
        type: "Church",
        status: "At Risk",
        title: "Staff title",
        notes: "Staff care note",
        address: staffAddress,
        tags: ["staff-tag-1", "staff-tag-2"],
        frequency: "Quarterly",
      });

      const eleven = {
        name: "UK Partner A Renamed",
        phone: "555-0111",
        mobile: "555-0112",
        work_phone: "555-0113",
        preferred_contact: "text",
        location: "Manchester",
        website: "https://partner.example",
        organization: "Partner Org",
        spouse: "Partner Spouse",
        birthday: "1980-02-03",
        anniversary: "2005-06-07",
      };

      await db.query("SAVEPOINT sp_audit_c1_eleven");

      try {
        const allowed = await asCaller(
          missACtx,
          "SELECT public.update_missionary_partner($1::uuid, $2::uuid, $3::jsonb) AS id",
          [ids.tenantA, ids.donorA, JSON.stringify(eleven)],
        );

        expect(allowed.ok, allowed.ok ? "" : allowed.message).toBe(true);

        const afterAllowed = await db.query<
          Pick<Tables<"donors">, keyof typeof eleven>
        >(
          `SELECT name, phone, mobile, work_phone, preferred_contact, location,
                  website, organization, spouse,
                  birthday::text AS birthday, anniversary::text AS anniversary
             FROM public.donors WHERE id = $1`,
          [ids.donorA],
        );

        expect(afterAllowed.rows[0]).toEqual(eleven);
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT sp_audit_c1_eleven");
        await db.query("RELEASE SAVEPOINT sp_audit_c1_eleven");
      }
    });

    it("M5: update_donor_portal_profile commits profile + donor + avatar atomically, rolls back everything on invalid avatar, and fails with P0002 when profile row is missing", async () => {
      const badAvatarId = randomUUID();

      const failedAtomic = await asCaller(
        donorACtx,
        "SELECT public.update_donor_portal_profile($1::uuid, $2::jsonb, $3::jsonb) AS res",
        [
          ids.tenantA,
          JSON.stringify({
            first_name: "RolledBack",
            full_name: "RolledBack Person",
          }),
          JSON.stringify({
            phone: "555-9999",
            avatar_asset_id: badAvatarId,
          }),
        ],
      );

      assert.isFalse(failedAtomic.ok);
      expect(failedAtomic.code).toBe("22023");
      expect(failedAtomic.hint).toBe("invalid_avatar_asset");

      const profileAfterFail = await db.query<{
        first_name: string;
        full_name: string;
      }>(
        "SELECT first_name, full_name FROM public.profiles WHERE user_id = $1",
        [ids.userDonorA],
      );

      const donorAfterFail = await db.query<{
        phone: string;
        avatar_url: string | null;
      }>("SELECT phone, avatar_url FROM public.donors WHERE id = $1", [
        ids.donorA,
      ]);

      expect(profileAfterFail.rows[0]?.first_name).toBe("Initial");
      expect(donorAfterFail.rows[0]?.phone).not.toBe("555-9999");
      expect(donorAfterFail.rows[0]?.avatar_url).toBeNull();

      const started = await asCaller(
        donorACtx,
        "SELECT public.start_donor_avatar_upload($1::uuid, 4096, 'image/webp') AS r",
        [ids.tenantA],
      );

      expect(started.ok, started.ok ? "" : started.message).toBe(true);

      const assetId = started.ok
        ? readText(
            readColumn(readRequiredRow(started.rows[0]), "r", "asset_id"),
          )
        : "";

      await markAssetReady(ids.tenantA, assetId, "c".repeat(64));

      const committed = await asCaller(
        donorACtx,
        "SELECT public.update_donor_portal_profile($1::uuid, $2::jsonb, $3::jsonb) AS res",
        [
          ids.tenantA,
          JSON.stringify({
            first_name: "Atom",
            full_name: "Atom Person",
          }),
          JSON.stringify({
            phone: "555-0142",
            avatar_asset_id: assetId,
          }),
        ],
      );

      expect(committed.ok, committed.ok ? "" : committed.message).toBe(true);

      const profileAfterCommit = await db.query<{ first_name: string }>(
        "SELECT first_name FROM public.profiles WHERE user_id = $1",
        [ids.userDonorA],
      );

      const donorAfterCommit = await db.query<{
        phone: string;
        avatar_url: string | null;
      }>("SELECT phone, avatar_url FROM public.donors WHERE id = $1", [
        ids.donorA,
      ]);

      expect(profileAfterCommit.rows[0]?.first_name).toBe("Atom");
      expect(donorAfterCommit.rows[0]?.phone).toBe("555-0142");
      expect(donorAfterCommit.rows[0]?.avatar_url).toBe(
        `/api/media/${assetId}`,
      );

      const cleared = await asCaller(
        donorACtx,
        "SELECT public.update_donor_portal_profile($1::uuid, $2::jsonb, $3::jsonb) AS res",
        [
          ids.tenantA,
          JSON.stringify({ first_name: "Cleared" }),
          JSON.stringify({ avatar_asset_id: null }),
        ],
      );

      expect(cleared.ok, cleared.ok ? "" : cleared.message).toBe(true);

      const donorAfterClear = await db.query<{ avatar_url: string | null }>(
        "SELECT avatar_url FROM public.donors WHERE id = $1",
        [ids.donorA],
      );

      expect(donorAfterClear.rows[0]?.avatar_url).toBeNull();

      const missingProfile = await asCaller(
        donorNoProfileCtx,
        "SELECT public.update_donor_portal_profile($1::uuid, $2::jsonb, $3::jsonb) AS res",
        [
          ids.tenantA,
          JSON.stringify({ first_name: "Ghost" }),
          JSON.stringify({ phone: "555-7777" }),
        ],
      );

      assert.isFalse(missingProfile.ok);
      expect(
        [missingProfile.code, missingProfile.hint, missingProfile.message],
        "AL-2671 lane A4 (audit C1 #8): the donor route answers this typed refusal as its own not-found answer",
      ).toEqual([
        "P0002",
        "profile_not_found",
        "Profile not found for this account",
      ]);

      const noProfileDonor = await db.query<{ phone: string }>(
        "SELECT phone FROM public.donors WHERE id = $1",
        [ids.donorNoProfile],
      );

      expect(noProfileDonor.rows[0]?.phone).toBe("555-0300");
    });

    it("F7: update_donor_portal_profile fails and changes neither field when set_donor_avatar refuses an owned upload that is not ready or is purged", async () => {
      await db.query("SAVEPOINT sp_audit_c1_f7");

      try {
        const current = async () => {
          const profile = await db.query<{
            first_name: string | null;
            full_name: string | null;
          }>(
            "SELECT first_name, full_name FROM public.profiles WHERE user_id = $1",
            [ids.userDonorA],
          );

          const donor = await db.query<{
            phone: string | null;
            avatar_url: string | null;
          }>("SELECT phone, avatar_url FROM public.donors WHERE id = $1", [
            ids.donorA,
          ]);

          return { profile: profile.rows[0], donor: donor.rows[0] };
        };

        const startUpload = async () => {
          const started = await asCaller(
            donorACtx,
            "SELECT public.start_donor_avatar_upload($1::uuid, 4096, 'image/webp') AS r",
            [ids.tenantA],
          );

          expect(started.ok, started.ok ? "" : started.message).toBe(true);

          return started.ok
            ? readText(
                readColumn(readRequiredRow(started.rows[0]), "r", "asset_id"),
              )
            : "";
        };

        const notReady = await startUpload();
        const purged = await startUpload();
        await markAssetReady(ids.tenantA, purged, "d".repeat(64));
        await db.query(
          `UPDATE public.media_assets
              SET status = 'deleted',
                  deleted_at = now() - interval '2 days',
                  purge_after = now() - interval '1 day',
                  purged_at = now()
            WHERE tenant_id = $1 AND id = $2`,
          [ids.tenantA, purged],
        );

        const assets = await db.query<{
          id: string;
          status: string;
          purged: boolean;
        }>(
          `SELECT a.id, a.status, a.purged_at IS NOT NULL AS purged
             FROM public.media_assets AS a
             JOIN public.donor_avatar_uploads AS da
               ON da.tenant_id = a.tenant_id
              AND da.asset_id = a.id
            WHERE a.tenant_id = $1
              AND da.donor_id = $2
              AND da.user_id = $3
              AND a.id = ANY ($4::uuid[])`,
          [ids.tenantA, ids.donorA, ids.userDonorA, [notReady, purged]],
        );

        expect(new Map(assets.rows.map((a) => [a.id, a]))).toEqual(
          new Map([
            [notReady, { id: notReady, status: "uploading", purged: false }],
            [purged, { id: purged, status: "deleted", purged: true }],
          ]),
        );

        for (const assetId of [notReady, purged]) {
          const before = await current();
          expect(before.profile?.first_name).not.toBe("AfterWrite");
          expect(before.donor?.phone).not.toBe("555-0777");

          const refused = await asCaller(
            donorACtx,
            "SELECT public.update_donor_portal_profile($1::uuid, $2::jsonb, $3::jsonb) AS res",
            [
              ids.tenantA,
              JSON.stringify({
                first_name: "AfterWrite",
                full_name: "AfterWrite Person",
              }),
              JSON.stringify({ phone: "555-0777", avatar_asset_id: assetId }),
            ],
          );

          assert.isFalse(refused.ok, assetId);
          expect(refused.code, assetId).toBe("22023");
          expect(refused.hint, assetId).toBe("invalid_avatar_asset");

          await expect(current(), assetId).resolves.toEqual(before);
        }
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT sp_audit_c1_f7");
        await db.query("RELEASE SAVEPOINT sp_audit_c1_f7");
      }
    });

    it("ISM-07 (AL-3339): update_donor_portal_profile merges only the two visibility booleans into giving_preferences and keeps every other stored key", async () => {
      await db.query("SAVEPOINT sp_audit_c1_ism07");

      try {
        const stored = async () => {
          const row = await db.query<{ giving_preferences: unknown }>(
            "SELECT giving_preferences FROM public.donors WHERE id = $1",
            [ids.donorA],
          );

          return row.rows[0]?.giving_preferences;
        };

        const save = (givingPreferences: unknown) =>
          asCaller(
            donorACtx,
            "SELECT public.update_donor_portal_profile($1::uuid, '{}'::jsonb, $2::jsonb) AS res",
            [
              ids.tenantA,
              JSON.stringify({ giving_preferences: givingPreferences }),
            ],
          );

        await db.query(
          `UPDATE public.donors
              SET giving_preferences = '{"causes":["water"],"preferred_channel":"email","defaultAnonymousToRecipient":true,"defaultAnonymousToPublic":true}'::jsonb
            WHERE id = $1`,
          [ids.donorA],
        );

        const shown = await save({ defaultAnonymousToRecipient: false });
        expect(shown.ok, shown.ok ? "" : shown.message).toBe(true);
        await expect(stored()).resolves.toEqual({
          causes: ["water"],
          preferred_channel: "email",
          defaultAnonymousToRecipient: false,
          defaultAnonymousToPublic: true,
        });

        const publicChoice = await save({ defaultAnonymousToPublic: false });
        expect(
          publicChoice.ok,
          publicChoice.ok ? "" : publicChoice.message,
        ).toBe(true);
        await expect(stored()).resolves.toEqual({
          causes: ["water"],
          preferred_channel: "email",
          defaultAnonymousToRecipient: false,
          defaultAnonymousToPublic: false,
        });

        for (const refused of [
          { causes: [] },
          { preferred_channel: "sms" },
          { defaultAnonymousToRecipient: "false" },
          { defaultAnonymousToRecipient: null },
          null,
          [],
          "{}",
        ]) {
          const result = await save(refused);
          assert.isFalse(result.ok, JSON.stringify(refused));
          expect([result.code, result.hint], JSON.stringify(refused)).toEqual([
            "22023",
            "invalid_giving_preferences",
          ]);
        }

        await expect(stored()).resolves.toEqual({
          causes: ["water"],
          preferred_channel: "email",
          defaultAnonymousToRecipient: false,
          defaultAnonymousToPublic: false,
        });

        await db.query(
          "UPDATE public.donors SET giving_preferences = NULL WHERE id = $1",
          [ids.donorA],
        );
        const fresh = await save({ defaultAnonymousToRecipient: false });
        expect(fresh.ok, fresh.ok ? "" : fresh.message).toBe(true);
        await expect(stored()).resolves.toEqual({
          defaultAnonymousToRecipient: false,
        });
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT sp_audit_c1_ism07");
        await db.query("RELEASE SAVEPOINT sp_audit_c1_ism07");
      }
    });

    it("G4: update_donor_portal_profile fills a name part the patch leaves out from the locked row and builds full_name from the parts", async () => {
      await db.query("SAVEPOINT sp_audit_c1_g4");

      try {
        const cases: {
          label: string;
          before: [string | null, string | null, string | null];
          patch: JsonObject;
          after: [string | null, string | null, string | null];
        }[] = [
          {
            label: "a personal full name only, last name changed",
            before: [null, null, "Mary Ann Lee"],
            patch: { last_name: "Smith" },
            after: ["Mary", "Smith", "Mary Smith"],
          },
          {
            label: "a first name committed before the save",
            before: ["Grace", null, "Mary Ann Lee"],
            patch: { last_name: "Smith" },
            after: ["Grace", "Smith", "Grace Smith"],
          },
          {
            label: "a personal full name only, first name changed",
            before: [null, null, "Mary Ann Lee"],
            patch: { first_name: "Ada" },
            after: ["Ada", "Ann Lee", "Ada Ann Lee"],
          },
          {
            label: "structured parts, first name changed",
            before: ["Mary Ann", "Lee", "Mary Ann Lee"],
            patch: { first_name: "Grace" },
            after: ["Grace", "Lee", "Grace Lee"],
          },
          {
            label: "structured parts, first name cleared",
            before: ["Mary", "Lee", "Mary Lee"],
            patch: { first_name: null },
            after: [null, "Lee", "Lee"],
          },
          {
            label: "a supplied full name beside a name part",
            before: ["Mary", "Lee", "Mary Lee"],
            patch: { last_name: "Smith", full_name: "The Lee Household" },
            after: ["Mary", "Smith", "Mary Smith"],
          },
          {
            label: "a label-only save",
            before: [null, null, "Mary Ann Lee"],
            patch: { display_name: "The Lee Household" },
            after: [null, null, "Mary Ann Lee"],
          },
        ];

        for (const { label, before, patch, after } of cases) {
          await db.query(
            "UPDATE public.profiles SET first_name = $2, last_name = $3, full_name = $4 WHERE user_id = $1",
            [ids.userDonorA, ...before],
          );

          const saved = await asCaller(
            donorACtx,
            "SELECT public.update_donor_portal_profile($1::uuid, $2::jsonb, $3::jsonb) AS res",
            [ids.tenantA, JSON.stringify(patch), JSON.stringify({})],
          );

          expect(saved.ok, saved.ok ? label : saved.message).toBe(true);

          const row = await db.query<{
            first_name: string | null;
            last_name: string | null;
            full_name: string | null;
          }>(
            "SELECT first_name, last_name, full_name FROM public.profiles WHERE user_id = $1",
            [ids.userDonorA],
          );

          expect(
            [
              row.rows[0]?.first_name ?? null,
              row.rows[0]?.last_name ?? null,
              row.rows[0]?.full_name ?? null,
            ],
            label,
          ).toEqual(after);
        }
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT sp_audit_c1_g4");
        await db.query("RELEASE SAVEPOINT sp_audit_c1_g4");
      }
    });

    it("F6: every command that locks a donor and its profile takes the donor first", async () => {
      const defs = await db.query<{ name: string; def: string }>(
        `SELECT p.proname AS name, pg_catalog.pg_get_functiondef(p.oid) AS def
           FROM pg_catalog.pg_proc AS p
          WHERE p.oid IN (
            'public.update_donor_portal_profile(uuid,jsonb,jsonb)'::regprocedure,
            'public.set_donor_avatar(uuid,uuid)'::regprocedure,
            'public.attach_backfilled_donor_avatar(uuid,uuid,uuid,uuid,text)'::regprocedure
          )`,
      );

      expect(defs.rows.map((row) => row.name).sort()).toEqual([
        "attach_backfilled_donor_avatar",
        "set_donor_avatar",
        "update_donor_portal_profile",
      ]);

      const firstRowLock = (def: string, table: string) =>
        def.search(
          new RegExp(`(FROM|JOIN) public\\.${table} AS \\w+[^;]*?FOR UPDATE`),
        );

      for (const { name, def } of defs.rows) {
        const donorLock = firstRowLock(def, "donors");
        const profileLock = firstRowLock(def, "profiles");
        expect(donorLock, name).toBeGreaterThan(-1);
        expect(profileLock, name).toBeGreaterThan(-1);
        expect(donorLock, name).toBeLessThan(profileLock);
      }
    });

    it("M6: missionary_own_partners derives has_active_pledge from live worker-scoped donor_pledges instead of stale donors.has_active_pledge", async () => {
      const allPartners = await asCaller(
        missACtx,
        "SELECT id, has_active_pledge FROM public.missionary_own_partners(NULL, 50, 0)",
      );

      assert.isTrue(allPartners.ok, allPartners.ok ? "" : allPartners.message);

      {
        const byId = new Map(allPartners.rows.map((r) => [readRowId(r), r]));
        expect(byId.get(ids.donorA)?.has_active_pledge).toBe(true);
        expect(byId.get(ids.donorA2)?.has_active_pledge).toBe(false);
      }

      const denied = await asCaller(
        missACtx,
        `SELECT name, phone, notes, tags, address, title, type, status, score, joined_date,
                created_at, updated_at
           FROM public.missionary_own_partners($1::uuid[], NULL, NULL)`,
        [[ids.donorA]],
      );

      assert.isTrue(denied.ok, denied.ok ? "" : denied.message);

      {
        expect(denied.rows).toHaveLength(1);
        const row = readRow(denied.rows[0]);
        expect(row.name).toBe("UK Partner A");
        expect(row.phone).not.toBeNull();

        for (const column of [
          "notes",
          "tags",
          "address",
          "title",
          "type",
          "status",
          "score",
          "joined_date",
          "updated_at",
        ]) {
          expect(row[column], column).toBeNull();
        }

        const storedA = await db.query<{ created_at: Date }>(
          "SELECT created_at FROM public.donors WHERE id = $1",
          [ids.donorA],
        );

        expect(row.created_at).toEqual(
          readRequiredRow(storedA.rows[0]).created_at,
        );
      }

      await db.query("SAVEPOINT sp_audit_c1_f3_order");

      try {
        await db.query(
          `UPDATE public.donors AS d
              SET created_at = v.created_at
             FROM (VALUES ($1::uuid, '2025-01-01T00:00:00Z'::timestamptz),
                          ($2::uuid, '2025-03-01T00:00:00Z'::timestamptz),
                          ($3::uuid, '2025-02-01T00:00:00Z'::timestamptz)) AS v(id, created_at)
            WHERE d.id = v.id`,
          [ids.donorA, ids.donorA2, ids.donorNoProfile],
        );

        const listed = await asCaller(
          missACtx,
          "SELECT id, created_at, updated_at FROM public.missionary_own_partners(NULL, NULL, 0)",
        );

        assert.isTrue(listed.ok, listed.ok ? "" : listed.message);

        {
          const stored = await db.query<{ id: string; created_at: Date }>(
            `SELECT d.id, d.created_at
               FROM public.donors AS d
              WHERE d.tenant_id = $1
                AND d.ministry_assignment_id = $2
              ORDER BY d.created_at DESC NULLS LAST, d.id ASC`,
            [ids.tenantA, ids.workerA],
          );

          const listedIds = listed.rows.map(readRowId);
          expect(listedIds).toEqual(stored.rows.map((r) => r.id));
          expect(listedIds.indexOf(ids.donorA2)).toBeLessThan(
            listedIds.indexOf(ids.donorNoProfile),
          );
          expect(listedIds.indexOf(ids.donorNoProfile)).toBeLessThan(
            listedIds.indexOf(ids.donorA),
          );

          const storedCreatedAt = new Map(
            stored.rows.map((r) => [r.id, r.created_at]),
          );

          for (const row of listed.rows) {
            const donorId = readRowId(row);
            expect(row.created_at, donorId).toEqual(
              storedCreatedAt.get(donorId),
            );
            expect(row.updated_at, donorId).toBeNull();
          }
        }
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT sp_audit_c1_f3_order");
        await db.query("RELEASE SAVEPOINT sp_audit_c1_f3_order");
      }

      const byIds = await asCaller(
        missACtx,
        "SELECT id, has_active_pledge FROM public.missionary_own_partners($1::uuid[], NULL, NULL)",
        [[ids.donorA, ids.donorA2]],
      );

      assert.isTrue(byIds.ok, byIds.ok ? "" : byIds.message);

      {
        const map = new Map(byIds.rows.map((r) => [readRowId(r), r]));
        expect(map.get(ids.donorA)?.has_active_pledge).toBe(true);
        expect(map.get(ids.donorA2)?.has_active_pledge).toBe(false);
      }
    });

    it("H5: missionary_own_legacy_adjustments returns only own applied legacy adjustments with staff memo and metadata stripped, enforcing tenant and role isolation", async () => {
      const own = await asCaller(
        missACtx,
        "SELECT * FROM public.missionary_own_legacy_adjustments($1::uuid[])",
        [[ids.donLegacyA, ids.donOtherWorkerA, ids.donTenantB]],
      );

      assert.isTrue(own.ok, own.ok ? "" : own.message);

      {
        expect(own.rows).toHaveLength(1);
        const row = readRequiredRow(own.rows[0]);
        expect(row.id).toBe(ids.adjAppliedA);
        expect(row.donation_id).toBe(ids.donLegacyA);
        expect(row.status).toBe("applied");
        expect(readColumn(row, "effective_values", "amountCents")).toBe(6000);
        expect(readColumn(row, "effective_values", "paymentStatus")).toBe(
          "completed",
        );
        expect(readColumn(row, "effective_values", "designationLines")).toEqual(
          [
            {
              id: "line-1",
              amountCents: 6000,
              fundId: ids.fundA,
              missionaryId: ids.workerA,
            },
          ],
        );
        expect("reason" in row).toBe(false);
        expect("actor_profile_id" in row).toBe(false);
        expect("source_surface" in row).toBe(false);
        expect(JSON.stringify(row)).not.toContain("STAFF ONLY SECRET MEMO");
        expect(JSON.stringify(row)).not.toContain("Internal staff correction");
      }

      const crossTenant = await asCaller(
        missBCtx,
        "SELECT * FROM public.missionary_own_legacy_adjustments($1::uuid[])",
        [[ids.donLegacyA]],
      );

      assert.isTrue(crossTenant.ok);
      expect(crossTenant.rows).toEqual([]);

      const donorAttempt = await asCaller(
        donorACtx,
        "SELECT * FROM public.missionary_own_legacy_adjustments($1::uuid[])",
        [[ids.donLegacyA]],
      );

      assert.isFalse(donorAttempt.ok);
      expect(donorAttempt.code).toBe("42501");
    });

    it("F2: missionary_own_legacy_adjustments returns a corrected currency with the corrected amount", async () => {
      const giftId = randomUUID();
      const adjustmentId = randomUUID();
      await db.query("SAVEPOINT sp_audit_c1_f2");

      try {
        await db.query(
          `INSERT INTO public.donations (id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, intake_format, gift_date, is_anonymous)
           VALUES ($1, $2, $3, $4, $5, 10000, 'usd', 'completed', 'legacy_header', '2025-04-01T12:00:00Z', NULL)`,
          [giftId, ids.tenantA, ids.donorA, ids.workerA, ids.fundA],
        );
        await db.query(
          `INSERT INTO public.contribution_adjustments (
             id, tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface
           )
           VALUES ($1, $2, $3, 'correction', 'applied',
                   '{"amountCents": 8000, "currency": "eur"}'::jsonb,
                   'Currency entered wrong', 'contribution_hub')`,
          [adjustmentId, ids.tenantA, giftId],
        );

        const own = await asCaller(
          missACtx,
          "SELECT id, effective_values FROM public.missionary_own_legacy_adjustments($1::uuid[])",
          [[giftId]],
        );

        assert.isTrue(own.ok, own.ok ? "" : own.message);
        expect(own.rows).toEqual([
          {
            id: adjustmentId,
            effective_values: { amountCents: 8000, currency: "eur" },
          },
        ]);
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT sp_audit_c1_f2");
        await db.query("RELEASE SAVEPOINT sp_audit_c1_f2");
      }
    });

    it("F4: missionary_own_legacy_adjustments names no other worker, returns only the caller's own line and nothing for a gift moved away, and the caller's raw share equals the staff rule (AL-2671 lane A4 fix round)", async () => {
      const splitGift = randomUUID();
      const movedGift = randomUUID();
      const returnedGift = randomUUID();
      const splitAdj = randomUUID();
      const movedAdj = randomUUID();
      const awayAdj = randomUUID();
      const backAdj = randomUUID();
      await db.query("SAVEPOINT sp_audit_c1_f4");

      try {
        await db.query(
          `INSERT INTO public.donations (id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, intake_format, gift_date, is_anonymous)
           VALUES ($1, $4, $5, $6, $7, 10000, 'usd', 'completed', 'legacy_header', '2025-05-01T12:00:00Z', NULL),
                  ($2, $4, $5, $6, $7, 7000, 'usd', 'completed', 'legacy_header', '2025-05-02T12:00:00Z', NULL),
                  ($3, $4, $5, $6, $7, 5000, 'usd', 'completed', 'legacy_header', '2025-05-03T12:00:00Z', NULL)`,
          [
            splitGift,
            movedGift,
            returnedGift,
            ids.tenantA,
            ids.donorA,
            ids.workerA,
            ids.fundA,
          ],
        );
        await db.query(
          `INSERT INTO public.contribution_adjustments (
             id, tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface, created_at
           )
           VALUES
             ($1, $8, $5, 'allocation', 'applied',
              jsonb_build_object('designationLines', jsonb_build_array(
                jsonb_build_object('id', 'line-own', 'amountCents', 6000, 'fundId', $9::text, 'missionaryId', $11::text, 'memo', 'STAFF ONLY F4 MEMO'),
                jsonb_build_object('id', 'line-other', 'amountCents', 4000, 'fundId', $10::text, 'missionaryId', $12::text, 'memo', 'STAFF ONLY F4 MEMO'))),
              'Split between two workers', 'contribution_hub', '2025-06-01T00:00:00Z'),
             ($2, $8, $6, 'correction', 'applied',
              jsonb_build_object('missionaryId', $12::text),
              'Moved to another worker', 'contribution_hub', '2025-06-02T00:00:00Z'),
             ($3, $8, $7, 'correction', 'applied',
              jsonb_build_object('missionaryId', $12::text),
              'Moved away', 'contribution_hub', '2025-06-03T00:00:00Z'),
             ($4, $8, $7, 'correction', 'applied',
              jsonb_build_object('missionaryId', $11::text),
              'Moved back', 'contribution_hub', '2025-06-04T00:00:00Z')`,
          [
            splitAdj,
            movedAdj,
            awayAdj,
            backAdj,
            splitGift,
            movedGift,
            returnedGift,
            ids.tenantA,
            ids.fundA,
            ids.fundOtherA,
            ids.workerA,
            ids.workerOtherA,
          ],
        );

        const gifts = [splitGift, movedGift, returnedGift];

        const own = await asCaller(
          missACtx,
          "SELECT id, donation_id, status, effective_values, created_at FROM public.missionary_own_legacy_adjustments($1::uuid[])",
          [gifts],
        );

        expect(own.ok, own.ok ? "" : own.message).toBe(true);

        if (!own.ok) {
          return;
        }

        expect(own.rows.map((row) => [row.id, row.effective_values])).toEqual([
          [
            splitAdj,
            {
              designationLines: [
                {
                  id: "line-own",
                  amountCents: 6000,
                  fundId: ids.fundA,
                  missionaryId: ids.workerA,
                },
              ],
            },
          ],
          [awayAdj, { missionaryId: null }],
          [backAdj, { missionaryId: ids.workerA }],
        ]);
        expect(JSON.stringify(own.rows)).not.toContain(ids.workerOtherA);
        expect(JSON.stringify(own.rows)).not.toContain(ids.fundOtherA);
        expect(JSON.stringify(own.rows)).not.toContain("line-other");
        expect(JSON.stringify(own.rows)).not.toContain(movedAdj);
        expect(JSON.stringify(own.rows)).not.toContain("STAFF ONLY F4 MEMO");

        const stored = await db.query<
          Pick<
            Tables<"contribution_adjustments">,
            "id" | "donation_id" | "status" | "effective_values" | "created_at"
          >
        >(
          `SELECT id, donation_id, status, effective_values, created_at::text AS created_at
             FROM public.contribution_adjustments
            WHERE donation_id = ANY ($1::uuid[])`,
          [gifts],
        );

        const giftRows = await db.query<{
          id: string;
          amount: string;
          currency: string;
          status: string | null;
          fund_id: string | null;
          missionary_id: string | null;
        }>(
          `SELECT id, amount, currency, status, fund_id, missionary_id
             FROM public.donations
            WHERE id = ANY ($1::uuid[])`,
          [gifts],
        );

        const byGift = (
          rows: ((typeof stored.rows)[number] | (typeof own.rows)[number])[],
          giftId: string,
        ) =>
          rows.flatMap((row) => {
            if (row.donation_id !== giftId) {
              return [];
            }

            return [
              mapContributionAdjustmentRow({
                ...row,
                created_at: String(row.created_at),
              }),
            ];
          });

        const shares = (
          rows: ((typeof stored.rows)[number] | (typeof own.rows)[number])[],
        ) =>
          gifts.map((giftId) => {
            const gift = readRequiredRow(
              giftRows.rows.find((row) => row.id === giftId),
            );

            return (
              toWorkerLegacyGift(gift, byGift(rows, giftId), ids.workerA)
                ?.amount ?? null
            );
          });

        expect(shares(stored.rows)).toEqual([6000, null, 5000]);

        const ownGifts = await asCaller(
          missACtx,
          "SELECT id, amount::text AS amount, refund_amount::text AS refund_amount FROM public.missionary_own_legacy_gifts()",
        );

        expect(ownGifts.ok, ownGifts.ok ? "" : ownGifts.message).toBe(true);

        if (!ownGifts.ok) {
          return;
        }

        expect(
          gifts.map((giftId) => {
            const row = ownGifts.rows.find((gift) => gift.id === giftId);

            return row ? Number(row.amount) - Number(row.refund_amount) : null;
          }),
        ).toEqual(shares(stored.rows));
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT sp_audit_c1_f4");
        await db.query("RELEASE SAVEPOINT sp_audit_c1_f4");
      }
    });

    it("G5: missionary_own_legacy_adjustments omits a designationLines value that is not an array and keeps a redacted missionaryId as null (AL-2671 lane A4 fix round: the gift moves back, so the caller is its current worker)", async () => {
      const gift = randomUUID();
      const objectAdj = randomUUID();
      const stringAdj = randomUUID();
      const nullAdj = randomUUID();
      const backAdj = randomUUID();
      await db.query("SAVEPOINT sp_audit_c1_g5");

      try {
        await db.query(
          `INSERT INTO public.donations (id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, intake_format, gift_date, is_anonymous)
           VALUES ($1, $2, $3, $4, $5, 9000, 'usd', 'completed', 'legacy_header', '2025-07-01T12:00:00Z', NULL)`,
          [gift, ids.tenantA, ids.donorA, ids.workerA, ids.fundA],
        );
        await db.query(
          `INSERT INTO public.contribution_adjustments (
             id, tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface, created_at
           )
           VALUES
             ($1, $4, $5, 'correction', 'applied',
              jsonb_build_object(
                'designationLines', jsonb_build_object('id', 'line-object', 'amountCents', 9000, 'fundId', $7::text, 'missionaryId', $6::text, 'memo', 'STAFF ONLY G5 MEMO'),
                'missionaryId', $6::text,
                'amountCents', 9000),
              'Object lines', 'contribution_hub', '2025-08-01T00:00:00Z'),
             ($2, $4, $5, 'correction', 'applied',
              jsonb_build_object('designationLines', $6::text, 'amountCents', 8000),
              'String lines', 'contribution_hub', '2025-08-02T00:00:00Z'),
             ($3, $4, $5, 'correction', 'applied',
              jsonb_build_object('designationLines', NULL::jsonb, 'currency', 'usd'),
              'Null lines', 'contribution_hub', '2025-08-03T00:00:00Z'),
             ($8, $4, $5, 'correction', 'applied',
              jsonb_build_object('missionaryId', $9::text),
              'Moved back', 'contribution_hub', '2025-08-04T00:00:00Z')`,
          [
            objectAdj,
            stringAdj,
            nullAdj,
            ids.tenantA,
            gift,
            ids.workerOtherA,
            ids.fundOtherA,
            backAdj,
            ids.workerA,
          ],
        );

        const own = await asCaller(
          missACtx,
          "SELECT id, effective_values FROM public.missionary_own_legacy_adjustments($1::uuid[])",
          [[gift]],
        );

        expect(own.ok, own.ok ? "" : own.message).toBe(true);

        if (!own.ok) {
          return;
        }

        expect(own.rows.map((row) => [row.id, row.effective_values])).toEqual([
          [objectAdj, { missionaryId: null, amountCents: 9000 }],
          [stringAdj, { amountCents: 8000 }],
          [nullAdj, { currency: "usd" }],
          [backAdj, { missionaryId: ids.workerA }],
        ]);

        for (const row of own.rows) {
          expect(
            Object.keys(readRow(row.effective_values)),
            readRowId(row),
          ).not.toContain("designationLines");
        }

        expect(readRequiredRow(own.rows[0]).effective_values).toHaveProperty(
          "missionaryId",
          null,
        );
        expect(JSON.stringify(own.rows)).not.toContain(ids.workerOtherA);
        expect(JSON.stringify(own.rows)).not.toContain("STAFF ONLY G5 MEMO");
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT sp_audit_c1_g5");
        await db.query("RELEASE SAVEPOINT sp_audit_c1_g5");
      }
    });

    it("M7: donor_own_giving_years returns all settled legacy + non-voided posted giving years for the caller in the active tenant only", async () => {
      const years = await asCaller(
        donorACtx,
        "SELECT giving_year FROM public.donor_own_giving_years()",
      );

      assert.isTrue(years.ok, years.ok ? "" : years.message);
      expect(years.rows.map((r) => r.giving_year)).toEqual([
        2025, 2023, 2022, 2021,
      ]);

      const missionaryAttempt = await asCaller(
        missACtx,
        "SELECT giving_year FROM public.donor_own_giving_years()",
      );

      assert.isFalse(missionaryAttempt.ok);
      expect(missionaryAttempt.code).toBe("42501");
    });
  },
);
