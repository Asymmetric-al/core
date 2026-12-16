import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  feeFund,
  giftIntake,
  giftOf,
  outcomeOf,
  uniqueEmail,
  inTx,
  pay,
  role,
  seedTwoTenants,
  staff,
  worker,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import {
  readBoolean,
  readRow,
  readRowId,
  readStagedGift,
  readText,
} from "./postgres-result";

const LIST_AND_SUMMARY_READS = {
  donations: [
    "id",
    "tenant_id",
    "donor_id",
    "missionary_id",
    "fund_id",
    "amount",
    "currency",
    "status",
    "donation_type",
    "payment_method",
    "is_recurring",
    "recurring_interval",
    "notes",
    "stripe_payment_intent_id",
    "gift_date",
    "campaign_id",
    "pledge_id",
    "processed_at",
    "completed_at",
    "failed_at",
    "error_code",
    "error_message",
    "stripe_charge_id",
    "refunded_at",
    "refund_amount",
    "source",
    "intake_format",
    "created_at",
    "updated_at",
  ],
  donors: [
    "id",
    "tenant_id",
    "party_id",
    "name",
    "email",
    "phone",
    "type",
    "location",
    "organization",
    "notes",
  ],
  account_links: ["tenant_id", "party_id", "user_id"],
  staged_gifts: [
    "id",
    "tenant_id",
    "donation_id",
    "fund_id",
    "missionary_id",
    "status",
    "review_reason",
    "receipt_status",
    "crm_post_status",
  ],
  contribution_corrections: ["tenant_id", "donation_id", "status"],
  contribution_correction_requests: ["tenant_id", "donation_id", "status"],
  contribution_adjustments: [
    "id",
    "tenant_id",
    "donation_id",
    "status",
    "effective_values",
    "created_at",
  ],
  staged_gift_allocations: [
    "id",
    "tenant_id",
    "staged_gift_id",
    "amount",
    "fund_id",
    "missionary_id",
    "memo",
    "created_at",
    "is_fee_cover",
  ],
  posted_gifts: ["id", "tenant_id", "donation_id"],
  missionaries: ["id", "tenant_id", "party_id"],
  funds: [
    "id",
    "tenant_id",
    "name",
    "missionary_id",
    "goal_amount",
    "start_date",
    "end_date",
    "system_purpose",
    "fund_kind",
  ],
};

const SESSION_FUNCTIONS = [
  "public.staff_contributions_summary()",
  "public.tenant_member_directory(uuid,uuid[])",
  "public.crm_missionary_labels(uuid,uuid[])",
  "public.staff_posted_contribution_rows(uuid,uuid[])",
];

const MIGRATION_PATH = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations/20270193010000_al2681_staged_allocation_fee_cover_read.sql",
);

const downBody = () =>
  /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
    .exec(readFileSync(MIGRATION_PATH, "utf-8").replaceAll("\r\n", "\n"))?.[1]
    ?.replaceAll(/^-- ?/gm, "");

