import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { buildAdminCrmReport } from "../../../../packages/api/src/admin/crm/reports/service";
import { readRow, readText } from "./postgres-result";
import { givingKit, staffSession } from "./staff-report-kit";
import type { LedgerRead } from "./staff-report-kit";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";

type Figures = {
  cents: number;
  gifts: number;
  funds: Record<string, number>;
};

type Write = () => Promise<void>;

const ONE_MOMENT =
  "a complete report shows the giving the organization held at one moment";

const POSTED_READER = "rpc/posted_gift_effective_lines_for_staff";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the staff giving report while gifts are posted, corrected and put back during its read",
  { timeout: 480_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const kit = givingKit(db);

    async function ledger(side: Side): Promise<Figures> {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT fund, sum(cents)::text AS cents, sum(gifts)::text AS gifts
           FROM (SELECT coalesce(fund_id::text, 'unassigned') AS fund, effective_amount_cents AS cents,
                        (effective_amount_cents > 0)::int AS gifts
                   FROM private.posted_gift_current_lines
                  WHERE tenant_id = $1
                 UNION ALL
                 SELECT coalesce(fund_id::text, 'unassigned'), amount - refund_amount,
                        (amount - refund_amount > 0)::int
                   FROM public.donations
                  WHERE tenant_id = $1 AND intake_format = 'legacy_header' AND status = 'completed') AS money
          GROUP BY fund
         HAVING sum(cents) > 0`,
        [side.tenant],
      );

      const funds = rows.map((row) => {
        const { fund, cents, gifts } = readRow(row);

        return {
          fund: readText(fund),
          cents: Number(readText(cents)),
          gifts: Number(readText(gifts)),
        };
      });

      return {
        cents: funds.reduce((sum, row) => sum + row.cents, 0),
        gifts: funds.reduce((sum, row) => sum + row.gifts, 0),
        funds: Object.fromEntries(funds.map((row) => [row.fund, row.cents])),
      };
    }

    async function world() {
      const { A, B } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const giver = readText((await person(db, A, { donor: true })).donor);
      const other = readText((await person(db, B, { donor: true })).donor);
      await kit.postGifts(A, giver, 2100, 1000, "DATE '2026-01-01' + (n % 90)");
      await kit.postGifts(
        B,
        other,
        1200,
        500_000,
        "DATE '2026-01-01' + n % 45",
      );

      return { A, finance, giver };
    }

    async function read(
      who: Staff,
      side: Side,
      afterRead?: (event: LedgerRead) => Promise<void>,
    ) {
      const session = staffSession(db, who, afterRead);

      const answer = await buildAdminCrmReport({
        params: {
          filters: { dateFrom: null, dateTo: null, search: null },
          slice: "funds",
        },
        sessionClient: session.client,
        tenantId: side.tenant,
      });

      const figures: Figures = {
        cents: Number(answer.totals.amountCents),
        gifts: answer.totals.giftCount,
        funds: Object.fromEntries(
          answer.rows.map((row) => [row.id, Number(row.amountCents)]),
        ),
      };

      return {
        complete: answer.completeness.complete,
        figures,
        ledgerReads: session.ledgerReads,
      };
    }

    async function readWhile(
      side: Side,
      who: Staff,
      route: string,
      batches: Record<number, Write[]>,
    ) {
      const moments = [await ledger(side)];
      const pending = new Map(Object.entries(batches));

      const outcome = await read(who, side, async (event) => {
        const batch = pending.get(String(event.nth));

        if (event.route !== route || !batch) {
          return;
        }

        pending.delete(String(event.nth));

        for (const write of batch) {
          await write();
        }

        moments.push(await ledger(side));
      });

      return { moments, outcome };
    }

    it("reads the ledger with one request", () =>
      inTx(db, async () => {
        const { A, finance } = await world();
        const { complete, figures, ledgerReads } = await read(finance, A);

        expect({ complete, figures }).toEqual({
          complete: true,
          figures: await ledger(A),
        });
        expect(ledgerReads).toHaveLength(1);
      }));

    it("never adds up two moments when refunds are booked and then partly undone, so that a second pass would agree with the first", () =>
      inTx(db, async () => {
        const { A, finance } = await world();
        const first = await kit.giftAt(A, "newest");
        const second = await kit.giftAt(A, "newest", 1500);
        const third = await kit.giftAt(A, "oldest");

        const { moments, outcome } = await readWhile(
          A,
          finance,
          POSTED_READER,
          {
            2: [() => kit.refund(second, 307), () => kit.refund(third, 700)],
            4: [() => kit.refund(first, 211), () => kit.reinstate(second, 307)],
          },
        );

        expect(outcome.complete).toBe(true);
        expect(moments, ONE_MOMENT).toContainEqual(outcome.figures);
      }));

    it("never counts a gift in two funds, or in none, when it is moved and moved back", () =>
      inTx(db, async () => {
        const { A, finance } = await world();
        const other = await kit.fund(A, "Second fund");
        const newest = await kit.giftAt(A, "newest");
        const oldest = await kit.giftAt(A, "oldest");

        const { moments, outcome } = await readWhile(
          A,
          finance,
          POSTED_READER,
          {
            2: [
              () => kit.moveFund(A, finance, newest, A.fund, other),
              () => kit.moveFund(A, finance, oldest, A.fund, other),
            ],
            4: [() => kit.moveFund(A, finance, oldest, other, A.fund)],
          },
        );

        expect(outcome.complete).toBe(true);
        expect(moments, ONE_MOMENT).toContainEqual(outcome.figures);
      }));

    it("never mixes a legacy gift's refund, booked and taken back, with posted giving from another moment", () =>
      inTx(db, async () => {
        const { A, finance, giver } = await world();
        const legacy = await kit.legacyGift(A, giver, 50_000);
        const newest = await kit.giftAt(A, "newest");
        const oldest = await kit.giftAt(A, "oldest");

        const { moments, outcome } = await readWhile(A, finance, "donations", {
          1: [
            () => kit.setLegacyRefund(A, legacy, 400),
            () => kit.refund(oldest, 300),
          ],
          2: [
            () => kit.setLegacyRefund(A, legacy, 0),
            () => kit.refund(newest, 211),
          ],
        });

        expect(outcome.complete).toBe(true);
        expect(moments, ONE_MOMENT).toContainEqual(outcome.figures);
      }));

    it("counts a gift posted during the read, and the refund booked with it, both or neither", () =>
      inTx(db, async () => {
        const { A, finance, giver } = await world();
        const newest = await kit.giftAt(A, "newest");

        const { moments, outcome } = await readWhile(
          A,
          finance,
          POSTED_READER,
          {
            1: [
              async () => {
                await kit.postGifts(A, giver, 1, 777_777, "DATE '2025-12-31'");
              },
              () => kit.refund(newest, 300),
            ],
          },
        );

        expect(outcome.complete).toBe(true);
        expect(moments, ONE_MOMENT).toContainEqual(outcome.figures);
      }));
  },
);
