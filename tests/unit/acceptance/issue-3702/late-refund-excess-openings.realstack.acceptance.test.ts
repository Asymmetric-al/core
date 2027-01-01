import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  endClean,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  booksSince,
  hardClose,
  month,
  softClose,
  standing,
} from "./accounting-periods-harness";
import { addFund } from "./chart-of-accounts-harness";
import { OPENING } from "./native-books-answers";
import {
  FIRST_MOMENT,
  GIVEN,
  LAST_MOMENT_BEFORE,
  LATER,
  disputed,
  disputesKit,
} from "./openings-disputes-harness";
import { packageAt, saved } from "./openings-harness";

const STILL_TO_COME = "2999-01-01";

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
          await expect(f.balance(STILL_TO_COME)).resolves.toEqual([
            { cents: 0 },
          ]);
        }),
    );

    const AUTUMN = {
      opened: "2025-09-01T12:00:00Z",
      calledOff: "2025-11-10T12:00:00Z",
      between: "2025-10-15",
      after: "2025-12-01",
    };

    async function twoDisputes(posted: boolean, cents = 8000) {
      const org = await ready();
      const second = await addFund(db, org);

      const lines = [
        { amount: 6000, fund: org.fund },
        { amount: 4000, fund: second },
      ];

      const stage = posted
        ? (await giving.posted(org, GIVEN, lines)).stage
        : await giving.given(org, GIVEN, lines);

      const other = await giving.dispute(org, stage, {
        ...disputed(4000),
        at: AUTUMN.opened,
      });

      const lost = await giving.dispute(org, stage, disputed(cents, "lost"));

      const tell = async (status: string, at: string) => {
        await expect(
          giving.dispute(org, stage, {
            ...disputed(4000, status),
            id: other.id,
            at,
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
      };

      await tell("prevented", AUTUMN.calledOff);

      return { org, stage, lost, tell };
    }

    type Disputes = Awaited<ReturnType<typeof twoDisputes>>;

    const booksOf = async ({ org, stage }: Disputes, day: string) => {
      await giving.rows(
        "SELECT set_config('app.current_tenant_id', $1, true)",
        [org.tenant],
      );

      return await giving.rows(
        `SELECT l.line_number AS line, l.amount::int AS cents
           FROM public.staged_gifts AS s
           LEFT JOIN public.posted_gifts AS g ON g.tenant_id = s.tenant_id AND g.donation_id = s.donation_id
          CROSS JOIN LATERAL (
            SELECT p.line_number, p.amount
              FROM private.accounting_gifts_left($1, $2, $3, ARRAY[g.id]) AS p WHERE g.id IS NOT NULL
            UNION ALL
            SELECT w.line_number, w.amount
              FROM private.accounting_staged_gifts_left($1, $2, $3, ARRAY[s.donation_id]) AS w WHERE g.id IS NULL
          ) AS l
          WHERE s.donation_id = $4 ORDER BY l.line_number`,
        [org.tenant, org.entity, day, stage.donation],
      );
    };

    const lines = (first: number, last: number) => [
      { line: 1, cents: first },
      { line: 2, cents: last },
    ];

    const expectBooks = async (disputes: Disputes) => {
      await expect(booksOf(disputes, AUTUMN.between)).resolves.toEqual(
        lines(2400, 1600),
      );
      await expect(booksOf(disputes, AUTUMN.after)).resolves.toEqual(
        lines(1200, 800),
      );
    };

    it("shows the same books on every day, whether the gift was posted before or after the take", () =>
      inTx(db, async () => {
        await expectBooks(await twoDisputes(true));

        const later = await twoDisputes(false);
        await expectBooks(later);
        await giving.clearHolds(later.org.admin, later.stage.stageId);
        await giving.approve(later.stage);
        await expectBooks(later);

        await giving.dispute(later.org, later.stage, {
          ...disputed(8000, "won"),
          id: later.lost.id,
          at: LATER,
        });
        await expectBooks(later);
        await expect(booksOf(later, STILL_TO_COME)).resolves.toEqual(
          lines(6000, 4000),
        );
      }));

    it.each([true, false])(
      "keeps a reviewed opening as it was when the other dispute opens again (posted: %s)",
      (posted) =>
        inTx(db, async () => {
          const f = await twoDisputes(posted, 10_000);

          const review = async () => {
            const { gifts_before, open_disputes } = await packageAt(
              db,
              f.org,
              await saved(db, f.org, []),
            );

            return { gifts_before, open_disputes };
          };

          const before = await review();
          await expect(booksOf(f, OPENING)).resolves.toEqual(lines(0, 0));

          await f.tell("needs_response", LATER);
          await expect(review()).resolves.toEqual(before);
          await f.tell("won", LATER);
          await expect(review()).resolves.toEqual(before);
          await expect(booksOf(f, OPENING)).resolves.toEqual(lines(0, 0));
          await expect(booksOf(f, AUTUMN.between)).resolves.toEqual(
            lines(2400, 1600),
          );
        }),
    );

    it.each(["soft_closed", "hard_closed"])(
      "takes the money on its own day in a %s month and leaves the month closed",
      (state) =>
        inTx(db, async () => {
          const org = await giving.books({ confirmed: false });
          await booksSince(db, 4, org);

          const [first, second] = [month(-4), month(-3)];

          const noon = (start: string, day: string) =>
            `${start.slice(0, 8)}${day}T16:00:00Z`;

          const { stage, gift } = await giving.posted(org, noon(first, "05"));

          const refund = await giving.refund(org, stage, {
            ...REFUND,
            at: noon(first, "08"),
          });

          await giving.dispute(org, stage, {
            ...disputed(10_000, "lost"),
            at: noon(first, "12"),
          });
          await softClose(db, org, first, second);

          if (state === "hard_closed") {
            await hardClose(db, org, first, second);
          }

          await expect(
            giving.refund(org, stage, {
              ...REFUND,
              id: refund.id,
              status: "failed",
              at: noon(second, "10"),
            }),
          ).resolves.toMatchObject({ outcome: "applied" });

          await expect(standing(db, org, 2)).resolves.toEqual([state, state]);
          await role(db, null);
          await expect(fundsOf(gift)).resolves.toEqual([
            { fund: org.fund, cents: 0 },
          ]);
          await expect(
            giving.rows(
              `SELECT e.amount_delta_cents::int AS cents,
                      private.gift_change_happened_at(e) = $2::timestamptz AS own_day
                 FROM public.posted_gift_entries AS e
                WHERE e.posted_gift_id = $1 ORDER BY e.entry_number DESC LIMIT 1`,
              [gift, noon(second, "10")],
            ),
          ).resolves.toEqual([{ cents: -3500, own_day: true }]);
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
        await expect(f.balance(STILL_TO_COME)).resolves.toEqual([
          { cents: 10_000 },
        ]);
      }));
  },
);
