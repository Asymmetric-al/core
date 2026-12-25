import { z } from "zod";
import {
  readCommand,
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
import { buildStaffFilteredContributionsArgs } from "../../../../packages/api/src/admin/contributions/service";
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
          runFilter(financeA, { receiptStatuses: ["sent"] }),
        ).resolves.toEqual([postedLineIntake.donationId]);

        await expect(
          runFilter(financeA, { receiptStatuses: ["failed"] }),
        ).resolves.toEqual([adjustedIntake.donationId]);

        await expect(
          runFilter(financeA, { receiptStatuses: ["not_sent"] }),
        ).resolves.toEqual(
          [unpostedStagedIntake.donationId, splitIntake.donationId].toSorted(),
        );

        await expect(
          runFilter(financeA, { receiptStatuses: ["pending"] }),
        ).resolves.toEqual(
          [intakeOnly.donationId, legacyAdjustedId].toSorted(),
        );

        await expect(
          runFilter(financeA, {
            fundIds: [fundA1],
            receiptStatuses: ["sent"],
          }),
        ).resolves.toEqual([postedLineIntake.donationId]);

        await expect(
          runFilter(financeA, { fundIds: [workerFundB1] }),
        ).resolves.toEqual([]);

        await expect(
          runFilter(financeA, { missionaryIds: [workerB1] }),
        ).resolves.toEqual([]);

        await expect(
          runFilter(financeB, { receiptStatuses: ["sent"] }),
        ).resolves.toEqual([foreignIntake.donationId]);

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
