import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { psqlConnection } from "../../../../scripts/lib/psql.mjs";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  enterAs,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  grant,
  holdsOf,
  inTx,
  insertLines,
  missionary,
  outcomeOf,
  pay,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  claimEvent,
  uniqueEmail,
  worker,
} from "./wp8a-rest1-harness";
import type { Contact, Line, Side } from "./wp8a-rest1-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 2a: tax ID, auto-posting setting, review, relink, approve & post commands (real stack, single-session rolled back)",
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

    async function attributedGiftIntake(
      side: Side,
      options: {
        lines: Line[];
        contact?: Contact;
        siteId?: string | null;
        entrySurface?: "website" | "donor_account" | null;
        sourceCodeId?: string | null;
        unlistedSourceCode?: string | null;
      },
    ) {
      const amount = options.lines.reduce((sum, l) => sum + l.amount, 0);
      const donationId = randomUUID();
      await enterAs(db, "tenant_guard", side.tenant);
      await db.query(
        `INSERT INTO public.donations
           (id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode,
            amount, currency, is_anonymous, site_id, entry_surface, source_code_id, unlisted_source_code)
         VALUES ($1, $2, $3, $4, $5, false, $6, 'usd', false, $7, $8, $9, $10)`,
        [
          donationId,
          side.tenant,
          side.entity,
          side.binding,
          side.account,
          amount,
          options.siteId ?? null,
          options.entrySurface ?? null,
          options.sourceCodeId ?? null,
          options.unlistedSourceCode ?? null,
        ],
      );
      await insertLines(db, side, donationId, options.lines);

      const contact = {
        email: uniqueEmail(),
        first: "Pat",
        last: `Giver ${randomUUID().slice(0, 6)}`,
        ...options.contact,
      };

      await db.query(
        `INSERT INTO public.donation_intake_contacts
           (tenant_id, donation_id, legal_entity_id, email, first_name, last_name, address)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [
          side.tenant,
          donationId,
          side.entity,
          contact.email ?? null,
          contact.first ?? null,
          contact.last ?? null,
          contact.address ? JSON.stringify(contact.address) : null,
        ],
      );
      await role(db, null);

      return { side, donationId, amount, lines: options.lines, contact };
    }

    it("sets issuer tax_id via payments.manage_account with kernel trim, digest-only log, and full refusals", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const adminA = await staff(db, fx.A, "admin");
        const devA = await staff(db, fx.A, "development");

        const noCap = await asCaller(
          db,
          devA,
          "SELECT public.set_legal_entity_tax_id($1, $2, $3, $4) AS r",
          [fx.A.tenant, fx.A.entity, "12-3456789", "Initial EIN setup"],
        );

        expect(noCap.ok).toBe(false);
        expect(noCap.code).toBe("42501");

        const noHeader = await asCaller(
          db,
          adminA,
          "SELECT public.set_legal_entity_tax_id($1, $2, $3, $4) AS r",
          [fx.A.tenant, fx.A.entity, "12-3456789", "Initial EIN setup"],
          null,
        );

        expect(noHeader.ok).toBe(false);
        expect(noHeader.code).toBe("42501");

        const blankTax = await asCaller(
          db,
          adminA,
          "SELECT public.set_legal_entity_tax_id($1, $2, $3, $4) AS r",
          [
            fx.A.tenant,
            fx.A.entity,
            " \u00A0\u3000\uFEFF ",
            "Initial EIN setup",
          ],
        );

        expect(blankTax.ok).toBe(false);
        expect(blankTax.code).toBe("22023");

        const shortReason = await asCaller(
          db,
          adminA,
          "SELECT public.set_legal_entity_tax_id($1, $2, $3, $4) AS r",
          [fx.A.tenant, fx.A.entity, "12-3456789", "ok"],
        );

        expect(shortReason.ok).toBe(false);
        expect(shortReason.code).toBe("22023");

        const orgBEntity = await asCaller(
          db,
          adminA,
          "SELECT public.set_legal_entity_tax_id($1, $2, $3, $4) AS r",
          [fx.A.tenant, fx.B.entity, "12-3456789", "Cross-org attempt"],
        );

        expect(orgBEntity.ok).toBe(false);
        expect(orgBEntity.code).toBe("P0002");

        const rawTaxId = " \u00A098-7654321\u3000";
        const rawReason = "  IRS 501c3 determination letter verified  ";

        const ok = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_legal_entity_tax_id($1, $2, $3, $4) AS r",
            [fx.A.tenant, fx.A.entity, rawTaxId, rawReason],
          ),
        );

        expect(ok).toMatchObject({
          tenant_id: fx.A.tenant,
          legal_entity_id: fx.A.entity,
          country_code: "US",
          has_tax_id: true,
          changed: true,
        });

        await role(db, null);

        const stored = readRow(
          (
            await db.query(
              "SELECT tax_id FROM public.legal_entities WHERE id = $1",
              [fx.A.entity],
            )
          ).rows[0],
        );

        expect(stored.tax_id).toBe("98-7654321");

        const logs = readRows(
          (
            await db.query(
              "SELECT command_payload, result_summary FROM public.crm_command_logs WHERE tenant_id = $1 AND action = 'payments.legal_entity.set_tax_id'",
              [fx.A.tenant],
            )
          ).rows,
        );

        expect(logs).toHaveLength(1);
        expect(Object.keys(readRow(readRow(logs[0]).command_payload))).toEqual([
          "sha256",
        ]);
        expect(JSON.stringify(logs[0])).not.toContain("98-7654321");
        expect(JSON.stringify(logs[0])).not.toContain("determination");

        const audits = (
          await db.query(
            "SELECT details FROM public.audit_logs WHERE tenant_id = $1 AND action = 'legal_entity_tax_id_set'",
            [fx.A.tenant],
          )
        ).rows;

        expect(audits).toHaveLength(1);
        expect(JSON.stringify(audits[0])).not.toContain("98-7654321");
      }));

    it("manages auto-posting setting (default OFF, monotonic version, contributions.manage_settings, digest-only log)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const adminA = await staff(db, fx.A, "admin");
        const devA = await staff(db, fx.A, "development");

        const denied = await asCaller(
          db,
          devA,
          "SELECT public.set_auto_posting_enabled($1, $2, $3) AS r",
          [fx.A.tenant, true, "Enable auto posting"],
        );

        expect(denied.ok).toBe(false);
        expect(denied.code).toBe("42501");

        const badReason = await asCaller(
          db,
          adminA,
          "SELECT public.set_auto_posting_enabled($1, $2, $3) AS r",
          [fx.A.tenant, true, "no"],
        );

        expect(badReason.ok).toBe(false);
        expect(badReason.code).toBe("22023");

        const on = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_auto_posting_enabled($1, $2, $3) AS r",
            [fx.A.tenant, true, "Board approved clean online auto-posting"],
          ),
        );

        expect(on).toMatchObject({
          tenant_id: fx.A.tenant,
          auto_posting_enabled: true,
          auto_posting_version: 2,
          changed: true,
        });

        const same = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_auto_posting_enabled($1, $2, $3) AS r",
            [fx.A.tenant, true, "Confirming setting stays enabled"],
          ),
        );

        expect(same).toMatchObject({
          auto_posting_enabled: true,
          auto_posting_version: 2,
          changed: false,
        });

        const off = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_auto_posting_enabled($1, $2, $3) AS r",
            [fx.A.tenant, false, "Pausing auto-posting for quarter close"],
          ),
        );

        expect(off).toMatchObject({
          auto_posting_enabled: false,
          auto_posting_version: 3,
          changed: true,
        });

        await role(db, null);

        const logs = readRows(
          (
            await db.query(
              "SELECT command_payload FROM public.crm_command_logs WHERE tenant_id = $1 AND action = 'contributions.auto_posting.set_enabled'",
              [fx.A.tenant],
            )
          ).rows,
        );

        expect(logs).toHaveLength(3);

        for (const l of logs) {
          expect(Object.keys(readRow(l.command_payload))).toEqual(["sha256"]);
          expect(JSON.stringify(l.command_payload)).not.toContain("quarter");
        }
      }));

    it("reviews allocations with W8-R14, leaves everything unchanged on refusal, keeps 4-arg replace_staged_gift_allocations callable, and relinks donor atomically before posting", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const devA = await staff(db, fx.A, "development");
        const fee = await feeFund(db, fx.A);
        const workerA = await missionary(db, fx.A);

        const targetDonorA = await existingDonor(db, fx.A, {
          name: "Clara Barton",
          email: uniqueEmail("clara"),
          address: { street: "42 Relief Ave", city: "Boston", zip: "02108" },
        });

        const orgBDonor = await existingDonor(db, fx.B, {
          name: "Other Org Donor",
          email: uniqueEmail("otherorg"),
        });

        const intake = await giftIntake(db, fx.A, {
          lines: [{ amount: 7000 }, { fund: fee, fee: true, amount: 300 }],
        });

        await pay(db, intake);
        const gift = readStagedGift(await giftOf(db, intake.donationId));
        const rev0 = await stagedUpdatedAt(gift.id);

        const badSum = await asCaller(
          db,
          financeA,
          "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4, $5) AS r",
          [
            fx.A.tenant,
            gift.id,
            JSON.stringify([
              { fund_id: fx.A.fund, amount: 6000, memo: "Secret memo" },
              { fund_id: fee, amount: 300 },
            ]),
            rev0,
            "Invalid sum attempt",
          ],
        );

        expect(badSum.ok).toBe(false);
        expect(badSum.code).toBe("23514");

        await role(db, null);

        const unchangedLines = (
          await db.query(
            "SELECT line_number, amount, is_fee_cover FROM public.staged_gift_allocations WHERE staged_gift_id = $1 ORDER BY line_number",
            [gift.id],
          )
        ).rows;

        expect(unchangedLines).toEqual([
          { line_number: 1, amount: "7000", is_fee_cover: false },
          { line_number: 2, amount: "300", is_fee_cover: true },
        ]);

        const splitOk = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4, $5) AS r",
            [
              fx.A.tenant,
              gift.id,
              JSON.stringify([
                {
                  fund_id: fx.A.fund,
                  amount: 4000,
                  memo: "Private review memo",
                },
                {
                  missionary_id: workerA,
                  amount: 3000,
                  memo: "Do not print on receipt",
                },
                { fund_id: fee, amount: 300 },
              ]),
              rev0,
              "Donor asked to split across fund and worker",
            ],
          ),
        );

        expect(splitOk).toMatchObject({
          tenant_id: fx.A.tenant,
          staged_gift_id: gift.id,
          allocation_status: "split",
          line_count: 3,
        });

        await role(db, null);

        const reviewLogs = readRows(
          (
            await db.query(
              "SELECT command_payload FROM public.crm_command_logs WHERE tenant_id = $1 AND action = 'contributions.staged_gift.review_allocations'",
              [fx.A.tenant],
            )
          ).rows,
        );

        expect(reviewLogs).toHaveLength(1);
        expect(
          Object.keys(readRow(readRow(reviewLogs[0]).command_payload)),
        ).toEqual(["sha256"]);
        expect(JSON.stringify(reviewLogs[0])).not.toContain(
          "Private review memo",
        );

        const staleReview = await asCaller(
          db,
          financeA,
          "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4, $5) AS r",
          [
            fx.A.tenant,
            gift.id,
            JSON.stringify([
              { fund_id: fx.A.fund, amount: 7000 },
              { fund_id: fee, amount: 300 },
            ]),
            rev0,
            "Stale revision retry",
          ],
        );

        expect(staleReview.ok).toBe(false);
        expect(staleReview.code).toBe("40001");

        const rev1 = await stagedUpdatedAt(gift.id);

        const relinkNoCap = await asCaller(
          db,
          devA,
          "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5, $6, true) AS r",
          [
            fx.A.tenant,
            gift.id,
            targetDonorA,
            rev1,
            "Relinking donor",
            "contribution_hub",
          ],
        );

        expect(relinkNoCap.ok).toBe(false);
        expect(relinkNoCap.code).toBe("42501");

        const relinkOrgB = await asCaller(
          db,
          financeA,
          "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5, $6, true) AS r",
          [
            fx.A.tenant,
            gift.id,
            orgBDonor,
            rev1,
            "Cross-org donor relink",
            "contribution_hub",
          ],
        );

        expect(relinkOrgB.ok).toBe(false);
        expect(relinkOrgB.code).toBe("P0002");

        const relinkNoReason = await asCaller(
          db,
          financeA,
          "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5, $6, true) AS r",
          [fx.A.tenant, gift.id, targetDonorA, rev1, "  ", "contribution_hub"],
        );

        expect(relinkNoReason.ok).toBe(false);
        expect(relinkNoReason.code).toBe("22023");

        const relinkOk = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5, $6, true) AS r",
            [
              fx.A.tenant,
              gift.id,
              targetDonorA,
              rev1,
              "Confirmed household donor match",
              "contribution_hub",
            ],
          ),
        );

        expect(relinkOk).toMatchObject({
          tenant_id: fx.A.tenant,
          staged_gift_id: gift.id,
          donor_id: targetDonorA,
        });

        await role(db, null);

        const donationDonor = readRow(
          (
            await db.query(
              "SELECT donor_id FROM public.donations WHERE id = $1",
              [intake.donationId],
            )
          ).rows[0],
        ).donor_id;

        const stagedDonor = readRow(
          (
            await db.query(
              "SELECT donor_id, donor_match_status FROM public.staged_gifts WHERE id = $1",
              [gift.id],
            )
          ).rows[0],
        );

        expect(donationDonor).toBe(targetDonorA);
        expect(stagedDonor).toEqual({
          donor_id: targetDonorA,
          donor_match_status: "corrected",
        });

        await grant(db, [
          "GRANT INSERT, DELETE ON TABLE public.staged_gift_allocations TO service_role",
          "GRANT UPDATE ON TABLE public.staged_gifts TO service_role",
        ]);
        await role(db, "service_role");

        const legacyFourArg = await attempt(
          db,
          "SELECT public.replace_staged_gift_allocations($1, $2, $3::jsonb, $4)",
          [
            fx.A.tenant,
            gift.id,
            JSON.stringify([
              { fund_id: fx.A.fund, amount: 4500 },
              { missionary_id: workerA, amount: 2500 },
              { fund_id: fee, amount: 300 },
            ]),
            "needs_review",
          ],
        );

        expect(legacyFourArg.ok).toBe(true);
      }));

    it("approves and posts a 2-line gift with frozen attribution, restricted worker alias on receipt facts, no memo, idempotent retry, and refuses post-posting relink", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const adminA = await staff(db, fx.A, "admin");
        const financeA = await staff(db, fx.A, "finance");
        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_legal_entity_tax_id($1, $2, $3, $4) AS r",
            [fx.A.tenant, fx.A.entity, "11-2233445", "US EIN verified"],
          ),
        );

        await role(db, null);

        const siteId = readRowId(
          (
            await db.query(
              "INSERT INTO public.sites (tenant_id, name) VALUES ($1, 'Main Site') RETURNING id",
              [fx.A.tenant],
            )
          ).rows[0],
        );

        const sourceCodeId = readRowId(
          (
            await db.query(
              "INSERT INTO public.giving_source_codes (tenant_id, code, label, is_active) VALUES ($1, 'spring26', 'Spring Appeal', true) RETURNING id",
              [fx.A.tenant],
            )
          ).rows[0],
        );

        const restrictedWorker = await worker(db, fx.A, "restricted");

        const restrictedParty = readText(
          readRow(
            (
              await db.query(
                "SELECT party_id FROM public.missionaries WHERE id = $1",
                [restrictedWorker],
              )
            ).rows[0],
          ).party_id,
        );

        await db.query(
          "INSERT INTO private.party_restricted (party_id, tenant_id, legal_name, real_country, precise_location) VALUES ($1, $2, 'Classified Real Name', 'RedactedLand', 'Secret City')",
          [restrictedParty, fx.A.tenant],
        );

        const donorId = await existingDonor(db, fx.A, {
          name: "Ada Lovelace",
          email: uniqueEmail("ada"),
          address: { street: "10 Engine Ln", city: "London", zip: "SW1A" },
        });

        const donorEmail = readText(
          readRow(
            (
              await db.query("SELECT email FROM public.donors WHERE id = $1", [
                donorId,
              ])
            ).rows[0],
          ).email,
        );

        const intake = await attributedGiftIntake(fx.A, {
          lines: [
            { fund: fx.A.fund, amount: 6000 },
            { missionary: restrictedWorker, amount: 4000 },
          ],
          contact: {
            email: donorEmail,
            first: "Ada",
            last: "Lovelace",
            address: { street: "10 Engine Ln", city: "London", zip: "SW1A" },
          },
          siteId,
          entrySurface: "website",
          sourceCodeId,
        });

        await pay(db, intake);
        const gift = readStagedGift(await giftOf(db, intake.donationId));
        const holds = await holdsOf(db, gift.id);
        expect(holds.map((h) => h.reason)).toEqual(["restricted_worker"]);

        const revHeld = await stagedUpdatedAt(gift.id);

        const blockedByHold = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
          [
            fx.A.tenant,
            gift.id,
            revHeld,
            randomUUID(),
            "Attempting approve while held",
          ],
        );

        expect(blockedByHold.ok).toBe(false);
        expect(blockedByHold.code).toBe("23514");

        outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
            [
              fx.A.tenant,
              readRow(holds[0]).id,
              "Security cleared restricted worker gift",
            ],
          ),
        );

        const revAfterHold = await stagedUpdatedAt(gift.id);
        outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4, $5) AS r",
            [
              fx.A.tenant,
              gift.id,
              JSON.stringify([
                { fund_id: fx.A.fund, amount: 6000, memo: "NEVER ON RECEIPT" },
                {
                  missionary_id: restrictedWorker,
                  amount: 4000,
                  memo: "ALSO PRIVATE",
                },
              ]),
              revAfterHold,
              "Confirming 2-line split with private memo",
            ],
          ),
        );

        const reheldHolds = (await holdsOf(db, gift.id)).filter(
          (h) => h.resolved_at === null,
        );

        expect(reheldHolds).toHaveLength(1);
        expect(reheldHolds[0]).toMatchObject({
          reason: "restricted_worker",
          details: { missionary_ids: [restrictedWorker] },
        });

        const revReheld = await stagedUpdatedAt(gift.id);

        const blockedByRehold = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
          [
            fx.A.tenant,
            gift.id,
            revReheld,
            randomUUID(),
            "Attempting approve before clearing post-review restricted_worker hold",
          ],
        );

        expect(blockedByRehold.ok).toBe(false);
        expect(blockedByRehold.code).toBe("23514");
        expect(blockedByRehold.message).toContain("staged_gift_held");

        outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
            [
              fx.A.tenant,
              readRow(reheldHolds[0]).id,
              "Security cleared post-review restricted worker split",
            ],
          ),
        );

        const revReady = await stagedUpdatedAt(gift.id);
        const idemKey = randomUUID();

        const posted = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [
              fx.A.tenant,
              gift.id,
              revReady,
              idemKey,
              "Approved after review and hold clearance",
            ],
          ),
        );

        expect(posted).toMatchObject({
          tenant_id: fx.A.tenant,
          staged_gift_id: gift.id,
          receipt_eligibility: "eligible",
          receipt_number: 1,
          duplicate: false,
        });
        expect(posted.posted_gift_id).toBeTruthy();
        expect(posted.receipt_fact_id).toBeTruthy();

        const retry = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [
              fx.A.tenant,
              gift.id,
              revReady,
              idemKey,
              "Approved after review and hold clearance",
            ],
          ),
        );

        expect(retry).toMatchObject({
          posted_gift_id: posted.posted_gift_id,
          receipt_fact_id: posted.receipt_fact_id,
          receipt_number: 1,
          duplicate: true,
        });

        await role(db, null);

        const pgRow = readRow(
          (
            await db.query(
              `SELECT donation_id, staged_gift_id, donor_id, amount, fee_cover_amount_cents,
                    site_id, entry_surface, source_code_id, recorded_outside_asym,
                    receipt_eligibility, receipt_ineligibility_reason, posted_by_mode
               FROM public.posted_gifts WHERE id = $1`,
              [posted.posted_gift_id],
            )
          ).rows[0],
        );

        expect(pgRow).toEqual({
          donation_id: intake.donationId,
          staged_gift_id: gift.id,
          donor_id: donorId,
          amount: "10000",
          fee_cover_amount_cents: "0",
          site_id: siteId,
          entry_surface: "website",
          source_code_id: sourceCodeId,
          recorded_outside_asym: false,
          receipt_eligibility: "eligible",
          receipt_ineligibility_reason: null,
          posted_by_mode: "human",
        });

        const pgLines = (
          await db.query(
            "SELECT line_number, fund_id, missionary_id, is_fee_cover, amount FROM public.posted_gift_lines WHERE posted_gift_id = $1 ORDER BY line_number",
            [posted.posted_gift_id],
          )
        ).rows;

        expect(pgLines).toEqual([
          {
            line_number: 1,
            fund_id: fx.A.fund,
            missionary_id: null,
            is_fee_cover: false,
            amount: "6000",
          },
          {
            line_number: 2,
            fund_id: null,
            missionary_id: restrictedWorker,
            is_fee_cover: false,
            amount: "4000",
          },
        ]);

        const fact = readRow(
          (
            await db.query(
              `SELECT receipt_number, facts_version, fact_reason, donor_legal_name, donor_address,
                    issuer_legal_name, issuer_country_code, issuer_tax_id,
                    total_amount_cents, tax_deductible_amount_cents, lines_snapshot
               FROM public.gift_receipt_facts WHERE id = $1`,
              [posted.receipt_fact_id],
            )
          ).rows[0],
        );

        expect(fact).toMatchObject({
          receipt_number: "1",
          facts_version: 1,
          fact_reason: "initial",
          donor_legal_name: "Ada Lovelace",
          donor_address: {
            street: "10 Engine Ln",
            city: "London",
            zip: "SW1A",
          },
          issuer_legal_name: "R1a Legal Inc.",
          issuer_country_code: "US",
          issuer_tax_id: "11-2233445",
          total_amount_cents: "10000",
          tax_deductible_amount_cents: "10000",
        });
        const factJson = JSON.stringify(fact.lines_snapshot);
        expect(factJson).toContain("Field partner");
        expect(factJson).not.toContain("Rest1 worker");
        expect(factJson).not.toContain("Classified Real Name");
        expect(factJson).not.toContain("NEVER ON RECEIPT");
        expect(factJson).not.toContain("ALSO PRIVATE");

        const unlistedCode = "unlisted-raw-eligible";

        const unlistedIntake = await attributedGiftIntake(fx.A, {
          lines: [{ fund: fx.A.fund, amount: 3000 }],
          contact: { email: donorEmail, first: "Ada", last: "Lovelace" },
          siteId,
          entrySurface: "website",
          unlistedSourceCode: unlistedCode,
        });

        await role(db, null);
        expect(
          readRow(
            (
              await db.query(
                "SELECT unlisted_source_code FROM public.donations WHERE id = $1",
                [unlistedIntake.donationId],
              )
            ).rows[0],
          ).unlisted_source_code,
        ).toBe(unlistedCode);
        await pay(db, unlistedIntake);

        const unlistedGift = readStagedGift(
          await giftOf(db, unlistedIntake.donationId),
        );

        const postedUnlisted = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [
              fx.A.tenant,
              unlistedGift.id,
              await stagedUpdatedAt(unlistedGift.id),
              randomUUID(),
              "Eligible gift with unlisted code",
            ],
          ),
        );

        await role(db, null);

        const unlistedFact = readRow(
          (
            await db.query(
              "SELECT * FROM public.gift_receipt_facts WHERE id = $1",
              [postedUnlisted.receipt_fact_id],
            )
          ).rows[0],
        );

        expect(unlistedFact.receipt_number).toBe("2");
        expect(JSON.stringify(unlistedFact)).not.toContain(unlistedCode);

        const relinkAfterPost = await asCaller(
          db,
          financeA,
          "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5, $6, true) AS r",
          [
            fx.A.tenant,
            gift.id,
            donorId,
            await stagedUpdatedAt(gift.id),
            "Too late relink",
            "contribution_hub",
          ],
        );

        expect(relinkAfterPost.ok).toBe(false);
        expect(relinkAfterPost.code).toBe("23514");
      }));

    it("records issuer_tax_id_missing and issuer_not_supported without receipt facts, preserves donor_account/NULL entry surfaces and missing source_code_id, and refuses unpaid, refunded, refund-reserved, deferred-event, legacy and org-B gifts", () =>
      inTx(db, async () => {
        await db.query(
          "LOCK TABLE public.legal_entities IN ACCESS EXCLUSIVE MODE",
        );
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");

        const intakeNoTax = await attributedGiftIntake(fx.A, {
          lines: [{ amount: 2500 }],
          entrySurface: "donor_account",
          unlistedSourceCode: "unlisted-raw",
        });

        await pay(db, intakeNoTax);

        const giftNoTax = readStagedGift(
          await giftOf(db, intakeNoTax.donationId),
        );

        const postedNoTax = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [
              fx.A.tenant,
              giftNoTax.id,
              await stagedUpdatedAt(giftNoTax.id),
              randomUUID(),
              "Posting without issuer tax id",
            ],
          ),
        );

        expect(postedNoTax).toMatchObject({
          receipt_eligibility: "issuer_tax_id_missing",
          receipt_fact_id: null,
          receipt_number: null,
        });

        await role(db, null);

        const noTaxPg = readRow(
          (
            await db.query(
              "SELECT entry_surface, source_code_id, receipt_eligibility, receipt_ineligibility_reason FROM public.posted_gifts WHERE id = $1",
              [postedNoTax.posted_gift_id],
            )
          ).rows[0],
        );

        expect(noTaxPg).toEqual({
          entry_surface: "donor_account",
          source_code_id: null,
          receipt_eligibility: "issuer_tax_id_missing",
          receipt_ineligibility_reason: "issuer_tax_id_missing",
        });

        const intakeNullSurface = await giftIntake(db, fx.A, {
          lines: [{ amount: 2100 }],
        });

        await pay(db, intakeNullSurface);

        const giftNullSurface = readStagedGift(
          await giftOf(db, intakeNullSurface.donationId),
        );

        const postedNullSurface = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [
              fx.A.tenant,
              giftNullSurface.id,
              await stagedUpdatedAt(giftNullSurface.id),
              randomUUID(),
              "Posting null surface gift",
            ],
          ),
        );

        await role(db, null);

        const nullSurfRow = readRow(
          (
            await db.query(
              "SELECT entry_surface, source_code_id FROM public.posted_gifts WHERE id = $1",
              [postedNullSurface.posted_gift_id],
            )
          ).rows[0],
        );

        expect(nullSurfRow).toEqual({
          entry_surface: null,
          source_code_id: null,
        });

        const unpaidIntake = await giftIntake(db, fx.A, {
          lines: [{ amount: 1700 }],
        });

        const unpaidDonor = await existingDonor(db, fx.A, {
          name: "Pending Giver",
          email: uniqueEmail("unpaid"),
        });

        await enterAs(db, "tenant_guard", fx.A.tenant);

        const unpaidStagedId = readRowId(
          (
            await db.query(
              `INSERT INTO public.staged_gifts
               (tenant_id, donation_id, donor_id, legal_entity_id, amount, currency, status, donor_match_status, allocation_status)
             VALUES ($1, $2, $3, $4, 1700, 'usd', 'needs_review', 'matched', 'single_allocation')
             RETURNING id`,
              [fx.A.tenant, unpaidIntake.donationId, unpaidDonor, fx.A.entity],
            )
          ).rows[0],
        );

        await db.query(
          `INSERT INTO public.staged_gift_allocations
             (tenant_id, staged_gift_id, legal_entity_id, line_number, fund_id, is_fee_cover, amount)
           VALUES ($1, $2, $3, 1, $4, false, 1700)`,
          [fx.A.tenant, unpaidStagedId, fx.A.entity, fx.A.fund],
        );
        await role(db, null);

        const refusedUnpaid = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
          [
            fx.A.tenant,
            unpaidStagedId,
            await stagedUpdatedAt(unpaidStagedId),
            randomUUID(),
            "Should refuse unpaid gift",
          ],
        );

        expect(refusedUnpaid.ok).toBe(false);
        expect(refusedUnpaid.code).toBe("23514");

        await db.query(
          "ALTER TABLE public.legal_entities DROP CONSTRAINT legal_entities_country_code_check",
        );
        await db.query(
          "UPDATE public.legal_entities SET country_code = 'GB', tax_id = 'UK-12345' WHERE id = $1",
          [fx.A.entity],
        );

        const intakeGb = await giftIntake(db, fx.A, {
          lines: [{ amount: 3000 }],
        });

        await pay(db, intakeGb);
        const giftGb = readStagedGift(await giftOf(db, intakeGb.donationId));

        const postedGb = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [
              fx.A.tenant,
              giftGb.id,
              await stagedUpdatedAt(giftGb.id),
              randomUUID(),
              "Posting non-US entity gift",
            ],
          ),
        );

        expect(postedGb).toMatchObject({
          receipt_eligibility: "issuer_not_supported",
          receipt_fact_id: null,
          receipt_number: null,
        });

        await role(db, null);
        await expect(
          db.query(
            `SELECT f.id AS dating_fact_id FROM public.posted_gifts AS p
               LEFT JOIN public.contribution_dating_facts AS f ON f.posted_gift_id = p.id
              WHERE p.staged_gift_id = $1`,
            [giftGb.id],
          ),
        ).resolves.toMatchObject({ rows: [{ dating_fact_id: null }] });
        await db.query(
          "UPDATE public.legal_entities SET country_code = 'US', tax_id = '55-6677889' WHERE id = $1",
          [fx.A.entity],
        );

        for (const missingName of [null, "   "]) {
          const intakeNoName = await giftIntake(db, fx.A, {
            lines: [{ amount: 1900 }],
          });

          await pay(db, intakeNoName);

          const giftNoName = readStagedGift(
            await giftOf(db, intakeNoName.donationId),
          );

          await role(db, null);
          await db.query("UPDATE public.donors SET name = $1 WHERE id = $2", [
            missingName,
            giftNoName.donor_id,
          ]);

          const postedNoName = outcomeOf(
            await asCaller(
              db,
              financeA,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [
                fx.A.tenant,
                giftNoName.id,
                await stagedUpdatedAt(giftNoName.id),
                randomUUID(),
                "Posting gift whose donor has no legal name (R5)",
              ],
            ),
          );

          expect(postedNoName).toMatchObject({
            receipt_eligibility: "donor_legal_name_missing",
            receipt_fact_id: null,
            receipt_number: null,
          });
          await role(db, null);

          const postedRow = readRow(
            (
              await db.query(
                "SELECT receipt_eligibility, receipt_ineligibility_reason FROM public.posted_gifts WHERE id = $1",
                [postedNoName.posted_gift_id],
              )
            ).rows[0],
          );

          expect(postedRow).toEqual({
            receipt_eligibility: "donor_legal_name_missing",
            receipt_ineligibility_reason: "donor_legal_name_missing",
          });

          const factCount = readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.gift_receipt_facts WHERE posted_gift_id = $1",
                  [postedNoName.posted_gift_id],
                )
              ).rows[0],
            ).n,
          );

          expect(factCount).toBe(0);
        }

        const reservedIntake = await giftIntake(db, fx.A, {
          lines: [{ amount: 2000 }],
        });

        await pay(db, reservedIntake);

        const reservedGift = readStagedGift(
          await giftOf(db, reservedIntake.donationId),
        );

        await role(db, null);
        await db.query(
          `INSERT INTO public.contribution_refund_attempts (tenant_id, donation_id, idempotency_key, requested_amount, state)
           VALUES ($1, $2, $3, 500, 'claimed')`,
          [fx.A.tenant, reservedIntake.donationId, `ref-${randomUUID()}`],
        );

        const refusedReserved = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
          [
            fx.A.tenant,
            reservedGift.id,
            await stagedUpdatedAt(reservedGift.id),
            randomUUID(),
            "Should refuse open refund reservation",
          ],
        );

        expect(refusedReserved.ok).toBe(false);
        expect(refusedReserved.code).toBe("23514");

        const refundedIntake = await giftIntake(db, fx.A, {
          lines: [{ amount: 2200 }],
        });

        await pay(db, refundedIntake);

        const refundedGift = readStagedGift(
          await giftOf(db, refundedIntake.donationId),
        );

        await role(db, null);
        await db.query(
          "UPDATE public.donations SET refund_amount = 2200 WHERE id = $1",
          [refundedIntake.donationId],
        );

        const refusedRefunded = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
          [
            fx.A.tenant,
            refundedGift.id,
            await stagedUpdatedAt(refundedGift.id),
            randomUUID(),
            "Should refuse refunded gift",
          ],
        );

        expect(refusedRefunded.ok).toBe(false);
        expect(refusedRefunded.code).toBe("23514");

        const deferredIntake = await giftIntake(db, fx.A, {
          lines: [{ amount: 2400 }],
        });

        const deferredPaid = await pay(db, deferredIntake);

        const deferredGift = readStagedGift(
          await giftOf(db, deferredIntake.donationId),
        );

        const refundEv = await storeEvent(db, fx.A, {
          type: "charge.dispute.created",
          payload: (e) => ({
            ...e,
            data: {
              object: {
                id: `dp_${randomUUID().replaceAll("-", "").slice(0, 18)}`,
                object: "dispute",
                amount: 2400,
                currency: "usd",
                payment_intent: deferredPaid.pi,
                livemode: false,
              },
            },
          }),
        });

        const claimed = await claimEvent(db, refundEv.id);
        await role(db, "service_role");
        await db.query("SELECT public.defer_payment_event($1, $2)", [
          refundEv.id,
          claimed.attempt,
        ]);
        await role(db, null);

        const refusedDeferred = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
          [
            fx.A.tenant,
            deferredGift.id,
            await stagedUpdatedAt(deferredGift.id),
            randomUUID(),
            "Should refuse deferred dispute",
          ],
        );

        expect(refusedDeferred.ok).toBe(false);
        expect(refusedDeferred.code).toBe("23514");

        const legacyDonation = randomUUID();
        const legacyStaged = randomUUID();
        await role(db, null);
        await db.query(
          "INSERT INTO public.donations (id, tenant_id, amount, currency, status) VALUES ($1, $2, 1500, 'usd', 'completed')",
          [legacyDonation, fx.A.tenant],
        );
        await db.query(
          "INSERT INTO public.staged_gifts (id, tenant_id, donation_id, amount, currency, status) VALUES ($1, $2, $3, 1500, 'usd', 'needs_review')",
          [legacyStaged, fx.A.tenant, legacyDonation],
        );

        const refusedLegacy = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
          [
            fx.A.tenant,
            legacyStaged,
            await stagedUpdatedAt(legacyStaged),
            randomUUID(),
            "Should refuse legacy gift",
          ],
        );

        expect(refusedLegacy.ok).toBe(false);
        expect(refusedLegacy.code).toBe("23514");

        const intakeB = await giftIntake(db, fx.B, {
          lines: [{ amount: 1800 }],
        });

        await pay(db, intakeB);
        const giftB = readStagedGift(await giftOf(db, intakeB.donationId));

        const refusedOrgB = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
          [
            fx.A.tenant,
            giftB.id,
            await stagedUpdatedAt(giftB.id),
            randomUUID(),
            "Cross-org approve",
          ],
        );

        expect(refusedOrgB.ok).toBe(false);
        expect(refusedOrgB.code).toBe("P0002");
      }));

    it("R2: gift_receipt_facts.issuer_tax_id is withheld from staff SELECT and non-exportable in field_policies (AL-2671: donor_legal_name is withheld from the same SELECT)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        await db.query(
          "UPDATE public.legal_entities SET tax_id = '98-7654321' WHERE id = $1",
          [fx.A.entity],
        );

        const intake = await giftIntake(db, fx.A, {
          lines: [{ amount: 4000 }],
        });

        await pay(db, intake);
        const gift = readStagedGift(await giftOf(db, intake.donationId));

        const posted = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [
              fx.A.tenant,
              gift.id,
              await stagedUpdatedAt(gift.id),
              randomUUID(),
              "Posting eligible gift for R2 check",
            ],
          ),
        );

        expect(posted.receipt_fact_id).toBeTruthy();

        await role(db, null);

        const privs = readRow(
          (
            await db.query(
              `SELECT has_column_privilege('authenticated', 'public.gift_receipt_facts', 'issuer_tax_id', 'SELECT') AS tax,
                    has_column_privilege('authenticated', 'public.gift_receipt_facts', 'receipt_number', 'SELECT') AS num,
                    has_table_privilege('authenticated', 'public.gift_receipt_facts', 'SELECT') AS whole`,
            )
          ).rows[0],
        );

        expect(privs).toEqual({ tax: false, num: true, whole: false });

        for (const column of ["issuer_tax_id", "donor_legal_name"]) {
          const withheld = await asCaller(
            db,
            financeA,
            `SELECT ${column} FROM public.gift_receipt_facts WHERE id = $1`,
            [posted.receipt_fact_id],
          );

          expect(withheld.ok, column).toBe(false);
          expect(withheld.code, column).toBe("42501");
        }

        const selectSafeCols = await asCaller(
          db,
          financeA,
          `SELECT id, posted_gift_id, receipt_number, issuer_legal_name, total_amount_cents
             FROM public.gift_receipt_facts
            WHERE id = $1`,
          [posted.receipt_fact_id],
        );

        expect(selectSafeCols.ok).toBe(true);
        expect(selectSafeCols.rows).toHaveLength(1);
        expect(Number(readRow(selectSafeCols.rows[0]).receipt_number)).toBe(1);

        await role(db, null);

        const fpRows = (
          await db.query(
            `SELECT surface, visible, editable, exportable
               FROM public.field_policies
              WHERE record_type = 'gift_receipt_facts'
                AND field_key = 'issuer_tax_id'
                AND tenant_id IS NULL
              ORDER BY surface`,
          )
        ).rows;

        expect(fpRows).toEqual([
          {
            surface: "donor",
            visible: true,
            editable: false,
            exportable: false,
          },
          {
            surface: "export",
            visible: false,
            editable: false,
            exportable: false,
          },
          {
            surface: "mission_control",
            visible: true,
            editable: false,
            exportable: false,
          },
          {
            surface: "missionary",
            visible: false,
            editable: false,
            exportable: false,
          },
          {
            surface: "public",
            visible: false,
            editable: false,
            exportable: false,
          },
        ]);
      }));

    it("R6: service_role flipping auto_posting_enabled advances auto_posting_version, version cannot decrease, and Down is guarded", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        await role(db, "service_role");
        await db.query(
          "INSERT INTO public.contribution_approval_policies (tenant_id) VALUES ($1)",
          [fx.A.tenant],
        );

        const flippedOn = readRow(
          (
            await db.query(
              `UPDATE public.contribution_approval_policies
                SET auto_posting_enabled = true
              WHERE tenant_id = $1
          RETURNING auto_posting_enabled, auto_posting_version`,
              [fx.A.tenant],
            )
          ).rows[0],
        );

        expect(flippedOn).toEqual({
          auto_posting_enabled: true,
          auto_posting_version: 2,
        });

        const flippedOffPinnedVersion = readRow(
          (
            await db.query(
              `UPDATE public.contribution_approval_policies
                SET auto_posting_enabled = false,
                    auto_posting_version = 2
              WHERE tenant_id = $1
          RETURNING auto_posting_enabled, auto_posting_version`,
              [fx.A.tenant],
            )
          ).rows[0],
        );

        expect(flippedOffPinnedVersion).toEqual({
          auto_posting_enabled: false,
          auto_posting_version: 3,
        });

        const decrease = await attempt(
          db,
          `UPDATE public.contribution_approval_policies
              SET auto_posting_version = 1
            WHERE tenant_id = $1`,
          [fx.A.tenant],
        );

        expect(decrease.ok).toBe(false);
        expect(decrease.code).toBe("23514");

        await role(db, null);

        const mig = readFileSync(
          "supabase/migrations/20261130051300_wp8b_2a_auto_posting_setting.sql",
          "utf-8",
        );

        const down = mig.slice(mig.indexOf("-- Down"), mig.indexOf("\nBEGIN;"));
        expect(down).toMatch(/WHERE\s+auto_posting_enabled/i);
        expect(down).toMatch(/55000/);
      }));

    it("A3: auto_posting_enabled cannot be created or replaced ON via INSERT, ON CONFLICT DO UPDATE, DELETE+INSERT, or COPY, while OFF insert and set_auto_posting_enabled succeed", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const adminA = await staff(db, fx.A, "admin");

        await role(db, "service_role");

        const directInsertOn = await attempt(
          db,
          `INSERT INTO public.contribution_approval_policies (tenant_id, auto_posting_enabled)
           VALUES ($1, true)`,
          [fx.A.tenant],
        );

        expect(directInsertOn.ok).toBe(false);
        expect(directInsertOn.code).toBe("23514");
        expect(directInsertOn.message).toBe(
          "auto_posting_insert_enabled_refused",
        );

        await db.query(
          `INSERT INTO public.contribution_approval_policies (tenant_id)
           VALUES ($1)`,
          [fx.A.tenant],
        );

        const upsertOn = await attempt(
          db,
          `INSERT INTO public.contribution_approval_policies (tenant_id, auto_posting_enabled)
           VALUES ($1, true)
           ON CONFLICT (tenant_id) DO UPDATE
             SET auto_posting_enabled = EXCLUDED.auto_posting_enabled`,
          [fx.A.tenant],
        );

        expect(upsertOn.ok).toBe(false);
        expect(upsertOn.code).toBe("23514");
        expect(upsertOn.message).toBe("auto_posting_insert_enabled_refused");

        await db.query(
          `UPDATE public.contribution_approval_policies
              SET auto_posting_enabled = true
            WHERE tenant_id = $1`,
          [fx.A.tenant],
        );
        await db.query(
          `UPDATE public.contribution_approval_policies
              SET auto_posting_enabled = false
            WHERE tenant_id = $1`,
          [fx.A.tenant],
        );

        await db.query(
          "DELETE FROM public.contribution_approval_policies WHERE tenant_id = $1",
          [fx.A.tenant],
        );

        const deleteThenInsertOn = await attempt(
          db,
          `INSERT INTO public.contribution_approval_policies (tenant_id, auto_posting_enabled)
           VALUES ($1, true)`,
          [fx.A.tenant],
        );

        expect(deleteThenInsertOn.ok).toBe(false);
        expect(deleteThenInsertOn.code).toBe("23514");
        expect(deleteThenInsertOn.message).toBe(
          "auto_posting_insert_enabled_refused",
        );

        const deleteThenInsertOff = readRow(
          (
            await db.query(
              `INSERT INTO public.contribution_approval_policies (tenant_id)
             VALUES ($1)
             RETURNING auto_posting_enabled, auto_posting_version`,
              [fx.A.tenant],
            )
          ).rows[0],
        );

        expect(deleteThenInsertOff).toEqual({
          auto_posting_enabled: false,
          auto_posting_version: 1,
        });

        await role(db, null);
        const copyTenantId = randomUUID();

        const copySql = [
          "BEGIN;",
          `INSERT INTO public.tenants (id, name, slug) VALUES ('${copyTenantId}', 'Copy Guard Probe', 'copy-guard-${copyTenantId}');`,
          "SET LOCAL ROLE service_role;",
          "COPY public.contribution_approval_policies (tenant_id, auto_posting_enabled) FROM STDIN;",
          `${copyTenantId}\ttrue`,
          "\\.",
          "ROLLBACK;",
        ].join("\n");

        const { connection, env } = psqlConnection(ADMIN_URL);

        const copyRes = spawnSync(
          process.env.PSQL_BIN?.trim() || "psql",
          [connection, "-X", "-v", "ON_ERROR_STOP=1"],
          {
            env,
            input: copySql,
            encoding: "utf-8",
            shell: false,
            timeout: 15_000,
          },
        );

        expect(copyRes.error).toBeUndefined();
        expect(copyRes.signal).toBeNull();
        expect(copyRes.status).not.toBe(0);
        expect(`${copyRes.stderr ?? ""}${copyRes.stdout ?? ""}`).toContain(
          "auto_posting_insert_enabled_refused",
        );

        const enabledViaCommand = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_auto_posting_enabled($1, true, $2) AS r",
            [fx.A.tenant, "Enabling auto-posting through the command path"],
          ),
        );

        expect(enabledViaCommand).toMatchObject({
          auto_posting_enabled: true,
          auto_posting_version: 2,
          changed: true,
        });
      }));

    it("R7: no role can mark a line-based staged_gifts row posted without a posted_gifts row, while approve_and_post_staged_gift and legacy staged_gifts still succeed", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");

        const intake = await giftIntake(db, fx.A, {
          lines: [{ amount: 3300 }],
        });

        await pay(db, intake);
        const gift = readStagedGift(await giftOf(db, intake.donationId));

        await role(db, null);
        await grant(db, [
          "GRANT UPDATE ON TABLE public.staged_gifts TO service_role",
        ]);

        for (const roleName of ["service_role", null]) {
          await role(db, roleName);

          const directPost = await attempt(
            db,
            "UPDATE public.staged_gifts SET status = 'posted' WHERE id = $1",
            [gift.id],
          );

          expect(directPost.ok).toBe(false);
          expect(directPost.code).toBe("23514");
          expect(directPost.message).toBe(
            "staged_gift_posted_requires_posted_row",
          );
        }

        await role(db, null);

        const approved = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [
              fx.A.tenant,
              gift.id,
              await stagedUpdatedAt(gift.id),
              randomUUID(),
              "Posting line-based gift through the one approve path (R7)",
            ],
          ),
        );

        expect(approved.posted_gift_id).toBeTruthy();

        await role(db, null);
        const legacyDonation = randomUUID();
        const legacyStaged = randomUUID();
        await db.query(
          "INSERT INTO public.donations (id, tenant_id, amount, currency, status) VALUES ($1, $2, 1200, 'usd', 'completed')",
          [legacyDonation, fx.A.tenant],
        );
        await db.query(
          "INSERT INTO public.staged_gifts (id, tenant_id, donation_id, amount, currency, status) VALUES ($1, $2, $3, 1200, 'usd', 'needs_review')",
          [legacyStaged, fx.A.tenant, legacyDonation],
        );
        await role(db, "service_role");

        const legacyPosted = await attempt(
          db,
          "UPDATE public.staged_gifts SET status = 'posted' WHERE id = $1 RETURNING status",
          [legacyStaged],
        );

        expect(legacyPosted.ok).toBe(true);
        expect(legacyPosted.rows).toEqual([{ status: "posted" }]);
        await role(db, null);
      }));

    it("R8: any stored non-final reversing provider event (received, processing, failed, dead_letter) stops posting with 23514, while ignored does not", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");

        for (const [status, eventType] of [
          ["received", "charge.refunded"],
          ["processing", "refund.created"],
          ["failed", "charge.dispute.created"],
          ["dead_letter", "charge.refund.updated"],
        ] as const) {
          const intake = await giftIntake(db, fx.A, {
            lines: [{ amount: 2600 }],
          });

          const paid = await pay(db, intake);
          const gift = readStagedGift(await giftOf(db, intake.donationId));

          const ev = await storeEvent(db, fx.A, {
            type: eventType,
            payload: (e) => ({
              ...e,
              data: {
                object: {
                  id: `re_${randomUUID().replaceAll("-", "").slice(0, 18)}`,
                  object: "refund",
                  amount: 2600,
                  currency: "usd",
                  payment_intent: paid.pi,
                  livemode: false,
                },
              },
            }),
          });

          await role(db, null);

          if (status === "processing") {
            await db.query(
              "UPDATE public.stripe_connect_events SET processing_status = 'processing', lease_expires_at = now() + interval '5 minutes' WHERE id = $1",
              [ev.id],
            );
          } else if (status === "failed") {
            await db.query(
              "UPDATE public.stripe_connect_events SET processing_status = 'failed' WHERE id = $1",
              [ev.id],
            );
          } else if (status === "dead_letter") {
            await db.query(
              "UPDATE public.stripe_connect_events SET processing_status = 'dead_letter', dead_letter_at = now() WHERE id = $1",
              [ev.id],
            );
          }

          const refused = await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [
              fx.A.tenant,
              gift.id,
              await stagedUpdatedAt(gift.id),
              randomUUID(),
              `Should refuse stored ${status} ${eventType}`,
            ],
          );

          expect(refused.ok, `${status} ${eventType}`).toBe(false);
          expect(refused.code, `${status} ${eventType}`).toBe("23514");
          expect(refused.message, `${status} ${eventType}`).toBe(
            "staged_gift_deferred_event",
          );
        }

        const ignoredIntake = await giftIntake(db, fx.A, {
          lines: [{ amount: 2700 }],
        });

        const ignoredPaid = await pay(db, ignoredIntake);

        const ignoredGift = readStagedGift(
          await giftOf(db, ignoredIntake.donationId),
        );

        const ignoredEv = await storeEvent(db, fx.A, {
          type: "charge.refunded",
          payload: (e) => ({
            ...e,
            data: {
              object: {
                id: `ch_${randomUUID().replaceAll("-", "").slice(0, 18)}`,
                object: "charge",
                amount: 2700,
                amount_refunded: 2700,
                currency: "usd",
                payment_intent: ignoredPaid.pi,
                livemode: false,
              },
            },
          }),
        });

        await role(db, null);
        await db.query(
          "UPDATE public.stripe_connect_events SET processing_status = 'ignored' WHERE id = $1",
          [ignoredEv.id],
        );

        const allowedIgnored = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [
              fx.A.tenant,
              ignoredGift.id,
              await stagedUpdatedAt(ignoredGift.id),
              randomUUID(),
              "Ignored reversing event does not block posting",
            ],
          ),
        );

        expect(allowedIgnored.posted_gift_id).toBeTruthy();
      }));

    it("T16: approve retry with the same expected_updated_at succeeds across session time zones, and review/relink log UTC-normalized digests", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");

        const donor2 = await existingDonor(db, fx.A, {
          name: "Timezone Relink Donor",
          email: uniqueEmail("tzrelink"),
        });

        const intake = await giftIntake(db, fx.A, {
          lines: [{ fund: fx.A.fund, amount: 3400 }],
        });

        await pay(db, intake);
        const gift = readStagedGift(await giftOf(db, intake.donationId));
        const rev0 = await stagedUpdatedAt(gift.id);
        const plan = JSON.stringify([{ fund_id: fx.A.fund, amount: 3400 }]);

        const digestInZone = async (
          zone: string,
          action: string,
          sql: string,
          params: unknown[],
        ) => {
          await role(db, null);
          await db.query("SAVEPOINT tz_digest");
          await db.query(`SET LOCAL TIME ZONE '${zone}'`);
          outcomeOf(await asCaller(db, financeA, sql, params));
          await role(db, null);

          const sha = readText(
            readRow(
              (
                await db.query(
                  `SELECT command_payload->>'sha256' AS sha
                 FROM public.crm_command_logs
                WHERE tenant_id = $1 AND action = $2 AND resource_id = $3
                ORDER BY created_at DESC LIMIT 1`,
                  [fx.A.tenant, action, gift.id],
                )
              ).rows[0],
            ).sha,
          );

          await db.query("ROLLBACK TO SAVEPOINT tz_digest");

          return sha;
        };

        const reviewUtc = await digestInZone(
          "UTC",
          "contributions.staged_gift.review_allocations",
          "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4, $5) AS r",
          [fx.A.tenant, gift.id, plan, rev0, "Review timezone check"],
        );

        const reviewNy = await digestInZone(
          "America/New_York",
          "contributions.staged_gift.review_allocations",
          "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4, $5) AS r",
          [fx.A.tenant, gift.id, plan, rev0, "Review timezone check"],
        );

        expect(reviewNy).toBe(reviewUtc);

        const relinkUtc = await digestInZone(
          "UTC",
          "contributions.staged_gift.relink_donor",
          "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5, $6, true) AS r",
          [
            fx.A.tenant,
            gift.id,
            donor2,
            rev0,
            "Relink timezone check",
            "contribution_hub",
          ],
        );

        const relinkNy = await digestInZone(
          "America/New_York",
          "contributions.staged_gift.relink_donor",
          "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5, $6, true) AS r",
          [
            fx.A.tenant,
            gift.id,
            donor2,
            rev0,
            "Relink timezone check",
            "contribution_hub",
          ],
        );

        expect(relinkNy).toBe(relinkUtc);

        const idemKey = randomUUID();
        await role(db, null);
        await db.query("SET LOCAL TIME ZONE 'UTC'");

        const first = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [fx.A.tenant, gift.id, rev0, idemKey, "Approve in UTC"],
          ),
        );

        expect(first.duplicate).toBe(false);

        await role(db, null);
        await db.query("SET LOCAL TIME ZONE 'America/New_York'");

        const retryNy = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
          [fx.A.tenant, gift.id, rev0, idemKey, "Approve in UTC"],
        );

        expect(retryNy.ok).toBe(true);
        expect(outcomeOf(retryNy)).toMatchObject({
          posted_gift_id: first.posted_gift_id,
          duplicate: true,
        });

        const conflictNy = await asCaller(
          db,
          financeA,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
          [fx.A.tenant, gift.id, rev0, idemKey, "Different payload in NY"],
        );

        expect(conflictNy.ok).toBe(false);
        expect(conflictNy.code).toBe("23505");
        expect(conflictNy.message).toBe("approve_idempotency_key_conflict");
      }));
  },
);
