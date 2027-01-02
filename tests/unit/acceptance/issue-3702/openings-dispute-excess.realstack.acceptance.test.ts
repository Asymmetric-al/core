import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { beforeOnlinePaymentLimit } from "../issue-2681/gift-payment-migration";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  giftIntake,
  inTx,
  pay,
  paymentIntent,
  recordReference,
} from "../issue-2681/wp8a-rest2a-harness";
import { month, opensIn } from "./accounting-periods-harness";
import { addFund } from "./chart-of-accounts-harness";
import { BOOKS_TIME_ZONE } from "./native-books-answers";
import { setTaxTimeZone } from "./native-books-harness";
import {
  FIRST_MOMENT,
  GIVEN,
  LATER,
  OWED,
  disputed,
  disputesKit,
  midnightOf,
  noonAfter,
  noonFromOpening,
} from "./openings-disputes-harness";
import {
  NET_ASSETS,
  carried,
  changeOfGift,
  openingOrg,
  packageAt,
  rowsIn,
  saved,
  secondsAt,
} from "./openings-harness";

const REFUND = {
  at: "2025-08-01T12:00:00Z",
  cents: 4000,
  status: "succeeded",
};

const AHEAD = opensIn(month(6));

const AFTER_AHEAD = `${AHEAD.opening_date}T12:00:00Z`;

const MONTH_LATER = opensIn(month(-1, "UTC"));

