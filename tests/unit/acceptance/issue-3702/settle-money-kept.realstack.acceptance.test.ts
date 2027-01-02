import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { giftOn } from "../issue-1091/refunds-harness";
import { readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold } from "./dispute-books-harness";
import {
  AGAIN,
  BACK,
  atTheEndOf,
  chargeOf,
  disputeMoved,
  linkedChecking,
  money,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releaseAll,
  waitsIn,
} from "./payouts-harness";
import { UNLISTED, notPosted, nowPosted } from "./payouts-undone-harness";
import { leftUnexplained } from "./processor-money-harness";
import {
  BOTH_HALVES,
  GIVEN,
  GONE,
  OUT,
  REFUND,
  WON,
  WON_AFTER_ALL,
  bookedByHand,
  bothHalvesBooked,
  bothMonths,
  nothingIsOpen,
  outBeforeItWentBack,
  takenOutAgain,
} from "./settle-money-brought-back-harness";
import type { Way } from "./settle-money-brought-back-harness";
import {
  bookedAsCost,
  confirming,
  decidedBy,
  goingTo,
  onlyMoney,
  settledIn,
  settledMoney,
  takingMoneyBack,
  waitingMoney,
} from "./settle-money-harness";

const WAYS = [REFUND, WON, WON_AFTER_ALL];

const LISTED = { how: "with a list", over: {} };

const SWEPT = { how: "without a list", over: UNLISTED };

type List = typeof LISTED | typeof SWEPT;

const THE_LOSS = "the loss";

const BOTH = "both halves";

const NOTHING_NOW = "nothing that stands";

type Hands = typeof THE_LOSS | typeof BOTH | typeof NOTHING_NOW;

const KEPT = WAYS.flatMap((way) => [
  { ...way, ...SWEPT, hands: THE_LOSS, states: ["stands"] } as const,
  {
    ...way,
    ...LISTED,
    hands: BOTH,
    states: ["returned", "came_back"],
  } as const,
]);

