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
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { secondsOn } from "../issue-1099/fees-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { accountFor } from "./chart-of-accounts-harness";
import {
  AGAIN,
  chargeOf,
  linkedChecking,
  money,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  refundOf,
  releaseAll,
  waitsIn,
} from "./payouts-harness";
import {
  UNLISTED,
  notPosted,
  nowPosted,
  refundTold,
} from "./payouts-undone-harness";
import { leftUnexplained } from "./processor-money-harness";
import {
  BOTH_HALVES,
  GIVEN,
  OUT,
  REFUND,
  WON,
  WON_AFTER_ALL,
  bookedByHand,
  bothHalvesBooked,
  bothMonths,
  nothingIsOpen,
  outBeforeItWentBack,
  refundThatFailed,
  takenOutAgain,
} from "./settle-money-brought-back-harness";
import type { Way } from "./settle-money-brought-back-harness";
import {
  bookedAsCost,
  confirming,
  decidedBy,
  goingTo,
  onlyMoney,
  settledMoney,
  takingMoneyBack,
  waitingMoney,
} from "./settle-money-harness";

const LAST = dayIn(-1, 24);

const NO_NAME = { payment_intent: null };

const BOTH_NAMED = { said: "each names the payment", gone: {}, back: {} };

const NAMES = [
  { said: "only the return names the payment", gone: NO_NAME, back: {} },
  { said: "only the return doesn't name it", gone: {}, back: NO_NAME },
  { said: "neither names the payment", gone: NO_NAME, back: NO_NAME },
];

const LISTED = { how: "with a list", over: {} };

const HALVES = [
  { ...REFUND, waits: "refund_not_released" },
  { ...WON, waits: "dispute_not_released" },
  { ...WON_AFTER_ALL, waits: "dispute_not_released" },
];

const CASES = [
  ...[REFUND, WON, WON_AFTER_ALL].flatMap((way) =>
    [LISTED, { how: "without a list", over: UNLISTED }].map((list) => ({
      ...way,
      ...list,
      ...BOTH_NAMED,
    })),
  ),
  ...[REFUND, WON].flatMap((way) =>
    NAMES.map((names) => ({ ...way, ...LISTED, ...names })),
  ),
];