const MIDNIGHT = midnightOf(MONTH_LATER.opening_date);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what an opening leaves for Finance above the gift",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const { giving, ready, listed, disputesOf, missing, holding, above } =
      disputesKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const recorded = (donation: string) =>
      giving.rows(
        `SELECT status, amount_cents::int AS amount, gift_cents::int AS gift,
                reserved_cents::int AS reserved
           FROM public.gift_disputes WHERE donation_id = $1 ORDER BY amount_cents`,
        [donation],
      );

    const reversed = (gift: string) =>
      giving.rows(
        `SELECT l.fund_id, sum(-e.amount_delta_cents)::int AS cents
           FROM public.posted_gift_entries AS e
           JOIN public.posted_gift_lines AS l ON l.id = e.posted_gift_line_id
          WHERE e.posted_gift_id = $1 AND e.entry_kind = 'dispute_reversal'
          GROUP BY l.fund_id`,
        [gift],
      );

    const beforePolicy = async () => {
      const org = await giving.books({ confirmed: false });
      await setTaxTimeZone(db, org.entity, BOOKS_TIME_ZONE);

      return org;
    };

    it("keeps a real posted increase in gift history while carrying only the captured payment", async () => {
      await inTx(db, async () => {
        const org = await beforePolicy();
        const { stage, gift } = await giving.posted(org, GIVEN);
        await giving.directCorrections(org.admin);
        await expect(
          beforeOnlinePaymentLimit(db, () =>
            giving.correct(org.admin, gift, "amount_correction", {
              amountCents: 15_000,
            }),
          ),
        ).resolves.toMatchObject({ status: "applied" });
        await openingOrg(db, {}, org);

        const { id } = await giving.dispute(org, stage, {
          ...disputed(13_000),
          at: new Date().toISOString(),
        });

        await expect(recorded(stage.donation)).resolves.toEqual([
          { status: "open", amount: 13_000, gift: 10_000, reserved: 10_000 },
        ]);

        const review = async (cents: number) => {
          const lines = [
            ...holding(org.fund, cents, { gift_id: gift }),
            carried(OWED, org.fund, 3000, { gift_id: gift }),
            carried(NET_ASSETS, org.fund, -3000),
          ];

          const version = await saved(db, org, lines, {
            answers: AHEAD,
          });

          return await packageAt(db, org, version);
        };

        await expect(review(10_000)).resolves.toMatchObject({
          findings: [],
          gifts_before: [{ fund_id: org.fund, amount: 15_000 }],
          open_disputes: [
            {
              gift_id: gift,
              amount: 13_000,
              beyond: 3000,
              parts: [{ fund_id: org.fund, amount: 10_000, carried: 10_000 }],
            },
          ],
        });
        await expect(review(13_000)).resolves.toMatchObject({
          findings: [missing(stage.donation, -3000, org.fund)],
        });
        await expect(
          giving.dispute(org, stage, {
            ...disputed(13_000, "lost"),
            at: AFTER_AHEAD,
            id,
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(reversed(gift)).resolves.toEqual([
          { fund_id: org.fund, cents: 10_000 },
        ]);
      });
    });

    it("limits the rounded shares when staff raise the gift while the dispute is open", async () => {
      await inTx(db, async () => {
        const org = await beforePolicy();
        const second = await addFund(db, org);

        const { stage, gift } = await giving.posted(org, GIVEN, [
          { amount: 6667, fund: org.fund },
          { amount: 3333, fund: second },
        ]);

        const { id } = await giving.dispute(org, stage, disputed(13_000));
        await giving.directCorrections(org.admin);
        await expect(
          beforeOnlinePaymentLimit(db, () =>
            giving.correct(org.admin, gift, "amount_correction", {
              amountCents: 15_000,
            }),
          ),
        ).resolves.toMatchObject({ status: "applied" });
        await openingOrg(db, {}, org);

        const version = await saved(
          db,
          org,
          [
            ...holding(org.fund, 6667, { gift_id: gift }),
            ...holding(second, 3333, { gift_id: gift }),
            carried(OWED, org.fund, 3000, { gift_id: gift }),
            carried(NET_ASSETS, org.fund, -3000),
          ],
          { answers: AHEAD },
        );

        await expect(packageAt(db, org, version)).resolves.toMatchObject({
          findings: [],
          open_disputes: [{ amount: 13_000, beyond: 3000 }],
        });
        await giving.dispute(org, stage, {
          ...disputed(13_000, "lost"),
          at: AFTER_AHEAD,
          id,
        });
        await expect(reversed(gift)).resolves.toEqual(
          expect.arrayContaining([
            { fund_id: org.fund, cents: 6667 },
            { fund_id: second, cents: 3333 },
          ]),
        );
      });
    });

    it.each([
      {
        kind: "refund",
        cents: 6000,
        status: "succeeded",
        outcome: "failed",
        amount: 10_000,
        held: 4000,
        first: 6000,
        second: 4000,
      },
      {
        kind: "dispute",
        cents: 4000,
        status: "needs_response",
        outcome: "won",
        amount: 8000,
        held: 6000,
        first: 4800,
        second: 3200,
      },
    ] as const)(
      "uses what came back from an earlier $kind before the opening, even when the original hold was smaller",
      async ({ kind, cents, status, outcome, amount, held, first, second }) => {
        await inTx(db, async () => {
          const org = await ready();
          const fund = await addFund(db, org);

          const { stage, gift } = await giving.posted(org, noonFromOpening(9), [
            { amount: 6000, fund: org.fund },
            { amount: 4000, fund },
          ]);

          const earlier = await giving[kind](org, stage, {
            status,
            cents,
            at: noonFromOpening(14),
          });

          const { id } = await giving.dispute(org, stage, {
            ...disputed(amount),
            at: noonFromOpening(19),
          });

          await giving[kind](org, stage, {
            status: outcome,
            cents,
            id: earlier.id,
            at: noonFromOpening(24),
          });
          await expect(recorded(stage.donation)).resolves.toContainEqual({
            amount,
            status: "open",
            gift: held,
            reserved: held,
          });

          const draft = await saved(db, org, [], {
            answers: MONTH_LATER,
          });

          const review = await packageAt(db, org, draft);
          const disputes = rowsIn(review.open_disputes);
          expect(disputes).toMatchObject([{ amount, beyond: 0 }]);
          const parts = rowsIn(disputes[0]?.parts);
          expect(parts).toHaveLength(2);
          expect(parts).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ fund_id: org.fund, amount: first }),
              expect.objectContaining({ fund_id: fund, amount: second }),
            ]),
          );

          const version = await saved(
            db,
            org,
            [
              ...holding(org.fund, first, { gift_id: gift }),
              ...holding(fund, second, { gift_id: gift }),
            ],
            { answers: MONTH_LATER },
          );

          await expect(packageAt(db, org, version)).resolves.toMatchObject({
            findings: [],
          });
          await giving.dispute(org, stage, {
            ...disputed(amount, "lost"),
            id,
            at: noonAfter(MONTH_LATER.opening_date, 4),
          });
          await expect(reversed(gift)).resolves.toEqual(
            expect.arrayContaining([
              { fund_id: org.fund, cents: first },
              { fund_id: fund, cents: second },
            ]),
          );
        });
      },
    );

    it("counts a pending refund from the day money left and still requires the final outcome", async () => {
      await inTx(db, async () => {
        const org = await ready();
        const stage = await giving.given(org, GIVEN);

        const refund = await giving.refund(org, stage, {
          ...REFUND,
          taken: true,
          status: "pending",
        });

        await giving.dispute(org, stage, disputed(12_000));
        await expect(recorded(stage.donation)).resolves.toMatchObject([
          { status: "open", gift: 6000 },
        ]);

        const lines = holding(org.fund, 6000, {
          gift_reference: stage.donation,
        });

        const version = await saved(db, org, lines);
        const review = () => packageAt(db, org, version);

        await expect(review()).resolves.toMatchObject({
          findings: [
            { reason: "gift_change_unfinished" },
            above(stage.donation, 6000),
          ],
          open_disputes: [
            { amount: 12_000, beyond: 6000, parts: [{ amount: 6000 }] },
          ],
        });
        await giving.refund(org, stage, {
          ...REFUND,
          taken: true,
          id: refund.id,
          at: FIRST_MOMENT,
        });
        await expect(review()).resolves.toMatchObject({
          findings: [above(stage.donation, 6000)],
          open_disputes: [
            { amount: 12_000, beyond: 6000, parts: [{ amount: 6000 }] },
          ],
        });
      });
    });

    it("caps the unnamed amount before the payment has a stage and agrees with its later loss", async () => {
      await inTx(db, async () => {
        const org = await ready();

        const intake = await giftIntake(db, org, {
          lines: [{ amount: 10_000, fund: org.fund }],
        });

        const pi = paymentIntent();
        await recordReference(db, intake.donationId, pi);

        const at = new Date().toISOString();

        const { id } = await giving.dispute(
          org,
          { pi },
          { ...disputed(15_000), at },
        );

        await expect(
          giving.rows(
            "SELECT id FROM public.staged_gifts WHERE donation_id = $1",
            [intake.donationId],
          ),
        ).resolves.toEqual([]);

        const version = await saved(db, org, [], {
          answers: AHEAD,
        });

        const review = await packageAt(db, org, version);
        expect(review.findings).toContainEqual(
          missing(intake.donationId, 10_000),
        );
        expect(review.open_disputes).toMatchObject([
          {
            amount: 15_000,
            beyond: 5000,
            parts: [{ fund_id: null, amount: 10_000 }],
          },
        ]);
        await pay(db, intake, pi, secondsAt(at));
        await giving.dispute(
          org,
          { pi },
          {
            ...disputed(15_000, "lost"),
            at: AFTER_AHEAD,
            id,
          },
        );
        await expect(recorded(intake.donationId)).resolves.toEqual([
          { status: "lost", amount: 15_000, gift: 10_000, reserved: 0 },
        ]);
      });
    });

    it.each([
      [
        "missing",
        "DELETE FROM public.staged_gift_allocations WHERE staged_gift_id = $1",
      ],
      [
        "incomplete",
        "UPDATE public.staged_gift_allocations SET amount = amount - 1 WHERE staged_gift_id = $1",
      ],
    ])(
      "deducts a refund and an earlier loss once when the split is %s",
      async (_label, sql) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);
          await giving.refund(org, stage, REFUND);
          await giving.dispute(org, stage, disputed(2000, "lost"));
          const { id } = await giving.dispute(org, stage, disputed(8000));
          await expect(disputesOf(org, [])).resolves.toEqual([
            missing(stage.donation, 4000, org.fund),
            above(stage.donation, 4000),
          ]);
          await giving.rows(sql, [stage.stageId]);
          await expect(disputesOf(org, [])).resolves.toEqual([
            missing(stage.donation, 4000),
            above(stage.donation, 4000),
          ]);

          const lines = holding(org.fund, 4000, {
            gift_reference: stage.donation,
          });

          await expect(listed(org, lines)).resolves.toMatchObject([
            {
              amount: 8000,
              beyond: 4000,
              parts: [{ fund_id: null, amount: 4000, carried: 4000 }],
            },
          ]);
          await expect(disputesOf(org, lines)).resolves.toEqual([
            above(stage.donation, 4000),
          ]);
          await giving.dispute(org, stage, {
            ...disputed(8000, "lost"),
            at: LATER,
            id,
          });
          await expect(recorded(stage.donation)).resolves.toMatchObject([
            { status: "lost", amount: 2000, gift: 2000 },
            { status: "lost", amount: 8000, gift: 4000 },
          ]);
        });
      },
    );

    it.each([
      [MIDNIGHT.before, 10_000],
      [MIDNIGHT.first, 6000],
    ] as const)(
      "recomputes posted cash when a refund returns at %s",
      async (at, left) => {
        await inTx(db, async () => {
          const org = await ready();
          const { stage, gift } = await giving.posted(org, GIVEN);
          await changeOfGift(db, gift, "correction_delta", 5000, GIVEN);
          const refund = await giving.refund(org, stage, REFUND);
          const { id } = await giving.dispute(org, stage, disputed(12_000));
          await giving.refund(org, stage, {
            ...REFUND,
            id: refund.id,
            status: "failed",
            at,
          });
          await expect(recorded(stage.donation)).resolves.toMatchObject([
            { status: "open", gift: 6000, reserved: 6000 },
          ]);

          const version = await saved(db, org, [], { answers: MONTH_LATER });
          const { open_disputes } = await packageAt(db, org, version);
          expect(open_disputes).toMatchObject([
            {
              amount: 12_000,
              beyond: 12_000 - left,
              parts: [{ amount: left }],
            },
          ]);
          await giving.dispute(org, stage, {
            ...disputed(12_000, "lost"),
            id,
            at: noonAfter(MONTH_LATER.opening_date, 19),
          });
          await expect(reversed(gift)).resolves.toEqual([
            { fund_id: org.fund, cents: 10_000 },
          ]);
        });
      },
    );

    it("shares one remaining payment among two disputes after a settled refund and loss", async () => {
      await inTx(db, async () => {
        const org = await ready();
        const { stage, gift } = await giving.posted(org, GIVEN);
        await changeOfGift(db, gift, "correction_delta", 5000, GIVEN);
        await giving.refund(org, stage, REFUND);
        await giving.dispute(org, stage, disputed(1000, "lost"));
        const first = await giving.dispute(org, stage, disputed(3000));
        const second = await giving.dispute(org, stage, disputed(7000));
        await expect(recorded(stage.donation)).resolves.toMatchObject([
          { status: "lost", gift: 1000 },
          { status: "open", gift: 3000 },
          { status: "open", gift: 2000 },
        ]);
        await expect(listed(org, [])).resolves.toMatchObject([
          { amount: 10_000, beyond: 5000, parts: [{ amount: 5000 }] },
        ]);
        await expect(disputesOf(org, [])).resolves.toEqual([
          missing(stage.donation, 5000, org.fund),
          above(stage.donation, 5000),
        ]);
        await giving.dispute(org, stage, {
          ...disputed(7000, "lost"),
          id: second.id,
          at: LATER,
        });
        await giving.dispute(org, stage, {
          ...disputed(3000, "lost"),
          id: first.id,
          at: LATER,
        });
        await expect(reversed(gift)).resolves.toEqual([
          { fund_id: org.fund, cents: 6000 },
        ]);
      });
    });
  },
);