const SUMMARY_COLUMNS =
  "total_received, successful_count, pending_amount, pending_count, average_gift, recurring_count";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 P1-7: the staff contribution list and summary read on the caller's session with today's grants, and the summary's figures (real stack)",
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

    async function postedGift(
      side: Side,
      finance: Staff,
      lines: { fund?: string; amount: number; fee?: boolean }[],
    ) {
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [side.entity],
      );

      const intake = await giftIntake(db, side, { lines });
      await pay(db, intake);
      const gift = readStagedGift(await giftOf(db, intake.donationId));

      const revision = readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
              [gift.id],
            )
          ).rows[0],
        ).updated_at,
      );

      const posted = outcomeOf(
        await asCaller(
          db,
          finance,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [side.tenant, gift.id, revision, randomUUID(), "Posted for P1-7"],
        ),
      );

      return {
        donationId: intake.donationId,
        stagedGiftId: gift.id,
        postedGiftId: readText(posted.posted_gift_id),
      };
    }

    it("lets authenticated read every column and call every function the list and the summary read on the session, the fee-cover flag of a designation line included (a select of one ungranted column fails the whole read with 42501)", () =>
      inTx(db, async () => {
        await role(db, null);
        const missing: string[] = [];

        for (const [table, columns] of Object.entries(LIST_AND_SUMMARY_READS)) {
          for (const column of columns) {
            const readable = readBoolean(
              readRow(
                (
                  await db.query(
                    "SELECT has_column_privilege('authenticated', $1::regclass, $2, 'SELECT') AS ok",
                    [`public.${table}`, column],
                  )
                ).rows[0],
              ).ok,
            );

            if (!readable) {
              missing.push(`${table}.${column}`);
            }
          }
        }

        expect(missing).toEqual([]);

        for (const fn of SESSION_FUNCTIONS) {
          expect(
            readRow(
              (
                await db.query(
                  "SELECT has_function_privilege('authenticated', $1::regprocedure, 'EXECUTE') AS ok",
                  [fn],
                )
              ).rows[0],
            ).ok,
          ).toBe(true);
        }
      }));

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

    it("a donor session and a worker session of the organization read no designation line, the fee-cover flag included, where its staff read them all", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const feeA = await feeFund(db, fx.A);

        const intake = await giftIntake(db, fx.A, {
          lines: [
            { fund: fx.A.fund, amount: 2000 },
            { fund: feeA, amount: 90, fee: true },
          ],
        });

        await pay(db, intake);

        const gift = readStagedGift(await giftOf(db, intake.donationId));

        const sql =
          "SELECT id, is_fee_cover, created_at FROM public.staged_gift_allocations WHERE staged_gift_id = $1 ORDER BY amount";

        const asStaff = await asCaller(db, financeA, sql, [gift.id]);

        expect(asStaff.ok).toBe(true);
        expect(asStaff.rows.map((row) => row.is_fee_cover)).toEqual([
          true,
          false,
        ]);

        for (const membershipRole of ["donor", "missionary"] as const) {
          const member = await memberOf(fx.A, membershipRole);
          const read = await asCaller(db, member, sql, [gift.id]);

          expect(read.ok, `${membershipRole}: ${read.message ?? ""}`).toBe(
            true,
          );
          expect(read.rows, membershipRole).toEqual([]);
        }
      }));

    it("the migration's Down, in a rolled-back transaction, takes the fee-cover column grant away again and leaves every other designation-line column readable", () =>
      inTx(db, async () => {
        await role(db, null);

        const readable = async (column: string) =>
          readBoolean(
            readRow(
              (
                await db.query(
                  "SELECT has_column_privilege('authenticated', 'public.staged_gift_allocations'::regclass, $1, 'SELECT') AS ok",
                  [column],
                )
              ).rows[0],
            ).ok,
          );

        await expect(readable("is_fee_cover")).resolves.toBe(true);

        const down = downBody();

        expect(down).toBe(
          "REVOKE SELECT (is_fee_cover) ON public.staged_gift_allocations FROM authenticated;",
        );

        await db.query(readText(down));

        await expect(readable("is_fee_cover")).resolves.toBe(false);

        for (const column of LIST_AND_SUMMARY_READS.staged_gift_allocations.filter(
          (name) => name !== "is_fee_cover",
        )) {
          await expect(readable(column), column).resolves.toBe(true);
        }
      }));

    it("(Q6) staff_contributions_summary() as staff equals admin_contributions_summary(organization) as service role in every figure but the pending pair, on the seed and on a two-organization fixture; (Q2) the pending pair differs by exactly the settled line-based gifts not yet posted", () =>
      inTx(db, async () => {
        const compare = async (tenant: string, finance: Staff) => {
          function figures(row: unknown) {
            const fields = readRow(row);

            return {
              total_received: readText(fields.total_received),
              successful_count: readText(fields.successful_count),
              pending_amount: readText(fields.pending_amount),
              pending_count: readText(fields.pending_count),
              average_gift: readText(fields.average_gift),
              recurring_count: readText(fields.recurring_count),
            };
          }

          const asStaff = await asCaller(
            db,
            finance,
            `SELECT ${SUMMARY_COLUMNS} FROM public.staff_contributions_summary()`,
          );

          expect(asStaff.ok).toBe(true);

          await role(db, "service_role");

          const asAdmin = await attempt(
            db,
            `SELECT ${SUMMARY_COLUMNS} FROM public.admin_contributions_summary($1)`,
            [tenant],
          );

          await role(db, null);
          expect(asAdmin.ok).toBe(true);

          return {
            staffFigures: figures(asStaff.rows[0]),
            adminFigures: figures(asAdmin.rows[0]),
          };
        };

        const unchanged = (figures: Record<string, string>) => ({
          total_received: Number(figures.total_received),
          successful_count: Number(figures.successful_count),
          average_gift: Number(figures.average_gift),
          recurring_count: Number(figures.recurring_count),
        });

        await role(db, null);

        const seeded = (
          await db.query<{ tenant_id: string }>(
            "SELECT tenant_id FROM public.donations GROUP BY tenant_id ORDER BY count(*) DESC LIMIT 1",
          )
        ).rows[0]?.tenant_id;

        async function checkSeed(tenant: string) {
          const seedFinance = await staff(db, { tenant }, "finance");
          const seed = await compare(tenant, seedFinance);
          expect(unchanged(seed.staffFigures)).toEqual(
            unchanged(seed.adminFigures),
          );
        }

        if (seeded) {
          await checkSeed(seeded);
        }

        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const financeB = await staff(db, fx.B, "finance");
        const feeA = await feeFund(db, fx.A);

        await postedGift(fx.B, financeB, [{ amount: 90_000 }]);
        await giftIntake(db, fx.A, {
          lines: [{ amount: 1500 }],
          status: "pending",
        });

        const settledUnposted = await giftIntake(db, fx.A, {
          lines: [{ amount: 4500 }],
        });

        await pay(db, settledUnposted);
        await postedGift(fx.A, financeA, [
          { fund: fx.A.fund, amount: 10_000 },
          { fund: feeA, amount: 300, fee: true },
        ]);
        await worker(db, fx.A, "standard");
        await role(db, null);
        await db.query(
          `INSERT INTO public.donations (tenant_id, fund_id, amount, currency, status, intake_format, is_recurring)
           VALUES ($1, $2, 2500, 'usd', 'completed', 'legacy_header', true),
                  ($1, $2, 700, 'usd', 'pending', 'legacy_header', false)`,
          [fx.A.tenant, fx.A.fund],
        );

        const fixture = await compare(fx.A.tenant, financeA);

        expect(unchanged(fixture.staffFigures)).toEqual(
          unchanged(fixture.adminFigures),
        );
        expect(
          Number(fixture.staffFigures.pending_amount) -
            Number(fixture.adminFigures.pending_amount),
        ).toBe(4500);
        expect(
          Number(fixture.staffFigures.pending_count) -
            Number(fixture.adminFigures.pending_count),
        ).toBe(1);

        const other = await compare(fx.B.tenant, financeB);

        expect(unchanged(other.staffFigures)).toEqual(
          unchanged(other.adminFigures),
        );
        expect(other.staffFigures).not.toEqual(fixture.staffFigures);
      }));
  },
);