describe.skipIf(!ADMIN_URL && !IN_MIGRATE_JOB)(
  "#3702 books in Asym: money that came back as the money of a gift",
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

    async function takenBeforePosting(
      taken: Way,
      {
        over = {},
        gone = {},
        back = {},
      }: Partial<Pick<(typeof CASES)[number], "over" | "gone" | "back">>,
    ) {
      const { org, water, meals } = await payoutBooks(db);
      const processor = processorFor(db, org);

      const kept = await giftOn(db, org, GIVEN, [
        { amount: 5000, fund: water },
      ]);

      const late = await notPosted(db, org, meals, 3000, GIVEN);
      const way = await taken(db, org, late, 3000);

      const items = [
        chargeOf(kept, GIVEN, 5000, 0),
        chargeOf(late, GIVEN, 3000, 0, 1),
        { ...way.gone, ...gone },
      ];

      const pays = async (date: string, amount: number, of: typeof items) =>
        await processor.pays(
          paidOn(date, date, amount, over),
          "automatic" in over ? [] : of,
        );

      await processor.counts(...items);
      await pays(OUT, 5000, items);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      const returned = { ...(await way.comesBack()), ...back };
      await processor.counts(returned);
      await nowPosted(db, org, late);
      await releaseAll(db, org);

      return {
        late,
        org,
        processor,
        theRestIsPaid: async () => {
          await pays(AGAIN, 3000, [returned]);
          await releaseAll(db, org);
        },
      };
    }

    async function bothHalvesSettled(org: Books, cents: number, fund: string) {
      await expect(waitingMoney(db, org)).resolves.toStrictEqual(
        BOTH_HALVES(cents),
      );
      await bothHalvesBooked(db, org, fund);
      await releaseAll(db, org);
      await nothingIsOpen(db, org);
    }

    it.each(CASES)(
      "asks nobody about $what before its gift was posted, after a payout $how ($said)",
      async ({ taken, over, gone, back }) => {
        const { org, theRestIsPaid } = await takenBeforePosting(taken, {
          over,
          gone,
          back,
        });

        await nothingIsOpen(db, org);
        await theRestIsPaid();
        await nothingIsOpen(db, org);
        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          {},
          { "Clean water": 5000, "School meals": 3000 },
        ]);
      },
    );

    it("asks only about the gift whose payment had left with an earlier payout", async () => {
      const { org, water, meals } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const [first, second, third] = [dayIn(-2, 12), OUT, AGAIN];

      const kept = await giftOn(db, org, GIVEN, [
        { amount: 5000, fund: water },
      ]);

      const gifts = [
        await notPosted(db, org, meals, 3000, GIVEN),
        await notPosted(db, org, meals, 3000, GIVEN),
      ] as const;

      const [whole, parted] = gifts;
      const wholeWay = await refundThatFailed(db, org, whole, 3000);
      const partedWay = await refundThatFailed(db, org, parted, 3000);
      const keptCharge = chargeOf(kept, GIVEN, 5000, 0);
      const wholeCharge = chargeOf(whole, GIVEN, 3000, 0, 1);
      const partedCharge = chargeOf(parted, GIVEN, 3000, 0, 1);
      await processor.pays(paidOn(first, first, 3000), [partedCharge]);
      await processor.pays(paidOn(second, second, 2000), [
        keptCharge,
        wholeCharge,
        wholeWay.gone,
        partedWay.gone,
      ]);
      await linkedChecking(db, org);
      const back = [await wholeWay.comesBack(), await partedWay.comesBack()];
      await processor.pays(paidOn(third, third, 6000), back);

      for (const gift of gifts) {
        await nowPosted(db, org, gift);
      }

      await releaseAll(db, org);
      await bothHalvesSettled(org, 3000, water);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 5000, "School meals": 6000 },
      ]);
    });

    it("still asks when only a part of the payment had left and come back", async () => {
      const { org, water, meals } = await payoutBooks(db);
      const processor = processorFor(db, org);

      const kept = await giftOn(db, org, GIVEN, [
        { amount: 5000, fund: water },
      ]);

      const late = await notPosted(db, org, meals, 3000, GIVEN);
      const way = await refundThatFailed(db, org, late, 1000);
      await processor.pays(paidOn(OUT, OUT, 7000), [
        chargeOf(kept, GIVEN, 5000, 0),
        chargeOf(late, GIVEN, 3000, 0, 1),
        way.gone,
      ]);
      await linkedChecking(db, org);
      const back = await way.comesBack();
      await processor.pays(paidOn(AGAIN, AGAIN, 1000), [back]);
      await nowPosted(db, org, late);
      await releaseAll(db, org);
      await bothHalvesSettled(org, 1000, water);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 5000, "School meals": 3000 },
      ]);
    });

    it.each([REFUND, WON])(
      "asks nobody about $what when a payout without a list left after the one that brought the money",
      async ({ taken }) => {
        const { org, water, meals } = await payoutBooks(db);
        const processor = processorFor(db, org);

        const kept = await giftOn(db, org, GIVEN, [
          { amount: 5000, fund: water },
        ]);

        const late = await notPosted(db, org, meals, 3000, GIVEN);
        const way = await taken(db, org, late, 3000);
        await processor.counts(
          chargeOf(kept, GIVEN, 5000, 0),
          chargeOf(late, GIVEN, 3000, 0, 1),
          { ...way.gone, available_on: secondsOn(dayIn(-1, 28)) },
        );
        const back = await way.comesBack();
        await nowPosted(db, org, late);
        await processor.pays(paidOn(AGAIN, AGAIN, 3000), [back]);
        await linkedChecking(db, org);
        await processor.pays(paidOn(LAST, LAST, 2000, UNLISTED), []);
        await releaseAll(db, org);
        await nothingIsOpen(db, org);
        await expect(money(db, org)).resolves.toStrictEqual([
          { "Clean water": 3000 },
          {},
          { "Clean water": 2000, "School meals": 3000 },
        ]);
      },
    );

    const whatWaits = async (org: Books) => [
      await waitingMoney(db, org),
      waitsIn(await payoutReview(db, org)),
      await bothMonths(db, org),
    ];

    it.each([REFUND, WON_AFTER_ALL])(
      "explains every amount once a person took back what they had booked before $what",
      async ({ taken }) => {
        const { org, meals, late, comesBack } = await outBeforeItWentBack(
          db,
          taken,
        );

        await bookedByHand(db, org, meals);
        await comesBack();
        await nowPosted(db, org, late);
        await releaseAll(db, org);
        await takenOutAgain(db, org, [-3000, 3000], "gift_found");
        await nothingIsOpen(db, org);
        await expect(leftUnexplained(db, org)).resolves.toStrictEqual([]);
        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          {},
          { "Clean water": 5000, "School meals": 3000 },
        ]);
      },
    );

    it.each(HALVES)(
      "asks about each half of $what when an earlier payout without a list had the payment",
      async ({ taken, waits }) => {
        const { org, meals, late, processor, comesBack } =
          await outBeforeItWentBack(db, taken);

        const back = await comesBack();
        await nowPosted(db, org, late);
        await processor.pays(paidOn(AGAIN, AGAIN, 3000), [back]);
        await releaseAll(db, org);
        const [gone] = await decidedBy(db, org);
        const money_id = readText(gone?.money_id);
        const open = ["clear", "open"];

        const neither = [
          BOTH_HALVES(3000),
          [[["gift_given_back", 1, 3000]], []],
          open,
        ];

        const oneBooked = [
          [["movement", 3000, null]],
          [[[waits, 1, 3000]], []],
          open,
        ];

        await expect(whatWaits(org)).resolves.toStrictEqual(neither);

        await bookedAsCost(db, org, meals, money_id);
        await releaseAll(db, org);
        await expect(whatWaits(org)).resolves.toStrictEqual(oneBooked);

        await settledMoney(db, org, takingMoneyBack(money_id));
        await releaseAll(db, org);
        await expect(whatWaits(org)).resolves.toStrictEqual(neither);

        await bookedAsCost(db, org, meals, money_id);
        await settledMoney(db, org, confirming(await onlyMoney(db, org)));
        await releaseAll(db, org);
        await nothingIsOpen(db, org);
        await expect(leftUnexplained(db, org)).resolves.toStrictEqual([]);
        await expect(money(db, org)).resolves.toStrictEqual([
          { "School meals": -3000 },
          {},
          { "Clean water": 5000, "School meals": 6000 },
        ]);
      },
    );

    it.each([REFUND, WON])(
      "keeps the return of $what with the gift when another refund fails later",
      async ({ taken }) => {
        const { org, late, processor, theRestIsPaid } =
          await takenBeforePosting(taken, {});

        const next = dayIn(-1, 20);

        const id = await refundTold(db, org, late, 3000, "pending", {
          created: next,
        });

        await refundTold(db, org, late, 3000, "failed", {
          created: next,
          at: LAST,
          id,
        });
        await processor.counts(refundOf(late, id, LAST, 3000, true));
        await processor.counts(refundOf(late, id, next, 3000));
        await nothingIsOpen(db, org);
        await theRestIsPaid();
        await nothingIsOpen(db, org);
        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          {},
          { "Clean water": 5000, "School meals": 3000 },
        ]);
      },
    );

    it.each([REFUND, WON_AFTER_ALL])(
      "lets a person decide a second refund by itself after $what",
      async ({ taken }) => {
        const { org, meals, late, processor, comesBack } =
          await outBeforeItWentBack(db, taken);

        await bookedByHand(db, org, meals);
        await comesBack();

        const id = await refundTold(db, org, late, 3000, "succeeded", {
          created: AGAIN,
        });

        await processor.counts(refundOf(late, id, AGAIN, 3000));
        await releaseAll(db, org);
        const rows = await decidedBy(db, org);

        expect(
          rows.map(({ amount, reason, confirm }) => [amount, reason, confirm]),
        ).toStrictEqual([
          [3000, null, false],
          [-3000, null, false],
        ]);

        const { id: income } = await accountFor(db, org, "other_income");

        const of = (cents: number) =>
          readText(rows.find(({ amount }) => amount === cents)?.money_id);

        await bookedAsCost(db, org, meals, of(-3000));
        await settledMoney(
          db,
          org,
          goingTo(of(3000), "other_income", income, meals),
        );
        await releaseAll(db, org);
        await nothingIsOpen(db, org);
        await expect(leftUnexplained(db, org)).resolves.toStrictEqual([]);
        await expect(money(db, org)).resolves.toStrictEqual([
          { "School meals": -3000 },
          {},
          { "Clean water": 5000, "School meals": 3000 },
        ]);
      },
    );

    it("answers for one organization while another one is entered, and leaves that one entered", async () => {
      const { org } = await takenBeforePosting(REFUND.taken, {});
      const other = "00000000-0000-4000-8000-000000000001";
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
        other,
      ]);

      const { rows } = await db.query(
        `SELECT count(*)::int AS pairs, bool_or(p.crossed) AS crossed
           FROM private.accounting_native_preparations AS n
          CROSS JOIN LATERAL private.accounting_money_pairs_stored(
                  n.tenant_id, n.legal_entity_id, n.opening_date, NULL) AS p
          WHERE n.tenant_id = $1`,
        [org.tenant],
      );

      expect(rows).toStrictEqual([{ pairs: 1, crossed: false }]);

      const entered = await db.query(
        "SELECT current_setting('app.current_tenant_id') AS tenant",
      );

      expect(readRow(entered.rows[0]).tenant).toBe(other);
    });
  },
);
