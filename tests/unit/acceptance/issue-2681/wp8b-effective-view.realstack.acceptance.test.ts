import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  pay,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
  worker,
  type Side,
  type Staff,
} from "./wp8a-rest1-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 2b: effective-amount view, reviewed readers, item 17 and never line 6 (real stack, single-session rolled back)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });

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
      return (
        await db.query(
          "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
          [giftId],
        )
      ).rows[0]!.updated_at as string;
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
      const assignment = (
        await db.query(
          `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
           VALUES ($1, $2, 'missionary', true) RETURNING id`,
          [user, side.tenant],
        )
      ).rows[0]!.id as string;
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
            { missionary: workerAId, amount: 10000 },
            { fund: fx.A.fund, amount: 5000 },
            { fund: feeId, amount: 450, fee: true },
          ],
        });
        await pay(db, intake);
        const sg = await giftOf(db, intake.donationId);
        const updatedAt = await stagedUpdatedAt(sg!.id);

        const approved = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [
            fx.A.tenant,
            sg!.id,
            updatedAt,
            randomUUID(),
            "Approve two-line gift with fee cover",
          ],
        );
        expect(approved.ok).toBe(true);
        const postedGiftId = (approved.rows[0]!.r as Record<string, unknown>)
          .posted_gift_id as string;

        await role(db, null);
        const cols = (
          await db.query(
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

        const fundLineId = (
          await db.query(
            `SELECT id FROM public.posted_gift_lines
              WHERE posted_gift_id = $1 AND fund_id = $2 AND NOT is_fee_cover`,
            [postedGiftId, fx.A.fund],
          )
        ).rows[0]!.id as string;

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

        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
           VALUES ($1, $2, NULL, $3, 'usd', 'refund_reversal', -3000, 'ref-1')`,
          [fx.A.tenant, postedGiftId, fx.A.entity],
        );
        const afterGiftRefund = (
          await db.query(
            `SELECT COALESCE(SUM(effective_amount_cents), 0)::BIGINT AS total
               FROM public.posted_gift_effective_lines
              WHERE posted_gift_id = $1`,
            [postedGiftId],
          )
        ).rows[0]!.total;
        expect(afterGiftRefund).toBe("11000");

        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
           VALUES ($1, $2, NULL, $3, 'usd', 'dispute_reversal', -11000, 'disp-1')`,
          [fx.A.tenant, postedGiftId, fx.A.entity],
        );
        const afterDispute = (
          await db.query(
            `SELECT COALESCE(SUM(effective_amount_cents), 0)::BIGINT AS total
               FROM public.posted_gift_effective_lines
              WHERE posted_gift_id = $1`,
            [postedGiftId],
          )
        ).rows[0]!.total;
        expect(afterDispute).toBe("0");

        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
           VALUES ($1, $2, NULL, $3, 'usd', 'dispute_reinstatement', 11000, 'disp-win-1')`,
          [fx.A.tenant, postedGiftId, fx.A.entity],
        );
        const afterReinstate = (
          await db.query(
            `SELECT COALESCE(SUM(effective_amount_cents), 0)::BIGINT AS total
               FROM public.posted_gift_effective_lines
              WHERE posted_gift_id = $1`,
            [postedGiftId],
          )
        ).rows[0]!.total;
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
            code = (error as { code?: string }).code ?? null;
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
        const sg = await giftOf(db, intake.donationId);
        const updatedAt = await stagedUpdatedAt(sg!.id);

        const approved = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [fx.A.tenant, sg!.id, updatedAt, randomUUID(), "Approve org A gift"],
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
            { fund: fx.A.fund, amount: 10000 },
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
        const sg = await giftOf(db, intake.donationId);
        const updatedAt1 = await stagedUpdatedAt(sg!.id);

        const reviewed = await asCaller(
          db,
          financeA,
          "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5)",
          [
            fx.A.tenant,
            sg!.id,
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

        const updatedAt2 = await stagedUpdatedAt(sg!.id);
        const approved = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5)",
          [
            fx.A.tenant,
            sg!.id,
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

        const sg = await giftOf(db, toPostIntake.donationId);
        const updatedAt = await stagedUpdatedAt(sg!.id);
        const approved = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [
            fx.A.tenant,
            sg!.id,
            updatedAt,
            randomUUID(),
            "Approve two-line gift",
          ],
        );
        expect(approved.ok).toBe(true);
        const postedGiftId = (approved.rows[0]!.r as Record<string, unknown>)
          .posted_gift_id as string;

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
          { given_cents: "12500", gift_count: "2" },
        ]);
        expect(afterSummary).toEqual([
          { total_received: "12500", successful_count: "2" },
        ]);
        expect(orgBSummary).toEqual([
          { total_received: "0", successful_count: "0" },
        ]);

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
          { given_cents: "10500", gift_count: "2" },
        ]);
        expect(afterPartialRefundSummary).toEqual([
          { total_received: "10500", successful_count: "2" },
        ]);
      }));
  },
);
