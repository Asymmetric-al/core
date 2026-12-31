import { fixtureSessionId } from "../shared/provider-session";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { buildMailDependencies } from "../../../../packages/api/src/email/gateway-core";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { KEPT_GIVING } from "./crm-kept-giving-layer";
import { sendLegacySnapshotReceiptFixture } from "./wp8b-3-legacy-receipt-fixture";
import {
  freshState,
  stub as receiptClient,
} from "../../packages/api/admin/contribution-receipt-stub";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import {
  checkMigrationOrder,
  listSourceMigrations,
} from "../../../../scripts/release/migration-heads.mjs";

import {
  ADMIN_URL,
  readFailure,
  GUARD_TEST_REVOKES,
  IN_MIGRATE_JOB,
  asCaller,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  pay,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
  unwindGiftDateAtPayment,
  unwindImportedGiftCorrections,
  worker,
  requiredFixture as must,
} from "./wp8a-rest1-harness";
import type { Fixture, Side, Staff } from "./wp8a-rest1-harness";
import { blockedBy, pidOf } from "./wp8a-rest2a-harness";
import { describePostingCommandRefusal } from "../../../../packages/api/src/admin/contribution-operations/catalog";
import { ApiHttpError } from "../../../../packages/api/src/shared/http-errors";
import {
  readBoolean,
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";
import type { Tables, Json } from "@asym/database/types";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

async function commandResult(
  command: Promise<unknown>,
): Promise<{ ok: true } | { ok: false; error: unknown }> {
  try {
    await command;

    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 2b: effective-amount view, reviewed readers, item 17 and never line 6 (real stack, single-session rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in realstack test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function stagedUpdatedAt(giftId: string) {
      await role(db, null);

      return readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
              [giftId],
            )
          ).rows[0],
        ).updated_at,
      );
    }

    async function createSecondEntity(tenantId: string) {
      await role(db, null);
      const entityId = randomUUID();
      const fundId = randomUUID();
      await db.query(
        `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         VALUES ($1, $2, 'Second Entity', 'US', 'usd', 'Second Entity Legal')`,
        [entityId, tenantId],
      );
      await db.query(
        `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name)
         VALUES ($1, $2, $3, 'Second Entity General')`,
        [fundId, tenantId, entityId],
      );

      return { entityId, fundId };
    }

    async function createNonStaffCaller(side: Side): Promise<Staff> {
      await role(db, null);
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, uniqueEmail("nonstaff")],
      );

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
           VALUES ($1, $2, 'missionary', true) RETURNING id`,
            [user, side.tenant],
          )
        ).rows[0],
      );

      return { user, assignment, tenant: side.tenant };
    }

    it("exposes the 10 WP8d columns per posted non-fee-cover line, nets entries, keeps currencies apart, and revokes direct view access", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const adminA = await staff(db, fx.A, "admin");
        const workerAId = await worker(db, fx.A, "standard");
        const feeId = await feeFund(db, fx.A);
        const email = uniqueEmail();

        const donorId = await existingDonor(db, fx.A, {
          name: "Pat Donor",
          email,
        });

        await asCaller(
          db,
          adminA,
          "SELECT public.set_legal_entity_tax_id($1, $2, $3, $4)",
          [fx.A.tenant, fx.A.entity, "12-3456789", "Initial EIN for receipts"],
        );

        const intake = await giftIntake(db, fx.A, {
          contact: { email, first: "Pat", last: "Donor" },
          lines: [
            { missionary: workerAId, amount: 10_000 },
            { fund: fx.A.fund, amount: 5000 },
            { fund: feeId, amount: 450, fee: true },
          ],
        });

        await pay(db, intake);
        const sg = readStagedGift(await giftOf(db, intake.donationId));
        const updatedAt = await stagedUpdatedAt(sg.id);

        const approved = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [
            fx.A.tenant,
            sg.id,
            updatedAt,
            randomUUID(),
            "Approve two-line gift with fee cover",
          ],
        );

        expect(approved.ok).toBe(true);

        const postedGiftId = readText(
          readCommand(approved.rows[0]).posted_gift_id,
        );

        await role(db, null);

        const cols = (
          await db.query<{ column_name: string }>(
            `SELECT column_name
               FROM information_schema.columns
              WHERE table_schema = 'public'
                AND table_name = 'posted_gift_effective_lines'
              ORDER BY ordinal_position`,
          )
        ).rows.map((r) => r.column_name);

        expect(cols).toEqual([
          "tenant_id",
          "posted_gift_id",
          "fund_id",
          "missionary_id",
          "legal_entity_id",
          "donor_id",
          "gift_date",
          "currency",
          "effective_amount_cents",
          "recorded_outside_asym",
        ]);

        const baseRows = (
          await db.query(
            `SELECT tenant_id, posted_gift_id, fund_id, missionary_id, legal_entity_id, donor_id, currency, effective_amount_cents, recorded_outside_asym
               FROM public.posted_gift_effective_lines
              WHERE posted_gift_id = $1
              ORDER BY effective_amount_cents DESC`,
            [postedGiftId],
          )
        ).rows;

        expect(baseRows).toEqual([
          {
            tenant_id: fx.A.tenant,
            posted_gift_id: postedGiftId,
            fund_id: null,
            missionary_id: workerAId,
            legal_entity_id: fx.A.entity,
            donor_id: donorId,
            currency: "usd",
            effective_amount_cents: "10000",
            recorded_outside_asym: false,
          },
          {
            tenant_id: fx.A.tenant,
            posted_gift_id: postedGiftId,
            fund_id: fx.A.fund,
            missionary_id: null,
            legal_entity_id: fx.A.entity,
            donor_id: donorId,
            currency: "usd",
            effective_amount_cents: "5000",
            recorded_outside_asym: false,
          },
        ]);

        const fundLineId = readRowId(
          (
            await db.query(
              `SELECT id FROM public.posted_gift_lines
              WHERE posted_gift_id = $1 AND fund_id = $2 AND NOT is_fee_cover`,
              [postedGiftId, fx.A.fund],
            )
          ).rows[0],
        );

        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
           VALUES ($1, $2, $3, $4, 'usd', 'correction_delta', -1000, 'corr-1')`,
          [fx.A.tenant, postedGiftId, fundLineId, fx.A.entity],
        );

        const afterLineCorr = (
          await db.query(
            `SELECT fund_id, missionary_id, effective_amount_cents
               FROM public.posted_gift_effective_lines
              WHERE posted_gift_id = $1
              ORDER BY effective_amount_cents DESC`,
            [postedGiftId],
          )
        ).rows;

        expect(afterLineCorr).toEqual([
          {
            fund_id: null,
            missionary_id: workerAId,
            effective_amount_cents: "10000",
          },
          {
            fund_id: fx.A.fund,
            missionary_id: null,
            effective_amount_cents: "4000",
          },
        ]);

        await allowOlderEntriesWithoutLine(db);
        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
           VALUES ($1, $2, NULL, $3, 'usd', 'refund_reversal', -3000, 'ref-1')`,
          [fx.A.tenant, postedGiftId, fx.A.entity],
        );

        const afterGiftRefund = readText(
          readRow(
            (
              await db.query(
                `SELECT COALESCE(SUM(effective_amount_cents), 0)::BIGINT AS total
               FROM public.posted_gift_effective_lines
              WHERE posted_gift_id = $1`,
                [postedGiftId],
              )
            ).rows[0],
          ).total,
        );

        expect(afterGiftRefund).toBe("11000");

        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
           VALUES ($1, $2, NULL, $3, 'usd', 'dispute_reversal', -11000, 'disp-1')`,
          [fx.A.tenant, postedGiftId, fx.A.entity],
        );

        const afterDispute = readText(
          readRow(
            (
              await db.query(
                `SELECT COALESCE(SUM(effective_amount_cents), 0)::BIGINT AS total
               FROM public.posted_gift_effective_lines
              WHERE posted_gift_id = $1`,
                [postedGiftId],
              )
            ).rows[0],
          ).total,
        );

        expect(afterDispute).toBe("0");

        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
           VALUES ($1, $2, NULL, $3, 'usd', 'dispute_reinstatement', 11000, 'disp-win-1')`,
          [fx.A.tenant, postedGiftId, fx.A.entity],
        );

        const afterReinstate = readText(
          readRow(
            (
              await db.query(
                `SELECT COALESCE(SUM(effective_amount_cents), 0)::BIGINT AS total
               FROM public.posted_gift_effective_lines
              WHERE posted_gift_id = $1`,
                [postedGiftId],
              )
            ).rows[0],
          ).total,
        );

        expect(afterReinstate).toBe("11000");

        const second = await createSecondEntity(fx.A.tenant);
        const importedGiftId = randomUUID();
        const importBatchId = randomUUID();
        await db.query("SET CONSTRAINTS ALL DEFERRED");
        await db.query(
          `INSERT INTO public.posted_gifts
             (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
              amount, fee_cover_amount_cents, currency, gift_date, recorded_outside_asym,
              import_batch_id, receipt_eligibility, receipt_ineligibility_reason, posted_by_mode)
           VALUES ($1, $2, $3, 'import', $4, $5, 7500, 0, 'usd', '2026-11-28', true, $6,
                   'recorded_outside_asym', 'recorded_outside_asym', 'import')`,
          [
            importedGiftId,
            fx.A.tenant,
            `imp:${importedGiftId}`,
            donorId,
            second.entityId,
            importBatchId,
          ],
        );
        await db.query(
          `INSERT INTO public.posted_gift_lines
             (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, is_fee_cover, amount)
           VALUES ($1, $2, $3, 'usd', 1, $4, false, 7500)`,
          [fx.A.tenant, importedGiftId, second.entityId, second.fundId],
        );
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");

        const byEntityAndCurrency = (
          await db.query(
            `SELECT legal_entity_id, currency, SUM(effective_amount_cents)::BIGINT AS total, BOOL_OR(recorded_outside_asym) AS imported
               FROM public.posted_gift_effective_lines
              WHERE tenant_id = $1
              GROUP BY legal_entity_id, currency
              ORDER BY imported ASC`,
            [fx.A.tenant],
          )
        ).rows;

        expect(byEntityAndCurrency).toEqual([
          {
            legal_entity_id: fx.A.entity,
            currency: "usd",
            total: "11000",
            imported: false,
          },
          {
            legal_entity_id: second.entityId,
            currency: "usd",
            total: "7500",
            imported: true,
          },
        ]);

        for (const r of ["anon", "authenticated", "service_role"] as const) {
          await db.query("SAVEPOINT view_priv_check");
          await role(db, r);
          let code: string | null = null;

          try {
            await db.query(
              "SELECT 1 FROM public.posted_gift_effective_lines LIMIT 1",
            );
          } catch (error) {
            code = readFailure(error).code ?? null;
          }

          await db.query("ROLLBACK TO SAVEPOINT view_priv_check");
          expect(code, `role ${r} must be refused direct view SELECT`).toBe(
            "42501",
          );
        }

        await role(db, null);
      }));

    it("gates reviewed definer readers by staff authority and tenant isolation, and keeps service-role reader off authenticated", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const financeB = await staff(db, fx.B, "finance");
        const missionaryA = await createNonStaffCaller(fx.A);
        const email = uniqueEmail();
        await existingDonor(db, fx.A, { name: "Org A Donor", email });

        const intake = await giftIntake(db, fx.A, {
          contact: { email, first: "Org A", last: "Donor" },
          lines: [{ fund: fx.A.fund, amount: 4200 }],
        });

        await pay(db, intake);
        const sg = readStagedGift(await giftOf(db, intake.donationId));
        const updatedAt = await stagedUpdatedAt(sg.id);

        const approved = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [fx.A.tenant, sg.id, updatedAt, randomUUID(), "Approve org A gift"],
        );

        expect(approved.ok).toBe(true);

        const staffA = await asCaller(
          db,
          financeA,
          "SELECT tenant_id, fund_id, effective_amount_cents, currency FROM public.posted_gift_effective_lines_for_staff()",
          [],
        );

        expect(staffA.ok).toBe(true);
        expect(staffA.rows).toEqual([
          {
            tenant_id: fx.A.tenant,
            fund_id: fx.A.fund,
            effective_amount_cents: "4200",
            currency: "usd",
          },
        ]);

        const staffB = await asCaller(
          db,
          financeB,
          "SELECT tenant_id, effective_amount_cents FROM public.posted_gift_effective_lines_for_staff()",
          [],
        );

        expect(staffB.ok).toBe(true);
        expect(staffB.rows).toEqual([]);

        const nonStaffA = await asCaller(
          db,
          missionaryA,
          "SELECT tenant_id, effective_amount_cents FROM public.posted_gift_effective_lines_for_staff()",
          [],
        );

        expect(nonStaffA.ok).toBe(true);
        expect(nonStaffA.rows).toEqual([]);

        const authCallsServiceReader = await asCaller(
          db,
          financeA,
          "SELECT 1 FROM public.posted_gift_effective_lines_for_tenant($1)",
          [fx.A.tenant],
        );

        expect(authCallsServiceReader.ok).toBe(false);
        expect(authCallsServiceReader.code).toBe("42501");

        await role(db, "service_role");

        const svcA = (
          await db.query(
            "SELECT tenant_id, donation_id, effective_amount_cents, is_anonymous FROM public.posted_gift_effective_lines_for_tenant($1)",
            [fx.A.tenant],
          )
        ).rows;

        expect(svcA).toEqual([
          {
            tenant_id: fx.A.tenant,
            donation_id: intake.donationId,
            effective_amount_cents: "4200",
            is_anonymous: false,
          },
        ]);

        const svcB = (
          await db.query(
            "SELECT tenant_id FROM public.posted_gift_effective_lines_for_tenant($1)",
            [fx.B.tenant],
          )
        ).rows;

        expect(svcB).toEqual([]);
        await role(db, null);
      }));

    it("item 17: line_based_gift_lines reads intake pre-staging, reviewed staged_gift_allocations after re-split, and posted_gift_lines after posting", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const feeId = await feeFund(db, fx.A);
        const workerAId = await worker(db, fx.A, "restricted");
        const email = uniqueEmail();
        await existingDonor(db, fx.A, { name: "Split Donor", email });

        const intake = await giftIntake(db, fx.A, {
          contact: { email, first: "Split", last: "Donor" },
          lines: [
            { fund: fx.A.fund, amount: 10_000 },
            { fund: feeId, amount: 300, fee: true },
          ],
        });

        await role(db, "service_role");

        const preStaging = (
          await db.query(
            "SELECT fund_id, missionary_id, is_fee_cover, amount FROM public.line_based_gift_lines($1, $2) ORDER BY line_number",
            [fx.A.tenant, [intake.donationId]],
          )
        ).rows;

        await role(db, null);
        expect(preStaging).toEqual([
          {
            fund_id: fx.A.fund,
            missionary_id: null,
            is_fee_cover: false,
            amount: "10000",
          },
          {
            fund_id: feeId,
            missionary_id: null,
            is_fee_cover: true,
            amount: "300",
          },
        ]);

        await pay(db, intake);
        const sg = readStagedGift(await giftOf(db, intake.donationId));
        const updatedAt1 = await stagedUpdatedAt(sg.id);

        const reviewed = await asCaller(
          db,
          financeA,
          "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5)",
          [
            fx.A.tenant,
            sg.id,
            JSON.stringify([
              { missionary_id: workerAId, amount: 7000 },
              { fund_id: fx.A.fund, amount: 3000 },
              { fund_id: feeId, amount: 300 },
            ]),
            updatedAt1,
            "Donor requested missionary split",
          ],
        );

        expect(reviewed.ok).toBe(true);

        await role(db, "service_role");

        const afterReview = (
          await db.query(
            "SELECT fund_id, missionary_id, worker_public_name, is_fee_cover, amount FROM public.line_based_gift_lines($1, $2) ORDER BY line_number",
            [fx.A.tenant, [intake.donationId]],
          )
        ).rows;

        await role(db, null);
        expect(afterReview).toEqual([
          {
            fund_id: fx.A.fund,
            missionary_id: null,
            worker_public_name: null,
            is_fee_cover: false,
            amount: "3000",
          },
          {
            fund_id: feeId,
            missionary_id: null,
            worker_public_name: null,
            is_fee_cover: true,
            amount: "300",
          },
          {
            fund_id: null,
            missionary_id: workerAId,
            worker_public_name: "Field partner",
            is_fee_cover: false,
            amount: "7000",
          },
        ]);

        const holds = await db.query(
          "SELECT id,reason FROM public.staged_gift_holds WHERE tenant_id=$1 AND staged_gift_id=$2 AND resolved_at IS NULL",
          [fx.A.tenant, sg.id],
        );

        const holdId: unknown = expect.any(String);

        expect(holds.rows).toEqual([
          { id: holdId, reason: "restricted_worker" },
        ]);

        const resolution = await asCaller(
          db,
          financeA,
          "SELECT public.resolve_gift_hold($1,$2,$3)",
          [
            fx.A.tenant,
            readRow(holds.rows[0]).id,
            "Finance reviewed the restricted designation",
          ],
        );

        expect(resolution.ok, resolution.message).toBe(true);
        const updatedAt2 = await stagedUpdatedAt(sg.id);

        const approved = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5)",
          [
            fx.A.tenant,
            sg.id,
            updatedAt2,
            randomUUID(),
            "Approve reviewed split",
          ],
        );

        expect(approved.ok).toBe(true);

        await role(db, "service_role");

        const afterPost = (
          await db.query(
            "SELECT fund_id, missionary_id, worker_public_name, is_fee_cover, amount FROM public.line_based_gift_lines($1, $2) ORDER BY line_number",
            [fx.A.tenant, [intake.donationId]],
          )
        ).rows;

        await role(db, null);
        expect(afterPost).toEqual([
          {
            fund_id: fx.A.fund,
            missionary_id: null,
            worker_public_name: null,
            is_fee_cover: false,
            amount: "3000",
          },
          {
            fund_id: feeId,
            missionary_id: null,
            worker_public_name: null,
            is_fee_cover: true,
            amount: "300",
          },
          {
            fund_id: null,
            missionary_id: workerAId,
            worker_public_name: "Field partner",
            is_fee_cover: false,
            amount: "7000",
          },
        ]);
      }));

    it("never line 6 in SQL: donor_portal_login_lifetime and admin_contributions_summary exclude unposted line-based gifts and count posted gifts once alongside legacy gifts", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const feeId = await feeFund(db, fx.A);
        const workerAId = await worker(db, fx.A, "standard");
        const loginId = randomUUID();
        const email = uniqueEmail();

        const donorId = await existingDonor(db, fx.A, {
          name: "Totals Donor",
          email,
        });

        await role(db, null);
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [loginId, email],
        );
        await db.query(
          `INSERT INTO public.donations
             (tenant_id, donor_id, fund_id, amount, currency, status, gift_date)
           VALUES ($1, $2, $3, 2500, 'usd', 'completed', '2026-10-01')`,
          [fx.A.tenant, donorId, fx.A.fund],
        );

        const inReviewIntake = await giftIntake(db, fx.A, {
          actor: { user: loginId, email, confirmed: true },
          contact: { email, first: "Totals", last: "Donor" },
          lines: [
            { fund: fx.A.fund, amount: 8000 },
            { fund: feeId, amount: 240, fee: true },
          ],
        });

        await pay(db, inReviewIntake);

        const toPostIntake = await giftIntake(db, fx.A, {
          actor: { user: loginId, email, confirmed: true },
          contact: { email, first: "Totals", last: "Donor" },
          lines: [
            { fund: fx.A.fund, amount: 6000 },
            { missionary: workerAId, amount: 4000 },
            { fund: feeId, amount: 300, fee: true },
          ],
        });

        await pay(db, toPostIntake);

        await role(db, "service_role");

        const beforeLifetime = (
          await db.query(
            "SELECT given_cents, gift_count FROM public.donor_portal_login_lifetime($1, $2, $3)",
            [fx.A.tenant, donorId, loginId],
          )
        ).rows;

        const beforeSummary = (
          await db.query(
            "SELECT total_received, successful_count FROM public.admin_contributions_summary($1)",
            [fx.A.tenant],
          )
        ).rows;

        await role(db, null);

        expect(beforeLifetime).toEqual([
          { given_cents: "2500", gift_count: "1" },
        ]);
        expect(beforeSummary).toEqual([
          { total_received: "2500", successful_count: "1" },
        ]);

        const sg = readStagedGift(await giftOf(db, toPostIntake.donationId));
        const updatedAt = await stagedUpdatedAt(sg.id);

        const approved = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [
            fx.A.tenant,
            sg.id,
            updatedAt,
            randomUUID(),
            "Approve two-line gift",
          ],
        );

        expect(approved.ok).toBe(true);

        const postedGiftId = readText(
          readCommand(approved.rows[0]).posted_gift_id,
        );

        await role(db, "service_role");

        const afterLifetime = (
          await db.query(
            "SELECT given_cents, gift_count FROM public.donor_portal_login_lifetime($1, $2, $3)",
            [fx.A.tenant, donorId, loginId],
          )
        ).rows;

        const afterSummary = (
          await db.query(
            "SELECT total_received, successful_count FROM public.admin_contributions_summary($1)",
            [fx.A.tenant],
          )
        ).rows;

        const orgBSummary = (
          await db.query(
            "SELECT total_received, successful_count FROM public.admin_contributions_summary($1)",
            [fx.B.tenant],
          )
        ).rows;

        await role(db, null);

        expect(afterLifetime).toEqual([
          { given_cents: "12800", gift_count: "2" },
        ]);
        expect(afterSummary).toEqual([
          { total_received: "12500", successful_count: "2" },
        ]);
        expect(orgBSummary).toEqual([
          { total_received: "0", successful_count: "0" },
        ]);

        await allowOlderEntriesWithoutLine(db);
        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
           VALUES ($1, $2, NULL, $3, 'usd', 'refund_reversal', -2000, 'part-ref-1')`,
          [fx.A.tenant, postedGiftId, fx.A.entity],
        );

        await role(db, "service_role");

        const afterPartialRefundLifetime = (
          await db.query(
            "SELECT given_cents, gift_count FROM public.donor_portal_login_lifetime($1, $2, $3)",
            [fx.A.tenant, donorId, loginId],
          )
        ).rows;

        const afterPartialRefundSummary = (
          await db.query(
            "SELECT total_received, successful_count FROM public.admin_contributions_summary($1)",
            [fx.A.tenant],
          )
        ).rows;

        await role(db, null);

        expect(afterPartialRefundLifetime).toEqual([
          { given_cents: "10800", gift_count: "2" },
        ]);
        expect(afterPartialRefundSummary).toEqual([
          { total_received: "10500", successful_count: "2" },
        ]);
      }));

    it("R3: CRM list, lifetimeGiving sort, search and text page all compute legacy total_given plus posted effective lines from one place and isolate tenants", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const financeB = await staff(db, fx.B, "finance");
        const emailA = uniqueEmail("r3-a");
        const emailB = uniqueEmail("r3-b");

        const donorA = await existingDonor(db, fx.A, {
          name: "Alpha Donor R3",
          email: emailA,
        });

        const donorB = await existingDonor(db, fx.A, {
          name: "Beta Donor R3",
          email: emailB,
        });

        await role(db, null);
        await db.query(
          "UPDATE public.donors SET total_given = 50000 WHERE id = $1",
          [donorA],
        );
        await db.query(
          "UPDATE public.donors SET total_given = 55000 WHERE id = $1",
          [donorB],
        );
        await db.query(
          "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
          [fx.A.entity],
        );

        const inReview = await giftIntake(db, fx.A, {
          contact: { email: emailA, first: "Alpha", last: "Donor R3" },
          lines: [{ amount: 99_900 }],
        });

        await pay(db, inReview);

        const postedIntake = await giftIntake(db, fx.A, {
          contact: { email: emailA, first: "Alpha", last: "Donor R3" },
          lines: [{ amount: 10_000 }],
        });

        await pay(db, postedIntake);
        const sg = readStagedGift(await giftOf(db, postedIntake.donationId));
        const rev = await stagedUpdatedAt(sg.id);

        const approved = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [fx.A.tenant, sg.id, rev, randomUUID(), "Post R3 gift"],
        );

        expect(approved.ok).toBe(true);

        const listed = await asCaller(
          db,
          financeA,
          "SELECT id, total_given::text AS total_given FROM public.crm_donors_list($1) ORDER BY total_given DESC, id DESC",
          [fx.A.tenant],
        );

        expect(listed.ok, listed.message).toBe(true);
        expect(listed.rows).toEqual([
          { id: donorA, total_given: "60000" },
          { id: donorB, total_given: "55000" },
        ]);

        const searched = await asCaller(
          db,
          financeA,
          "SELECT id, total_given::text AS total_given FROM public.search_crm_donors($1, $2)",
          [fx.A.tenant, "Alpha Donor R3"],
        );

        expect(searched.ok, searched.message).toBe(true);
        expect(searched.rows).toEqual([{ id: donorA, total_given: "60000" }]);

        const textPage = await asCaller(
          db,
          financeA,
          "SELECT id, total_given::text AS total_given FROM public.crm_donor_text_page($1, 'name', false, 10)",
          [fx.A.tenant],
        );

        expect(textPage.ok, textPage.message).toBe(true);
        expect(textPage.rows).toEqual([
          { id: donorA, total_given: "60000" },
          { id: donorB, total_given: "55000" },
        ]);

        const crossTenant = await asCaller(
          db,
          financeB,
          "SELECT id FROM public.crm_donors_list($1)",
          [fx.A.tenant],
        );

        expect(crossTenant.ok).toBe(true);
        expect(crossTenant.rows).toEqual([]);
      }));

    it("A8(b) & A8(c): CRM list, lastGiftAt sort, search, text page and crm_donor_posted_summaries include posted gift_date and scope per-page summaries", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const financeB = await staff(db, fx.B, "finance");
        const emailA = uniqueEmail("a8-alpha");
        const emailB = uniqueEmail("a8-beta");
        const emailC = uniqueEmail("a8-gamma");

        const donorA = await existingDonor(db, fx.A, {
          name: "Alpha A8",
          email: emailA,
        });

        const donorB = await existingDonor(db, fx.A, {
          name: "Beta A8",
          email: emailB,
        });

        const donorC = await existingDonor(db, fx.A, {
          name: "Gamma A8",
          email: emailC,
        });

        await role(db, null);
        await db.query(
          "UPDATE public.donors SET total_given = 50000, last_gift_date = '2026-10-01T00:00:00Z'::timestamptz WHERE id = $1",
          [donorA],
        );
        await db.query(
          "UPDATE public.donors SET total_given = 55000, last_gift_date = '2026-10-15T00:00:00Z'::timestamptz WHERE id = $1",
          [donorB],
        );
        await db.query(
          "UPDATE public.donors SET total_given = 0, last_gift_date = NULL WHERE id = $1",
          [donorC],
        );
        await db.query(
          "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
          [fx.A.entity],
        );

        const inReviewB = await giftIntake(db, fx.A, {
          contact: { email: emailB, first: "Beta", last: "A8" },
          lines: [{ amount: 9900 }],
        });

        await pay(db, inReviewB);

        const postedA = await giftIntake(db, fx.A, {
          contact: { email: emailA, first: "Alpha", last: "A8" },
          lines: [{ amount: 10_000 }],
        });

        await pay(
          db,
          postedA,
          undefined,
          Date.parse("2026-11-20T17:00:00Z") / 1000,
        );
        await role(db, null);
        const sgA = readStagedGift(await giftOf(db, postedA.donationId));
        const revA = await stagedUpdatedAt(sgA.id);
        expect(
          (
            await asCaller(
              db,
              financeA,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
              [fx.A.tenant, sgA.id, revA, randomUUID(), "Post A8 gift A"],
            )
          ).ok,
        ).toBe(true);

        const postedC = await giftIntake(db, fx.A, {
          contact: { email: emailC, first: "Gamma", last: "A8" },
          lines: [{ amount: 3500 }],
        });

        await pay(
          db,
          postedC,
          undefined,
          Date.parse("2026-11-18T17:00:00Z") / 1000,
        );
        await role(db, null);
        const sgC = readStagedGift(await giftOf(db, postedC.donationId));
        const revC = await stagedUpdatedAt(sgC.id);
        expect(
          (
            await asCaller(
              db,
              financeA,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
              [fx.A.tenant, sgC.id, revC, randomUUID(), "Post A8 gift C"],
            )
          ).ok,
        ).toBe(true);

        const sortedByLastGift = await asCaller(
          db,
          financeA,
          `SELECT id, (last_gift_date AT TIME ZONE 'UTC')::date::text AS last_day
             FROM public.crm_donors_list($1)
            ORDER BY last_gift_date DESC NULLS LAST, id DESC`,
          [fx.A.tenant],
        );

        expect(sortedByLastGift.ok, sortedByLastGift.message).toBe(true);
        expect(sortedByLastGift.rows).toEqual([
          { id: donorA, last_day: "2026-11-20" },
          { id: donorC, last_day: "2026-11-18" },
          { id: donorB, last_day: "2026-10-15" },
        ]);

        const searchedC = await asCaller(
          db,
          financeA,
          `SELECT id, total_given::text AS total_given, (last_gift_date AT TIME ZONE 'UTC')::date::text AS last_day
             FROM public.search_crm_donors($1, $2)`,
          [fx.A.tenant, "Gamma A8"],
        );

        expect(searchedC.ok, searchedC.message).toBe(true);
        expect(searchedC.rows).toEqual([
          { id: donorC, total_given: "3500", last_day: "2026-11-18" },
        ]);

        const textPage = await asCaller(
          db,
          financeA,
          `SELECT id, (last_gift_date AT TIME ZONE 'UTC')::date::text AS last_day
             FROM public.crm_donor_text_page($1, 'name', false, 10)`,
          [fx.A.tenant],
        );

        expect(textPage.ok, textPage.message).toBe(true);
        expect(textPage.rows).toEqual([
          { id: donorA, last_day: "2026-11-20" },
          { id: donorB, last_day: "2026-10-15" },
          { id: donorC, last_day: "2026-11-18" },
        ]);

        const pageSummaries = await asCaller(
          db,
          financeA,
          `SELECT donor_id, posted_cents::text AS posted_cents, (last_posted_at AT TIME ZONE 'UTC')::date::text AS last_day
             FROM public.crm_donor_posted_summaries($1, $2::uuid[])
            ORDER BY donor_id`,
          [fx.A.tenant, [donorA, donorC]],
        );

        expect(pageSummaries.ok, pageSummaries.message).toBe(true);
        expect(pageSummaries.rows).toEqual(
          [
            { donor_id: donorA, posted_cents: "10000", last_day: "2026-11-20" },
            { donor_id: donorC, posted_cents: "3500", last_day: "2026-11-18" },
          ].sort((a, b) => a.donor_id.localeCompare(b.donor_id)),
        );

        const crossTenantSummary = await asCaller(
          db,
          financeB,
          "SELECT donor_id FROM public.crm_donor_posted_summaries($1, $2::uuid[])",
          [fx.A.tenant, [donorA, donorC]],
        );

        expect(crossTenantSummary.ok).toBe(true);
        expect(crossTenantSummary.rows).toEqual([]);
      }));

    it("R4: missionary_workspace_follower_requests counts non-anonymous posted gifts in donor_total_given, never anonymous or in-review gifts", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        await role(db, null);
        await db.query(
          "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
          [fx.A.entity],
        );

        const workerUserId = randomUUID();
        const workerPartyId = randomUUID();
        const workerId = randomUUID();
        const assignmentId = randomUUID();
        const workerEmail = uniqueEmail("r4-worker");
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [workerUserId, workerEmail],
        );
        await db.query(
          "INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
          [workerUserId, workerEmail],
        );
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Worker R4')",
          [workerPartyId, fx.A.tenant],
        );
        await db.query(
          "INSERT INTO public.missionaries (id, tenant_id, legal_entity_id, profile_id, party_id) VALUES ($1, $2, $3, $4, $5)",
          [workerId, fx.A.tenant, fx.A.entity, workerUserId, workerPartyId],
        );
        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'invitation')",
          [fx.A.tenant, workerUserId, workerPartyId],
        );
        await db.query(
          "INSERT INTO authz.memberships (id, user_id, tenant_id, role, is_active) VALUES ($1, $2, $3, 'missionary', true)",
          [assignmentId, workerUserId, fx.A.tenant],
        );

        const reviewEmail = uniqueEmail("r4-review");
        const anonEmail = uniqueEmail("r4-anon");
        const namedEmail = uniqueEmail("r4-named");

        const reviewDonor = await existingDonor(db, fx.A, {
          name: "Review Donor",
          email: reviewEmail,
        });

        const anonDonor = await existingDonor(db, fx.A, {
          name: "Anon Donor",
          email: anonEmail,
        });

        const namedDonor = await existingDonor(db, fx.A, {
          name: "Named Donor",
          email: namedEmail,
        });

        await role(db, null);

        for (const donorId of [reviewDonor, anonDonor, namedDonor]) {
          await db.query(
            "INSERT INTO public.follower_requests (tenant_id, ministry_assignment_id, donor_id, status) VALUES ($1, $3, $2, 'pending')",
            [fx.A.tenant, donorId, workerId],
          );
        }

        const reviewIntake = await giftIntake(db, fx.A, {
          contact: { email: reviewEmail, first: "Review", last: "Donor" },
          lines: [{ missionary: workerId, amount: 5000 }],
        });

        await pay(db, reviewIntake);

        const anonIntake = await giftIntake(db, fx.A, {
          contact: { email: anonEmail, first: "Anon", last: "Donor" },
          anonymous: true,
          lines: [{ missionary: workerId, amount: 7500 }],
        });

        await pay(db, anonIntake);
        const anonSg = readStagedGift(await giftOf(db, anonIntake.donationId));

        const anonApprove = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [
            fx.A.tenant,
            anonSg.id,
            await stagedUpdatedAt(anonSg.id),
            randomUUID(),
            "Post anonymous gift",
          ],
        );

        expect(anonApprove.ok).toBe(true);

        const development = await staff(db, fx.A, "development");

        const projected = await asCaller(
          db,
          development,
          "SELECT donor_id FROM public.posted_gift_effective_lines_for_staff()",
          [],
        );

        expect(projected.rows).toEqual([{ donor_id: null }]);

        const filtered = await asCaller(
          db,
          development,
          "SELECT count(*)::int AS count FROM public.posted_gift_effective_lines_for_staff($1)",
          [anonDonor],
        );

        expect(filtered.rows).toEqual([{ count: 0 }]);

        const finance = await asCaller(
          db,
          financeA,
          "SELECT donor_id FROM public.posted_gift_effective_lines_for_staff($1)",
          [anonDonor],
        );

        expect(finance.rows).toEqual([{ donor_id: anonDonor }]);

        const namedIntake = await giftIntake(db, fx.A, {
          contact: { email: namedEmail, first: "Named", last: "Donor" },
          lines: [{ missionary: workerId, amount: 10_000 }],
        });

        await pay(db, namedIntake);

        const namedSg = readStagedGift(
          await giftOf(db, namedIntake.donationId),
        );

        const namedApprove = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [
            fx.A.tenant,
            namedSg.id,
            await stagedUpdatedAt(namedSg.id),
            randomUUID(),
            "Post named gift",
          ],
        );

        expect(namedApprove.ok).toBe(true);

        await role(db, "service_role");

        const rows = (
          await db.query<{ donor_id: string; donor_total_given: string }>(
            "SELECT donor_id, donor_total_given::text AS donor_total_given FROM public.missionary_workspace_follower_requests($1, $2)",
            [fx.A.tenant, assignmentId],
          )
        ).rows;

        await role(db, null);

        const byDonor = new Map(
          rows.map((r) => [r.donor_id, Number(r.donor_total_given)]),
        );

        expect(byDonor.get(reviewDonor)).toBe(0);
        expect(byDonor.get(anonDonor)).toBe(0);
        expect(byDonor.get(namedDonor)).toBe(10_000);
      }));

    it("A5: missionary_workspace_follower_requests marks donor_total_given > 0 only for named posted gifts designated to THIS missionary (two-missionary case)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        await role(db, null);
        await db.query(
          "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
          [fx.A.entity],
        );

        const mkWorker = async (label: string) => {
          const userId = randomUUID();
          const partyId = randomUUID();
          const workerId = randomUUID();
          const assignmentId = randomUUID();
          const email = uniqueEmail(`a5-${label}`);
          await db.query(
            "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
            [userId, email],
          );
          await db.query(
            "INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
            [userId, email],
          );
          await db.query(
            "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
            [partyId, fx.A.tenant, `Worker ${label}`],
          );
          await db.query(
            "INSERT INTO public.missionaries (id, tenant_id, legal_entity_id, profile_id, party_id) VALUES ($1, $2, $3, $4, $5)",
            [workerId, fx.A.tenant, fx.A.entity, userId, partyId],
          );
          await db.query(
            "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'invitation')",
            [fx.A.tenant, userId, partyId],
          );
          await db.query(
            "INSERT INTO authz.memberships (id, user_id, tenant_id, role, is_active) VALUES ($1, $2, $3, 'missionary', true)",
            [assignmentId, userId, fx.A.tenant],
          );

          return { userId, workerId, assignmentId };
        };

        const workerA = await mkWorker("A");
        const workerB = await mkWorker("B");

        const mkDonor = async (label: string) => {
          const email = uniqueEmail(`a5-${label}`);

          const id = await existingDonor(db, fx.A, {
            name: `Donor ${label}`,
            email,
          });

          return { id, email };
        };

        const donorOnlyB = await mkDonor("OnlyB");
        const donorOnlyFund = await mkDonor("OnlyFund");
        const donorAnonA = await mkDonor("AnonA");
        const donorInReviewA = await mkDonor("InReviewA");
        const donorNamedA = await mkDonor("NamedA");

        await role(db, null);
        await db.query(
          "UPDATE public.donors SET total_given = 9000 WHERE id = $1",
          [donorOnlyB.id],
        );

        for (const d of [
          donorOnlyB,
          donorOnlyFund,
          donorAnonA,
          donorInReviewA,
          donorNamedA,
        ]) {
          await db.query(
            "INSERT INTO public.follower_requests (tenant_id, ministry_assignment_id, donor_id, status) VALUES ($1, $3, $2, 'pending')",
            [fx.A.tenant, d.id, workerA.workerId],
          );
        }

        await db.query(
          "INSERT INTO public.follower_requests (tenant_id, ministry_assignment_id, donor_id, status) VALUES ($1, $3, $2, 'pending')",
          [fx.A.tenant, donorOnlyB.id, workerB.workerId],
        );

        const postGift = async (
          email: string,
          first: string,
          last: string,
          line: { missionary?: string; fund?: string; amount: number },
          anonymous = false,
        ) => {
          const intake = await giftIntake(db, fx.A, {
            contact: { email, first, last },
            anonymous,
            lines: [line],
          });

          await pay(db, intake);
          const sg = readStagedGift(await giftOf(db, intake.donationId));

          const res = await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
            [
              fx.A.tenant,
              sg.id,
              await stagedUpdatedAt(sg.id),
              randomUUID(),
              `Approve A5 ${last}`,
            ],
          );

          expect(res.ok).toBe(true);
        };

        await postGift(donorOnlyB.email, "Donor", "OnlyB", {
          missionary: workerB.workerId,
          amount: 12_000,
        });
        await postGift(donorOnlyFund.email, "Donor", "OnlyFund", {
          fund: fx.A.fund,
          amount: 8000,
        });
        await postGift(
          donorAnonA.email,
          "Donor",
          "AnonA",
          { missionary: workerA.workerId, amount: 7500 },
          true,
        );
        await postGift(donorNamedA.email, "Donor", "NamedA", {
          missionary: workerA.workerId,
          amount: 10_000,
        });

        const inReviewIntake = await giftIntake(db, fx.A, {
          contact: {
            email: donorInReviewA.email,
            first: "Donor",
            last: "InReviewA",
          },
          lines: [{ missionary: workerA.workerId, amount: 5000 }],
        });

        await pay(db, inReviewIntake);

        await role(db, "service_role");

        const rowsA = (
          await db.query<{ donor_id: string; donor_total_given: string }>(
            "SELECT donor_id, donor_total_given::text AS donor_total_given FROM public.missionary_workspace_follower_requests($1, $2)",
            [fx.A.tenant, workerA.assignmentId],
          )
        ).rows;

        const rowsB = (
          await db.query<{ donor_id: string; donor_total_given: string }>(
            "SELECT donor_id, donor_total_given::text AS donor_total_given FROM public.missionary_workspace_follower_requests($1, $2)",
            [fx.A.tenant, workerB.assignmentId],
          )
        ).rows;

        await role(db, null);

        const mapA = new Map(
          rowsA.map((r) => [r.donor_id, Number(r.donor_total_given)]),
        );

        const mapB = new Map(
          rowsB.map((r) => [r.donor_id, Number(r.donor_total_given)]),
        );

        expect(mapA.get(donorOnlyB.id)).toBe(0);
        expect(mapA.get(donorOnlyFund.id)).toBe(0);
        expect(mapA.get(donorAnonA.id)).toBe(0);
        expect(mapA.get(donorInReviewA.id)).toBe(0);
        expect(mapA.get(donorNamedA.id)).toBe(10_000);
        expect(mapB.get(donorOnlyB.id)).toBe(12_000);
      }));

    it("R7: donor_portal_login_lifetime and posted_gift_effective_lines_for_tenant include the remaining fee cover while posted_gift_effective_lines view and admin_contributions_summary stay designated-only", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const feeId = await feeFund(db, fx.A);
        const workerAId = await worker(db, fx.A, "standard");
        const loginId = randomUUID();
        const email = uniqueEmail("r7-fee");

        const donorId = await existingDonor(db, fx.A, {
          name: "Covered Fee",
          email,
        });

        await role(db, null);
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [loginId, email],
        );
        await db.query(
          "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
          [fx.A.entity],
        );

        const intake = await giftIntake(db, fx.A, {
          actor: { user: loginId, email, confirmed: true },
          contact: { email, first: "Covered", last: "Fee" },
          lines: [
            { missionary: workerAId, amount: 10_000 },
            { fund: feeId, amount: 300, fee: true },
          ],
        });

        await pay(db, intake);
        const sg = readStagedGift(await giftOf(db, intake.donationId));

        const approved = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [
            fx.A.tenant,
            sg.id,
            await stagedUpdatedAt(sg.id),
            randomUUID(),
            "Approve fee-covered gift",
          ],
        );

        expect(approved.ok).toBe(true);

        const postedGiftId = readText(
          readCommand(approved.rows[0]).posted_gift_id,
        );

        await role(db, null);

        const viewCols = (
          await db.query(
            "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'posted_gift_effective_lines' ORDER BY ordinal_position",
          )
        ).rows.map((r) => readText(readRow(r).column_name));

        expect(viewCols).toHaveLength(10);

        await role(db, "service_role");

        const tenantLines = (
          await db.query(
            "SELECT effective_amount_cents::text AS effective_amount_cents, fee_cover_amount_cents::text AS fee_cover_amount_cents FROM public.posted_gift_effective_lines_for_tenant($1, $2)",
            [fx.A.tenant, donorId],
          )
        ).rows;

        const donorLifetime = (
          await db.query(
            "SELECT given_cents, gift_count FROM public.donor_portal_login_lifetime($1, $2, $3)",
            [fx.A.tenant, donorId, loginId],
          )
        ).rows;

        const adminSummary = (
          await db.query(
            "SELECT total_received, successful_count FROM public.admin_contributions_summary($1)",
            [fx.A.tenant],
          )
        ).rows;

        await role(db, null);

        expect(tenantLines).toEqual([
          { effective_amount_cents: "10000", fee_cover_amount_cents: "300" },
        ]);
        expect(donorLifetime).toEqual([
          { given_cents: "10300", gift_count: "1" },
        ]);
        expect(adminSummary).toEqual([
          { total_received: "10000", successful_count: "1" },
        ]);

        const refunded = await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
           SELECT tenant_id, posted_gift_id, id, $3, 'usd', 'refund_reversal', -amount, 'full-ref-r7/' || id
             FROM public.posted_gift_lines WHERE tenant_id = $1 AND posted_gift_id = $2`,
          [fx.A.tenant, postedGiftId, fx.A.entity],
        );

        expect(refunded.rowCount).toBe(2);

        await role(db, "service_role");

        const afterFullRefundLifetime = (
          await db.query(
            "SELECT given_cents, gift_count FROM public.donor_portal_login_lifetime($1, $2, $3)",
            [fx.A.tenant, donorId, loginId],
          )
        ).rows;

        await role(db, null);
        expect(afterFullRefundLifetime).toEqual([
          { given_cents: "0", gift_count: "0" },
        ]);
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 2b R2 & R5: two-session stale revision checks through contribution dependencies (real stack, both orders)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in realstack R2 test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function withTwoSessions<T>(
      fn: (s1: Client, s2: Client, fx: Fixture) => Promise<T>,
    ): Promise<T> {
      const fx = await seedTwoTenants(db);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [fx.A.entity],
      );
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        return await fn(s1, s2, fx);
      } finally {
        await Promise.allSettled([s1.end(), s2.end()]);
        await removeTwoTenants(db, fx);
      }
    }

    async function prepareCallerTx(client: Client, who: Staff) {
      await client.query("BEGIN");

      const sessionId = await fixtureSessionId(
        client,
        "authenticated",
        who.user,
      );

      await client.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true),
                set_config('app.current_tenant_id', '', true)`,
        [
          JSON.stringify({
            session_id: sessionId,
            sub: who.user,
            role: "authenticated",
          }),
          JSON.stringify({
            "x-asym-tenant": who.tenant,
            "x-asym-assignment": who.assignment,
          }),
        ],
      );
      await client.query("SET LOCAL ROLE authenticated");
    }

    async function committedPaidGift(side: Side, donorEmail: string) {
      await role(db, null);
      await db.query("BEGIN");

      try {
        const intake = await giftIntake(db, side, {
          contact: { email: donorEmail, first: "Initial", last: "Donor" },
          lines: [{ amount: 5000 }],
        });

        await pay(db, intake);
        await role(db, null);

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query("COMMIT");
        const gift = readStagedGift(await giftOf(db, intake.donationId));

        const rev = readText(
          readRow(
            (
              await db.query(
                "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
                [gift.id],
              )
            ).rows[0],
          ).updated_at,
        );

        return {
          donationId: intake.donationId,
          stagedGiftId: gift.id,
          rev,
        };
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    }

    function sessionCommands(client: Client) {
      async function run(sql: string, params: unknown[], fallback: string) {
        try {
          const res = await client.query<{ r: Json }>(sql, params);

          return res.rows[0]?.r ?? null;
        } catch (error) {
          const pgError = readFailure(error);

          const described = describePostingCommandRefusal(
            { code: pgError.code, message: pgError.message ?? String(error) },
            fallback,
          );

          throw new ApiHttpError(described.status, described.message);
        }
      }

      return {
        relink: (input: {
          tenantId: string;
          stagedGiftId: string;
          donorId: string;
          expectedStagedGiftUpdatedAt: string;
          reason: string;
        }) =>
          run(
            "SELECT public.relink_staged_gift_donor($1, $2, $3, $4::timestamptz, $5, $6, true) AS r",
            [
              input.tenantId,
              input.stagedGiftId,
              input.donorId,
              input.expectedStagedGiftUpdatedAt,
              input.reason,
              "contribution_hub",
            ],
            "Failed to relink staged gift donor.",
          ),
        approve: (input: {
          tenantId: string;
          stagedGiftId: string;
          expectedStagedGiftUpdatedAt: string;
          idempotencyKey: string;
          note: string;
        }) =>
          run(
            "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
            [
              input.tenantId,
              input.stagedGiftId,
              input.expectedStagedGiftUpdatedAt,
              input.idempotencyKey,
              input.note,
            ],
            "Failed to approve and post staged gift.",
          ),
      };
    }

    function registerStalePageRaces(order: "s1_first" | "s2_first") {
      it(`relink vs relink (${order}): stale page revision refuses 409 in plain words and preserves winner (D-18, AL-2681: the commands run as the route runs them on the caller's session, the six-argument relink, and the starting donor is read before the lead relink)`, () =>
        withTwoSessions(async (s1, s2, fx) => {
          const financeA = await staff(db, fx.A, "finance");
          const email1 = uniqueEmail("d1");

          const d1 = await existingDonor(db, fx.A, {
            name: "Initial Donor",
            email: email1,
          });

          const d2 = await existingDonor(db, fx.A, {
            name: "Donor 2",
            email: uniqueEmail("d2"),
          });

          const d3 = await existingDonor(db, fx.A, {
            name: "Donor 3",
            email: uniqueEmail("d3"),
          });

          const gift = await committedPaidGift(fx.A, email1);

          const [leader, follower] = order === "s1_first" ? [s1, s2] : [s2, s1];
          const followerPid = await pidOf(follower);

          const leaderCommands = sessionCommands(leader);

          const followerCommands = sessionCommands(follower);

          await prepareCallerTx(leader, financeA);

          expect(
            readRow(
              (
                await db.query(
                  "SELECT donor_id FROM public.staged_gifts WHERE id = $1",
                  [gift.stagedGiftId],
                )
              ).rows[0],
            ).donor_id,
          ).toBe(d1);

          await leaderCommands.relink({
            tenantId: fx.A.tenant,
            stagedGiftId: gift.stagedGiftId,
            donorId: d2,
            expectedStagedGiftUpdatedAt: gift.rev,
            reason: "Reviewer B relinks to D2",
          });

          await prepareCallerTx(follower, financeA);

          const followerPromise = commandResult(
            followerCommands.relink({
              tenantId: fx.A.tenant,
              stagedGiftId: gift.stagedGiftId,
              donorId: d3,
              expectedStagedGiftUpdatedAt: gift.rev,
              reason: "Reviewer A stale relink to D3",
            }),
          );

          const waited = await blockedBy(db, followerPid);
          await leader.query("COMMIT");
          const followOutcome = await followerPromise;
          await follower.query("ROLLBACK");

          expect(waited).toBe(true);

          const staleRelink: unknown = expect.stringMatching(
            /another person changed this gift/i,
          );

          expect(followOutcome).toMatchObject({
            ok: false,
            error: {
              status: 409,
              message: staleRelink,
            },
          });

          const currentDonor = readText(
            readRow(
              (
                await db.query(
                  "SELECT donor_id FROM public.staged_gifts WHERE id = $1",
                  [gift.stagedGiftId],
                )
              ).rows[0],
            ).donor_id,
          );

          expect(currentDonor).toBe(d2);

          await prepareCallerTx(follower, financeA);

          const sequentialStale = await commandResult(
            followerCommands.relink({
              tenantId: fx.A.tenant,
              stagedGiftId: gift.stagedGiftId,
              donorId: d3,
              expectedStagedGiftUpdatedAt: gift.rev,
              reason: "Stale page relinks after commit",
            }),
          );

          await follower.query("ROLLBACK");

          const staleAfterCommit: unknown = expect.stringMatching(
            /another person changed this gift/i,
          );

          expect(sequentialStale).toMatchObject({
            ok: false,
            error: {
              status: 409,
              message: staleAfterCommit,
            },
          });

          const donorAfterSequential = readText(
            readRow(
              (
                await db.query(
                  "SELECT donor_id FROM public.staged_gifts WHERE id = $1",
                  [gift.stagedGiftId],
                )
              ).rows[0],
            ).donor_id,
          );

          expect(donorAfterSequential).toBe(d2);
        }));

      it(`approve after concurrent relink (${order}): stale approve refuses 409 in plain words and never posts`, () =>
        withTwoSessions(async (s1, s2, fx) => {
          const financeA = await staff(db, fx.A, "finance");
          const email1 = uniqueEmail("a1");
          await existingDonor(db, fx.A, {
            name: "Initial Donor",
            email: email1,
          });

          const d2 = await existingDonor(db, fx.A, {
            name: "Donor 2",
            email: uniqueEmail("a2"),
          });

          const gift = await committedPaidGift(fx.A, email1);

          const [leader, follower] = order === "s1_first" ? [s1, s2] : [s2, s1];

          const leaderCommands = sessionCommands(leader);

          const followerCommands = sessionCommands(follower);

          await prepareCallerTx(leader, financeA);
          await leaderCommands.relink({
            tenantId: fx.A.tenant,
            stagedGiftId: gift.stagedGiftId,
            donorId: d2,
            expectedStagedGiftUpdatedAt: gift.rev,
            reason: "Relink donor before approval",
          });
          await leader.query("COMMIT");

          await prepareCallerTx(follower, financeA);

          const approveOutcome = await commandResult(
            followerCommands.approve({
              tenantId: fx.A.tenant,
              stagedGiftId: gift.stagedGiftId,
              expectedStagedGiftUpdatedAt: gift.rev,
              note: "Approve from stale page",
              idempotencyKey: randomUUID(),
            }),
          );

          await follower.query("ROLLBACK");

          const staleApproval: unknown = expect.stringMatching(
            /another person changed this gift/i,
          );

          expect(approveOutcome).toMatchObject({
            ok: false,
            error: {
              status: 409,
              message: staleApproval,
            },
          });

          const postedCount = readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.posted_gifts WHERE tenant_id = $1 AND staged_gift_id = $2",
                  [fx.A.tenant, gift.stagedGiftId],
                )
              ).rows[0],
            ).n,
          );

          expect(postedCount).toBe(0);
        }));

      it(`approve vs approve (${order}): one posts, second refuses 409 in plain words (FR-103, AL-2671: one finance person sends both, so the refusal says the gift is already posted, not that another person posted it)`, () =>
        withTwoSessions(async (s1, s2, fx) => {
          const financeA = await staff(db, fx.A, "finance");
          const email1 = uniqueEmail("p1");
          await existingDonor(db, fx.A, {
            name: "Initial Donor",
            email: email1,
          });
          const gift = await committedPaidGift(fx.A, email1);

          const [leader, follower] = order === "s1_first" ? [s1, s2] : [s2, s1];
          const followerPid = await pidOf(follower);

          const leaderCommands = sessionCommands(leader);

          const followerCommands = sessionCommands(follower);

          await prepareCallerTx(leader, financeA);
          await leaderCommands.approve({
            tenantId: fx.A.tenant,
            stagedGiftId: gift.stagedGiftId,
            expectedStagedGiftUpdatedAt: gift.rev,
            note: "Leader approves",
            idempotencyKey: randomUUID(),
          });

          await prepareCallerTx(follower, financeA);

          const followerPromise = commandResult(
            followerCommands.approve({
              tenantId: fx.A.tenant,
              stagedGiftId: gift.stagedGiftId,
              expectedStagedGiftUpdatedAt: gift.rev,
              note: "Follower stale approve",
              idempotencyKey: randomUUID(),
            }),
          );

          const waited = await blockedBy(db, followerPid);
          await leader.query("COMMIT");
          const followOutcome = await followerPromise;
          await follower.query("ROLLBACK");

          expect(waited).toBe(true);

          const stalePosting: unknown = expect.stringMatching(
            /this gift is already posted/i,
          );

          expect(followOutcome).toMatchObject({
            ok: false,
            error: {
              status: 409,
              message: stalePosting,
            },
          });

          const postedCount = readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.posted_gifts WHERE tenant_id = $1 AND staged_gift_id = $2",
                  [fx.A.tenant, gift.stagedGiftId],
                )
              ).rows[0],
            ).n,
          );

          expect(postedCount).toBe(1);
        }));
    }

    registerStalePageRaces("s1_first");
    registerStalePageRaces("s2_first");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 2b R6: two-session receipt claim concurrency under donations FOR UPDATE (real stack, both orders)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function withTwoSessions<T>(
      fn: (
        s1: Client,
        s2: Client,
        fx: Fixture,
        donationId: string,
      ) => Promise<T>,
    ): Promise<T> {
      const fx = await seedTwoTenants(db);

      const donorId = await existingDonor(db, fx.A, {
        name: "R6 Receipt Donor",
        email: uniqueEmail("r6-donor"),
      });

      const donationId = randomUUID();
      await role(db, null);
      await db.query(
        `INSERT INTO public.donations
           (id, tenant_id, donor_id, fund_id, amount, currency, status, gift_date, intake_format)
         VALUES ($1, $2, $3, $4, 25000, 'usd', 'completed', DATE '2026-11-10', 'legacy_header')`,
        [donationId, fx.A.tenant, donorId, fx.A.fund],
      );
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        return await fn(s1, s2, fx, donationId);
      } finally {
        await Promise.allSettled([
          s1.query("ROLLBACK").catch(() => undefined),
          s2.query("ROLLBACK").catch(() => undefined),
        ]);
        await Promise.allSettled([s1.end(), s2.end()]);
        await role(db, null);
        await db.query(
          "DELETE FROM public.email_send_logs WHERE tenant_id = $1",
          [fx.A.tenant],
        );
        await db.query(
          "DELETE FROM public.contribution_receipt_snapshots WHERE tenant_id = $1",
          [fx.A.tenant],
        );
        await db.query(
          "DELETE FROM public.contribution_adjustments WHERE tenant_id = $1",
          [fx.A.tenant],
        );
        await db.query("DELETE FROM public.donations WHERE tenant_id = $1", [
          fx.A.tenant,
        ]);
        await removeTwoTenants(db, fx);
      }
    }

    type ClaimRow = {
      outcome: string;
      snapshot_id: string | null;
      last_send_status: string | null;
      is_superseded: boolean;
    };

    async function beginServiceTx(client: Client) {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE service_role");
    }

    async function claimInTx(
      client: Client,
      tenantId: string,
      donationId: string,
      adjustmentId: string,
      kind: "email" | "pdf",
      allowResend = true,
    ): Promise<ClaimRow> {
      const res = await client.query<ClaimRow>(
        `SELECT outcome, snapshot_id, last_send_status, is_superseded
           FROM public.claim_correction_receipt_snapshot($1::uuid, $2::uuid, $3::uuid, $4::text, $5::jsonb, $6::boolean, 300000)`,
        [
          tenantId,
          donationId,
          adjustmentId,
          kind,
          JSON.stringify({ version: 1, adjustmentId }),
          allowResend,
        ],
      );

      return must(res.rows[0]);
    }

    function registerAdjustmentRaces(order: "s1_first" | "s2_first") {
      it(`ordered adjustments (${order}): older adjustment is superseded and only newer adjustment proceeds`, () =>
        withTwoSessions(async (s1, s2, fx, donationId) => {
          const adjOlder = randomUUID();
          const adjNewer = randomUUID();
          await db.query(
            `INSERT INTO public.contribution_adjustments
               (id, tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface, created_at)
             VALUES
               ($1, $3, $4, 'amount_correction', 'applied', '{"amount":20000}'::jsonb, 'first', 'contribution_hub', '2026-06-01T10:00:00.000100+00:00'::timestamptz),
               ($2, $3, $4, 'amount_correction', 'applied', '{"amount":18000}'::jsonb, 'second', 'contribution_hub', '2026-06-01T10:00:00.000200+00:00'::timestamptz)`,
            [adjOlder, adjNewer, fx.A.tenant, donationId],
          );

          const [leader, follower, leaderAdj, followerAdj] =
            order === "s1_first"
              ? [s1, s2, adjOlder, adjNewer]
              : [s2, s1, adjNewer, adjOlder];

          const followerPid = await pidOf(follower);

          await beginServiceTx(leader);

          const leaderRes = await claimInTx(
            leader,
            fx.A.tenant,
            donationId,
            leaderAdj,
            "email",
          );

          await beginServiceTx(follower);

          const followerPromise = claimInTx(
            follower,
            fx.A.tenant,
            donationId,
            followerAdj,
            "email",
          );

          const waited = await blockedBy(db, followerPid);
          await leader.query("COMMIT");
          const followerRes = await followerPromise;
          await follower.query("COMMIT");

          expect(waited).toBe(true);
          const olderRes = order === "s1_first" ? leaderRes : followerRes;
          const newerRes = order === "s1_first" ? followerRes : leaderRes;
          expect(olderRes).toMatchObject({
            outcome: "superseded",
            snapshot_id: null,
          });
          expect(newerRes.outcome).toBe("proceed");
          expect(newerRes.snapshot_id).toBeTruthy();

          const snaps = (
            await db.query<
              Pick<Tables<"contribution_receipt_snapshots">, "adjustment_id">
            >(
              "SELECT adjustment_id FROM public.contribution_receipt_snapshots WHERE tenant_id = $1 AND donation_id = $2",
              [fx.A.tenant, donationId],
            )
          ).rows;

          expect(snaps).toEqual([{ adjustment_id: adjNewer }]);
        }));

      it(`equal-timestamp adjustments (${order}): strict (created_at, id) tie-break lets exactly one proceed`, () =>
        withTwoSessions(async (s1, s2, fx, donationId) => {
          const adjustments: [string, string] = [randomUUID(), randomUUID()];
          adjustments.sort();
          const [adjLow, adjHigh] = adjustments;

          await db.query(
            `INSERT INTO public.contribution_adjustments
               (id, tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface, created_at)
             VALUES
               ($1, $3, $4, 'amount_correction', 'applied', '{"amount":20000}'::jsonb, 'tie-low', 'contribution_hub', '2026-06-01T10:00:00.000000+00:00'::timestamptz),
               ($2, $3, $4, 'amount_correction', 'applied', '{"amount":18000}'::jsonb, 'tie-high', 'contribution_hub', '2026-06-01T10:00:00.000000+00:00'::timestamptz)`,
            [adjLow, adjHigh, fx.A.tenant, donationId],
          );

          const [leader, follower, leaderAdj, followerAdj] =
            order === "s1_first"
              ? [s1, s2, adjLow, adjHigh]
              : [s2, s1, adjHigh, adjLow];

          const followerPid = await pidOf(follower);

          await beginServiceTx(leader);

          const leaderRes = await claimInTx(
            leader,
            fx.A.tenant,
            donationId,
            leaderAdj,
            "email",
          );

          await beginServiceTx(follower);

          const followerPromise = claimInTx(
            follower,
            fx.A.tenant,
            donationId,
            followerAdj,
            "email",
          );

          const waited = await blockedBy(db, followerPid);
          await leader.query("COMMIT");
          const followerRes = await followerPromise;
          await follower.query("COMMIT");

          expect(waited).toBe(true);
          const lowRes = order === "s1_first" ? leaderRes : followerRes;
          const highRes = order === "s1_first" ? followerRes : leaderRes;
          expect(lowRes).toMatchObject({
            outcome: "superseded",
            snapshot_id: null,
          });
          expect(highRes.outcome).toBe("proceed");
          expect(highRes.snapshot_id).toBeTruthy();

          const snaps = (
            await db.query<
              Pick<Tables<"contribution_receipt_snapshots">, "adjustment_id">
            >(
              "SELECT adjustment_id FROM public.contribution_receipt_snapshots WHERE tenant_id = $1 AND donation_id = $2",
              [fx.A.tenant, donationId],
            )
          ).rows;

          expect(snaps).toEqual([{ adjustment_id: adjHigh }]);
        }));

      it(`same-adjustment concurrent send (${order}): one proceeds and the competing session sees existing_in_flight`, () =>
        withTwoSessions(async (s1, s2, fx, donationId) => {
          const adjId = randomUUID();
          await db.query(
            `INSERT INTO public.contribution_adjustments
               (id, tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface)
             VALUES
               ($1, $2, $3, 'amount_correction', 'applied', '{"amount":20000}'::jsonb, 'same-adj', 'contribution_hub')`,
            [adjId, fx.A.tenant, donationId],
          );

          const [leader, follower] = order === "s1_first" ? [s1, s2] : [s2, s1];
          const followerPid = await pidOf(follower);

          await beginServiceTx(leader);

          const leaderRes = await claimInTx(
            leader,
            fx.A.tenant,
            donationId,
            adjId,
            "email",
          );

          await beginServiceTx(follower);

          const followerPromise = claimInTx(
            follower,
            fx.A.tenant,
            donationId,
            adjId,
            "email",
          );

          const waited = await blockedBy(db, followerPid);
          await leader.query("COMMIT");
          const followerRes = await followerPromise;
          await follower.query("COMMIT");

          expect(waited).toBe(true);
          expect(leaderRes.outcome).toBe("proceed");
          expect(followerRes.outcome).toBe("existing_in_flight");
          expect(followerRes.snapshot_id).toBe(leaderRes.snapshot_id);
        }));

      it(`same-adjustment concurrent retry after failed send (${order}): exactly one retries and the other sees existing_in_flight`, () =>
        withTwoSessions(async (s1, s2, fx, donationId) => {
          const adjId = randomUUID();
          const snapId = randomUUID();
          await db.query(
            `INSERT INTO public.contribution_adjustments
               (id, tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface)
             VALUES
               ($1, $2, $3, 'amount_correction', 'applied', '{"amount":20000}'::jsonb, 'retry-adj', 'contribution_hub')`,
            [adjId, fx.A.tenant, donationId],
          );
          await db.query(
            `INSERT INTO public.contribution_receipt_snapshots
               (id, tenant_id, donation_id, adjustment_id, kind, content, created_at)
             VALUES
               ($1, $2, $3, $4, 'email', '{"version":1}'::jsonb, now() - interval '10 minutes')`,
            [snapId, fx.A.tenant, donationId, adjId],
          );
          await db.query(
            `INSERT INTO public.email_send_logs
               (tenant_id, idempotency_key, correlation_id, status, metadata, requested_at)
             VALUES
               ($1, $2, $3, 'failed', jsonb_build_object('receiptSnapshotId', $4::text), now() - interval '9 minutes')`,
            [fx.A.tenant, `fail-${snapId}`, `corr-${snapId}`, snapId],
          );

          const [leader, follower] = order === "s1_first" ? [s1, s2] : [s2, s1];
          const followerPid = await pidOf(follower);

          await beginServiceTx(leader);

          const leaderRes = await claimInTx(
            leader,
            fx.A.tenant,
            donationId,
            adjId,
            "email",
            true,
          );

          await beginServiceTx(follower);

          const followerPromise = claimInTx(
            follower,
            fx.A.tenant,
            donationId,
            adjId,
            "email",
            true,
          );

          const waited = await blockedBy(db, followerPid);
          await leader.query("COMMIT");
          const followerRes = await followerPromise;
          await follower.query("COMMIT");

          expect(waited).toBe(true);
          expect(leaderRes).toMatchObject({
            outcome: "proceed",
            snapshot_id: snapId,
          });
          expect(followerRes).toMatchObject({
            outcome: "existing_in_flight",
            snapshot_id: snapId,
          });
        }));
    }

    registerAdjustmentRaces("s1_first");
    registerAdjustmentRaces("s2_first");

    it("A7: S1 claims A1, then S2 commits A2, claims and sends -> send-time check rejects A1 as superseded and keeps A2 current", () =>
      withTwoSessions(async (s1, s2, fx, donationId) => {
        const adj1 = randomUUID();
        const adj2 = randomUUID();
        await db.query(
          `INSERT INTO public.contribution_adjustments
             (id, tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface, created_at)
           VALUES
             ($1, $2, $3, 'amount_correction', 'applied', '{"amount":20000}'::jsonb, 'a7-first', 'contribution_hub', '2026-06-01T10:00:00.000100+00:00'::timestamptz)`,
          [adj1, fx.A.tenant, donationId],
        );

        await beginServiceTx(s1);

        const claim1 = await claimInTx(
          s1,
          fx.A.tenant,
          donationId,
          adj1,
          "email",
        );

        await s1.query("COMMIT");
        expect(claim1.outcome).toBe("proceed");
        expect(claim1.snapshot_id).toBeTruthy();

        await db.query(
          `INSERT INTO public.contribution_adjustments
             (id, tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface, created_at)
           VALUES
             ($1, $2, $3, 'amount_correction', 'applied', '{"amount":18000}'::jsonb, 'a7-second', 'contribution_hub', '2026-06-01T10:00:00.000200+00:00'::timestamptz)`,
          [adj2, fx.A.tenant, donationId],
        );

        await beginServiceTx(s2);

        const claim2 = await claimInTx(
          s2,
          fx.A.tenant,
          donationId,
          adj2,
          "email",
        );

        await s2.query("COMMIT");
        expect(claim2.outcome).toBe("proceed");
        expect(claim2.snapshot_id).toBeTruthy();

        await db.query(
          `INSERT INTO public.email_send_logs
             (tenant_id, idempotency_key, correlation_id, status, metadata, requested_at, sent_at)
           VALUES
             ($1, $2, $3, 'sent', jsonb_build_object('receiptSnapshotId', $4::text), now(), now())`,
          [
            fx.A.tenant,
            `a7-sent-${claim2.snapshot_id}`,
            `corr-${claim2.snapshot_id}`,
            claim2.snapshot_id,
          ],
        );

        await beginServiceTx(s1);

        const a1Current = readBoolean(
          readRow(
            (
              await s1.query(
                `SELECT public.check_correction_receipt_claim_current($1::uuid, $2::uuid, $3::uuid, $4::uuid) AS current`,
                [fx.A.tenant, donationId, adj1, claim1.snapshot_id],
              )
            ).rows[0],
          ).current,
        );

        await s1.query("COMMIT");
        expect(a1Current).toBe(false);

        await beginServiceTx(s2);

        const a2Current = readBoolean(
          readRow(
            (
              await s2.query(
                `SELECT public.check_correction_receipt_claim_current($1::uuid, $2::uuid, $3::uuid, $4::uuid) AS current`,
                [fx.A.tenant, donationId, adj2, claim2.snapshot_id],
              )
            ).rows[0],
          ).current,
        );

        await s2.query("COMMIT");
        expect(a2Current).toBe(true);

        await beginServiceTx(s1);

        const a1ReplayClaim = await claimInTx(
          s1,
          fx.A.tenant,
          donationId,
          adj1,
          "email",
          true,
        );

        await s1.query("COMMIT");
        expect(a1ReplayClaim.outcome).toBe("superseded");

        await s1.query("BEGIN");
        await s1.query("SET LOCAL ROLE authenticated");

        const authDenied = await commandResult(
          s1.query(
            `SELECT public.check_correction_receipt_claim_current($1::uuid, $2::uuid, $3::uuid, $4::uuid)`,
            [fx.A.tenant, donationId, adj1, claim1.snapshot_id],
          ),
        );

        await s1.query("ROLLBACK");
        expect(
          authDenied.ok
            ? authDenied
            : { ok: false, code: readFailure(authDenied.error).code },
        ).toEqual({ ok: false, code: "42501" });
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 2b Addendum 1 (A1, A2, A3): line-based pre-posting guards, shared lock serialization, and atomic correction-request decisions (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function withTwoSessionsLineGift<T>(
      fn: (ctx: {
        s1: Client;
        s2: Client;
        fx: Fixture;
        finance: Staff;
        donationId: string;
        stagedGiftId: string;
        stagedUpdatedAt: string;
      }) => Promise<T>,
    ): Promise<T> {
      await db.query("BEGIN");
      let fx: Fixture;
      let finance: Staff;
      let donationId: string;
      let stagedGiftId: string;
      let updatedAt: string;

      try {
        fx = await seedTwoTenants(db);
        finance = await staff(db, fx.A, "finance");
        const admin = await staff(db, fx.A, "admin");
        const email = uniqueEmail("a123-donor");
        await existingDonor(db, fx.A, { name: "A123 Donor", email });
        await asCaller(
          db,
          admin,
          "SELECT public.set_legal_entity_tax_id($1, $2, $3, $4)",
          [fx.A.tenant, fx.A.entity, "12-3456789", "A123 EIN"],
        );

        const intake = await giftIntake(db, fx.A, {
          contact: { email, first: "A123", last: "Donor" },
          lines: [{ fund: fx.A.fund, amount: 10_000 }],
        });

        await pay(db, intake);
        const sg = await giftOf(db, intake.donationId);
        await role(db, null);
        donationId = intake.donationId;
        stagedGiftId = readStagedGift(sg).id;
        updatedAt = readText(
          readRow(
            (
              await db.query(
                "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
                [stagedGiftId],
              )
            ).rows[0],
          ).updated_at,
        );

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw error;
      }

      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        return await fn({
          s1,
          s2,
          fx,
          finance,
          donationId,
          stagedGiftId,
          stagedUpdatedAt: updatedAt,
        });
      } finally {
        await db.query("ROLLBACK");
        await Promise.allSettled([
          s1.query("ROLLBACK").catch(() => undefined),
          s2.query("ROLLBACK").catch(() => undefined),
        ]);
        await Promise.allSettled([s1.end(), s2.end()]);
        await role(db, null);

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query(
          "DELETE FROM public.contribution_refund_attempts WHERE tenant_id = $1",
          [fx.A.tenant],
        );
        await db.query(
          "DELETE FROM public.contribution_correction_requests WHERE tenant_id = $1",
          [fx.A.tenant],
        );
        await db.query(
          "DELETE FROM public.contribution_adjustments WHERE tenant_id = $1",
          [fx.A.tenant],
        );
        await removeTwoTenants(db, fx);
      }
    }

    async function beginStaffTx(client: Client, caller: Staff) {
      await client.query("BEGIN");

      const sessionId = await fixtureSessionId(
        client,
        "authenticated",
        caller.user,
      );

      await client.query(
        `SELECT pg_catalog.set_config('request.jwt.claims', $1, true),
                pg_catalog.set_config('request.jwt.claim.sub', '', true),
                pg_catalog.set_config('request.headers', $2, true),
                pg_catalog.set_config('app.current_tenant_id', '', true)`,
        [
          JSON.stringify({
            session_id: sessionId,
            sub: caller.user,
            role: "authenticated",
          }),
          JSON.stringify({
            "x-asym-tenant": caller.tenant,
            "x-asym-assignment": caller.assignment,
          }),
        ],
      );
      await client.query("SET LOCAL ROLE authenticated");
    }

    async function beginServiceTx(client: Client) {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE service_role");
    }

    async function runQueryCatching(
      client: Client,
      sql: string,
      params: unknown[],
    ): Promise<
      | { ok: true; rows: ReturnType<typeof readRows> }
      | { ok: false; code?: string; message?: string }
    > {
      let rows: unknown[];

      try {
        rows = (await client.query(sql, params)).rows;
      } catch (error) {
        const err = readFailure(error);

        return { ok: false, code: err.code, message: err.message };
      }

      return { ok: true, rows: readRows(rows) };
    }

    it("A1.1: database RPC refuses adjustment corrections on both unposted and posted line-based gifts and allows legacy gifts", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const finance = await staff(db, fx.A, "finance");
        const admin = await staff(db, fx.A, "admin");
        const email = uniqueEmail("a11-donor");

        const donorId = await existingDonor(db, fx.A, {
          name: "A11 Donor",
          email,
        });

        await asCaller(
          db,
          admin,
          "SELECT public.set_legal_entity_tax_id($1, $2, $3, $4)",
          [fx.A.tenant, fx.A.entity, "12-3456789", "A11 EIN"],
        );

        const intake = await giftIntake(db, fx.A, {
          contact: { email, first: "A11", last: "Donor" },
          lines: [{ fund: fx.A.fund, amount: 10_000 }],
        });

        await pay(db, intake);
        const sg = await giftOf(db, intake.donationId);

        await role(db, "service_role");
        await db.query("SAVEPOINT a11_unposted");

        const unpostedRes = await runQueryCatching(
          db,
          `SELECT * FROM public.apply_contribution_adjustment_locked(
             $1::uuid, $2::uuid, 'amount_correction', '{"amountCents":8000}'::jsonb,
             'Lower before posting', NULL, 'contribution_hub', 'rev-1', 'key-a11-unposted'
           )`,
          [fx.A.tenant, intake.donationId],
        );

        await db.query("ROLLBACK TO SAVEPOINT a11_unposted");
        expect(unpostedRes).toEqual({
          ok: false,
          code: "23514",
          message: "line_based_unposted_correction_refused",
        });

        await role(db, null);

        const updatedAt = readText(
          readRow(
            (
              await db.query(
                "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
                [readStagedGift(sg).id],
              )
            ).rows[0],
          ).updated_at,
        );

        const approved = await asCaller(
          db,
          finance,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [
            fx.A.tenant,
            readStagedGift(sg).id,
            updatedAt,
            randomUUID(),
            "Approve A1.1 gift",
          ],
        );

        expect(approved.ok).toBe(true);

        await role(db, "service_role");
        await db.query("SAVEPOINT a11_posted");

        const postedRes = await runQueryCatching(
          db,
          `SELECT * FROM public.apply_contribution_adjustment_locked(
             $1::uuid, $2::uuid, 'amount_correction', '{"amountCents":8000}'::jsonb,
             'Lower after posting', NULL, 'contribution_hub', 'rev-2', 'key-a11-posted'
           )`,
          [fx.A.tenant, intake.donationId],
        );

        await db.query("ROLLBACK TO SAVEPOINT a11_posted");
        expect(postedRes).toEqual({
          ok: false,
          code: "23514",
          message: "posted_gift_mutation_refused",
        });

        await role(db, null);
        const legacyDonationId = randomUUID();
        await db.query(
          `INSERT INTO public.donations
             (id, tenant_id, donor_id, fund_id, amount, currency, status, gift_date, intake_format)
           VALUES ($1, $2, $3, $4, 10000, 'usd', 'completed', DATE '2026-11-10', 'legacy_header')`,
          [legacyDonationId, fx.A.tenant, donorId, fx.A.fund],
        );
        await role(db, "service_role");

        const legacyRes = await runQueryCatching(
          db,
          `SELECT adjustment_id, reused FROM public.apply_contribution_adjustment_locked(
             $1::uuid, $2::uuid, 'amount_correction', '{"amountCents":8000}'::jsonb,
             'Legacy adjustment', NULL, 'contribution_hub', 'rev-legacy', 'key-a11-legacy'
           )`,
          [fx.A.tenant, legacyDonationId],
        );

        expect(legacyRes.ok).toBe(true);
      }));

    it("A1.2: approve_and_post_staged_gift refuses while any refund attempt is reserved, pending, local_update_failed, or succeeded, and allows posting after a failed attempt", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const finance = await staff(db, fx.A, "finance");
        const admin = await staff(db, fx.A, "admin");
        const email = uniqueEmail("a12-donor");
        await existingDonor(db, fx.A, { name: "A12 Donor", email });
        await asCaller(
          db,
          admin,
          "SELECT public.set_legal_entity_tax_id($1, $2, $3, $4)",
          [fx.A.tenant, fx.A.entity, "12-3456789", "A12 EIN"],
        );

        const intake = await giftIntake(db, fx.A, {
          contact: { email, first: "A12", last: "Donor" },
          lines: [{ fund: fx.A.fund, amount: 10_000 }],
        });

        await pay(db, intake);
        const sg = await giftOf(db, intake.donationId);
        await role(db, null);

        const updatedAt = readText(
          readRow(
            (
              await db.query(
                "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
                [readStagedGift(sg).id],
              )
            ).rows[0],
          ).updated_at,
        );

        await role(db, "service_role");

        const claimed = await runQueryCatching(
          db,
          `SELECT id, state FROM public.claim_contribution_refund_attempt_locked($1::uuid, $2::uuid, 4000, 'key-a12-1')`,
          [fx.A.tenant, intake.donationId],
        );

        expect(claimed.ok).toBe(true);
        const attemptId = claimed.ok ? String(readRow(claimed.rows[0]).id) : "";

        const tryApprove = () =>
          asCaller(
            db,
            finance,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
            [
              fx.A.tenant,
              readStagedGift(sg).id,
              updatedAt,
              randomUUID(),
              "Try approve A1.2",
            ],
          );

        const whileClaimed = await tryApprove();
        expect(whileClaimed).toMatchObject({
          ok: false,
          message: "staged_gift_refund_reserved",
        });

        await role(db, null);
        await db.query(
          `UPDATE public.contribution_refund_attempts
              SET state = 'finalized',
                  provider_outcome = '{"provider":"stripe","status":"pending","referenceId":"re_a12_1"}'::jsonb,
                  finalized_at = now()
            WHERE id = $1`,
          [attemptId],
        );
        const whilePending = await tryApprove();
        expect(whilePending).toMatchObject({
          ok: false,
          message: "staged_gift_refund_reserved",
        });

        await role(db, null);
        await db.query(
          `UPDATE public.contribution_refund_attempts
              SET provider_outcome = '{"provider":"stripe","status":"local_update_failed","referenceId":"re_a12_1","errorCode":"local_update_failed"}'::jsonb
            WHERE id = $1`,
          [attemptId],
        );
        const whileLocalUpdateFailed = await tryApprove();
        expect(whileLocalUpdateFailed).toMatchObject({
          ok: false,
          message: "staged_gift_refunded_or_closed",
        });

        await role(db, null);
        await db.query(
          `UPDATE public.contribution_refund_attempts
              SET provider_outcome = '{"provider":"stripe","status":"succeeded","referenceId":"re_a12_1"}'::jsonb
            WHERE id = $1`,
          [attemptId],
        );
        const whileSucceeded = await tryApprove();
        expect(whileSucceeded).toMatchObject({
          ok: false,
          message: "staged_gift_refunded_or_closed",
        });

        await role(db, null);

        const postedCountBefore = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.posted_gifts WHERE donation_id = $1",
                [intake.donationId],
              )
            ).rows[0],
          ).n,
        );

        expect(postedCountBefore).toBe(0);

        await db.query(
          `UPDATE public.contribution_refund_attempts
              SET provider_outcome = '{"provider":"stripe","status":"failed","errorCode":"card_declined"}'::jsonb
            WHERE id = $1`,
          [attemptId],
        );
        const afterFailed = await tryApprove();
        expect(afterFailed.ok).toBe(true);
      }));

    it("A2 (approve first): refund reservation blocks on approve's lock and fails posted_gift_mutation_refused after approve commits", () =>
      withTwoSessionsLineGift(
        async ({
          s1,
          s2,
          fx,
          finance,
          donationId,
          stagedGiftId,
          stagedUpdatedAt,
        }) => {
          const s2Pid = await pidOf(s2);
          await beginStaffTx(s1, finance);

          const approveRes = await runQueryCatching(
            s1,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
            [
              fx.A.tenant,
              stagedGiftId,
              stagedUpdatedAt,
              randomUUID(),
              "A2 approve first",
            ],
          );

          expect(approveRes.ok).toBe(true);

          await beginServiceTx(s2);

          const claimPromise = runQueryCatching(
            s2,
            "SELECT * FROM public.claim_contribution_refund_attempt_locked($1::uuid, $2::uuid, 4000, 'key-a2-approve-first')",
            [fx.A.tenant, donationId],
          );

          const waited = await blockedBy(db, s2Pid);
          await s1.query("COMMIT");
          const claimRes = await claimPromise;
          await s2.query("ROLLBACK");

          expect(waited).toBe(true);
          expect(claimRes).toEqual({
            ok: false,
            code: "23514",
            message: "posted_gift_mutation_refused",
          });
          await role(db, null);

          const attempts = readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.contribution_refund_attempts WHERE donation_id = $1",
                  [donationId],
                )
              ).rows[0],
            ).n,
          );

          expect(attempts).toBe(0);
        },
      ));

    it("A2 (refund reservation first): approve blocks on reservation's lock and fails staged_gift_refund_reserved after reservation commits", () =>
      withTwoSessionsLineGift(
        async ({
          s1,
          s2,
          fx,
          finance,
          donationId,
          stagedGiftId,
          stagedUpdatedAt,
        }) => {
          const s2Pid = await pidOf(s2);
          await beginServiceTx(s1);

          const claimRes = await runQueryCatching(
            s1,
            "SELECT id FROM public.claim_contribution_refund_attempt_locked($1::uuid, $2::uuid, 4000, 'key-a2-refund-first')",
            [fx.A.tenant, donationId],
          );

          expect(claimRes.ok).toBe(true);

          await beginStaffTx(s2, finance);

          const approvePromise = runQueryCatching(
            s2,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
            [
              fx.A.tenant,
              stagedGiftId,
              stagedUpdatedAt,
              randomUUID(),
              "A2 approve second",
            ],
          );

          const waited = await blockedBy(db, s2Pid);
          await s1.query("COMMIT");
          const approveRes = await approvePromise;
          await s2.query("ROLLBACK");

          expect(waited).toBe(true);
          expect(approveRes).toEqual({
            ok: false,
            code: "23514",
            message: "staged_gift_refund_reserved",
          });
          await role(db, null);

          const postedCount = readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.posted_gifts WHERE donation_id = $1",
                  [donationId],
                )
              ).rows[0],
            ).n,
          );

          expect(postedCount).toBe(0);
        },
      ));

    it("A2 (approve vs adjustment, both orders): adjustment blocks on approve's lock and fails posted_gift_mutation_refused, and adjustment's lock blocks refund reservation", () =>
      withTwoSessionsLineGift(
        async ({
          s1,
          s2,
          fx,
          finance,
          donationId,
          stagedGiftId,
          stagedUpdatedAt,
        }) => {
          const s2Pid = await pidOf(s2);
          await beginStaffTx(s1, finance);

          const approveRes = await runQueryCatching(
            s1,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
            [
              fx.A.tenant,
              stagedGiftId,
              stagedUpdatedAt,
              randomUUID(),
              "A2 approve vs adj",
            ],
          );

          expect(approveRes.ok).toBe(true);

          await beginServiceTx(s2);

          const adjPromise = runQueryCatching(
            s2,
            `SELECT * FROM public.apply_contribution_adjustment_locked(
               $1::uuid, $2::uuid, 'amount_correction', '{"amountCents":8000}'::jsonb,
               'A2 concurrent adjustment', NULL, 'contribution_hub', 'rev-a2', 'key-a2-adj'
             )`,
            [fx.A.tenant, donationId],
          );

          const waitedApproveFirst = await blockedBy(db, s2Pid);
          await s1.query("COMMIT");
          const adjRes = await adjPromise;
          await s2.query("ROLLBACK");

          expect(waitedApproveFirst).toBe(true);
          expect(adjRes).toEqual({
            ok: false,
            code: "23514",
            message: "posted_gift_mutation_refused",
          });

          await role(db, null);
          const legacyDonationId = randomUUID();
          await db.query(
            `INSERT INTO public.donations
               (id, tenant_id, fund_id, amount, currency, status, gift_date, intake_format)
             VALUES ($1, $2, $3, 10000, 'usd', 'completed', DATE '2026-11-10', 'legacy_header')`,
            [legacyDonationId, fx.A.tenant, fx.A.fund],
          );

          await beginServiceTx(s1);

          const legacyAdjRes = await runQueryCatching(
            s1,
            `SELECT adjustment_id FROM public.apply_contribution_adjustment_locked(
               $1::uuid, $2::uuid, 'amount_correction', '{"amountCents":8000}'::jsonb,
               'A2 adj first', NULL, 'contribution_hub', 'rev-leg', 'key-a2-leg-adj'
             )`,
            [fx.A.tenant, legacyDonationId],
          );

          expect(legacyAdjRes.ok).toBe(true);

          await beginServiceTx(s2);

          const refundAfterAdjPromise = runQueryCatching(
            s2,
            "SELECT id FROM public.claim_contribution_refund_attempt_locked($1::uuid, $2::uuid, 4000, 'key-a2-leg-ref')",
            [fx.A.tenant, legacyDonationId],
          );

          const waitedAdjFirst = await blockedBy(db, s2Pid);
          await s1.query("COMMIT");
          const refundAfterAdjRes = await refundAfterAdjPromise;
          await s2.query("COMMIT");

          expect(waitedAdjFirst).toBe(true);
          expect(refundAfterAdjRes.ok).toBe(true);
        },
      ));

    it.each(["approve_first", "reject_first"] as const)(
      "A3 (%s): approve and reject serialize on contribution_correction_requests FOR UPDATE and the loser writes nothing",
      (winner) =>
        withTwoSessionsLineGift(async ({ s1, s2, fx }) => {
          await role(db, null);
          const legacyDonationId = randomUUID();
          const requestId = randomUUID();
          await db.query(
            `INSERT INTO public.donations
               (id, tenant_id, fund_id, amount, currency, status, gift_date, intake_format)
             VALUES ($1, $2, $3, 25000, 'usd', 'completed', DATE '2026-11-10', 'legacy_header')`,
            [legacyDonationId, fx.A.tenant, fx.A.fund],
          );
          await db.query(
            `INSERT INTO public.contribution_correction_requests
               (id, tenant_id, donation_id, action_type, payload, reason, source_surface, status)
             VALUES ($1, $2, $3, 'amount_correction', '{"amount":20000}'::jsonb, 'A3 race test', 'contribution_hub', 'pending')`,
            [requestId, fx.A.tenant, legacyDonationId],
          );

          const s2Pid = await pidOf(s2);

          async function approveFirst() {
            await beginServiceTx(s1);

            const approveRes = await runQueryCatching(
              s1,
              `SELECT adjustment_id, decision_recorded FROM public.apply_contribution_adjustment_locked(
                 $1::uuid, $2::uuid, 'amount_correction', '{"amountCents":20000}'::jsonb,
                 'A3 race test', NULL, 'contribution_hub', 'rev-a3', 'key-a3-approve-1',
                 $3::uuid, NULL, 'Approved first'
               )`,
              [fx.A.tenant, legacyDonationId, requestId],
            );

            expect(approveRes.ok).toBe(true);

            await beginServiceTx(s2);

            const rejectPromise = runQueryCatching(
              s2,
              `UPDATE public.contribution_correction_requests
                  SET status = 'rejected', decision_reason = 'Rejected second', decided_at = now(), updated_at = now()
                WHERE tenant_id = $1 AND id = $2 AND status = 'pending'
                RETURNING id`,
              [fx.A.tenant, requestId],
            );

            const waited = await blockedBy(db, s2Pid);
            await s1.query("COMMIT");
            const rejectRes = await rejectPromise;
            await s2.query("COMMIT");

            expect(waited).toBe(true);
            expect(rejectRes.ok).toBe(true);

            expect(rejectRes.ok && rejectRes.rows).toHaveLength(0);

            await role(db, null);

            const reqRow = readRow(
              (
                await db.query(
                  "SELECT status, applied_adjustment_id FROM public.contribution_correction_requests WHERE id = $1",
                  [requestId],
                )
              ).rows[0],
            );

            const adjCount = readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.contribution_adjustments WHERE donation_id = $1",
                    [legacyDonationId],
                  )
                ).rows[0],
              ).n,
            );

            expect(reqRow.status).toBe("approved");
            expect(reqRow.applied_adjustment_id).toBeTruthy();
            expect(adjCount).toBe(1);
          }

          async function rejectFirst() {
            await beginServiceTx(s1);

            const rejectRes = await runQueryCatching(
              s1,
              `UPDATE public.contribution_correction_requests
                  SET status = 'rejected', decision_reason = 'Rejected first', decided_at = now(), updated_at = now()
                WHERE tenant_id = $1 AND id = $2 AND status = 'pending'
                RETURNING id`,
              [fx.A.tenant, requestId],
            );

            expect(rejectRes.ok).toBe(true);

            expect(rejectRes.ok && rejectRes.rows).toHaveLength(1);

            await beginServiceTx(s2);

            const approvePromise = runQueryCatching(
              s2,
              `SELECT adjustment_id, decision_recorded FROM public.apply_contribution_adjustment_locked(
                 $1::uuid, $2::uuid, 'amount_correction', '{"amountCents":20000}'::jsonb,
                 'A3 race test', NULL, 'contribution_hub', 'rev-a3', 'key-a3-approve-2',
                 $3::uuid, NULL, 'Approved second'
               )`,
              [fx.A.tenant, legacyDonationId, requestId],
            );

            const waited = await blockedBy(db, s2Pid);
            await s1.query("COMMIT");
            const approveRes = await approvePromise;
            await s2.query("ROLLBACK");

            expect(waited).toBe(true);
            expect(approveRes).toEqual({
              ok: false,
              code: "40001",
              message: "correction_request_already_decided",
            });
            await role(db, null);

            const reqRow = readRow(
              (
                await db.query(
                  "SELECT status, applied_adjustment_id FROM public.contribution_correction_requests WHERE id = $1",
                  [requestId],
                )
              ).rows[0],
            );

            const adjCount = readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.contribution_adjustments WHERE donation_id = $1",
                    [legacyDonationId],
                  )
                ).rows[0],
              ).n,
            );

            expect(reqRow.status).toBe("rejected");
            expect(reqRow.applied_adjustment_id).toBeNull();
            expect(adjCount).toBe(0);
          }

          await (winner === "approve_first" ? approveFirst() : rejectFirst());
        }),
    );

    it("K8: withTwoSessionsLineGift leaves no broad tenant_guard INSERT grants behind on success or failure", async () => {
      const readLeak = async () => {
        await role(db, null);

        return (
          await db.query<{
            donations_tbl: boolean;
            lines_tbl: boolean;
            contacts_tbl: boolean;
            outbox_col: boolean;
          }>(
            `SELECT has_table_privilege('tenant_guard', 'public.donations', 'INSERT') AS donations_tbl,
                    has_table_privilege('tenant_guard', 'public.donation_intake_lines', 'INSERT') AS lines_tbl,
                    has_table_privilege('tenant_guard', 'public.donation_intake_contacts', 'INSERT') AS contacts_tbl,
                    has_column_privilege('tenant_guard', 'public.donation_saga_outbox', 'max_attempts', 'INSERT') AS outbox_col`,
          )
        ).rows[0];
      };

      const clean = {
        donations_tbl: false,
        lines_tbl: false,
        contacts_tbl: false,
        outbox_col: false,
      };

      await expect(readLeak()).resolves.toEqual(clean);

      await withTwoSessionsLineGift(async () => undefined);
      await expect(readLeak()).resolves.toEqual(clean);

      await expect(
        withTwoSessionsLineGift(async () => {
          throw new Error("k8-simulated-failure");
        }),
      ).rejects.toThrow("k8-simulated-failure");
      await expect(readLeak()).resolves.toEqual(clean);
    });

    it.each(["pending_first", "reclaim_first"] as const)(
      "K1 (%s): concurrent same-key finalize never overwrites pending or a superseded claim with failed and keeps gift unpostable",
      (order) =>
        withTwoSessionsLineGift(
          async ({
            s1,
            s2,
            fx,
            finance,
            donationId,
            stagedGiftId,
            stagedUpdatedAt,
          }) => {
            const key = `key-k1-${order}-${randomUUID()}`;
            const s2Pid = await pidOf(s2);

            await beginServiceTx(s1);

            const firstClaim = await runQueryCatching(
              s1,
              "SELECT id, updated_at::text AS updated_at, reused FROM public.claim_contribution_refund_attempt_locked($1::uuid, $2::uuid, 10000, $3)",
              [fx.A.tenant, donationId, key],
            );

            await s1.query("COMMIT");
            expect(firstClaim.ok).toBe(true);

            const t1 = firstClaim.ok
              ? String(readRow(firstClaim.rows[0]).updated_at)
              : "";

            const finalize = (client: Client, token: string | null) =>
              runQueryCatching(
                client,
                "SELECT applied, reason FROM public.finalize_contribution_refund_attempt_locked($1,$2,$3, $4::jsonb, 're_k1_pending')",
                [
                  fx.A.tenant,
                  key,
                  token,
                  JSON.stringify({
                    provider: "stripe",
                    status: "pending",
                    referenceId: "re_k1_pending",
                  }),
                ],
              );

            const duplicate = (client: Client) =>
              runQueryCatching(
                client,
                "SELECT state, updated_at, reused FROM public.claim_contribution_refund_attempt_locked($1,$2,10000,$3)",
                [fx.A.tenant, donationId, key],
              );

            await beginServiceTx(s1);
            await beginServiceTx(s2);
            const ownerFirst = order === "pending_first";

            const initial = await (ownerFirst
              ? finalize(s1, t1)
              : duplicate(s1));

            const competing = ownerFirst ? duplicate(s2) : finalize(s2, t1);
            const waited = await blockedBy(db, s2Pid);
            await s1.query("COMMIT");
            const other = await competing;
            await s2.query("COMMIT");
            expect(waited).toBe(true);

            const [owner, replay] = ownerFirst
              ? [initial, other]
              : [other, initial];

            expect(owner.ok && owner.rows[0]).toMatchObject({ applied: true });
            expect(replay.ok && replay.rows[0]).toMatchObject(
              ownerFirst
                ? { state: "finalized", reused: true }
                : { state: "claimed", reused: true, updated_at: null },
            );

            await beginStaffTx(s1, finance);

            const postAttempt = await runQueryCatching(
              s1,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
              [
                fx.A.tenant,
                stagedGiftId,
                stagedUpdatedAt,
                randomUUID(),
                "Must not post while refund pending",
              ],
            );

            await s1.query("ROLLBACK");
            expect(postAttempt).toEqual({
              ok: false,
              code: "23514",
              message: "staged_gift_refund_reserved",
            });
          },
        ),
    );

    it("F2: competing decisions for one gift serialize before a second key is admitted", () =>
      withTwoSessionsLineGift(async ({ s1, s2, fx, donationId }) => {
        const claim = (client: Client, key: string) =>
          runQueryCatching(
            client,
            "SELECT id,updated_at::text AS token FROM public.claim_contribution_refund_attempt_locked($1,$2,100,$3)",
            [fx.A.tenant, donationId, key],
          );

        const key = randomUUID();
        const pid = await pidOf(s2);
        await beginServiceTx(s1);
        const first = await claim(s1, key);
        await beginServiceTx(s2);
        const competing = claim(s2, randomUUID());
        const waited = await blockedBy(db, pid);
        await s1.query("COMMIT");
        const result = await competing;
        await s2.query("ROLLBACK");
        expect(waited).toBe(true);
        expect(result).toMatchObject({
          ok: false,
          message: "gift_refund_still_unresolved",
        });
        expect(first.ok).toBe(true);

        if (!first.ok) {
          throw new Error("Fixture claim failed.");
        }

        const { id, token: reserved } = readRow(first.rows[0]);

        const { token } = readRow(
          (
            await db.query(
              "SELECT updated_at::text AS token FROM public.advance_contribution_refund_attempt($1,$2,$3,'{}')",
              [fx.A.tenant, id, reserved],
            )
          ).rows[0],
        );

        const standing = () =>
          db.query(
            "SELECT public.contribution_refund_replay_current($1,$2,$3) AS current",
            [fx.A.tenant, id, token],
          );

        expect(readRow((await standing()).rows[0]).current).toBe(true);
        await db.query(
          "INSERT INTO public.contribution_correction_requests(tenant_id,donation_id,action_type,payload,reason,status,decided_at,source_surface) VALUES ($1,$2,'refund','{}','Superseding decision','approved',clock_timestamp(),'contribution_hub')",
          [fx.A.tenant, donationId],
        );
        expect(readRow((await standing()).rows[0]).current).toBe(false);
      }));

    it.each(["failed", "pending", "succeeded"] as const)(
      "F3: recovered %s creates one linked execution record while approval stays approved",
      (status) =>
        withTwoSessionsLineGift(async ({ fx, donationId }) => {
          const requestId = randomUUID();
          const key = `correction-request-apply/${fx.A.tenant}/${requestId}`;

          await db.query(
            "INSERT INTO public.contribution_correction_requests(id,tenant_id,donation_id,action_type,payload,reason,source_surface) VALUES($1,$2,$3,'refund','{\"amount\":100}','Refund requested','contribution_hub')",
            [requestId, fx.A.tenant, donationId],
          );

          const { id, token } = readRow(
            (
              await db.query(
                "SELECT id,updated_at::text AS token FROM public.claim_contribution_refund_attempt_locked($1,$2,100,$3,$4,NULL,'Approved')",
                [fx.A.tenant, donationId, key, requestId],
              )
            ).rows[0],
          );

          const ref = status === "failed" ? null : "re_fixture";

          const outcome = {
            provider: "stripe",
            status,
            ...(ref ? { referenceId: ref } : { errorCode: "charge_disputed" }),
          };

          const finish = () =>
            db.query(
              "SELECT applied FROM public.finalize_contribution_refund_attempt_locked($1,$2,$3,$4,$5,true)",
              [fx.A.tenant, key, token, JSON.stringify(outcome), ref],
            );

          expect(readRow((await finish()).rows[0]).applied).toBe(true);
          expect(readRow((await finish()).rows[0]).applied).toBe(false);

          const linked = await db.query(
            "SELECT c.status,c.provider_outcome,c.applied_at,c.failed_at,e.reason,e.downstream_effects FROM public.contribution_refund_attempts a JOIN public.contribution_corrections c ON c.id=a.correction_id JOIN public.contribution_operation_audit_events e ON e.correction_id=c.id AND e.id=c.audit_event_id WHERE a.id=$1",
            [id],
          );

          expect(linked.rows).toHaveLength(1);
          expect(linked.rows[0]).toMatchObject({
            status: status === "succeeded" ? "applied" : status,
            provider_outcome: outcome,
            downstream_effects: {
              refundAttemptId: id,
              correctionRequestId: requestId,
            },
          });
          expect(readRow(linked.rows[0]).applied_at !== null).toBe(
            status === "succeeded",
          );
          expect(readRow(linked.rows[0]).failed_at !== null).toBe(
            status === "failed",
          );

          expect(
            readRow(
              (
                await db.query(
                  "SELECT status FROM public.contribution_correction_requests WHERE id=$1",
                  [requestId],
                )
              ).rows[0],
            ).status,
          ).toBe("approved");

          if (status !== "failed") {
            return;
          }

          expect(readRow(linked.rows[0]).reason).toContain("charge_disputed");
        }),
    );

    it.each([
      ["claimed", 15],
      ["pending", 5],
    ] as const)(
      "F5: %s recovery enforces its %i-minute minimum age",
      (state, minutes) =>
        withTwoSessionsLineGift(async ({ fx, donationId }) => {
          const key = randomUUID();

          const { id, token } = readRow(
            (
              await db.query(
                "SELECT id,updated_at::text AS token FROM public.claim_contribution_refund_attempt_locked($1,$2,100,$3)",
                [fx.A.tenant, donationId, key],
              )
            ).rows[0],
          );

          if (state === "pending") {
            await db.query(
              "SELECT FROM public.finalize_contribution_refund_attempt_locked($1,$2,$3,$4,'re_guard')",
              [
                fx.A.tenant,
                key,
                token,
                {
                  provider: "stripe",
                  status: "pending",
                  referenceId: "re_guard",
                },
              ],
            );
          }

          const ages: [number, number][] = [
            [minutes * 60 - 30, 0],
            [minutes * 60 + 1, 1],
          ];

          for (const [age, expected] of ages) {
            const revision = readRow(
              (
                await db.query(
                  "UPDATE public.contribution_refund_attempts SET updated_at=clock_timestamp()-make_interval(secs=>$1) WHERE id=$2 RETURNING updated_at::text AS token",
                  [age, id],
                )
              ).rows[0],
            ).token;

            expect(
              (
                await db.query(
                  "SELECT id FROM public.advance_contribution_refund_attempt($1,$2,$3)",
                  [fx.A.tenant, id, revision],
                )
              ).rows,
            ).toHaveLength(expected);
          }
        }),
    );

    it.each(["one dispatch", "23-hour reservation"] as const)(
      "F5: %s guard rejects dispatch even with the current revision",
      (rule) =>
        withTwoSessionsLineGift(async ({ fx, donationId }) => {
          const { id, token } = readRow(
            (
              await db.query(
                "SELECT id,updated_at::text AS token FROM public.claim_contribution_refund_attempt_locked($1,$2,100,$3)",
                [fx.A.tenant, donationId, randomUUID()],
              )
            ).rows[0],
          );

          const submit = (revision: string) =>
            db.query(
              "SELECT updated_at::text AS token FROM public.advance_contribution_refund_attempt($1,$2,$3,$4)",
              [fx.A.tenant, id, revision, { amount: 100 }],
            );

          let revision = readText(token);

          if (rule === "one dispatch") {
            revision = readText(
              readRow((await submit(revision)).rows[0]).token,
            );
          } else {
            await db.query(
              "UPDATE public.contribution_refund_attempts SET claimed_at=clock_timestamp()-interval '23 hours' WHERE id=$1",
              [id],
            );
          }

          expect((await submit(revision)).rows).toHaveLength(0);
        }),
    );

    it("F4: a claim needing a person bars posting, records one reason and leaves the aged pass", () =>
      withTwoSessionsLineGift(
        async ({
          s1,
          fx,
          donationId,
          stagedGiftId,
          stagedUpdatedAt,
          finance,
        }) => {
          const key = randomUUID();
          const reason = "The original payment cannot be identified.";

          const args = [fx.A.tenant, donationId, key];

          const { id, token } = readRow(
            (
              await db.query(
                "SELECT id,updated_at::text AS token FROM public.claim_contribution_refund_attempt_locked($1,$2,100,$3)",
                args,
              )
            ).rows[0],
          );

          const note = () =>
            db.query(
              "SELECT public.note_contribution_refund_recovery($1,$2,$3,$4,true) AS saved",
              [fx.A.tenant, id, token, reason],
            );

          expect(readRow((await note()).rows[0]).saved).toBe(true);
          expect(readRow((await note()).rows[0]).saved).toBe(false);

          const aged = must(
            (
              await db.query<{ token: string; recovery_context: Json }>(
                "UPDATE public.contribution_refund_attempts SET updated_at=now()-interval '2 hours' WHERE id=$1 RETURNING updated_at::text AS token,recovery_context",
                [id],
              )
            ).rows[0],
          );

          expect(aged.recovery_context).toMatchObject({
            needsPerson: true,
            reason,
          });
          expect(
            (
              await db.query(
                "SELECT id FROM public.advance_contribution_refund_attempt($1,$2,$3)",
                [fx.A.tenant, id, aged.token],
              )
            ).rows,
          ).toEqual([]);
          expect(
            readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.contribution_operation_audit_events WHERE tenant_id=$1 AND downstream_effects->>'refundAttemptId'=$2",
                    [fx.A.tenant, id],
                  )
                ).rows[0],
              ).n,
            ),
          ).toBe(1);
          await beginStaffTx(s1, finance);
          await expect(
            runQueryCatching(
              s1,
              "SELECT public.approve_and_post_staged_gift($1,$2,$3,$4,$5)",
              [
                fx.A.tenant,
                stagedGiftId,
                stagedUpdatedAt,
                randomUUID(),
                "Refund still needs finance",
              ],
            ),
          ).resolves.toMatchObject({
            ok: false,
            message: "staged_gift_refund_reserved",
          });
          await s1.query("ROLLBACK");
        },
      ));

    it.each([true, false])(
      "T2: dispatch permission and aged recovery serialize (recovery first = %s)",
      (recoverFirst) =>
        withTwoSessionsLineGift(async ({ s1, s2, fx, donationId }) => {
          const requestId = randomUUID();
          const key = `correction-request-apply/${fx.A.tenant}/${requestId}`;
          await db.query(
            "INSERT INTO public.contribution_correction_requests(id,tenant_id,donation_id,action_type,payload,reason,source_surface,status) VALUES ($1,$2,$3,'refund','{}','refund fixture','contribution_hub','pending')",
            [requestId, fx.A.tenant, donationId],
          );

          const claim = () =>
            db.query<{ id: string }>(
              "SELECT id FROM public.claim_contribution_refund_attempt_locked($1,$2,4000,$3,$4,NULL,'approved')",
              [fx.A.tenant, donationId, key, requestId],
            );

          const { id } = must((await claim()).rows[0]);

          const { token } = must(
            (
              await db.query<{ token: string }>(
                "UPDATE public.contribution_refund_attempts SET claimed_at=now()-interval '20 minutes',updated_at=now()-interval '20 minutes' WHERE id=$1 RETURNING updated_at::text AS token",
                [id],
              )
            ).rows[0],
          );

          const parameters = {
            payment_intent: "pi_fixture",
            amount: 4000,
            metadata: { refund_attempt_id: id },
            expand: ["charge"],
          };

          const move = (client: Client, recover: boolean) =>
            runQueryCatching(
              client,
              "SELECT id, updated_at::text AS token FROM public.advance_contribution_refund_attempt($1,$2,$3,$4::jsonb)",
              [
                fx.A.tenant,
                id,
                token,
                recover ? null : JSON.stringify(parameters),
              ],
            );

          const pid = await pidOf(s2);
          await beginServiceTx(s1);
          await beginServiceTx(s2);
          const winner = await move(s1, recoverFirst);
          const competing = move(s2, !recoverFirst);
          const waited = await blockedBy(db, pid);
          await s1.query("COMMIT");
          const loser = await competing;
          await s2.query("COMMIT");
          expect(winner.ok && winner.rows).toHaveLength(1);
          expect(waited).toBe(true);
          expect(loser.ok && loser.rows).toHaveLength(0);
          const revision = winner.ok && readRow(winner.rows[0]).token;

          const wrong = await db.query(
            'SELECT applied FROM public.finalize_contribution_refund_attempt_locked($1,$2,$3,\'{"provider":"stripe","status":"pending","referenceId":"re_fixture"}\',\'re_fixture\')',
            [fx.A.tenant, key, token],
          );

          expect(readRow(wrong.rows[0]).applied).toBe(false);

          if (!recoverFirst) {
            return;
          }

          const release = await db.query(
            "SELECT public.release_contribution_refund_claim_locked($1,$2,$3,$4) AS released",
            [fx.A.tenant, key, revision, requestId],
          );

          expect(readRow(release.rows[0]).released).toBe(true);
          expect(readRow((await claim()).rows[0]).id).not.toBe(id);
        }),
    );

    it.each(["release_first", "approve_first"] as const)(
      "K2 (%s): releasing an unasked claim unlocks posting and reverts the correction request to pending, and the approval retry receives no live token",
      (order) =>
        withTwoSessionsLineGift(
          async ({
            s1,
            s2,
            fx,
            finance,
            donationId,
            stagedGiftId,
            stagedUpdatedAt,
          }) => {
            await role(db, null);
            const requestId = randomUUID();
            const key = `correction-request-apply/${fx.A.tenant}/${requestId}`;
            await db.query(
              `INSERT INTO public.contribution_correction_requests
                 (id, tenant_id, donation_id, action_type, payload, reason, source_surface, status)
               VALUES ($1, $2, $3, 'refund', '{"amount":4000}'::jsonb, 'K2 race test', 'contribution_hub', 'pending')`,
              [requestId, fx.A.tenant, donationId],
            );

            await beginServiceTx(s1);

            const claimRes = await runQueryCatching(
              s1,
              `SELECT id, updated_at::text AS updated_at, decision_recorded
                 FROM public.claim_contribution_refund_attempt_locked(
                   $1::uuid, $2::uuid, 4000, $3, $4::uuid, NULL, 'K2 approve'
                 )`,
              [fx.A.tenant, donationId, key, requestId],
            );

            await s1.query("COMMIT");
            expect(claimRes.ok).toBe(true);

            const t1 = claimRes.ok
              ? String(readRow(claimRes.rows[0]).updated_at)
              : "";

            await beginServiceTx(s1);

            const retryClaim = await runQueryCatching(
              s1,
              `SELECT id, updated_at::text AS updated_at, reused, decision_recorded
                 FROM public.claim_contribution_refund_attempt_locked(
                   $1::uuid, $2::uuid, 4000, $3, $4::uuid, NULL, 'K2 retry approve'
                 )`,
              [fx.A.tenant, donationId, key, requestId],
            );

            await s1.query("COMMIT");
            expect(retryClaim.ok).toBe(true);
            expect(retryClaim.ok && readRow(retryClaim.rows[0]).reused).toBe(
              true,
            );
            expect(
              retryClaim.ok && readRow(retryClaim.rows[0]).updated_at,
            ).toBeNull();

            const s2Pid = await pidOf(s2);

            async function releaseFirst() {
              await beginServiceTx(s1);

              const released = await runQueryCatching(
                s1,
                "SELECT public.release_contribution_refund_claim_locked($1::uuid, $2, $3::timestamptz, $4::uuid) AS released",
                [fx.A.tenant, key, t1, requestId],
              );

              expect(released.ok && readRow(released.rows[0]).released).toBe(
                true,
              );

              await beginStaffTx(s2, finance);

              const approvePromise = runQueryCatching(
                s2,
                "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
                [
                  fx.A.tenant,
                  stagedGiftId,
                  stagedUpdatedAt,
                  randomUUID(),
                  "K2 post after release",
                ],
              );

              const waited = await blockedBy(db, s2Pid);
              await s1.query("COMMIT");
              const approveRes = await approvePromise;
              await s2.query("COMMIT");

              expect(waited).toBe(true);
              expect(approveRes.ok).toBe(true);
            }

            async function approveFirst() {
              await beginStaffTx(s1, finance);
              await db.query("BEGIN");
              await db.query(
                "LOCK TABLE public.crm_command_logs IN ACCESS EXCLUSIVE MODE",
              );
              const posterPid = await pidOf(s1);

              const blockedApprove = runQueryCatching(
                s1,
                "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
                [
                  fx.A.tenant,
                  stagedGiftId,
                  stagedUpdatedAt,
                  randomUUID(),
                  "K2 blocked before release",
                ],
              );

              await expect(blockedBy(db, posterPid)).resolves.toBe(true);
              await beginServiceTx(s2);

              const changing = runQueryCatching(
                s2,
                "SELECT public.release_contribution_refund_claim_locked($1::uuid, $2, $3::timestamptz, $4::uuid) AS released",
                [fx.A.tenant, key, t1, requestId],
              );

              const changerWaited = await blockedBy(db, s2Pid);
              await db.query("ROLLBACK");
              const refused = await blockedApprove;
              await s1.query("ROLLBACK");
              const released = await changing;
              expect(changerWaited).toBe(true);
              expect(refused).toEqual({
                ok: false,
                code: "23514",
                message: "staged_gift_refund_reserved",
              });

              await s2.query("COMMIT");
              expect(released.ok && readRow(released.rows[0]).released).toBe(
                true,
              );

              await beginStaffTx(s1, finance);

              const afterRelease = await runQueryCatching(
                s1,
                "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
                [
                  fx.A.tenant,
                  stagedGiftId,
                  stagedUpdatedAt,
                  randomUUID(),
                  "K2 post after release",
                ],
              );

              await s1.query("COMMIT");
              expect(afterRelease.ok).toBe(true);
            }

            await (order === "release_first" ? releaseFirst() : approveFirst());

            await role(db, null);

            const reqStatus = readText(
              readRow(
                (
                  await db.query(
                    "SELECT status FROM public.contribution_correction_requests WHERE id = $1",
                    [requestId],
                  )
                ).rows[0],
              ).status,
            );

            expect(reqStatus).toBe("pending");

            const attemptCount = readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.contribution_refund_attempts WHERE idempotency_key = $1",
                    [key],
                  )
                ).rows[0],
              ).n,
            );

            expect(attemptCount).toBe(0);
          },
        ),
    );

    it.each(["converge_first", "approve_first"] as const)(
      "K3 (%s): requires_action blocks posting as reserved and cancelling it via converge_contribution_refund_attempt_locked releases the gift",
      (order) =>
        withTwoSessionsLineGift(
          async ({
            s1,
            s2,
            fx,
            finance,
            donationId,
            stagedGiftId,
            stagedUpdatedAt,
          }) => {
            const key = `key-k3-${order}-${randomUUID()}`;
            await beginServiceTx(s1);

            const claimRes = await runQueryCatching(
              s1,
              "SELECT id, updated_at::text AS updated_at FROM public.claim_contribution_refund_attempt_locked($1::uuid, $2::uuid, 4000, $3)",
              [fx.A.tenant, donationId, key],
            );

            expect(claimRes.ok).toBe(true);

            const attemptId = claimRes.ok
              ? String(readRow(claimRes.rows[0]).id)
              : "";

            const t1 = claimRes.ok
              ? String(readRow(claimRes.rows[0]).updated_at)
              : "";

            const finRes = await runQueryCatching(
              s1,
              `SELECT applied FROM public.finalize_contribution_refund_attempt_locked(
                 $1::uuid, $2, $3::timestamptz,
                 '{"provider":"stripe","status":"requires_action","referenceId":"re_k3_act"}'::jsonb,
                 're_k3_act'
               )`,
              [fx.A.tenant, key, t1],
            );

            await s1.query("COMMIT");
            expect(finRes.ok && readRow(finRes.rows[0]).applied).toBe(true);

            const s2Pid = await pidOf(s2);

            async function convergeFirst() {
              await beginServiceTx(s1);

              const converged = await runQueryCatching(
                s1,
                `SELECT public.converge_contribution_refund_attempt_locked(
                   $1::uuid, $2::uuid,
                   '{"provider":"stripe","status":"canceled","referenceId":"re_k3_act","errorCode":"canceled"}'::jsonb
                 ) AS converged`,
                [fx.A.tenant, attemptId],
              );

              expect(converged.ok && readRow(converged.rows[0]).converged).toBe(
                true,
              );

              await beginStaffTx(s2, finance);

              const approvePromise = runQueryCatching(
                s2,
                "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
                [
                  fx.A.tenant,
                  stagedGiftId,
                  stagedUpdatedAt,
                  randomUUID(),
                  "K3 post after cancel",
                ],
              );

              const waited = await blockedBy(db, s2Pid);
              await s1.query("COMMIT");
              const approveRes = await approvePromise;
              await s2.query("COMMIT");

              expect(waited).toBe(true);
              expect(approveRes.ok).toBe(true);
            }

            async function approveFirst() {
              await beginStaffTx(s1, finance);
              await db.query("BEGIN");
              await db.query(
                "LOCK TABLE public.crm_command_logs IN ACCESS EXCLUSIVE MODE",
              );
              const posterPid = await pidOf(s1);

              const whileAction = runQueryCatching(
                s1,
                "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
                [
                  fx.A.tenant,
                  stagedGiftId,
                  stagedUpdatedAt,
                  randomUUID(),
                  "K3 blocked while requires_action",
                ],
              );

              await expect(blockedBy(db, posterPid)).resolves.toBe(true);
              await beginServiceTx(s2);

              const changing = runQueryCatching(
                s2,
                `SELECT public.converge_contribution_refund_attempt_locked(
                   $1::uuid, $2::uuid,
                   '{"provider":"stripe","status":"canceled","referenceId":"re_k3_act","errorCode":"canceled"}'::jsonb
                 ) AS converged`,
                [fx.A.tenant, attemptId],
              );

              const changerWaited = await blockedBy(db, s2Pid);
              await db.query("ROLLBACK");
              const refused = await whileAction;
              await s1.query("ROLLBACK");
              const converged = await changing;
              expect(changerWaited).toBe(true);
              expect(refused).toEqual({
                ok: false,
                code: "23514",
                message: "staged_gift_refund_reserved",
              });

              await s2.query("COMMIT");
              expect(converged.ok && readRow(converged.rows[0]).converged).toBe(
                true,
              );

              await beginStaffTx(s1, finance);

              const afterCancel = await runQueryCatching(
                s1,
                "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
                [
                  fx.A.tenant,
                  stagedGiftId,
                  stagedUpdatedAt,
                  randomUUID(),
                  "K3 post after cancel",
                ],
              );

              await s1.query("COMMIT");
              expect(afterCancel.ok).toBe(true);
            }

            await (order === "converge_first"
              ? convergeFirst()
              : approveFirst());
          },
        ),
    );

    it.each(["s1_first", "s2_first"] as const)(
      "K7 (%s): concurrent replays reuse the accepted receipt's provider key",
      (order) =>
        withTwoSessionsLineGift(async ({ s1, s2, fx }) => {
          await role(db, null);
          const legacyDonationId = randomUUID();
          const requestId = randomUUID();
          await db.query(
            `INSERT INTO public.donations
               (id, tenant_id, fund_id, amount, currency, status, gift_date, intake_format)
             VALUES ($1, $2, $3, 25000, 'usd', 'completed', DATE '2026-11-10', 'legacy_header')`,
            [legacyDonationId, fx.A.tenant, fx.A.fund],
          );
          await db.query(
            `INSERT INTO public.contribution_correction_requests
               (id, tenant_id, donation_id, action_type, payload, reason, source_surface, status)
             VALUES ($1, $2, $3, 'amount_correction', '{"amount":20000}'::jsonb, 'K7 race', 'contribution_hub', 'pending')`,
            [requestId, fx.A.tenant, legacyDonationId],
          );

          await beginServiceTx(s1);

          const adjRes = await runQueryCatching(
            s1,
            `SELECT adjustment_id FROM public.apply_contribution_adjustment_locked(
               $1::uuid, $2::uuid, 'amount_correction', '{"amountCents":20000}'::jsonb,
               'K7 race', NULL, 'contribution_hub', 'rev-k7', 'key-k7-adj',
               $3::uuid, NULL, 'Approved K7', '{"choice":"email"}'::jsonb
             )`,
            [fx.A.tenant, legacyDonationId, requestId],
          );

          expect(adjRes.ok).toBe(true);

          const adjId = adjRes.ok
            ? String(readRow(adjRes.rows[0]).adjustment_id)
            : "";

          const initialClaim = await runQueryCatching(
            s1,
            `SELECT outcome, snapshot_id FROM public.claim_correction_receipt_snapshot(
               $1::uuid, $2::uuid, $3::uuid, 'email', '{"amountCents":20000}'::jsonb, true, 300000
             )`,
            [fx.A.tenant, legacyDonationId, adjId],
          );

          await s1.query("COMMIT");
          expect(initialClaim.ok && readRow(initialClaim.rows[0]).outcome).toBe(
            "proceed",
          );

          const failedSnapId = initialClaim.ok
            ? String(readRow(initialClaim.rows[0]).snapshot_id)
            : "";

          const decided = await db.query<{ choice: Json }>(
            "SELECT payload->'confirmedReceiptDelivery' AS choice FROM public.contribution_correction_requests WHERE id = $1",
            [requestId],
          );

          expect(decided.rows[0]?.choice).toEqual({ choice: "email" });
          const state = freshState(false);
          state.stagedGift.tenant_id = fx.A.tenant;
          state.stagedGift.donation_id = legacyDonationId;

          const mail = vi.fn<typeof import("@asym/email").sendEmail>();

          const dispatch = (snapshotId: string) => {
            const supabaseAdmin = receiptClient(state);

            return sendLegacySnapshotReceiptFixture({
              supabaseAdmin,
              mail: {
                ...buildMailDependencies(supabaseAdmin, async () => ({
                  apiKey: "fixture",
                  fromEmail: "receipts@example.test",
                  fromName: "Receipt fixture",
                  replyToEmail: null,
                })),
                sendEmail: mail,
              },
              tenantId: fx.A.tenant,
              stagedGiftId: readText(state.stagedGift.id),
              snapshotId,
              content: {
                version: 1,
                donationId: legacyDonationId,
                donorName: "Receipt fixture",
                giftDate: "2026-11-10",
                currencyCode: "USD",
                effective: {
                  amountCents: 20_000,
                  fundId: fx.A.fund,
                  missionaryId: null,
                  paymentStatus: "completed",
                },
                designationLines: [],
                affectedFields: ["amount"],
                adjustmentId: adjId,
                generatedAt: new Date().toISOString(),
              },
            });
          };

          const accepted = new Set<string>();
          mail.mockImplementation(async (_credential, message) => {
            accepted.add(message.idempotencyKey);

            if (mail.mock.calls.length === 1) {
              throw new Error("connection lost after acceptance");
            }

            return {
              success: true,
              correlationId: randomUUID(),
              messageId: "receipt-fixture",
              recipientCount: 1,
              errors: [],
              retryCount: 0,
            };
          });
          await expect(dispatch(failedSnapId)).resolves.toMatchObject({
            status: "in_progress",
          });
          expect(state.emailSendLogs).toHaveLength(1);
          expect(must(state.emailSendLogs[0]).status).toBe("submitting");
          must(state.emailSendLogs[0]).claimed_at = new Date(
            Date.now() - 11 * 60_000,
          ).toISOString();
          await db.query(
            "UPDATE public.contribution_receipt_snapshots SET created_at = now() - interval '6 minutes' WHERE id = $1",
            [failedSnapId],
          );

          const [first, second] = order === "s1_first" ? [s1, s2] : [s2, s1];
          const secondPid = await pidOf(second);

          await beginServiceTx(first);

          const firstReplay = await runQueryCatching(
            first,
            `SELECT outcome, snapshot_id FROM public.claim_correction_receipt_snapshot(
               $1::uuid, $2::uuid, $3::uuid, 'email', '{"amountCents":20000}'::jsonb, true, 300000
             )`,
            [fx.A.tenant, legacyDonationId, adjId],
          );

          expect(firstReplay.ok && readRow(firstReplay.rows[0]).outcome).toBe(
            "proceed",
          );

          const sentSnapId = firstReplay.ok
            ? String(readRow(firstReplay.rows[0]).snapshot_id)
            : "";

          await beginServiceTx(second);

          const secondReplayPromise = runQueryCatching(
            second,
            `SELECT outcome, snapshot_id FROM public.claim_correction_receipt_snapshot(
               $1::uuid, $2::uuid, $3::uuid, 'email', '{"amountCents":20000}'::jsonb, true, 300000
             )`,
            [fx.A.tenant, legacyDonationId, adjId],
          );

          const waited = await blockedBy(db, secondPid);
          await first.query("COMMIT");
          const secondReplay = await secondReplayPromise;
          await second.query("COMMIT");

          expect(waited).toBe(true);
          expect(secondReplay.ok && readRow(secondReplay.rows[0]).outcome).toBe(
            "existing_in_flight",
          );

          expect(sentSnapId).toBe(failedSnapId);
          await expect(dispatch(sentSnapId)).resolves.toMatchObject({
            status: "sent",
          });
          expect(mail).toHaveBeenCalledTimes(2);
          expect(accepted.size).toBe(1);
          expect(state.emailSendLogs).toHaveLength(1);
          await role(db, null);
          await db.query(
            "DELETE FROM public.contribution_receipt_snapshots WHERE tenant_id = $1",
            [fx.A.tenant],
          );
        }),
    );
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 2b Addendum 2 (K6): rollback file guards newest version, locks without waiting, syncs ledger, and fails plain psql on refusal (real stack)",
  () => {
    const MIGRATION_VERSION = "20261202020000";

    const MIGRATION_FILE =
      "supabase/migrations/20261202020000_wp8b_2b_effective_view_and_readers.sql";

    const DOWN_FILE =
      "supabase/migrations/rollback_20261202020000_wp8b_2b_effective_view_and_readers.sql";

    const REFUND_FILE =
      "supabase/migrations/20261231030000_wp8c2_refund_events.sql";

    const STAFF_ACTIONS_FILE =
      "supabase/migrations/20270120010000_wp8c2_staff_actions.sql";

    const LATER_APPROVE_D18 =
      "D-18, AL-2681: verify the live refund and staff-action readers before restoring their historical bodies. Up restores the original approval, correction receipt claim and adjustment bodies, and the correction claim checker grants from before the mail worker existed.";

    const WP5_EXPAND_FILE =
      "supabase/migrations/20270143010000_wp5_expand_repoint_legacy_columns.sql";

    const STAFF_GIFT_READERS_FILE =
      "supabase/migrations/20270325010000_al2671_r50a_staff_gift_readers.sql";

    const G1_FILE =
      "supabase/migrations/20270173010000_al2681_g1_fee_search.sql";

    const WP5_EXPAND_READERS_D18 =
      "D-18, AL-2681 G1 and AL-2678 WP5-Expand: unwind G1 and verify the WP5 donor list and search readers before restoring their WP8b-2b bodies.";

    const EFFECTIVE_READERS_FILE =
      "supabase/migrations/20270178010000_al2681_effective_view_and_fee_readers.sql";

    const lineReaderFile = (pattern: RegExp) =>
      path.join(
        "supabase/migrations",
        must(
          readdirSync("supabase/migrations").find((name) => pattern.test(name)),
        ),
      );

    const LINE_READER_FILE = lineReaderFile(
      /^\d+_al3450_gift_lines_by_key\.sql$/,
    );

    const LINE_READER_ROLLBACK = lineReaderFile(
      /^rollback_\d+_al3450_gift_lines_by_key\.sql$/,
    );

    const LINE_READER_D18 =
      "D-18, AL-3450: verify the live line reader, which reads each asked gift by its key, before restoring the body before it.";

    const EFFECTIVE_READERS_D18 =
      "D-18, AL-2681: verify the live keyed line reader, then unwind the keyed effective view and fee readers before checking the staff-action reader bodies.";

    const NET_INITIAL_POSTING_FILE =
      "supabase/migrations/20270181010000_al2681_net_initial_receipt_posting.sql";

    const NET_INITIAL_POSTING_D18 =
      "D-18, AL-2681: verify the live net-initial approval body before restoring the WP8b-2b body.";

    const STAFF_LEDGER_PAGES_FILE =
      "supabase/migrations/20270182010000_al2681_staff_ledger_pages.sql";

    const STAFF_LEDGER_PAGES_D18 =
      "D-18, AL-2681: verify the live custom-planned staff and tenant effective-line readers, then unwind the staff ledger pages migration before checking the predecessor reader bodies.";

    const approveBody = (file: string) => {
      const s = readFileSync(path.resolve(process.cwd(), file), "utf-8");

      const open =
        s.indexOf(
          "\nAS $$",
          s.indexOf(
            "\nCREATE OR REPLACE FUNCTION tenant_guard.approve_and_post_staged_gift(",
          ),
        ) + "\nAS $$".length;

      return s.slice(open, s.indexOf("\n$$;", open) + 1);
    };

    const migrationPath = () => path.resolve(process.cwd(), MIGRATION_FILE);
    const downPath = () => path.resolve(process.cwd(), DOWN_FILE);

    const receiptBody = (file: string, name: string) => {
      const source = readFileSync(path.resolve(process.cwd(), file), "utf-8");

      const declaration = new RegExp(
        `^CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\(`,
        "m",
      ).exec(source);

      if (!declaration || declaration.index === undefined) {
        throw new Error(`Missing ${name} in ${file}`);
      }

      const body = /AS \$fn\$([\s\S]*?)\$fn\$;/.exec(
        source.slice(declaration.index),
      );

      if (!body) {
        throw new Error(`Missing body for ${name} in ${file}`);
      }

      return must(body[1]);
    };

    const upBody = () => {
      const s = readFileSync(migrationPath(), "utf-8");

      return s.slice(
        s.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
        s.lastIndexOf("\nCOMMIT;"),
      );
    };

    const downBody = () => {
      const s = readFileSync(downPath(), "utf-8");

      return s.slice(
        s.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
        s.lastIndexOf("\nCOMMIT;"),
      );
    };

    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("K6: standalone rollback file carries ON_ERROR_STOP, release-window header, NOWAIT lock loop, newest-version refusal, and ledger delete while runner ignores it", () => {
      expect(existsSync(downPath())).toBe(true);

      const sourceVersions = listSourceMigrations({
        root: process.cwd(),
      }).supabase;

      expect(sourceVersions).toContain(MIGRATION_VERSION);
      expect(
        sourceVersions.some((version) =>
          readText(version).includes("rollback"),
        ),
      ).toBe(false);

      const migrationHeader = readFileSync(migrationPath(), "utf-8").slice(
        0,
        readFileSync(migrationPath(), "utf-8").indexOf("\nBEGIN;\n"),
      );

      expect(migrationHeader).toMatch(/-- Down, an operator's last resort/);
      expect(migrationHeader).toContain(DOWN_FILE);
      expect(migrationHeader).toContain(
        `psql "$DB" -X -v ON_ERROR_STOP=1 -f ${DOWN_FILE}`,
      );

      const downSql = readFileSync(downPath(), "utf-8");
      expect(downSql.split("BEGIN;")[0]).toMatch(/live attempts.*pre-release/i);
      expect(downSql.startsWith("\\set ON_ERROR_STOP on\n")).toBe(true);
      expect(downSql).toMatch(/no release job/i);
      expect(downSql).toContain(
        `psql "$DB" -X -v ON_ERROR_STOP=1 -f ${DOWN_FILE}`,
      );

      for (const part of [
        "\nBEGIN;\n",
        "SET LOCAL lock_timeout = '5s';",
        "IN ACCESS EXCLUSIVE MODE NOWAIT",
        "IN EXCLUSIVE MODE NOWAIT",
        "RAISE EXCEPTION 'wp8b_2b_readers_down_busy'",
        "RAISE EXCEPTION 'wp8b_2b_readers_down_refused'",
        `WHERE version = ''${MIGRATION_VERSION}''`,
        "\nCOMMIT;\n",
        "SELECT pg_notify('pgrst', 'reload schema');",
      ]) {
        expect(downSql, part).toContain(part);
      }

      expect(downSql).not.toMatch(/\bFOREACH\b/i);
    });

    it.each([
      "public.posted_gift_effective_lines IN ACCESS SHARE MODE",
      "public.donors IN ACCESS EXCLUSIVE MODE",
    ])(
      "K6: rollback refuses upfront contention on %s",
      async (lock) => {
        const holder = new Client({ connectionString: ADMIN_URL });
        await holder.connect();

        try {
          await holder.query("BEGIN");
          await holder.query(`LOCK TABLE ${lock}`);
          const { connection, env } = psqlConnection(ADMIN_URL);

          const run = spawnSync(
            process.env.PSQL_BIN?.trim() || "psql",
            [connection, "-X", "-f", downPath()],
            { encoding: "utf-8", env, timeout: 120_000 },
          );

          expect(run.error).toBeUndefined();
          expect(run.status).not.toBe(0);
          expect(run.stderr).toMatch(/wp8b_2b_readers_down_busy/);
          expect(run.stdout).not.toMatch(/pg_notify|COMMIT|ROLLBACK/);
        } finally {
          await holder.query("ROLLBACK").catch(() => undefined);
          await holder.end();
        }

        await role(db, null);
        expect(
          readRow(
            (
              await db.query(
                "SELECT to_regclass('public.posted_gift_effective_lines') IS NOT NULL AS present",
              )
            ).rows[0],
          ).present,
        ).toBe(true);
      },
      180_000,
    );

    it(`K6/A9: rollback refuses when a later version is recorded, removes schema and ledger entry, restores all seven functions with exact owners and ACL sets, and Up restores the original approval, receipt snapshot claim and adjustment bodies (${LATER_APPROVE_D18} ${WP5_EXPAND_READERS_D18} ${LINE_READER_D18} ${EFFECTIVE_READERS_D18} ${NET_INITIAL_POSTING_D18} ${STAFF_LEDGER_PAGES_D18})`, () =>
      inTx(db, async () => {
        await role(db, null);
        await db.query(KEPT_GIVING.laterDown);

        const liveKeyedReader = await db.query<{ prosrc: string }>(
          "SELECT prosrc FROM pg_catalog.pg_proc WHERE oid = 'public.line_based_gift_lines(uuid,uuid[])'::regprocedure",
        );

        expect(readFileSync(LINE_READER_FILE, "utf-8")).toContain(
          must(liveKeyedReader.rows[0]).prosrc,
        );

        const lineReaderDown = /\nBEGIN;\n([\s\S]+)\nCOMMIT;/.exec(
          readFileSync(LINE_READER_ROLLBACK, "utf-8"),
        )?.[1];

        await db.query(must(lineReaderDown));
        await unwindImportedGiftCorrections(db);
        await unwindGiftDateAtPayment(db);

        const fnState = async (sig: string) =>
          (
            await db.query<{
              definition: string;
              owner: string;
              acl: string[];
            }>(
              `SELECT pg_catalog.pg_get_functiondef(p.oid) AS definition,
                      pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                      ARRAY(
                        SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END
                               || ':' || x.privilege_type
                               || ':' || x.is_grantable
                               || ':' || x.grantor::regrole::text
                          FROM pg_catalog.aclexplode(
                            COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))
                          ) AS x
                         ORDER BY 1
                      ) AS acl
                 FROM pg_catalog.pg_proc AS p
                WHERE p.oid = pg_catalog.to_regprocedure($1)`,
              [sig],
            )
          ).rows[0] ?? null;

        const addedFns = [
          "public.posted_gift_effective_lines_for_staff(uuid,uuid,uuid,date,date)",
          "public.posted_gift_anonymity_for_staff(uuid[])",
          "public.posted_gift_effective_lines_for_tenant(uuid,uuid,uuid,uuid,date,date)",
          "public.crm_donor_posted_summaries(uuid,uuid[])",
          "public.crm_donors_list(uuid)",
          "public.claim_correction_receipt_snapshot(uuid,uuid,uuid,text,jsonb,boolean,integer)",
          "public.check_correction_receipt_claim_current(uuid,uuid,uuid,uuid)",
          "public.claim_contribution_refund_attempt_locked(uuid,uuid,bigint,text,uuid,uuid,text)",
          "public.note_contribution_refund_recovery(uuid,uuid,timestamptz,text,boolean)",
          "public.contribution_refund_replay_current(uuid,uuid,timestamptz)",
          "public.advance_contribution_refund_attempt(uuid,uuid,timestamptz,jsonb,jsonb)",
          "public.finalize_contribution_refund_attempt_locked(uuid,text,timestamptz,jsonb,text,boolean,jsonb)",
          "public.release_contribution_refund_claim_locked(uuid,text,timestamptz,uuid)",
          "public.converge_contribution_refund_attempt_locked(uuid,uuid,jsonb,uuid)",
          "public.apply_contribution_adjustment_locked(uuid,uuid,text,jsonb,text,uuid,text,text,text,uuid,uuid,text,jsonb)",
        ];

        const restored: {
          sig: string;
          owner: string;
          acl: string[];
        }[] = [
          {
            sig: "public.search_crm_donors(uuid,text)",
            owner: "postgres",
            acl: [
              "authenticated:EXECUTE:false:postgres",
              "postgres:EXECUTE:false:postgres",
            ],
          },
          {
            sig: "public.crm_donor_text_page(uuid,text,boolean,integer)",
            owner: "postgres",
            acl: [
              "authenticated:EXECUTE:false:postgres",
              "postgres:EXECUTE:false:postgres",
            ],
          },
          {
            sig: "public.missionary_workspace_follower_requests(uuid,uuid)",
            owner: "postgres",
            acl: [
              "postgres:EXECUTE:false:postgres",
              "service_role:EXECUTE:false:postgres",
            ],
          },
          {
            sig: "public.line_based_gift_lines(uuid,uuid[])",
            owner: "postgres",
            acl: [
              "postgres:EXECUTE:false:postgres",
              "service_role:EXECUTE:false:postgres",
            ],
          },
          {
            sig: "public.admin_contributions_summary(uuid)",
            owner: "postgres",
            acl: [
              "postgres:EXECUTE:false:postgres",
              "service_role:EXECUTE:false:postgres",
            ],
          },
          {
            sig: "public.donor_portal_login_lifetime(uuid,uuid,uuid)",
            owner: "postgres",
            acl: [
              "postgres:EXECUTE:false:postgres",
              "service_role:EXECUTE:false:postgres",
            ],
          },
          {
            sig: "tenant_guard.approve_and_post_staged_gift(uuid,uuid,timestamptz,uuid,text)",
            owner: "tenant_guard",
            acl: [
              "authenticated:EXECUTE:false:tenant_guard",
              "tenant_guard:EXECUTE:false:tenant_guard",
            ],
          },
        ];

        const snapshot = async () => ({
          viewPresent: Boolean(
            readRow(
              (
                await db.query(
                  "SELECT to_regclass('public.posted_gift_effective_lines') IS NOT NULL AS present",
                )
              ).rows[0],
            ).present,
          ),
          added: await Promise.all(addedFns.map((sig) => fnState(sig))),
          replaced: await Promise.all(
            restored.map((item) => fnState(item.sig)),
          ),
        });

        const APPROVE =
          "tenant_guard.approve_and_post_staged_gift(uuid,uuid,timestamptz,uuid,text)";

        const approveAt = restored.findIndex((item) => item.sig === APPROVE);
        expect(approveAt).toBeGreaterThanOrEqual(0);

        const liveApproveBody = async () =>
          readText(
            readRow(
              (
                await db.query(
                  "SELECT p.prosrc AS src FROM pg_catalog.pg_proc AS p WHERE p.oid = pg_catalog.to_regprocedure($1)",
                  [APPROVE],
                )
              ).rows[0],
            ).src,
          );

        const withoutApproveBody = (
          state: Awaited<ReturnType<typeof snapshot>>,
          body: string,
        ) => ({
          ...state,
          replaced: state.replaced.map((fn, i) =>
            i === approveAt && fn
              ? { ...fn, definition: fn.definition.replace(body, "") }
              : fn,
          ),
        });

        const successors = readFileSync(
          path.resolve(
            process.cwd(),
            "supabase/migrations/20261231020000_wp8c2_financial_successors.sql",
          ),
          "utf-8",
        );

        const readers = [
          ...successors.matchAll(
            /^CREATE OR REPLACE FUNCTION (public\.\w+)\([\s\S]*?AS \$fn\$([\s\S]*?)\$fn\$;/gm,
          ),
        ];

        expect(readers).toHaveLength(6);

        const laterBody = (file: string, qualifiedName: string) => {
          const sql = readFileSync(path.resolve(process.cwd(), file), "utf-8");

          const declaration = `CREATE OR REPLACE FUNCTION ${qualifiedName}(`;

          const start = sql.indexOf(`\n${declaration}`);
          expect(start, qualifiedName).toBeGreaterThanOrEqual(0);

          const body = must(sql.slice(start).split("\nAS $function$")[1]);

          return must(body.split("$function$;")[0]);
        };

        const tenantLines = "public.posted_gift_effective_lines_for_tenant";
        const lifetime = "public.donor_portal_login_lifetime";

        const expectedReaders = new Map(
          readers.map(([, name, body]) => [must(name), must(body)] as const),
        );

        const refundLines = laterBody(REFUND_FILE, tenantLines);
        expect(refundLines).toContain(
          "CASE WHEN v.is_void THEN 0 ELSE private.refund_fee_balance(g.tenant_id,g.id) END",
        );
        expectedReaders.set(tenantLines, refundLines);
        expectedReaders.set(lifetime, laterBody(REFUND_FILE, lifetime));
        const lineReader = "public.line_based_gift_lines";
        expectedReaders.set(
          lineReader,
          laterBody(STAFF_ACTIONS_FILE, lineReader),
        );

        const reissueDown = must(
          readFileSync(
            path.resolve(
              process.cwd(),
              "supabase/migrations/20270121010000_wp8b_3_p6_receipt_reissue.sql",
            ),
            "utf-8",
          ).split("\n-- COMMIT;")[0],
        ).replaceAll(/^-- /gm, "");

        const claimCheckDown = [
          ...reissueDown.matchAll(/^DO \$edit\$[\s\S]*?^END \$edit\$;/gm),
        ].flatMap(([sql]) =>
          sql.includes(
            "pg_get_functiondef('public.check_correction_receipt_claim_current(uuid,uuid,uuid,uuid)'::regprocedure)",
          )
            ? [sql]
            : [],
        );

        expect(claimCheckDown).toHaveLength(1);
        await db.query(must(claimCheckDown[0]));

        const staffLedgerPagesDown =
          /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
            .exec(
              readFileSync(
                path.resolve(process.cwd(), STAFF_LEDGER_PAGES_FILE),
                "utf-8",
              ),
            )?.[1]
            ?.replaceAll(/^-- ?/gm, "");

        expect(staffLedgerPagesDown).toBeTruthy();

        const liveStaffLines = await fnState(
          "public.posted_gift_effective_lines_for_staff(uuid,uuid,uuid,date,date)",
        );

        expect(must(liveStaffLines).definition).toContain(
          laterBody(
            STAFF_LEDGER_PAGES_FILE,
            "public.posted_gift_effective_lines_for_staff",
          ),
        );

        const liveTenantLines = await fnState(
          "public.posted_gift_effective_lines_for_tenant(uuid,uuid,uuid,uuid,date,date)",
        );

        expect(must(liveTenantLines).definition).toContain(
          laterBody(STAFF_LEDGER_PAGES_FILE, tenantLines),
        );
        await db.query(must(staffLedgerPagesDown));

        const effectiveReadersDown =
          /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
            .exec(
              readFileSync(
                path.resolve(process.cwd(), EFFECTIVE_READERS_FILE),
                "utf-8",
              ),
            )?.[1]
            ?.replaceAll(/^-- ?/gm, "");

        expect(effectiveReadersDown).toBeTruthy();

        const liveLineReader = await fnState(
          "public.line_based_gift_lines(uuid,uuid[])",
        );

        expect(must(liveLineReader).definition).toContain(
          laterBody(EFFECTIVE_READERS_FILE, lineReader),
        );
        await db.query(must(effectiveReadersDown));
        const signatures = [...addedFns, ...restored.map(({ sig }) => sig)];

        for (const [qualifiedName, expectedBody] of expectedReaders) {
          const signature = signatures.find((sig) =>
            sig.startsWith(`${qualifiedName}(`),
          );

          expect(signature).toBeDefined();

          const catalog = await db.query<{ prosrc: string }>(
            "SELECT prosrc FROM pg_proc WHERE oid=$1::regprocedure",
            [signature],
          );

          expect(catalog.rows[0]?.prosrc, qualifiedName).toBe(expectedBody);

          const original = upBody()
            .split("\n")
            .findIndex(
              (line) =>
                line === `CREATE FUNCTION ${qualifiedName}(` ||
                line === `CREATE OR REPLACE FUNCTION ${qualifiedName}(`,
            );

          expect(original).toBeGreaterThanOrEqual(0);

          const declaration = must(
            upBody().split("\n").slice(original).join("\n").split("\n$fn$;")[0],
          );

          await db.query(
            `${declaration.replace(
              /^CREATE FUNCTION /,
              "CREATE OR REPLACE FUNCTION ",
            )}\n$fn$;`,
          );
        }

        const gridFiltersSearchFile =
          "supabase/migrations/20270221010000_al2681_contribution_grid_filters_and_search.sql";

        const gridFiltersSearch = readFileSync(
          path.resolve(process.cwd(), gridFiltersSearchFile),
          "utf-8",
        ).replaceAll("\r\n", "\n");

        const gridFiltersSearchDown =
          /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
            .exec(gridFiltersSearch)?.[1]
            ?.replaceAll(/^-- ?/gm, "");

        expect(gridFiltersSearchDown).toBeTruthy();

        const liveSearchBeforeUnwind = await fnState(
          "public.search_crm_donors(uuid,text)",
        );

        expect(must(liveSearchBeforeUnwind).definition).toContain(
          laterBody(gridFiltersSearchFile, "public.search_crm_donors"),
        );
        await db.query(must(gridFiltersSearchDown));

        const g1 = readFileSync(path.resolve(process.cwd(), G1_FILE), "utf-8");

        const g1Down =
          /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
            .exec(g1)?.[1]
            ?.replaceAll(/^-- ?/gm, "");

        expect(g1Down).toBeTruthy();
        const liveSearch = await fnState("public.search_crm_donors(uuid,text)");
        expect(must(liveSearch).definition).toContain(
          laterBody(G1_FILE, "public.search_crm_donors"),
        );
        await db.query(must(g1Down));

        for (const [qualifiedName, latestFile] of [
          ["public.crm_donors_list", WP5_EXPAND_FILE],
          ["public.search_crm_donors", WP5_EXPAND_FILE],
          ["public.crm_donor_text_page", STAFF_GIFT_READERS_FILE],
        ] as const) {
          const signature = signatures.find((sig) =>
            sig.startsWith(`${qualifiedName}(`),
          );

          expect(signature).toBeDefined();

          const catalog = await db.query<{ prosrc: string }>(
            "SELECT prosrc FROM pg_proc WHERE oid=$1::regprocedure",
            [signature],
          );

          expect(catalog.rows[0]?.prosrc, qualifiedName).toBe(
            laterBody(latestFile, qualifiedName),
          );
          const lines = upBody().split("\n");

          const original = lines.findIndex(
            (line) =>
              line.startsWith(`CREATE FUNCTION ${qualifiedName}(`) ||
              line.startsWith(`CREATE OR REPLACE FUNCTION ${qualifiedName}(`),
          );

          expect(original).toBeGreaterThanOrEqual(0);
          await db.query(
            `${must(
              lines.slice(original).join("\n").split("\n$fn$;")[0],
            ).replace(
              /^CREATE FUNCTION /,
              "CREATE OR REPLACE FUNCTION ",
            )}\n$fn$;`,
          );
        }

        const before = await snapshot();
        const expectedAfterUp = structuredClone(before);

        const claimCheckAt = addedFns.indexOf(
          "public.check_correction_receipt_claim_current(uuid,uuid,uuid,uuid)",
        );

        expect(claimCheckAt).toBeGreaterThanOrEqual(0);
        const claimCheck = must(expectedAfterUp.added[claimCheckAt]);
        const laterMailWorkerGrant = "tenant_guard:EXECUTE:false:postgres";
        expect(claimCheck.acl).toContain(laterMailWorkerGrant);
        claimCheck.acl = claimCheck.acl.filter(
          (grant: string) => grant !== laterMailWorkerGrant,
        );

        for (const name of [
          "claim_correction_receipt_snapshot",
          "apply_contribution_adjustment_locked",
        ]) {
          const position = addedFns.findIndex((signature) =>
            signature.startsWith(`public.${name}(`),
          );

          expect(position).toBeGreaterThanOrEqual(0);

          const latest = receiptBody(
            "supabase/migrations/20261227010000_receipt_claim_decision.sql",
            name,
          );

          const definition = must(before.added[position]).definition;

          const liveBody =
            name === "claim_correction_receipt_snapshot"
              ? latest.replace(
                  "AND g.receipt_status IS DISTINCT FROM 'sent'",
                  "AND NOT public.receipt_donor_has_accepted(p_tenant_id,g.id,g.donor_id)",
                )
              : latest;

          expect(definition).toContain(liveBody);
          must(expectedAfterUp.added[position]).definition = definition.replace(
            liveBody,
            () => receiptBody(MIGRATION_FILE, name),
          );
        }

        const converge = "converge_contribution_refund_attempt_locked";

        const convergeAt = addedFns.findIndex((signature) =>
          signature.startsWith(`public.${converge}(`),
        );

        expect(convergeAt).toBeGreaterThanOrEqual(0);

        const originalConverge = receiptBody(MIGRATION_FILE, converge);

        const datedConverge = originalConverge.replace(
          "failed_at = CASE WHEN v_next_status IN ('failed', 'canceled') THEN v_now ELSE NULL END",
          "failed_at = CASE WHEN v_next_status IN ('failed', 'canceled', 'local_update_failed') THEN v_now ELSE NULL END",
        );

        const convergence = must(expectedAfterUp.added[convergeAt]);

        expect(datedConverge).not.toBe(originalConverge);
        expect(convergence.definition).toContain(datedConverge);
        convergence.definition = convergence.definition.replace(
          datedConverge,
          () => originalConverge,
        );

        const approveBefore = await liveApproveBody();
        expect(approveBefore).toBe(
          laterBody(
            NET_INITIAL_POSTING_FILE,
            "tenant_guard.approve_and_post_staged_gift",
          ),
        );

        const sourceUpToThis = listSourceMigrations({
          root: process.cwd(),
        }).supabase.filter((version) => version <= MIGRATION_VERSION);

        expect(sourceUpToThis).toContain(MIGRATION_VERSION);

        await db.query("CREATE SCHEMA IF NOT EXISTS supabase_migrations");
        await db.query(
          "CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text PRIMARY KEY)",
        );
        await db.query("DELETE FROM supabase_migrations.schema_migrations");

        for (const version of sourceUpToThis) {
          await db.query(
            "INSERT INTO supabase_migrations.schema_migrations (version) VALUES ($1)",
            [version],
          );
        }

        const downRefusal = async () => {
          await db.query("SAVEPOINT wp8b_2b_down");

          try {
            await db.query(downBody());

            return "ran";
          } catch (error) {
            const err = readFailure(error);

            return `${err.code} ${err.message}`;
          } finally {
            await db.query("ROLLBACK TO SAVEPOINT wp8b_2b_down");
          }
        };

        await db.query("SAVEPOINT wp8b_2b_later");
        await db.query(
          "INSERT INTO supabase_migrations.schema_migrations (version) VALUES ('20991231000000')",
        );
        await expect(downRefusal()).resolves.toBe(
          "55000 wp8b_2b_readers_down_refused",
        );
        expect(
          readRow(
            (
              await db.query(
                "SELECT to_regclass('public.posted_gift_effective_lines') IS NOT NULL AS present",
              )
            ).rows[0],
          ).present,
        ).toBe(true);
        await db.query("ROLLBACK TO SAVEPOINT wp8b_2b_later");

        await db.query(downBody());

        expect(
          readRow(
            (
              await db.query(
                "SELECT to_regclass('public.posted_gift_effective_lines') AS r",
              )
            ).rows[0],
          ).r,
        ).toBeNull();
        await expect(downRefusal()).resolves.toBe(
          "55000 wp8b_2b_readers_down_refused",
        );

        for (const sig of addedFns) {
          await expect(
            fnState(sig),
            `${sig} should be dropped`,
          ).resolves.toBeNull();
        }

        for (const item of restored) {
          const state = await fnState(item.sig);
          expect(state, `${item.sig} must exist after Down`).not.toBeNull();
          const restoredFunction = must(state);
          expect(restoredFunction.owner, `${item.sig} owner`).toBe(item.owner);
          expect(restoredFunction.acl, `${item.sig} acl`).toEqual(item.acl);
          expect(restoredFunction.definition).not.toContain(
            "posted_gift_effective_lines",
          );
          expect(restoredFunction.definition).not.toContain("crm_donors_list");
          expect(restoredFunction.definition).not.toContain(
            "crm_donor_posted_summaries",
          );
        }

        const applied = (
          await db.query(
            "SELECT version FROM supabase_migrations.schema_migrations",
          )
        ).rows.map((row) => readText(readRow(row).version));

        expect(applied).not.toContain(MIGRATION_VERSION);

        const order = checkMigrationOrder({
          ledger: "supabase",
          source: sourceUpToThis,
          applied,
        });

        expect(order.ok, order.reason).toBe(true);
        expect(order.pending).toEqual([MIGRATION_VERSION]);

        await db.query(upBody());
        const after = await snapshot();
        const approveAfter = await liveApproveBody();
        expect(approveAfter).toBe(approveBody(MIGRATION_FILE));
        expect(withoutApproveBody(after, approveAfter)).toEqual(
          withoutApproveBody(expectedAfterUp, approveBefore),
        );
      }));
  },
);