describe.skipIf(!ADMIN_URL && !IN_MIGRATE_JOB)(
  "#3702 books in Asym: what a person booked before the gift was posted",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    beforeEach(async () => {
      await db.query("BEGIN");
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function takenByAPayout(
      taken: Way,
      hands: Hands,
      { over }: List = LISTED,
    ) {
      const { org, water, meals } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const late = await notPosted(db, org, meals, 3000, GIVEN);
      const other = await notPosted(db, org, water, 5000, GIVEN);
      const way = await taken(db, org, late, 3000);

      const all = [
        chargeOf(other, GIVEN, 5000, 0, 1),
        chargeOf(late, GIVEN, 3000, 0, 1),
        way.gone,
      ];

      await processor.counts(...all);
      await processor.pays(
        paidOn(OUT, OUT, 5000, over),
        over === LISTED.over ? all : [],
      );
      await linkedChecking(db, org);
      const back = await way.comesBack();
      await processor.counts(back);

      if (hands === BOTH) {
        await bothHalvesBooked(db, org, meals);
      } else {
        const [gone] = await decidedBy(db, org);
        const money_id = readText(gone?.money_id);
        await bookedAsCost(db, org, meals, money_id);

        if (hands === NOTHING_NOW) {
          await settledMoney(db, org, takingMoneyBack(money_id));
        }
      }

      for (const gift of [late, other]) {
        await nowPosted(db, org, gift);
      }

      await releaseAll(db, org);

      return {
        org,
        meals,
        back,
        theRestIsPaid: async (rest: List["over"]) => {
          await processor.pays(
            paidOn(AGAIN, AGAIN, 3000, rest),
            rest === LISTED.over ? [back] : [],
          );
          await releaseAll(db, org);
        },
      };
    }

    async function everythingIsPaid(org: Books) {
      await nothingIsOpen(db, org);
      await expect(leftUnexplained(db, org)).resolves.toStrictEqual([]);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 5000, "School meals": 3000 },
      ]);
    }

    it.each(KEPT)(
      "keeps $hands of $what once a payout took it with its list, also when the gift is posted",
      async ({ taken, hands, over, states }) => {
        const { org, theRestIsPaid } = await takenByAPayout(taken, hands);
        const booked = await settledIn(db, org);
        expect(booked.map(({ state }) => state)).toStrictEqual(states);
        await theRestIsPaid(over);

        if (hands === THE_LOSS) {
          await settledMoney(db, org, confirming(await onlyMoney(db, org)));
          await releaseAll(db, org);
        }

        await everythingIsPaid(org);
      },
    );

    it.each(
      WAYS.flatMap((way) =>
        [LISTED, SWEPT].map((list) => ({ ...way, ...list })),
      ),
    )(
      "asks about both halves of $what again when a person takes back what payouts took, the second one $how",
      async ({ taken, over }) => {
        const { org, meals, theRestIsPaid } = await takenByAPayout(taken, BOTH);

        await theRestIsPaid(over);
        await takenOutAgain(db, org, [3000], "returned");
        await takenOutAgain(db, org, [-3000], "stands");
        await expect(waitingMoney(db, org)).resolves.toStrictEqual(
          BOTH_HALVES(3000),
        );
        await expect(bothMonths(db, org)).resolves.toStrictEqual([
          "open",
          "open",
        ]);

        await bothHalvesBooked(db, org, meals);
        await releaseAll(db, org);
        await everythingIsPaid(org);
      },
    );

    it.each(
      WAYS.flatMap((way) =>
        [LISTED, SWEPT].map((list) => ({ ...way, ...list })),
      ),
    )(
      "asks about both halves of $what again when a person takes back the one that a payout took, the next one $how",
      async ({ taken, waits, over }) => {
        const { org, meals, back, theRestIsPaid } = await takenByAPayout(
          taken,
          THE_LOSS,
        );

        await takenOutAgain(db, org, [-3000], "stands");
        await expect(waitingMoney(db, org)).resolves.toStrictEqual(
          BOTH_HALVES(3000),
        );
        await expect(atTheEndOf(db, org)).resolves.toMatchObject({
          state: "open",
          items: [
            { id: back.id, state: "not_in_giving", amount: 3000 },
            { what: "money_taken_back", state: "amount_differs" },
          ],
        });

        await theRestIsPaid(over);
        expect(waitsIn(await payoutReview(db, org))).toStrictEqual([
          [[waits, 1, 3000]],
          [],
        ]);
        await bothHalvesBooked(db, org, meals);
        await releaseAll(db, org);
        await everythingIsPaid(org);
      },
    );

    it.each([REFUND, WON_AFTER_ALL])(
      "asks nobody about $what when a person takes both entries back that one payout took with its list",
      async ({ taken }) => {
        const { org, water, meals, late, processor, gone, comesBack } =
          await outBeforeItWentBack(db, taken);

        await bookedByHand(db, org, meals);
        const back = await comesBack();
        const { id } = await accountFor(db, org, "other_income");
        await settledMoney(
          db,
          org,
          goingTo(await onlyMoney(db, org), "other_income", id, meals),
        );

        const next = await giftOn(db, org, BACK, [
          { amount: 2000, fund: water },
        ]);

        const charge = chargeOf(next, BACK, 2000, 0, 3);
        await processor.counts(charge);
        await processor.pays(paidOn(AGAIN, AGAIN, 2000), [charge, gone, back]);
        await releaseAll(db, org);
        await nowPosted(db, org, late);
        await releaseAll(db, org);
        await takenOutAgain(db, org, [-3000, 3000], "gift_found");
        await takenOutAgain(db, org, [3000], "stands");
        await nothingIsOpen(db, org);
        await expect(leftUnexplained(db, org)).resolves.toStrictEqual([]);
        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          {},
          { "Clean water": 7000, "School meals": 3000 },
        ]);
      },
    );

    it.each(WAYS)(
      "asks nobody about $what when a person took their entry back before a payout took both",
      async ({ taken }) => {
        const { org, theRestIsPaid } = await takenByAPayout(taken, NOTHING_NOW);
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
        await nothingIsOpen(db, org);
        await theRestIsPaid(LISTED.over);
        await everythingIsPaid(org);
      },
    );

    it.each(WAYS)(
      "asks nobody about $what when a person takes their entry back after a payout without a list",
      async ({ taken }) => {
        const { org, theRestIsPaid } = await takenByAPayout(
          taken,
          THE_LOSS,
          SWEPT,
        );

        await takenOutAgain(db, org, [-3000], "stands");
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
        await nothingIsOpen(db, org);
        await theRestIsPaid(SWEPT.over);
        await everythingIsPaid(org);
      },
    );

    it.each([REFUND, WON_AFTER_ALL])(
      "gives $what its own day when it answers money that came later",
      async ({ taken }) => {
        const { org, meals, late, comesBack } = await outBeforeItWentBack(
          db,
          taken,
        );

        await bookedByHand(db, org, meals);
        await comesBack();
        const { id } = await accountFor(db, org, "other_income");
        await settledMoney(
          db,
          org,
          goingTo(await onlyMoney(db, org), "other_income", id, meals),
        );
        await nowPosted(db, org, late);
        await releaseAll(db, org);
        await takenOutAgain(db, org, [-3000, 3000], "gift_found");
        const money_id = await onlyMoney(db, org);
        await settledMoney(db, org, confirming(money_id));
        await releaseAll(db, org);
        await nothingIsOpen(db, org);
        await expect(leftUnexplained(db, org)).resolves.toStrictEqual([]);

        const answers = (await settledIn(db, org)).filter(
          (row) => row.money_id === money_id && row.state === "returned",
        );

        expect(
          answers.map(({ amount, entry_date }) => [amount, entry_date]),
        ).toStrictEqual([[-3000, GONE]]);
      },
    );

    it("keeps the month open for a loss that Giving booked with its gift until Giving hears that it was won", async () => {
      const { org, meals } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const late = await notPosted(db, org, meals, 5000, GIVEN);
      const told = { cents: 3000, on: GONE };
      const id = await disputeTold(db, org, late, { ...told, status: "lost" });
      await processor.counts(
        chargeOf(late, GIVEN, 5000, 0, 1),
        disputeMoved(late, id, GONE, 3000),
      );
      await nowPosted(db, org, late);
      await releaseAll(db, org);
      await expect(bothMonths(db, org)).resolves.toStrictEqual([
        "clear",
        "clear",
      ]);

      await processor.counts(
        disputeMoved(late, id, BACK, 3000, { back: true }),
      );
      await expect(bothMonths(db, org)).resolves.toStrictEqual([
        "clear",
        "open",
      ]);

      await disputeTold(db, org, late, {
        ...told,
        status: "won",
        on: BACK,
        id,
      });
      await releaseAll(db, org);
      await nothingIsOpen(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "School meals": 5000 },
        {},
        {},
      ]);
    });

    it("asks once about each half when another amount came back than the dispute took", async () => {
      const { org, water, meals } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const late = await notPosted(db, org, meals, 3000, GIVEN);
      const way = await WON_AFTER_ALL.taken(db, org, late, 3000);
      await processor.counts(chargeOf(late, GIVEN, 3000, 0, 1), way.gone, {
        ...(await way.comesBack()),
        amount: 2500,
        net: 2500,
      });
      await nowPosted(db, org, late);
      await releaseAll(db, org);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["movement", -3000, null],
        ["movement", 2500, "decide_the_other_first"],
      ]);

      const [gone] = await decidedBy(db, org);
      await bookedAsCost(db, org, water, readText(gone?.money_id));
      const { id } = await accountFor(db, org, "other_income");
      await settledMoney(
        db,
        org,
        goingTo(await onlyMoney(db, org), "other_income", id, water),
      );
      await nothingIsOpen(db, org);
      await expect(leftUnexplained(db, org)).resolves.toStrictEqual([]);
    });
  },
);
