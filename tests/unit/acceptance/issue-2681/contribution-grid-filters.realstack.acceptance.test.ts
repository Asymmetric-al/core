import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import type { Database, JsonObject } from "@asym/database/types";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readStagedGift,
  readText,
} from "./postgres-result";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  existingDonor,
  ADMIN_URL,
  compareText,
  requiredFixture,
  IN_MIGRATE_JOB,
  asCaller,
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
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import { readReport } from "./staff-report-rows";
import { postingKit } from "./donor-giving-posting-harness";
import { buildStaffFilteredContributionsArgs } from "../../../../packages/api/src/admin/contributions/service";
import { buildOrganizationFundGifts } from "../../../../packages/api/src/admin/funds/gifts";
import { postgrestOverPg } from "../issue-2671/postgrest-over-pg";
import type { ContributionReceiptStatus } from "../../../../packages/api/src/admin/contributions/query";

const READER_SIG = "public.staff_filtered_contributions(uuid[],uuid[],text[])";

const MIGRATION_PATH = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations/20270221010000_al2681_contribution_grid_filters_and_search.sql",
);

const READER_SQL =
  "SELECT id FROM public.staff_filtered_contributions($1::uuid[], $2::uuid[], $3::text[]) ORDER BY id";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: staff_filtered_contributions filters line-based gifts, posted adjustments, legacy adjustments and receipt statuses under tenant isolation (real stack)",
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

    async function memberOf(
      side: Side,
      membershipRole: "donor" | "missionary",
    ): Promise<Staff> {
      await role(db, null);
      const user = randomUUID();

      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, uniqueEmail(membershipRole)],
      );

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
           VALUES ($1, $2, $3, true) RETURNING id`,
            [user, side.tenant, membershipRole],
          )
        ).rows[0],
      );

      return { user, assignment, tenant: side.tenant };
    }

    async function createFund(
      side: Side,
      name: string,
      missionaryId: string | null = null,
    ) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
           VALUES ($1, $2, $3, $4, 'direct_link_only') RETURNING id`,
            [side.tenant, side.entity, name, missionaryId],
          )
        ).rows[0],
      );
    }

    async function postStagedGift(who: Staff, stagedGiftId: string) {
      await role(db, null);

      const updatedAt = readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
              [stagedGiftId],
            )
          ).rows[0],
        ).updated_at,
      );

      const result = await asCaller(
        db,
        who,
        "SELECT public.approve_and_post_staged_gift($1::uuid, $2::uuid, $3::timestamptz, $4::uuid, $5::text) AS r",
        [who.tenant, stagedGiftId, updatedAt, randomUUID(), "Approved fixture"],
      );

      expect(result.ok, result.message).toBe(true);

      const outcome = readCommand(result.rows[0]);

      expect(outcome.posted_gift_id, JSON.stringify(outcome)).toBeTruthy();

      return readText(outcome.posted_gift_id);
    }

    async function runFilter(
      who: Staff,
      filters: {
        fundIds?: string[];
        missionaryIds?: string[];
        receiptStatuses?: ContributionReceiptStatus[];
      },
    ) {
      const built = buildStaffFilteredContributionsArgs({
        fundIds: filters.fundIds ?? [],
        missionaryIds: filters.missionaryIds ?? [],
        receiptStatuses: filters.receiptStatuses ?? [],
      });

      const args =
        built !== null && built !== "empty"
          ? built
          : {
              p_fund_ids: null,
              p_missionary_ids: null,
              p_receipt_statuses: null,
            };

      const result = await asCaller(db, who, READER_SQL, [
        args.p_fund_ids,
        args.p_missionary_ids,
        args.p_receipt_statuses,
      ]);

      expect(result.ok, result.message).toBe(true);

      return result.rows.map((row) => String(row.id));
    }

    it("keeps postgres ownership, STABLE PARALLEL UNSAFE SECURITY DEFINER marks, empty search_path, and authenticated-only EXECUTE", () =>
      inTx(db, async () => {
        await role(db, null);

        const fn = readRow(
          (
            await db.query(
              `SELECT p.prosecdef, p.provolatile, p.proparallel, p.proconfig,
                    pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                    l.lanname,
                    COALESCE(
                      (SELECT pg_catalog.array_agg(
                                CASE WHEN a.grantee = 0 THEN 'PUBLIC'
                                     ELSE pg_catalog.pg_get_userbyid(a.grantee)::text END
                                ORDER BY a.grantee)
                         FROM pg_catalog.aclexplode(p.proacl) AS a
                        WHERE a.privilege_type = 'EXECUTE'),
                      ARRAY[]::text[]
                    ) AS executors
               FROM pg_catalog.pg_proc AS p
               JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
              WHERE p.oid = $1::regprocedure`,
              [READER_SIG],
            )
          ).rows[0],
        );

        expect(fn).toMatchObject({
          prosecdef: true,
          provolatile: "s",
          proparallel: "u",
          proconfig: ['search_path=""'],
          owner: "postgres",
          lanname: "plpgsql",
        });
        expect(
          z.array(z.string()).parse(fn.executors).toSorted(compareText),
        ).toEqual(["authenticated", "postgres"]);
      }));

    it("filters line-based gifts (posted, adjusted, staged, intake-only, split), legacy adjustments and receipt statuses, and isolates organizations", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const financeB = await staff(db, fx.B, "finance");
        const fundA1 = fx.A.fund;
        const fundA2 = await createFund(fx.A, "Relief A2");
        const workerA1 = await worker(db, fx.A, "standard");
        const workerA2 = await worker(db, fx.A, "standard");
        const workerFundA1 = await createFund(fx.A, "Worker A1 Fund", workerA1);
        const workerFundA2 = await createFund(fx.A, "Worker A2 Fund", workerA2);
        const feeFundA = await feeFund(db, fx.A);
        const workerB1 = await worker(db, fx.B, "standard");
        const workerFundB1 = await createFund(fx.B, "Worker B1 Fund", workerB1);

        const postedLineIntake = await giftIntake(db, fx.A, {
          lines: [
            { fund: fundA1, amount: 5000 },
            { fund: feeFundA, amount: 175, fee: true },
          ],
        });

        await pay(db, postedLineIntake);

        const stagedPostedLine = readStagedGift(
          await giftOf(db, postedLineIntake.donationId),
        );

        await postStagedGift(financeA, stagedPostedLine.id);
        await role(db, null);
        await db.query(
          "UPDATE public.staged_gifts SET receipt_status = 'sent' WHERE id = $1",
          [stagedPostedLine.id],
        );

        const adjustedIntake = await giftIntake(db, fx.A, {
          lines: [{ fund: workerFundA1, amount: 4200 }],
        });

        await pay(db, adjustedIntake);

        const stagedAdjusted = readStagedGift(
          await giftOf(db, adjustedIntake.donationId),
        );

        const postedAdjustedId = await postStagedGift(
          financeA,
          stagedAdjusted.id,
        );

        await role(db, null);

        const adjustedLineId = readRowId(
          (
            await db.query(
              "SELECT id FROM public.posted_gift_lines WHERE tenant_id = $1 AND posted_gift_id = $2 AND line_number = 1",
              [fx.A.tenant, postedAdjustedId],
            )
          ).rows[0],
        );

        await db.query(
          `INSERT INTO public.posted_gift_successors (
             tenant_id, posted_gift_id, revision, command_id, command_digest,
             action, posted_gift_line_id, previous_fund_id, fund_id, reason,
             actor_user_id, actor_assignment_id
           )
           VALUES ($1, $2, 1, $3, decode(repeat('02', 32), 'hex'),
                   'fund_correction', $4, $5, $6, 'Reclassified to worker 2',
                   $7, $8)`,
          [
            fx.A.tenant,
            postedAdjustedId,
            randomUUID(),
            adjustedLineId,
            workerFundA1,
            workerFundA2,
            financeA.user,
            financeA.assignment,
          ],
        );
        await db.query(
          "UPDATE public.staged_gifts SET receipt_status = 'failed' WHERE id = $1",
          [stagedAdjusted.id],
        );

        const unpostedStagedIntake = await giftIntake(db, fx.A, {
          lines: [{ fund: fundA2, amount: 3100 }],
        });

        await pay(db, unpostedStagedIntake);

        const stagedUnposted = readStagedGift(
          await giftOf(db, unpostedStagedIntake.donationId),
        );

        await role(db, null);
        await db.query(
          "UPDATE public.staged_gifts SET receipt_status = 'suppressed' WHERE id = $1",
          [stagedUnposted.id],
        );

        const intakeOnly = await giftIntake(db, fx.A, {
          lines: [{ fund: workerFundA1, amount: 2600 }],
          status: "processing",
        });

        const splitIntake = await giftIntake(db, fx.A, {
          lines: [
            { fund: fundA1, amount: 1500 },
            { fund: fundA2, amount: 1800 },
          ],
        });

        await pay(db, splitIntake);

        const stagedSplit = readStagedGift(
          await giftOf(db, splitIntake.donationId),
        );

        await postStagedGift(financeA, stagedSplit.id);
        await role(db, null);
        await db.query(
          "UPDATE public.staged_gifts SET receipt_status = 'not_required' WHERE id = $1",
          [stagedSplit.id],
        );

        const legacyAdjustedId = randomUUID();
        await db.query(
          `INSERT INTO public.donations (id, tenant_id, fund_id, amount, currency, status, gift_date)
           VALUES ($1, $2, $3, 6400, 'usd', 'completed', current_date)`,
          [legacyAdjustedId, fx.A.tenant, fundA1],
        );
        await db.query(
          `INSERT INTO public.contribution_adjustments (
             tenant_id, donation_id, adjustment_type, status, effective_values,
             reason, source_surface, created_at
           )
           VALUES
             ($1, $2, 'fund_reclassification', 'applied', $3::jsonb, 'Moved to fund 2', 'contribution_hub', now() - interval '2 minutes'),
             ($1, $2, 'fund_reclassification', 'reversed', $4::jsonb, 'Reverted change', 'contribution_hub', now() - interval '1 minute')`,
          [
            fx.A.tenant,
            legacyAdjustedId,
            JSON.stringify({ fundId: fundA2 }),
            JSON.stringify({ fundId: fundA1 }),
          ],
        );

        const foreignIntake = await giftIntake(db, fx.B, {
          lines: [{ fund: workerFundB1, amount: 7300 }],
        });

        await pay(db, foreignIntake);

        const stagedForeign = readStagedGift(
          await giftOf(db, foreignIntake.donationId),
        );

        await postStagedGift(financeB, stagedForeign.id);
        await role(db, null);
        await db.query(
          "UPDATE public.staged_gifts SET receipt_status = 'sent' WHERE id = $1",
          [stagedForeign.id],
        );

        const byFundA1 = await runFilter(financeA, { fundIds: [fundA1] });

        expect(byFundA1).toEqual(
          [postedLineIntake.donationId, splitIntake.donationId].toSorted(),
        );

        const byFundA2 = await runFilter(financeA, { fundIds: [fundA2] });

        expect(byFundA2).toEqual(
          [
            unpostedStagedIntake.donationId,
            splitIntake.donationId,
            legacyAdjustedId,
          ].toSorted(),
        );

        await expect(
          runFilter(financeA, { fundIds: [workerFundA2] }),
        ).resolves.toEqual([adjustedIntake.donationId]);

        await expect(
          runFilter(financeA, { fundIds: [workerFundA1] }),
        ).resolves.toEqual([intakeOnly.donationId]);

        await expect(
          runFilter(financeA, { fundIds: [feeFundA] }),
        ).resolves.toEqual([]);

        await expect(
          runFilter(financeA, { missionaryIds: [workerA2] }),
        ).resolves.toEqual([adjustedIntake.donationId]);

        await expect(
          runFilter(financeA, { missionaryIds: [workerA1] }),
        ).resolves.toEqual([intakeOnly.donationId]);

        await expect(
          runFilter(financeA, { receiptStatuses: ["sent", "failed"] }),
        ).resolves.toEqual([]);

        await expect(
          runFilter(financeA, { receiptStatuses: ["not_sent"] }),
        ).resolves.toEqual(
          [
            postedLineIntake.donationId,
            adjustedIntake.donationId,
            splitIntake.donationId,
          ].toSorted(),
        );

        await expect(
          runFilter(financeA, { receiptStatuses: ["pending"] }),
        ).resolves.toEqual(
          [unpostedStagedIntake.donationId, intakeOnly.donationId].toSorted(),
        );

        await expect(
          runFilter(financeA, { receiptStatuses: ["unavailable"] }),
        ).resolves.toEqual([legacyAdjustedId]);

        await expect(
          runFilter(financeA, {
            fundIds: [fundA1],
            receiptStatuses: ["not_sent"],
          }),
        ).resolves.toEqual(
          [postedLineIntake.donationId, splitIntake.donationId].toSorted(),
        );

        await expect(
          runFilter(financeA, { fundIds: [workerFundB1] }),
        ).resolves.toEqual([]);

        await expect(
          runFilter(financeA, { missionaryIds: [workerB1] }),
        ).resolves.toEqual([]);

        await expect(
          runFilter(financeB, { receiptStatuses: ["not_sent"] }),
        ).resolves.toEqual([foreignIntake.donationId]);

        await expect(
          runFilter(financeB, { receiptStatuses: ["sent"] }),
        ).resolves.toEqual([]);

        await expect(
          runFilter(financeB, { fundIds: [fundA1, fundA2] }),
        ).resolves.toEqual([]);
      }));

    it("lists a legacy gift whose single initial allocation was corrected to another fund or worker under its corrected target, as the giving report does", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const fundA1 = fx.A.fund;
        const fundA2 = await createFund(fx.A, "Corrected Relief A2");
        const workerA1 = await worker(db, fx.A, "standard");
        const workerA2 = await worker(db, fx.A, "standard");
        const workerFundA1 = await createFund(fx.A, "Worker A1 Fund", workerA1);

        async function legacyGift(
          fundId: string,
          missionaryId: string | null,
          amount: number,
          correction: Record<string, string>,
        ) {
          await role(db, null);
          const donationId = randomUUID();

          await db.query(
            `INSERT INTO public.donations (id, tenant_id, fund_id, missionary_id, amount, currency, status, gift_date)
             VALUES ($1, $2, $3, $4, $5, 'usd', 'completed', current_date)`,
            [donationId, fx.A.tenant, fundId, missionaryId, amount],
          );

          const stagedId = readRowId(
            (
              await db.query(
                `INSERT INTO public.staged_gifts (
                 tenant_id, donation_id, intake_format, fund_id, amount, currency,
                 status, donor_match_status, allocation_status, receipt_status
               )
               VALUES ($1, $2, 'legacy_header', $3, $4, 'usd', 'posted', 'matched', 'single_allocation', 'pending')
               RETURNING id`,
                [fx.A.tenant, donationId, fundId, amount],
              )
            ).rows[0],
          );

          await db.query(
            `INSERT INTO public.staged_gift_allocations (tenant_id, staged_gift_id, fund_id, missionary_id, amount, is_initial)
             VALUES ($1, $2, $3, $4, $5, true)`,
            [fx.A.tenant, stagedId, fundId, missionaryId, amount],
          );
          await db.query(
            `INSERT INTO public.contribution_adjustments (
               tenant_id, donation_id, adjustment_type, status, effective_values,
               reason, source_surface
             )
             VALUES ($1, $2, 'fund_reclassification', 'applied', $3::jsonb, 'Corrected designation', 'contribution_hub')`,
            [fx.A.tenant, donationId, JSON.stringify(correction)],
          );

          return donationId;
        }

        const fundCorrected = await legacyGift(fundA1, null, 6400, {
          fundId: fundA2,
        });

        const workerCorrected = await legacyGift(workerFundA1, workerA1, 5200, {
          missionaryId: workerA2,
        });

        const reported = async (fundId: string) =>
          (
            await readReport(db, financeA, {
              slice: "funds",
              purpose: "members",
              fundId,
            })
          ).members?.donation_ids;

        await expect(reported(fundA2)).resolves.toEqual([fundCorrected]);
        await expect(reported(fundA1)).resolves.not.toContain(fundCorrected);
        await expect(reported(workerFundA1)).resolves.toEqual([
          workerCorrected,
        ]);

        const byWorker = await readReport(db, financeA, {
          slice: "missionaries",
        });

        expect(
          byWorker.rows
            .filter((row) => [workerA1, workerA2].includes(row.id))
            .map((row) => [
              row.id,
              row.gift_count,
              row.amounts[0]?.amount_cents,
            ]),
        ).toEqual([[workerA2, 1, 5200]]);

        await expect(
          runFilter(financeA, { fundIds: [fundA2] }),
        ).resolves.toEqual([fundCorrected]);
        await expect(
          runFilter(financeA, { fundIds: [fundA1] }),
        ).resolves.not.toContain(fundCorrected);
        await expect(
          runFilter(financeA, { missionaryIds: [workerA2] }),
        ).resolves.toEqual([workerCorrected]);
        await expect(
          runFilter(financeA, { missionaryIds: [workerA1] }),
        ).resolves.toEqual([]);
        await expect(
          runFilter(financeA, { fundIds: [workerFundA1] }),
        ).resolves.toEqual([workerCorrected]);
      }));

    async function giftList(
      who: Staff,
      filter: { funds?: string[]; workers?: string[] },
    ) {
      const page = async (after: { date: string; id: string } | null) => {
        const result = await asCaller(
          db,
          who,
          `SELECT id, gift_date::text AS gift_date
             FROM public.staff_gift_list(
                    p_fund_ids => $1::uuid[], p_missionary_ids => $2::uuid[],
                    p_after_value => $3, p_after_id => $4::uuid, p_limit => 2)`,
          [
            filter.funds ?? null,
            filter.workers ?? null,
            after?.date ?? null,
            after?.id ?? null,
          ],
        );

        expect(result.ok, result.message).toBe(true);

        return result.rows.map((row) => ({
          id: readRowId(row),
          date: readText(readRow(row).gift_date),
        }));
      };

      const ids: string[] = [];
      let rows = await page(null);

      while (rows.length > 0) {
        ids.push(...rows.map((row) => row.id));
        rows = await page(rows.at(-1) ?? null);
      }

      expect(new Set(ids).size).toBe(ids.length);

      return ids.toSorted(compareText);
    }

    async function reportedGifts(
      who: Staff,
      fundId: string,
      source: "posted" | "legacy",
    ) {
      const report = await readReport(db, who, {
        slice: "funds",
        purpose: "members",
        fundId,
      });

      await role(db, null);

      const { rows } = await db.query(
        source === "posted"
          ? `SELECT COALESCE(g.donation_id, g.id) AS id, sum(l.effective_amount_cents)::int AS cents
               FROM private.posted_gift_current_lines l
               JOIN public.posted_gifts g ON g.id = l.posted_gift_id AND g.tenant_id = l.tenant_id
              WHERE l.tenant_id = $1 AND l.fund_id = $2 AND l.effective_amount_cents > 0
              GROUP BY 1`
          : `SELECT donation_id AS id, sum(cents)::int AS cents
               FROM private.staff_report_legacy_lines($1, $3::uuid[])
              WHERE fund_id = $2 AND cents > 0 GROUP BY 1`,
        source === "posted"
          ? [who.tenant, fundId]
          : [who.tenant, fundId, report.members?.donation_ids],
      );

      const amounts = new Map(
        rows.map(
          (row) => [readRowId(row), readInteger(readRow(row).cents)] as const,
        ),
      );

      const members = [
        ...(report.members?.donation_ids ?? []),
        ...(report.members?.posted_gift_ids ?? []),
      ];

      expect(members.toSorted(compareText)).toEqual(
        [...amounts.keys()].toSorted(compareText),
      );
      expect(
        report.totals.amounts.map((amount) => amount.amount_cents),
      ).toEqual(
        amounts.size
          ? [[...amounts.values()].reduce((sum, cents) => sum + cents, 0)]
          : [],
      );

      return Object.fromEntries(amounts);
    }

    function sessionClientOf(who: Staff) {
      const respond = postgrestOverPg({ db, caller: who, maxRows: 1000 });

      return createClient<Database>("http://127.0.0.1", "fixture", {
        accessToken: async () => null,
        global: {
          fetch: (input, init) => {
            const request = new Request(input, init);

            return respond(new URL(request.url), request);
          },
        },
      });
    }

    async function lineOf(gift: string, number: number) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1 AND line_number = $2",
            [gift, number],
          )
        ).rows[0],
      );
    }

    async function importedGift(
      side: Side,
      lines: { fund: string; amount: number }[],
    ) {
      await role(db, null);
      const id = randomUUID();
      const donor = await existingDonor(db, side, { name: "Ada Imported" });

      await db.query(
        `INSERT INTO public.posted_gifts (
           id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount,
           fee_cover_amount_cents, currency, gift_date, recorded_outside_asym, import_batch_id,
           receipt_eligibility, receipt_ineligibility_reason, posted_by_mode
         )
         VALUES ($1::uuid, $2, $1::uuid::text, 'import', $3, $4, $5, 0, 'usd', '2026-03-04', true, $6,
                 'recorded_outside_asym', 'recorded_outside_asym', 'import')`,
        [
          id,
          side.tenant,
          donor,
          side.entity,
          lines.reduce((sum, line) => sum + line.amount, 0),
          randomUUID(),
        ],
      );

      for (const [index, line] of lines.entries()) {
        await db.query(
          `INSERT INTO public.posted_gift_lines (
             tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount, is_fee_cover
           )
           VALUES ($1, $2, $3, 'usd', $4, $5, $6, false)`,
          [side.tenant, id, side.entity, index + 1, line.fund, line.amount],
        );
      }

      return id;
    }

    it("matches a posted or imported gift by the amount it still has in the fund, page by page, as Reports counts it", () =>
      inTx(db, async () => {
        const kit = postingKit(db);
        const { A, B, admin, adminB } = await kit.world();
        await kit.directCorrections(admin);
        const from = await createFund(A, "Moved from");
        const to = await createFund(A, "Moved to");
        const fee = await feeFund(db, A);

        const posted = async (
          lines: { fund: string; amount: number; fee?: boolean }[],
        ) => {
          const staged = await kit.stage(A, admin, { lines });
          const { posted_gift_id: gift } = await kit.approve(staged);

          return { ...staged, gift };
        };

        const moved = await posted([{ fund: from, amount: 10_000 }]);
        await kit.correct(admin, moved.gift, "fund_correction", { fundId: to });

        const partly = await posted([
          { fund: from, amount: 6000 },
          { fund: from, amount: 4000 },
          { fund: fee, amount: 100, fee: true },
        ]);

        await kit.correct(admin, partly.gift, "fund_correction", {
          fundId: to,
          lineId: await lineOf(partly.gift, 2),
        });

        const lowered = await posted([{ fund: from, amount: 5000 }]);
        await kit.correct(admin, lowered.gift, "amount_correction", {
          amountCents: 2000,
        });

        const returned = await posted([{ fund: from, amount: 3000 }]);
        await kit.event(returned, "refund", "succeeded", 3000);

        const partlyReturned = await posted([{ fund: to, amount: 3000 }]);
        await kit.event(partlyReturned, "refund", "succeeded", 1000);

        const importedMoved = await importedGift(A, [
          { fund: from, amount: 700 },
        ]);

        await kit.correct(admin, importedMoved, "fund_correction", {
          fundId: to,
        });

        const importedPartly = await importedGift(A, [
          { fund: from, amount: 800 },
          { fund: from, amount: 200 },
        ]);

        await kit.correct(admin, importedPartly, "fund_correction", {
          fundId: to,
          lineId: await lineOf(importedPartly, 1),
        });

        const importedVoid = await importedGift(A, [
          { fund: from, amount: 900 },
        ]);

        await kit.correct(admin, importedVoid, "imported_void", {});

        const inFrom = {
          [partly.donation]: 6000,
          [lowered.donation]: 2000,
          [importedPartly]: 200,
        };

        const inTo = {
          [moved.donation]: 10_000,
          [partly.donation]: 4000,
          [partlyReturned.donation]: 2000,
          [importedMoved]: 700,
          [importedPartly]: 800,
        };

        await expect(reportedGifts(admin, from, "posted")).resolves.toEqual(
          inFrom,
        );
        await expect(reportedGifts(admin, to, "posted")).resolves.toEqual(inTo);

        await expect(giftList(admin, { funds: [from] })).resolves.toEqual(
          Object.keys(inFrom).toSorted(compareText),
        );
        await expect(giftList(admin, { funds: [to] })).resolves.toEqual(
          Object.keys(inTo).toSorted(compareText),
        );
        await expect(giftList(admin, { funds: [from, to] })).resolves.toEqual(
          Object.keys({ ...inFrom, ...inTo }).toSorted(compareText),
        );
        await expect(giftList(admin, { funds: [fee] })).resolves.toEqual([]);
        await expect(runFilter(admin, { fundIds: [from] })).resolves.toEqual(
          [partly.donation, lowered.donation].toSorted(compareText),
        );

        await expect(giftList(admin, {})).resolves.toEqual(
          [
            moved.donation,
            partly.donation,
            lowered.donation,
            returned.donation,
            partlyReturned.donation,
            importedMoved,
            importedPartly,
            importedVoid,
          ].toSorted(compareText),
        );

        const elsewhere = await importedGift(B, [{ fund: B.fund, amount: 50 }]);
        await expect(giftList(adminB, { funds: [B.fund] })).resolves.toEqual([
          elsewhere,
        ]);
        await expect(giftList(adminB, { funds: [from, to] })).resolves.toEqual(
          [],
        );
        await expect(giftList(admin, { funds: [B.fund] })).resolves.toEqual([]);
      }));

    it("matches a gift in the older format only by a recorded allocation or correction, and leaves the worker filter as it was", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const workerId = await worker(db, fx.A, "standard");
        const header = await createFund(fx.A, "Older header", workerId);
        const recorded = await createFund(fx.A, "Older recorded");

        const older = async (correction: JsonObject | null) => {
          await role(db, null);
          const id = randomUUID();

          await db.query(
            `INSERT INTO public.donations (id, tenant_id, fund_id, amount, currency, status, gift_date)
             VALUES ($1, $2, $3, 5000, 'usd', 'completed', '2026-02-03')`,
            [id, fx.A.tenant, header],
          );

          if (correction) {
            await db.query(
              `INSERT INTO public.contribution_adjustments (
                 tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface
               )
               VALUES ($1, $2, 'fund_reclassification', 'applied', $3::jsonb, 'Corrected designation', 'contribution_hub')`,
              [fx.A.tenant, id, JSON.stringify(correction)],
            );
          }

          return id;
        };

        const headerOnly = await older(null);
        const corrected = await older({ fundId: recorded });

        const splitLines = await older({
          designationLines: [
            { fundId: recorded, amountCents: 5000 },
            { fundId: header, amountCents: 0 },
          ],
        });

        await expect(giftList(financeA, { funds: [header] })).resolves.toEqual(
          [],
        );
        await expect(
          giftList(financeA, { funds: [recorded] }),
        ).resolves.toEqual([corrected, splitLines].toSorted(compareText));
        await expect(
          giftList(financeA, { workers: [workerId] }),
        ).resolves.toEqual([headerOnly, splitLines].toSorted(compareText));
      }));

    it("shares what is left of a corrected gift in the older format as Reports does", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const header = await createFund(fx.A, "Older header");
        const first = await createFund(fx.A, "Older first");
        const second = await createFund(fx.A, "Older second");
        const fee = await feeFund(db, fx.A);

        const older = async (
          refund: number,
          corrections: JsonObject[],
          status = "completed",
        ) => {
          await role(db, null);
          const id = randomUUID();

          await db.query(
            `INSERT INTO public.donations (id, tenant_id, fund_id, amount, refund_amount, currency, status, gift_date)
             VALUES ($1, $2, $3, 5000, $4, 'usd', $5, '2026-02-03')`,
            [id, fx.A.tenant, header, refund, status],
          );

          for (const [index, values] of corrections.entries()) {
            await db.query(
              `INSERT INTO public.contribution_adjustments (
                 tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface, created_at
               )
               VALUES ($1, $2, 'fund_reclassification', 'applied', $3::jsonb, 'Corrected designation',
                       'contribution_hub', now() + make_interval(secs => $4))`,
              [fx.A.tenant, id, JSON.stringify(values), index],
            );
          }

          return id;
        };

        const split = (one: number, two: number) => ({
          designationLines: [
            { fundId: first, amountCents: one },
            { fundId: second, amountCents: two },
          ],
        });

        const whole = await older(0, [{ fundId: first }]);
        const partlyRefunded = await older(4000, [{ fundId: first }]);
        await older(5000, [{ fundId: first }]);
        await older(5000, [split(3000, 2000)]);
        const oneCentLeft = await older(4999, [split(4999, 1)]);
        const unweighted = await older(0, [split(0, 0)]);
        const even = await older(0, [split(2500, 2500)]);
        const again = await older(0, [{ fundId: first }, { fundId: second }]);

        const raised = await older(5000, [
          { fundId: first },
          { amountCents: 6000 },
        ]);

        await older(0, [{ fundId: first }, { amountCents: 0 }]);

        for (const paymentStatus of ["refunded", "failed", "pending"]) {
          await older(0, [{ fundId: first }, { paymentStatus }]);
        }

        const settledLater = await older(
          0,
          [{ fundId: first }, { paymentStatus: " Succeeded" }],
          "failed",
        );

        const feeNamed = await older(0, [{ fundId: fee }]);

        const withFee = await older(0, [
          {
            designationLines: [
              { fundId: first, amountCents: 4800 },
              { fundId: fee, amountCents: 200 },
            ],
          },
        ]);

        const waiting = await createFund(fx.A, "Older waiting");

        const waitingGifts = [
          await older(0, [{ fundId: waiting }], "pending"),
          await older(0, [{ fundId: waiting }], "failed"),
        ];

        const inFirst = {
          [whole]: 5000,
          [partlyRefunded]: 1000,
          [oneCentLeft]: 1,
          [unweighted]: 5000,
          [even]: 2500,
          [raised]: 1000,
          [settledLater]: 5000,
          [withFee]: 4800,
        };

        const inSecond = { [even]: 2500, [again]: 5000 };

        await expect(reportedGifts(financeA, first, "legacy")).resolves.toEqual(
          inFirst,
        );
        await expect(
          reportedGifts(financeA, second, "legacy"),
        ).resolves.toEqual(inSecond);
        await expect(
          reportedGifts(financeA, waiting, "legacy"),
        ).resolves.toEqual({});
        await older(0, [{ fundId: first }, { paymentStatus: null }]);
        await expect(giftList(financeA, { funds: [first] })).resolves.toEqual(
          Object.keys(inFirst).toSorted(compareText),
        );
        await expect(giftList(financeA, { funds: [second] })).resolves.toEqual(
          Object.keys(inSecond).toSorted(compareText),
        );
        await expect(giftList(financeA, { funds: [fee] })).resolves.toEqual([]);
        await expect(giftList(financeA, {})).resolves.toContain(feeNamed);
        await expect(
          giftList(financeA, { funds: [waiting] }),
          "staff still find a payment that waits or failed by its planned fund",
        ).resolves.toEqual(waitingGifts.toSorted(compareText));
      }));

    it("counts 60 and 40 of a partly moved gift in the two funds and lists the gift for both", () =>
      inTx(db, async () => {
        const kit = postingKit(db);
        const { A, admin } = await kit.world();
        await kit.directCorrections(admin);
        const from = await createFund(A, "Moved from");
        const to = await createFund(A, "Moved to");

        await db.query(
          "UPDATE public.funds SET fund_kind = 'organization' WHERE id = ANY ($1::uuid[])",
          [[from, to]],
        );

        const staged = await kit.stage(A, admin, {
          lines: [
            { fund: from, amount: 6000 },
            { fund: from, amount: 4000 },
          ],
        });

        const { posted_gift_id: gift } = await kit.approve(staged);

        await kit.correct(admin, gift, "fund_correction", {
          fundId: to,
          lineId: await lineOf(gift, 2),
        });

        const fundGifts = (fundId: string) =>
          buildOrganizationFundGifts({
            fundId,
            sessionClient: sessionClientOf(admin),
            tenantId: A.tenant,
          });

        for (const [fund, cents] of [
          [from, 6000],
          [to, 4000],
        ] as const) {
          await expect(fundGifts(fund)).resolves.toMatchObject({
            donationIds: [staged.donation],
            giftCount: 1,
            netGivingCents: cents,
          });
          await expect(giftList(admin, { funds: [fund] })).resolves.toEqual([
            staged.donation,
          ]);
        }
      }));

    it("refuses donor, missionary, missing tenant and cross-tenant callers with 42501", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const donorA = await memberOf(fx.A, "donor");
        const workerA = await memberOf(fx.A, "missionary");

        for (const caller of [donorA, workerA]) {
          const denied = await asCaller(db, caller, READER_SQL, [
            null,
            null,
            ["sent"],
          ]);

          expect(denied.ok).toBe(false);
          expect(denied.code).toBe("42501");
        }

        const missingHeaders = await asCaller(
          db,
          financeA,
          READER_SQL,
          [null, null, ["sent"]],
          null,
        );

        expect(missingHeaders.ok).toBe(false);
        expect(missingHeaders.code).toBe("42501");

        const forgedTenant = await asCaller(
          db,
          financeA,
          READER_SQL,
          [null, null, ["sent"]],
          {
            "x-asym-tenant": fx.B.tenant,
            "x-asym-assignment": financeA.assignment,
          },
        );

        expect(forgedTenant.ok).toBe(false);
        expect(forgedTenant.code).toBe("42501");
      }));

    it("its Down block cleanly drops staff_filtered_contributions in a rolled-back transaction", () =>
      inTx(db, async () => {
        const text = readFileSync(MIGRATION_PATH, "utf-8").replaceAll(
          "\r\n",
          "\n",
        );

        const down =
          /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
            .exec(text)?.[1]
            ?.replaceAll(/^-- ?/gm, "");

        expect(down).toBeTruthy();
        await role(db, null);
        await db.query(requiredFixture(down));

        expect(
          readRow(
            (await db.query("SELECT to_regprocedure($1) AS fn", [READER_SIG]))
              .rows[0],
          ).fn,
        ).toBeNull();
      }));
  },
);
