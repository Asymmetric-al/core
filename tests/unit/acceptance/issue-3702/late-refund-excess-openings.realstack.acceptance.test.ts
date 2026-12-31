import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  endClean,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { addFund } from "./chart-of-accounts-harness";
import {
  FIRST_MOMENT,
  GIVEN,
  LAST_MOMENT_BEFORE,
  LATER,
  OPENING,
  disputed,
  disputesKit,
} from "./openings-disputes-harness";
import { packageAt, saved } from "./openings-harness";

const REFUND = {
  at: "2025-08-01T12:00:00Z",
  cents: 3500,
  status: "succeeded",
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "an opening and money that a lost dispute took later",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { giving, ready } = disputesKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const fundsOf = (gift: string) =>
      giving.rows(
        `SELECT l.fund_id AS fund, l.effective_amount_cents::int AS cents
           FROM private.posted_gift_current_lines AS l
          WHERE l.posted_gift_id = $1 ORDER BY l.line_number`,
        [gift],
      );

    async function twoFunds() {
      const org = await ready();
      const second = await addFund(db, org);

      const { stage, gift } = await giving.posted(org, GIVEN, [
        { amount: 6000, fund: org.fund },
        { amount: 4000, fund: second },
      ]);

      const refund = await giving.refund(org, stage, REFUND);
      const lost = await giving.dispute(org, stage, disputed(10_000, "lost"));

      const review = async () => {
        const { findings, gifts_before, open_disputes } = await packageAt(
          db,
          org,
          await saved(db, org, []),
        );

        return { findings, gifts_before, open_disputes };
      };

      const left = (first: number, last: number) => [
        { fund: org.fund, cents: first },
        { fund: second, cents: last },
      ];

      const balance = async (day: string) => {
        await giving.rows(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [org.tenant],
        );

        return await giving.rows(
          "SELECT private.accounting_dispute_cash($1, $2, $3, $4)::int AS cents",
          [org.tenant, org.entity, day, stage.donation],
        );
      };

      return { org, stage, gift, refund, lost, review, left, balance };
    }

    it.each([
      ["before the opening", LAST_MOMENT_BEFORE],
      ["in the first moment of the new books", FIRST_MOMENT],
      ["after the opening", LATER],
    ])(
      "takes from each Fund its own part and leaves the opening as it was when the refund fails %s",
      (_when, at) =>
        inTx(db, async () => {
          const f = await twoFunds();
          const before = await f.review();
          await expect(fundsOf(f.gift)).resolves.toEqual(f.left(0, 0));

          await expect(
            giving.refund(f.org, f.stage, {
              ...REFUND,
              id: f.refund.id,
              status: "failed",
              at,
            }),
          ).resolves.toMatchObject({ outcome: "applied" });

          await expect(fundsOf(f.gift)).resolves.toEqual(f.left(0, 0));
          await expect(f.review()).resolves.toEqual(before);
          await expect(f.balance(OPENING)).resolves.toEqual([{ cents: 0 }]);
          await expect(f.balance("2027-01-01")).resolves.toEqual([
            { cents: 0 },
          ]);
        }),
    );

    it("gives each Fund its own part back when the bank decides for the donor's gift after all", () =>
      inTx(db, async () => {
        const f = await twoFunds();
        await giving.refund(f.org, f.stage, {
          ...REFUND,
          id: f.refund.id,
          status: "failed",
          at: LAST_MOMENT_BEFORE,
        });
        await giving.dispute(f.org, f.stage, {
          ...disputed(10_000, "won"),
          id: f.lost.id,
          at: LATER,
        });

        await expect(fundsOf(f.gift)).resolves.toEqual(f.left(6000, 4000));
        await expect(f.balance(OPENING)).resolves.toEqual([{ cents: 0 }]);
        await expect(f.balance("2027-01-01")).resolves.toEqual([
          { cents: 10_000 },
        ]);
      }));
  },
);
