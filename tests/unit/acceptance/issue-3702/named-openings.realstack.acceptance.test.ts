import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  bookedFor,
  booksWithAnOpening,
  dayIn,
  giftOn,
  pageOf,
  refundFailed,
  refundReview,
  refunded,
  releaseRefunds,
  standingOf,
  statesIn,
  waitsFor,
} from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  posted,
  previewed,
  readEntry,
  reversing,
} from "./accounting-entries-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold } from "./dispute-books-harness";
import { bookFaults, booksOpenedWith } from "./disputes-at-the-opening-harness";
import {
  NO_WORDS_TO_A_FUND,
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
} from "./missionary-gifts-harness";
import {
  CONDITION,
  FOR_OTHERS,
  GIFTS,
  HELD,
  ON_CONDITION,
  RESTRICTED,
  RESTRICTED_ON_CONDITION,
  WITHOUT,
  conditionMet,
  entryOfGift,
  linesIn,
  named,
  openingEntryOf,
  partsOf,
  passedOn,
  refusedAs,
} from "./named-entries-harness";
import { confirmNativePolicy } from "./native-books-harness";
import {
  BANK,
  NET_ASSETS,
  RESTRICTED_NET_ASSETS,
  carried,
  kept,
} from "./openings-harness";
import {
  FOR_A_PURPOSE,
  answered,
  lineKey,
  linesOf,
  onlyLine,
  placed,
} from "./placed-gifts-harness";
import { released } from "./posted-gifts-harness";
import { WITH, centsHeld } from "./restrictions-harness";

const NONE = "not_applicable";

const CONDITIONAL_ACCOUNT = "2300";

const AGENT_ACCOUNT = "2400";

