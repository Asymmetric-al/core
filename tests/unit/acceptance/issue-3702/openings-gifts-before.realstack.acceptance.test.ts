import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addEntity } from "../issue-1041/accounting-doorway-harness";
import { readInteger } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";
import { month, opensIn } from "./accounting-periods-harness";
import { addFund } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { EARLY, GIFT_DATE } from "./openings-disputes-harness";
import {
  changeOfGift,
  giftMovedTo,
  giftToFund,
  openingOrg,
  packageAt,
  rowsIn,
  saved,
} from "./openings-harness";

const OPENS = opensIn(month(-6, "UTC"));

const OPENING = OPENS.opening_date;

const AFTER_OPENING = `${OPENING.slice(0, 8)}20T12:00:00Z`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: how much Giving held in each Fund before an opening",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function planted(
      { tenant, entity }: Pick<Org, "tenant" | "entity">,
      lines: {
        amount: number;
        fund?: string;
        missionary?: string;
        fee?: true;
      }[],
      currency = "usd",
    ) {
      const gift = randomUUID();
      await role(db, null);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        `INSERT INTO public.posted_gifts
           (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
            amount, fee_cover_amount_cents, currency, gift_date, receipt_eligibility, posted_by_mode)
         SELECT $1, $2, 'manual:' || $1::uuid, 'manual', gen_random_uuid(), $3, sum(l.amount),
                COALESCE(sum(l.amount) FILTER (WHERE l.fee), 0), $4, $5, 'eligible', 'human'
           FROM jsonb_to_recordset($6) AS l(amount bigint, fee boolean)`,
        [gift, tenant, entity, currency, GIFT_DATE, JSON.stringify(lines)],
      );
      await db.query(
        `INSERT INTO public.posted_gift_lines
           (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id,
            missionary_id, amount, is_fee_cover)
         SELECT $1, $2, $3, $4, l.place, (l.line ->> 'fund')::uuid,
                (l.line ->> 'missionary')::uuid, (l.line ->> 'amount')::bigint,
                l.line ? 'fee'
           FROM jsonb_array_elements($5) WITH ORDINALITY AS l(line, place)`,
        [tenant, gift, entity, currency, JSON.stringify(lines)],
      );
      await db.query("SET LOCAL session_replication_role = origin");
    }

    async function manyKindsOfGifts() {
      const { org, fund } = await openingOrg(db);
      const second = await addFund(db, org);
      const early = `${GIFT_DATE}T12:00:00Z`;

      const gift = async (
        amount: number,
        other: { fund: string; amount: number } | null = null,
        date = GIFT_DATE,
      ) => await giftToFund(db, org, fund, date, amount, other);

      await gift(700, { fund: second, amount: 300 });
      await gift(200, { fund, amount: 100 });
      await gift(9000, null, OPENING);

      const smaller = await gift(500);
      await changeOfGift(db, smaller, "correction_delta", -200, early);
      const gone = await gift(600);
      await changeOfGift(db, gone, "correction_delta", -600, early);
      const changedSince = await gift(250);
      await changeOfGift(
        db,
        changedSince,
        "correction_delta",
        -100,
        AFTER_OPENING,
      );
      await giftMovedTo(db, org.finance, await gift(400), second);

      const old = await gift(600, { fund: second, amount: 400 });
      await allowOlderEntriesWithoutLine(db);
      await changeOfGift(db, old, "correction_delta", -500, EARLY, null);

      await planted(org, [
        { amount: 1000, fund },
        { amount: 30, fund, fee: true },
      ]);
      await planted(org, [{ amount: 150, missionary: randomUUID() }]);
      await planted(org, [{ amount: 8000, fund }], "eur");
      const entity = await addEntity(db, org.tenant);
      await planted({ ...org, entity }, [{ amount: 7000, fund }]);

      return {
        org,
        expected: [
          { fund_id: fund, gifts: 6, amount: 2880 },
          { fund_id: second, gifts: 3, amount: 900 },
          { fund_id: null, gifts: 1, amount: 150 },
        ],
      };
    }

    it("counts each gift once in a Fund, with what was left of it when that day began", async () => {
      await inTx(db, async () => {
        const { org, expected } = await manyKindsOfGifts();

        const shown = await packageAt(
          db,
          org,
          await saved(db, org, [], { answers: OPENS }),
        );

        expect(
          rowsIn(shown.gifts_before)
            .map((row) => ({
              fund_id: row.fund_id,
              gifts: readInteger(row.gifts),
              amount: row.amount,
            }))
            .toSorted((a, b) => b.gifts - a.gifts),
        ).toEqual(expected);
      });
    });

    it("gives what adding up the rule for each line gives", async () => {
      await inTx(db, async () => {
        const { org, expected } = await manyKindsOfGifts();
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const { rows } = await db.query(
          `SELECT k.fund_id, count(DISTINCT k.posted_gift_id)::int AS gifts, sum(k.amount)::int AS amount
             FROM private.accounting_gifts_left($1, $2, $3,
                    ARRAY(SELECT id FROM public.posted_gifts
                           WHERE tenant_id = $1 AND currency = 'usd')) AS k
            WHERE k.amount > 0
            GROUP BY k.fund_id
            ORDER BY gifts DESC`,
          [org.tenant, org.entity, OPENING],
        );

        expect(rows).toEqual(expected);
      });
    });
  },
);
