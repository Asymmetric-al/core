import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import { NEXT_OPENING, OPENING } from "./native-books-answers";
import {
  APPLIED,
  CHANGED,
  FIRST_MOMENT,
  GIVEN,
  LAST_MOMENT_BEFORE,
  disputed,
  midnightOf,
  noonAfter,
  noonFromOpening,
  OWED,
} from "./openings-disputes-harness";
import {
  NET_ASSETS,
  carried,
  changeOfGift,
  packageAt,
  saved,
  secondsAt,
} from "./openings-harness";
import {
  PAID,
  REFUND,
  RETURNED,
  disputeCashKit,
} from "./openings-dispute-cash-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: money left for a dispute at the opening",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      giving,
      ready,
      listed,
      disputesOf,
      missing,
      holding,
      opening,
      above,
    } = disputeCashKit(db);

    const aboveGift = (reference: string, left: number) =>
      left === 10_000 ? [] : [above(reference, 10_000 - left)];

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    describe("entries written before the decision date", () => {
      const { before: justBefore, first: midnight } = midnightOf(NEXT_OPENING);
      const nextDay = noonAfter(NEXT_OPENING, 1);

      async function postedGift() {
        const org = await ready();
        const { gift, stage } = await giving.posted(org, GIVEN);

        async function balances() {
          await giving.rows(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );

          return await giving.rows(
            `SELECT g.amount::int AS line,
                    private.accounting_dispute_cash($1, $2, day, $5)::int AS cash
               FROM unnest(ARRAY[$3::date, $3::date + 1, $3::date + 2]) AS day
              CROSS JOIN LATERAL private.accounting_gifts_left($1, $2, day, ARRAY[$4]::uuid[]) AS g
              ORDER BY day`,
            [org.tenant, org.entity, NEXT_OPENING, gift, stage.donation],
          );
        }

        return { org, stage, gift, balances };
      }

      it.each([
        [nextDay, 6000, 6000],
        [midnight, 6000, 10_000],
        [justBefore, 10_000, 10_000],
      ] as const)(
        "restores the posted balance after the win at %s",
        async (at, openingBalance, nextBalance) => {
          await inTx(db, async () => {
            const { org, stage, balances } = await postedGift();

            const loss = await giving.dispute(org, stage, {
              ...disputed(4000, "lost"),
              at: noonAfter(NEXT_OPENING, -12),
            });

            expect(loss).toMatchObject(APPLIED);
            await expect(
              giving.dispute(org, stage, {
                ...disputed(4000, "won"),
                id: loss.id,
                at,
              }),
            ).resolves.toMatchObject(APPLIED);
            await expect(
              giving.dispute(org, stage, {
                ...disputed(10_000),
                at: noonAfter(NEXT_OPENING, -5),
              }),
            ).resolves.toMatchObject(APPLIED);
            await expect.soft(balances()).resolves.toEqual([
              { line: openingBalance, cash: openingBalance },
              { line: nextBalance, cash: nextBalance },
              { line: 10_000, cash: 10_000 },
            ]);

            const preparation = await saved(db, org, [], {
              answers: { opening_date: NEXT_OPENING },
            });

            await expect(
              packageAt(db, org, preparation),
            ).resolves.toMatchObject({
              gifts_before: [{ amount: openingBalance }],
              open_disputes: [
                {
                  amount: 10_000,
                  beyond: 10_000 - openingBalance,
                  parts: [{ fund_id: org.fund, amount: openingBalance }],
                },
              ],
            });
          });
        },
      );

      it("deducts a posted loss only after its decision at local midnight", async () => {
        await inTx(db, async () => {
          const { org, stage, balances } = await postedGift();

          await expect(
            giving.dispute(org, stage, {
              ...disputed(4000, "lost"),
              at: midnight,
            }),
          ).resolves.toMatchObject(APPLIED);
          await expect(balances()).resolves.toEqual([
            { line: 10_000, cash: 10_000 },
            { line: 6000, cash: 6000 },
            { line: 6000, cash: 6000 },
          ]);
        });
      });

      it("uses the write date for dispute entries without matching evidence", async () => {
        await inTx(db, async () => {
          const { gift, balances } = await postedGift();

          await changeOfGift(db, gift, "dispute_reversal", -4000, justBefore);
          await changeOfGift(db, gift, "dispute_reinstatement", 4000, nextDay);
          await expect(balances()).resolves.toEqual([
            { line: 6000, cash: 6000 },
            { line: 6000, cash: 6000 },
            { line: 10_000, cash: 10_000 },
          ]);
        });
      });

      it("still counts a posted refund by its earlier write date", async () => {
        await inTx(db, async () => {
          const { org, stage, gift, balances } = await postedGift();

          await expect(
            giving.refund(org, stage, { ...REFUND, at: nextDay }),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            giving.rows(
              `SELECT private.gift_change_happened_at(e) = e.effective_at AS at_write
                 FROM public.posted_gift_entries AS e
                WHERE e.tenant_id = $1 AND e.posted_gift_id = $2`,
              [org.tenant, gift],
            ),
          ).resolves.toEqual([{ at_write: true }]);
          await expect(balances()).resolves.toEqual([
            { line: 6000, cash: 6000 },
            { line: 6000, cash: 6000 },
            { line: 6000, cash: 6000 },
          ]);
        });
      });
    });

    it.each([
      ["after the win", 6000],
      ["between decisions", 6000],
      ["before the loss", 6000],
      ["between two disputes", 2000],
    ] as const)(
      "counts each loss once at the opening when the gift posts %s",
      async (when, left) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);

          async function post() {
            await giving.clearHolds(org.admin, stage.stageId);
            await giving.approve(stage);
          }

          async function loseThenWin() {
            const loss = await giving.dispute(org, stage, {
              ...disputed(4000, "lost"),
              at: noonFromOpening(-17),
            });

            expect(loss).toMatchObject(APPLIED);

            if (when === "between decisions") {
              await post();
            }

            await expect(
              giving.dispute(org, stage, {
                ...disputed(4000, "won"),
                id: loss.id,
                at: PAID,
              }),
            ).resolves.toMatchObject(APPLIED);
          }

          if (when === "before the loss") {
            await post();
          }

          await loseThenWin();

          if (when === "after the win" || when === "between two disputes") {
            await post();
          }

          if (when === "between two disputes") {
            await loseThenWin();
          }

          await expect(
            giving.rows(
              `SELECT e.entry_kind, e.amount_delta_cents::int AS cents
                 FROM public.posted_gifts g JOIN public.posted_gift_entries e
                   ON e.tenant_id = g.tenant_id AND e.posted_gift_id = g.id
                WHERE g.tenant_id = $1 AND g.donation_id = $2 ORDER BY cents`,
              [org.tenant, stage.donation],
            ),
          ).resolves.toEqual(
            when === "after the win"
              ? []
              : [
                  { entry_kind: "dispute_reversal", cents: -4000 },
                  { entry_kind: "dispute_reinstatement", cents: 4000 },
                ],
          );
          await expect(
            giving.dispute(org, stage, {
              ...disputed(10_000),
              at: noonFromOpening(-12),
            }),
          ).resolves.toMatchObject(APPLIED);

          await giving.rows(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );
          await expect
            .soft(
              giving.rows(
                `SELECT d.share::int AS cents
                   FROM unnest(ARRAY[$3::date, $3::date + 1, $3::date + 2]) AS day
                  CROSS JOIN LATERAL private.native_package_disputes(
                    $1, $2, jsonb_build_object('opening_date', day, 'package', '{"lines":[]}'::jsonb)
                  ) AS d
                  WHERE d.reference = $4 ORDER BY day`,
                [org.tenant, org.entity, OPENING, stage.donation],
              ),
            )
            .resolves.toEqual([
              { cents: left },
              { cents: left },
              { cents: 10_000 },
            ]);
          await expect.soft(listed(org, [])).resolves.toMatchObject([
            {
              amount: 10_000,
              beyond: 10_000 - left,
              parts: [{ fund_id: org.fund, amount: left }],
            },
          ]);
          await expect
            .soft(disputesOf(org, []))
            .resolves.toEqual([
              missing(stage.donation, left, org.fund),
              ...aboveGift(stage.donation, left),
            ]);
          const name = { gift_reference: stage.donation };
          await saved(
            db,
            org,
            [
              ...holding(org.fund, left, name),
              carried(OWED, org.fund, 10_000 - left, name),
              carried(NET_ASSETS, org.fund, left - 10_000),
            ],
            { attested: true },
          );
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      },
    );

    it.each([
      ["stale", 4000, "applied", false],
      ["mismatched", 3999, "needs_review", false],
      ["stale", 4000, "applied", true],
      ["mismatched", 3999, "needs_review", true],
    ] as const)(
      "does not turn a plain win into a staged loss on a %s report of %i (%s, posted: %s)",
      async (_kind, amount, outcome, posted) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);

          const win = await giving.dispute(org, stage, {
            ...disputed(4000, "won"),
            at: PAID,
          });

          expect(win).toMatchObject(APPLIED);

          if (posted) {
            await giving.clearHolds(org.admin, stage.stageId);
            await giving.approve(stage);
          }

          await expect(
            giving.dispute(org, stage, disputed(10_000)),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            giving.dispute(org, stage, {
              ...disputed(amount, "lost"),
              id: win.id,
            }),
          ).resolves.toMatchObject({ outcome });
          await expect(listed(org, [])).resolves.toMatchObject([
            { amount: 10_000, beyond: 0, parts: [{ amount: 10_000 }] },
          ]);
        });
      },
    );

    it("checks the entered organization and the gift's Legal Entity before answering", async () => {
      await inTx(db, async () => {
        const org = await ready();
        const other = await ready();
        const { donation } = await giving.given(org, GIVEN);
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const cash = (tenant: string, entity: string) =>
          db.query(
            "SELECT private.accounting_dispute_cash($1, $2, $3, $4)::int AS cents",
            [tenant, entity, OPENING, donation],
          );

        await expect(cash(org.tenant, org.entity)).resolves.toMatchObject({
          rows: [{ cents: 10_000 }],
        });
        await expect(cash(org.tenant, other.entity)).resolves.toMatchObject({
          rows: [{ cents: 0 }],
        });
        await expect(cash(other.tenant, other.entity)).rejects.toThrow(
          "accounting_dispute_cash: another organization is entered",
        );
      });
    });

    it("keeps an undated intake refund out of the allocation without counting an identified later refund twice", async () => {
      await inTx(db, async () => {
        const org = await ready();
        const { stage } = await giving.posted(org, GIVEN);
        await giving.dispute(org, stage, disputed(8000));
        await expect(
          giving.refund(org, stage, {
            ...REFUND,
            cents: 2000,
            at: FIRST_MOMENT,
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await giving.rows(
          "UPDATE public.donations SET refund_amount = 5000 WHERE id = $1",
          [stage.donation],
        );
        await expect(listed(org, [])).resolves.toMatchObject([
          { amount: 8000, beyond: 1000, parts: [{ amount: 7000 }] },
        ]);
      });
    });

    it.each([
      ["a different currency", { currency: "eur" }, "needs_review", 10_000],
      ["a different amount", { cents: 3000 }, "needs_review", 10_000],
      ["another payment", {}, "needs_review", 10_000],
      ["an unprocessed message", { worked: false }, null, 10_000],
      ["an accepted earlier success", {}, "applied", 6000],
    ] as const)(
      "dates a staged refund by accepted evidence despite the same refund ID on %s",
      async (kind, change, outcome, left) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);

          const { id } = await giving.refund(org, stage, {
            ...REFUND,
            at: PAID,
          });

          await expect(
            giving.refund(org, stage, {
              ...REFUND,
              id,
              status: "failed",
              at: RETURNED,
            }),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(
            giving.dispute(org, stage, {
              ...disputed(10_000),
              at: noonFromOpening(-12),
            }),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(listed(org, [])).resolves.toMatchObject([
            { amount: 10_000, beyond: 0, parts: [{ amount: 10_000 }] },
          ]);

          const payment =
            kind === "another payment" ? await giving.given(org, GIVEN) : stage;

          await expect(
            giving.refund(org, payment, {
              ...REFUND,
              id,
              at: noonFromOpening(-3),
              ...change,
            }),
          ).resolves.toMatchObject({ outcome });
          await expect(listed(org, [])).resolves.toMatchObject([
            {
              amount: 10_000,
              beyond: 10_000 - left,
              parts: [{ amount: left }],
            },
          ]);
          await expect(disputesOf(org, [])).resolves.toEqual([
            missing(stage.donation, left, org.fund),
            ...aboveGift(stage.donation, left),
          ]);
        });
      },
    );

    it.each([
      ["staged", false],
      ["posted", true],
    ] as const)(
      "keeps a %s debit when a rejected failure predates the actual return at midnight",
      async (_kind, posted) => {
        await inTx(db, async () => {
          const org = await ready();

          const stage = posted
            ? (await giving.posted(org, GIVEN)).stage
            : await giving.given(org, GIVEN);

          const { id } = await giving.refund(org, stage, REFUND);
          const failure = { ...REFUND, id, status: "failed", at: FIRST_MOMENT };
          await expect(
            giving.refund(org, stage, failure),
          ).resolves.toMatchObject({
            outcome: "applied",
          });
          await giving.dispute(org, stage, disputed(10_000));
          await expect(
            giving.refund(org, stage, {
              ...failure,
              at: LAST_MOMENT_BEFORE,
              cents: 3999,
            }),
          ).resolves.toMatchObject({ outcome: "needs_review" });
          await expect(listed(org, [])).resolves.toMatchObject([
            { amount: 10_000, beyond: 4000, parts: [{ amount: 6000 }] },
          ]);
        });
      },
    );

    it.each([
      ["pending", 10_000],
      ["succeeded", 6000],
    ] as const)(
      "uses only the accepted %s item when a charge list also contains a rejected success",
      async (status, left) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);

          const refund = {
            id: "re_listed",
            object: "refund",
            amount: REFUND.cents,
            currency: "usd",
            status,
          };

          const event = await storeEvent(db, org, {
            type: "charge.refunded",
            created: secondsAt(LAST_MOMENT_BEFORE),
            payload: (base) => ({
              ...base,
              data: {
                object: {
                  object: "charge",
                  id: "ch_listed",
                  payment_intent: stage.pi,
                  amount_refunded: REFUND.cents,
                  currency: "usd",
                  refunds: {
                    data: [
                      refund,
                      { ...refund, currency: "eur", status: "succeeded" },
                    ],
                    has_more: false,
                  },
                },
              },
            }),
          });

          await expect(giving.workedOff("refund", event.id)).resolves.toBe(
            "needs_review",
          );
          await expect(
            giving.refund(org, stage, {
              ...REFUND,
              id: refund.id,
              status: "failed",
              at: RETURNED,
            }),
          ).resolves.toMatchObject({ outcome: "applied" });
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );
          await expect(
            db.query(
              "SELECT private.accounting_dispute_cash($1, $2, $3, $4)::int AS cents",
              [org.tenant, org.entity, OPENING, stage.donation],
            ),
          ).resolves.toMatchObject({ rows: [{ cents: left }] });
        });
      },
    );

    it.each([
      [LAST_MOMENT_BEFORE, 10_000],
      [FIRST_MOMENT, 6000],
    ] as const)(
      "uses the day the staged refund came back (%s), even when the dispute message arrived last",
      async (at, left) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);
          const { id } = await giving.refund(org, stage, REFUND);
          await expect(
            giving.refund(org, stage, { ...REFUND, status: "failed", at, id }),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(
            giving.dispute(org, stage, disputed(10_000)),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(listed(org, [])).resolves.toMatchObject([
            {
              amount: 10_000,
              beyond: 10_000 - left,
              parts: [{ amount: left }],
            },
          ]);
          await expect(disputesOf(org, [])).resolves.toEqual([
            missing(stage.donation, left, org.fund),
            ...aboveGift(stage.donation, left),
          ]);

          const lines = holding(org.fund, left, {
            gift_reference: stage.donation,
          });

          await expect(disputesOf(org, lines)).resolves.toEqual(
            aboveGift(stage.donation, left),
          );
        });
      },
    );
  },
);