const holding =
  (number: string, cents: number) => (org: Books, gift: string) => [
    carried(BANK, org.fund, cents),
    carried(number, org.fund, -cents, { gift_id: gift }),
  ];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what the opening holds of a gift moves like any other",
  () => {
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("5: turns a conditional gift of the opening into income, on terms the person gives because nobody decided them in Core", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(
          db,
          holding(CONDITIONAL_ACCOUNT, 10_000),
        );

        const opening = await openingEntryOf(db, org);

        const parts = await partsOf(db, org, opening);

        expect(parts.map(({ fund_name: _, ...part }) => part)).toStrictEqual([
          {
            act: "condition_met",
            gift_line_id: null,
            opening_line: 2,
            reference: null,
            gift_date: dayIn(-4, 10),
            fund_id: org.fund,
            stands: 10_000,
            toward_missionary: false,
            in_kind: false,
            held_account_id: null,
            terms_known: false,
            donor_restriction: null,
            restriction_key: null,
          },
        ]);

        await expect(
          refusedAs(db, org, conditionMet([{ opening: 2, cents: 4000 }])),
        ).resolves.toStrictEqual([{ reason: "restriction_needed", line: 2 }]);

        await expect(
          refusedAs(
            db,
            org,
            conditionMet([{ opening: 2, cents: 10_001, terms: null }]),
          ),
        ).resolves.toStrictEqual([
          { reason: "more_than_stands", part: 1, amount: 10_000 },
        ]);

        await expect(
          refusedAs(
            db,
            org,
            conditionMet([
              { opening: 1, cents: 1, terms: null },
              { opening: 9, cents: 1, terms: null },
            ]),
          ),
        ).resolves.toStrictEqual([
          { reason: "gift_unknown", part: 1 },
          { reason: "gift_unknown", part: 2 },
        ]);

        const met = await named(
          db,
          org,
          conditionMet([{ opening: 2, cents: 4000, terms: null }]),
        );

        await expect(linesIn(db, met)).resolves.toStrictEqual([
          [CONDITION, org.fund, 4000, NONE, null],
          [GIFTS, org.fund, -4000, WITHOUT, null],
        ]);

        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["liability", 6000],
          ["revenue", 4000],
        ]);

        await expect(readEntry(db, org, met)).resolves.toMatchObject({
          named: {
            gifts: [
              {
                gift_id: gift.gift,
                date: dayIn(-4, 10),
                amount: 4000,
                opening_line: 2,
              },
            ],
          },
        });
      }));

    it("5: takes a refund of an opening gift from what the liability still holds, then from the income, and refuses the undo", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(
          db,
          holding(CONDITIONAL_ACCOUNT, 10_000),
        );

        await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, ON_CONDITION);

        const met = await named(
          db,
          org,
          conditionMet([{ opening: 2, cents: 4000 }], {
            entry_date: dayIn(-2, 5),
          }),
        );

        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["liability", 6000],
          ["revenue", 4000],
        ]);

        await refunded(db, org, gift, 7000, dayIn(-1, 10));
        await releaseRefunds(db, org);
        const [refund] = await bookedFor(db, gift.gift);
        expect(refund?.lines).toStrictEqual(
          expect.arrayContaining([
            [CONDITION, org.fund, -6000, NONE],
            [GIFTS, org.fund, -1000, WITHOUT],
          ]),
        );

        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["revenue", 3000],
        ]);

        const undo = await previewed(
          db,
          org,
          reversing(met, { entry_date: dayIn(-1, 20) }),
        );

        expect(undo.refusals).toStrictEqual([
          {
            reason: "income_used_since",
            entry_id: await entryOfGift(db, gift.gift, "refund"),
          },
        ]);
      }));

    it("5: tells no income below zero when a refund also takes what the opening holds as net assets", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(db, (books, id) => [
          carried(BANK, books.fund, 10_000),
          carried(CONDITIONAL_ACCOUNT, books.fund, -6000, { gift_id: id }),
          carried(NET_ASSETS, books.fund, -4000),
        ]);

        await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, ON_CONDITION);

        await named(
          db,
          org,
          conditionMet([{ opening: 2, cents: 6000 }], {
            entry_date: dayIn(-2, 5),
          }),
        );

        const back = await refunded(db, org, gift, 10_000, dayIn(-1, 10));
        await releaseRefunds(db, org);
        const [refund] = await bookedFor(db, gift.gift);
        expect(refund?.lines).toStrictEqual(
          expect.arrayContaining([
            [GIFTS, org.fund, -6000, WITHOUT],
            [GIFTS, org.fund, -4000, WITHOUT],
          ]),
        );
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([]);

        await refundFailed(db, org, gift, 10_000, dayIn(-1, 11), back);
        await releaseRefunds(db, org);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["revenue", 6000],
        ]);
      }));

    it("5: keeps the donor's terms once Core knows them, and refuses another answer", () =>
      inTx(db, async () => {
        const { org } = await booksWithAnOpening(
          db,
          holding(CONDITIONAL_ACCOUNT, 10_000),
        );

        await decided(
          db,
          org,
          org.fund,
          NO_WORDS_TO_A_FUND,
          RESTRICTED_ON_CONDITION,
        );

        await expect(
          partsOf(db, org, await openingEntryOf(db, org)),
        ).resolves.toMatchObject([
          {
            terms_known: true,
            donor_restriction: WITH,
            restriction_key: NO_WORDS_TO_A_FUND,
          },
        ]);

        await expect(
          refusedAs(
            db,
            org,
            conditionMet([{ opening: 2, cents: 4000, terms: null }]),
          ),
        ).resolves.toStrictEqual([{ reason: "terms_known", part: 1 }]);

        const met = await named(
          db,
          org,
          conditionMet([{ opening: 2, cents: 4000 }]),
        );

        await expect(linesIn(db, met)).resolves.toStrictEqual([
          [CONDITION, org.fund, 4000, NONE, null],
          [GIFTS, org.fund, -4000, WITH, NO_WORDS_TO_A_FUND],
        ]);
      }));

    it("5: never puts the income of a condition into the restriction of one placed gift, which keeps its own", () =>
      inTx(db, async () => {
        const { org } = await booksWithAnOpening(
          db,
          holding(CONDITIONAL_ACCOUNT, 10_000),
        );

        const other = await addFund(db, org, "Clean water");

        const { gift } = await placed(
          db,
          org,
          dayIn(-1, 2),
          [{ amount: 5000, fund: other }],
          [{ amount: 5000 }],
        );

        const line = await onlyLine(db, gift);
        await answered(db, org, org.fund, [lineKey(line)], {
          ...FOR_A_PURPOSE,
          support_condition: "conditional",
        });
        await released(db, org);
        await expect(
          refusedAs(
            db,
            org,
            conditionMet([{ opening: 2, cents: 5000, terms: lineKey(line) }]),
          ),
        ).resolves.toStrictEqual([{ reason: "restriction_unknown", line: 2 }]);

        const met = await named(db, org, conditionMet([{ line, cents: 5000 }]));

        await expect(linesIn(db, met)).resolves.toStrictEqual([
          [CONDITION, org.fund, 5000, NONE, null],
          [GIFTS, org.fund, -5000, WITH, lineKey(line)],
        ]);
      }));

    it("5: puts the income of a condition under the words of a line of the same gift, and never of another", () =>
      inTx(db, async () => {
        const gifts: string[] = [];

        const { org } = await booksWithAnOpening(db, async (books) => {
          const two = await placed(
            db,
            books,
            dayIn(-4, 12),
            [{ amount: 10_000 }],
            [{ amount: 4000 }, { amount: 6000 }],
          );

          const one = await placed(
            db,
            books,
            dayIn(-4, 13),
            [{ amount: 3000, fund: await addFund(db, books, "Clean water") }],
            [{ amount: 3000 }],
          );

          gifts.push(two.gift, one.gift);

          return [
            carried(BANK, books.fund, 13_000),
            carried(CONDITIONAL_ACCOUNT, books.fund, -10_000, {
              gift_id: two.gift,
            }),
            carried(CONDITIONAL_ACCOUNT, books.fund, -3000, {
              gift_id: await pageOf(db, one.gift),
            }),
          ];
        });

        const [two = "", one = ""] = gifts;

        const [first = "", second = ""] = (await linesOf(db, two)).map(
          ({ id }) => lineKey(id),
        );

        const theirs = lineKey(await onlyLine(db, one));
        await answered(db, org, org.fund, [first, second, theirs], {
          ...FOR_A_PURPOSE,
          support_condition: "conditional",
        });

        const parts = await partsOf(db, org, await openingEntryOf(db, org));

        expect(parts).toMatchObject([
          {
            opening_line: 2,
            terms_known: false,
            restriction_key: null,
          },
          {
            opening_line: 3,
            terms_known: true,
            restriction_key: theirs,
          },
        ]);
        await expect(
          refusedAs(
            db,
            org,
            conditionMet([
              { opening: 3, cents: 3000 },
              { opening: 2, cents: 4000, terms: theirs },
            ]),
          ),
        ).resolves.toStrictEqual([{ reason: "restriction_unknown", line: 4 }]);

        const met = await named(
          db,
          org,
          conditionMet([
            { opening: 3, cents: 3000 },
            { opening: 2, cents: 4000, terms: first },
          ]),
        );

        await expect(linesIn(db, met)).resolves.toStrictEqual([
          [CONDITION, org.fund, 3000, NONE, null],
          [GIFTS, org.fund, -3000, WITH, theirs],
          [CONDITION, org.fund, 4000, NONE, null],
          [GIFTS, org.fund, -4000, WITH, first],
        ]);
      }));

    it("5: refuses the words of an unconditional line when the opening holds another line of that gift", () =>
      inTx(db, async () => {
        const { org, gift } = await booksOpenedWith(db, async (books) => {
          const made = await placed(
            db,
            books,
            dayIn(-4, 12),
            [{ amount: 10_000 }],
            [{ amount: 6000 }, { amount: 4000 }],
          );

          return {
            gift: made.gift,
            lines: [
              carried(BANK, books.fund, 10_000),
              carried(NET_ASSETS, books.fund, -6000),
              carried(CONDITIONAL_ACCOUNT, books.fund, -4000, {
                gift_id: made.gift,
              }),
            ],
          };
        });

        const [first = "", second = ""] = (await linesOf(db, gift)).map(
          ({ id }) => lineKey(id),
        );

        await answered(db, org, org.fund, [first], {
          ...FOR_A_PURPOSE,
          support_condition: "conditional",
        });
        await answered(
          db,
          org,
          org.fund,
          { keys: [first], version: 1 },
          FOR_A_PURPOSE,
        );
        await expect(
          partsOf(db, org, await openingEntryOf(db, org)),
        ).resolves.toMatchObject([{ opening_line: 3, terms_known: false }]);
        await expect(
          refusedAs(
            db,
            org,
            conditionMet([{ opening: 3, cents: 4000, terms: first }]),
          ),
        ).resolves.toStrictEqual([{ reason: "restriction_unknown", line: 2 }]);

        await answered(db, org, org.fund, [second], {
          ...FOR_A_PURPOSE,
          support_condition: "conditional",
        });

        const met = await named(
          db,
          org,
          conditionMet([{ opening: 3, cents: 4000 }]),
        );

        await expect(linesIn(db, met)).resolves.toStrictEqual([
          [CONDITION, org.fund, 4000, NONE, null],
          [GIFTS, org.fund, -4000, WITH, second],
        ]);
        await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
      }));

    it("5: knows the words of a line toward a missionary as words of the same gift", () =>
      inTx(db, async () => {
        const { org, gift } = await booksOpenedWith(
          db,
          async (books) => {
            const ada = await addMissionary(db, books, "Ada Field");
            await assigned(db, books, { [ada]: books.fund });

            const made = await placed(
              db,
              books,
              dayIn(-4, 12),
              [{ amount: 5000 }],
              [{ amount: 2000 }, { amount: 3000, missionary: ada }],
            );

            return {
              gift: made.gift,
              lines: [
                carried(BANK, books.fund, 5000),
                carried(CONDITIONAL_ACCOUNT, books.fund, -5000, {
                  gift_id: made.gift,
                }),
              ],
            };
          },
          { mapped: true },
        );

        const [first = "", second = ""] = (await linesOf(db, gift)).map(
          ({ id }) => lineKey(id),
        );

        const towardAda = `missionary:${second}`;
        await answered(db, org, org.fund, [first, towardAda], {
          ...FOR_A_PURPOSE,
          support_condition: "conditional",
        });

        const met = await named(
          db,
          org,
          conditionMet([{ opening: 2, cents: 3000, terms: towardAda }]),
        );

        await expect(linesIn(db, met)).resolves.toStrictEqual([
          [CONDITION, org.fund, 3000, NONE, null],
          [GIFTS, org.fund, -3000, WITH, towardAda],
        ]);
      }));

    it("5: keeps each opening balance with its own Fund and names only unambiguous terms", () =>
      inTx(db, async () => {
        let gift = "";
        let water = "";

        const { org } = await booksWithAnOpening(db, async (books) => {
          water = await addFund(db, books, "Clean water");

          ({ gift } = await placed(
            db,
            books,
            dayIn(-4, 12),
            [{ amount: 12_000 }],
            [{ amount: 4000 }, { amount: 6000 }, { amount: 2000, fund: water }],
          ));

          return [
            carried(BANK, books.fund, 10_000),
            carried(CONDITIONAL_ACCOUNT, books.fund, -10_000, {
              gift_id: gift,
            }),
            carried(BANK, water, 2000),
            carried(CONDITIONAL_ACCOUNT, water, -2000, { gift_id: gift }),
          ];
        });

        const [first = "", second = "", other = ""] = (
          await linesOf(db, gift)
        ).map(({ id }) => lineKey(id));

        const conditional = {
          ...FOR_A_PURPOSE,
          support_condition: "conditional",
        };

        await answered(db, org, org.fund, [first, second], conditional);
        await answered(db, org, water, [other], conditional);

        const parts = await partsOf(db, org, await openingEntryOf(db, org));

        expect(
          parts.map(({ fund_id, restriction_key, stands }) => [
            fund_id,
            restriction_key,
            stands,
          ]),
        ).toStrictEqual([
          [org.fund, null, 10_000],
          [water, other, 2000],
        ]);
      }));

    it("5: may put the income of a condition into the restriction of gifts toward missionaries", () =>
      inTx(db, async () => {
        const { org } = await booksWithAnOpening(
          db,
          holding(CONDITIONAL_ACCOUNT, 10_000),
        );

        const ada = await addMissionary(db, org, "Ada Field");
        await assigned(db, org, { [ada]: org.fund });
        await giftOn(db, org, dayIn(-1, 3), [
          { amount: 5000, missionary: ada },
        ]);
        await decided(db, org, org.fund, NO_WORDS_TO_MISSIONARIES, RESTRICTED);

        const met = await named(
          db,
          org,
          conditionMet([
            { opening: 2, cents: 4000, terms: NO_WORDS_TO_MISSIONARIES },
          ]),
        );

        await expect(linesIn(db, met)).resolves.toStrictEqual([
          [CONDITION, org.fund, 4000, NONE, null],
          [GIFTS, org.fund, -4000, WITH, NO_WORDS_TO_MISSIONARIES],
        ]);
      }));

    it("5: takes a refund from the restriction of a met condition and holds a refund above it", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(db, (books, id) => [
          carried(BANK, books.fund, 10_000),
          carried(CONDITIONAL_ACCOUNT, books.fund, -6000, { gift_id: id }),
          carried(NET_ASSETS, books.fund, -4000),
        ]);

        await decided(
          db,
          org,
          org.fund,
          NO_WORDS_TO_A_FUND,
          RESTRICTED_ON_CONDITION,
        );

        const met = await named(
          db,
          org,
          conditionMet([{ opening: 2, cents: 6000 }], {
            entry_date: dayIn(-2, 5),
          }),
        );

        const wells = { fund: org.fund, key: NO_WORDS_TO_A_FUND };
        const back = await refunded(db, org, gift, 2000, dayIn(-1, 10));
        await releaseRefunds(db, org);
        const [refund] = await bookedFor(db, gift.gift);
        expect(refund?.lines).toContainEqual([GIFTS, org.fund, -2000, WITH]);
        await expect(centsHeld(db, org, wells)).resolves.toBe(4000);

        const undo = await previewed(
          db,
          org,
          reversing(met, { entry_date: dayIn(-1, 20) }),
        );

        expect(undo.refusals).toMatchObject([
          { reason: "restriction_short", amount: 4000 },
          { reason: "income_used_since" },
        ]);

        await refundFailed(db, org, gift, 2000, dayIn(-1, 11), back);
        await releaseRefunds(db, org);
        await expect(centsHeld(db, org, wells)).resolves.toBe(6000);
        await refunded(db, org, gift, 6001, dayIn(-1, 12));
        expect(statesIn(await refundReview(db, org))).toStrictEqual(
          waitsFor("opening_restriction_unknown"),
        );
        await expect(centsHeld(db, org, wells)).resolves.toBe(6000);
      }));

    it("5: takes a lost dispute out of the same restriction, and gives it back there when it is won after all", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(
          db,
          holding(CONDITIONAL_ACCOUNT, 10_000),
        );

        await decided(
          db,
          org,
          org.fund,
          NO_WORDS_TO_A_FUND,
          RESTRICTED_ON_CONDITION,
        );

        await named(
          db,
          org,
          conditionMet([{ opening: 2, cents: 10_000 }], {
            entry_date: dayIn(-2, 5),
          }),
        );

        await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        const wells = { fund: org.fund, key: NO_WORDS_TO_A_FUND };

        const id = await disputeTold(db, org, gift, {
          status: "needs_response",
          cents: 3000,
          on: dayIn(-1, 5),
        });

        await releaseRefunds(db, org);
        await expect(centsHeld(db, org, wells)).resolves.toBe(10_000);

        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 3000,
          on: dayIn(-1, 10),
          id,
        });

        await releaseRefunds(db, org);
        await expect(centsHeld(db, org, wells)).resolves.toBe(7000);

        await disputeTold(db, org, gift, {
          status: "won",
          cents: 3000,
          on: dayIn(-1, 15),
          id,
        });

        await releaseRefunds(db, org);
        await expect(centsHeld(db, org, wells)).resolves.toBe(10_000);
        await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
      }));

    it("5: holds a refund of a gift whose met condition brought both restricted and other income", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(
          db,
          holding(CONDITIONAL_ACCOUNT, 10_000),
        );

        await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, RESTRICTED);

        for (const [day, terms] of [
          [5, NO_WORDS_TO_A_FUND],
          [6, null],
        ] as const) {
          await named(
            db,
            org,
            conditionMet([{ opening: 2, cents: 3000, terms }], {
              entry_date: dayIn(-2, day),
            }),
          );
        }

        await refunded(db, org, gift, 5000, dayIn(-1, 10));

        expect(statesIn(await refundReview(db, org))).toStrictEqual(
          waitsFor("opening_restriction_unknown"),
        );
      }));

    it("5: holds the loss until the opening restriction is known and the win until the loss is booked", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(
          db,
          holding(CONDITIONAL_ACCOUNT, 10_000),
        );

        await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, RESTRICTED);

        for (const terms of [NO_WORDS_TO_A_FUND, null]) {
          await named(
            db,
            org,
            conditionMet([{ opening: 2, cents: 5000, terms }], {
              entry_date: dayIn(-2, 5),
            }),
          );
        }

        const told = { cents: 3000, on: dayIn(-1, 5) };

        const id = await disputeTold(db, org, gift, {
          ...told,
          status: "needs_response",
        });

        await releaseRefunds(db, org);

        for (const status of ["lost", "won"] as const) {
          await disputeTold(db, org, gift, { ...told, status, id });
        }

        expect(statesIn(await refundReview(db, org))).toStrictEqual([
          ["dispute_lost", "waits", "opening_restriction_unknown", null],
          ["dispute_won_after_loss", "waits", "dispute_step_first", null],
        ]);
      }));

    it("5: counts what came back before the next refund of the same review takes it", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(
          db,
          holding(CONDITIONAL_ACCOUNT, 10_000),
        );

        await expect(bookFaults(db, org)).resolves.toStrictEqual([]);

        await decided(
          db,
          org,
          org.fund,
          NO_WORDS_TO_A_FUND,
          RESTRICTED_ON_CONDITION,
        );

        await named(
          db,
          org,
          conditionMet([{ opening: 2, cents: 10_000 }], {
            entry_date: dayIn(-2, 5),
          }),
        );

        const wells = { fund: org.fund, key: NO_WORDS_TO_A_FUND };
        const back = await refunded(db, org, gift, 6000, dayIn(-1, 10));
        await releaseRefunds(db, org);
        await refundFailed(db, org, gift, 6000, dayIn(-1, 11), back);
        await refunded(db, org, gift, 5000, dayIn(-1, 12));

        expect(statesIn(await refundReview(db, org))).toStrictEqual([
          ["refund_returned", "in", null, dayIn(-1, 11)],
          ["refund", "in", null, dayIn(-1, 12)],
        ]);

        await releaseRefunds(db, org);
        await expect(centsHeld(db, org, wells)).resolves.toBe(5000);
        await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
      }));

    it("5: books a dispute that was lost and then won together against the same opening restriction", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(
          db,
          holding(CONDITIONAL_ACCOUNT, 10_000),
        );

        await expect(bookFaults(db, org)).resolves.toStrictEqual([]);

        await decided(
          db,
          org,
          org.fund,
          NO_WORDS_TO_A_FUND,
          RESTRICTED_ON_CONDITION,
        );

        const met = async (cents: number, day: number) =>
          await named(
            db,
            org,
            conditionMet([{ opening: 2, cents }], {
              entry_date: dayIn(-2, day),
            }),
          );

        const wells = { fund: org.fund, key: NO_WORDS_TO_A_FUND };
        await met(10_000, 5);

        const id = await disputeTold(db, org, gift, {
          status: "needs_response",
          cents: 3000,
          on: dayIn(-1, 5),
        });

        await releaseRefunds(db, org);

        for (const [status, day] of [
          ["lost", 10],
          ["won", 12],
        ] as const) {
          await disputeTold(db, org, gift, {
            status,
            cents: 3000,
            on: dayIn(-1, day),
            id,
          });
        }

        expect(statesIn(await refundReview(db, org))).toStrictEqual([
          ["dispute_lost", "in", null, dayIn(-1, 10)],
          ["dispute_won_after_loss", "in", null, dayIn(-1, 12)],
        ]);

        await releaseRefunds(db, org);
        await expect(centsHeld(db, org, wells)).resolves.toBe(10_000);
        await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
      }));

    it("5: holds a refund when the current terms differ from the restriction the person named", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(
          db,
          async (books, id) => [
            carried(BANK, books.fund, 15_000),
            carried(CONDITIONAL_ACCOUNT, books.fund, -10_000, { gift_id: id }),
            carried(RESTRICTED_NET_ASSETS, books.fund, -5000, {
              purpose: "Emergency food",
              perpetual: false,
              file_id: await kept(db, books),
            }),
          ],
        );

        await named(
          db,
          org,
          conditionMet([{ opening: 2, cents: 10_000, terms: "opening:3" }], {
            entry_date: dayIn(-2, 5),
          }),
        );

        await decided(
          db,
          org,
          org.fund,
          NO_WORDS_TO_A_FUND,
          RESTRICTED_ON_CONDITION,
        );

        const food = { fund: org.fund, key: "opening:3" };
        await expect(centsHeld(db, org, food)).resolves.toBe(15_000);
        await refunded(db, org, gift, 2000, dayIn(-1, 10));
        expect(statesIn(await refundReview(db, org))).toStrictEqual(
          waitsFor("opening_restriction_unknown"),
        );
        await expect(centsHeld(db, org, food)).resolves.toBe(15_000);
      }));

    it("5: holds a refund of an opening gift whose money was passed on", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(
          db,
          holding(AGENT_ACCOUNT, 10_000),
        );

        await confirmNativePolicy(db, org, {
          gifts_held_as_agent: "accepted_terms_decide",
        });

        await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, FOR_OTHERS);
        const bank = await accountFor(db, org, "bank");

        await named(
          db,
          org,
          passedOn(bank, [{ opening: 2, cents: 10_000 }], {
            entry_date: dayIn(-2, 5),
          }),
        );

        await refunded(db, org, gift, 10_000, dayIn(-1, 10));

        expect(statesIn(await refundReview(db, org))).toStrictEqual(
          waitsFor("nothing_left"),
        );
      }));

    it("5: passes on money the opening holds for others, by its reference alone, and gives it back by an undo", () =>
      inTx(db, async () => {
        const { org } = await booksWithAnOpening(db, ({ fund }) => [
          carried(BANK, fund, 20_000),
          carried(AGENT_ACCOUNT, fund, -20_000, {
            gift_reference: "Gift A0 of the old books",
          }),
        ]);

        const bank = await accountFor(db, org, "bank");
        const all = passedOn(bank, [{ opening: 2, cents: 20_000 }]);
        const paid = await named(db, org, all);

        await expect(linesIn(db, paid)).resolves.toStrictEqual([
          [HELD, org.fund, 20_000, NONE, null],
          ["bank", org.fund, -20_000, NONE, null],
        ]);

        await expect(
          refusedAs(db, org, passedOn(bank, [{ opening: 2, cents: 1 }])),
        ).resolves.toStrictEqual([{ reason: "nothing_stands", part: 1 }]);

        await expect(readEntry(db, org, paid)).resolves.toMatchObject({
          named: {
            act: "agent_money_passed_on",
            gifts: [
              {
                gift_id: null,
                reference: "Gift A0 of the old books",
                amount: 20_000,
              },
            ],
          },
        });

        await posted(db, org, reversing(paid, { entry_date: dayIn(-1, 20) }));

        await expect(
          refusedAs(db, org, { ...all, entry_date: dayIn(-1, 21) }),
        ).resolves.toStrictEqual([]);
      }));
  },
);
