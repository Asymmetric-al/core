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
import { listOf } from "../issue-1041/accounting-release-harness";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { chargeOn } from "../issue-1099/fees-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  previewed,
  readAgain,
  refusalsIn,
  settledPayout,
  sharing,
  stepOf,
  takingBack,
} from "./payouts-by-hand-harness";
import type { Shares } from "./payouts-by-hand-harness";
import {
  AGAIN,
  ARRIVED,
  BACK,
  GIVEN,
  LEFT,
  atTheEndOf,
  booksOpenedWith,
  chargeOf,
  givenBack,
  linkedChecking,
  money,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releaseAll,
  stepsIn,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";
import { faultsIn } from "./restore-check-harness";

const OPENED_WITH = 2;

const OPENING = month(-3);

const DIFFERS = "by_hand_differs";

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const FUNDS_DIFFER = {
  state: "open",
  found: 1,
  amount: 2000,
  items: [
    {
      kind: "balance",
      what: "processor_clearing",
      state: "balance_differs",
      amount: 0,
      difference: 2000,
    },
  ],
};

const UNLISTED = {
  automatic: false,
  reconciliation_status: "not_applicable",
} as const;

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: what becomes known after a person booked a payout",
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

    async function listedLater(
      books: PayoutBooks,
      shares: Shares,
      { more = 2000, linked = false } = {},
    ) {
      const { org, water, meals } = books;

      const gifts = [
        await giftOn(db, org, GIVEN, [{ amount: 6000, fund: water }]),
        await giftOn(db, org, GIVEN, [{ amount: more, fund: meals }]),
      ] as const;

      const first = chargeOf(gifts[0], GIVEN, 6000, 0);
      const second = chargeOf(gifts[1], GIVEN, more, 0, 1);
      const paid = paidOn(LEFT, ARRIVED, 6000 + more);
      const processor = processorFor(db, org);
      await processor.pays(paid, [first]);
      await processor.counts(second);

      if (!linked) {
        await linkedChecking(db, org);
      }

      await releaseAll(db, org);
      const { fact } = await stepOf(db, org, paid.id);
      await settledPayout(db, org, sharing(fact, shares));
      const arrival = await stepOf(db, org, paid.id, "payout_arrived");
      await releaseAll(db, org);

      const becomesWhole = async () => {
        await readAgain(db, org, paid.id);
        await processor.pays(paid, [first, second]);
      };

      return { paid, fact, arrival: arrival.fact, processor, becomesWhole };
    }

    const refusedToTakeBack = async (org: PayoutBooks["org"], fact: string) =>
      refusalsIn(await previewed(db, org, takingBack(fact)));

    it("names a payout whose shares by hand turn out to be others, until it is booked again", async () => {
      const books = await payoutBooks(db);
      const { org, water } = books;

      const { paid, fact, arrival, becomesWhole } = await listedLater(books, {
        [water]: 8000,
      });

      await expect(atTheEndOf(db, org)).resolves.toMatchObject(FUNDS_DIFFER);
      await becomesWhole();
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual({
        state: "open",
        found: 1,
        amount: 2000,
        items: [
          {
            kind: "payout",
            id: paid.id,
            date: LEFT,
            amount: 8000,
            currency: "usd",
            what: "payout_left",
            state: DIFFERS,
            difference: 2000,
          },
        ],
      });
      await expect(atTheEndOf(db, org, month(-2))).resolves.toStrictEqual(
        CLEAR,
      );

      await settledPayout(db, org, takingBack(arrival));
      await settledPayout(db, org, takingBack(fact));
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        items: [{ id: paid.id, what: "payout_left", state: "exact" }],
      });
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 6000, "School meals": 2000 },
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("says nothing of a payout whose shares by hand turn out to be right", async () => {
      const books = await payoutBooks(db);
      const { org, water, meals } = books;
      const shares = { [water]: 6000, [meals]: 2000 };
      const { becomesWhole } = await listedLater(books, shares);
      await becomesWhole();
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("says of each payout by how much its shares are off", async () => {
      const books = await payoutBooks(db);
      const { org, water } = books;
      const one = await listedLater(books, { [water]: 8000 });

      const other = await listedLater(
        books,
        { [water]: 7300 },
        { more: 1300, linked: true },
      );

      await one.becomesWhole();
      await other.becomesWhole();

      const found = await atTheEndOf(db, org);
      expect(found).toMatchObject({ found: 2, amount: 3300 });
      expect(
        listOf(found.items).map(({ amount, difference }) => [
          amount,
          difference,
        ]),
      ).toStrictEqual(
        expect.arrayContaining([
          [8000, 2000],
          [7300, 1300],
        ]),
      );
    });

    it("takes every step back, the last one first, after the money came back", async () => {
      const books = await payoutBooks(db);
      const { org, own, water } = books;

      const { paid, fact, arrival, processor, becomesWhole } =
        await listedLater(books, { [water]: 8000 });

      await becomesWhole();
      await processor.takesBack(paid, BACK, { fee: 100 });
      const returned = await stepOf(db, org, paid.id, "payout_returned");
      await releaseAll(db, org);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 2000,
        items: [{ id: paid.id, state: DIFFERS }],
      });

      await expect(refusedToTakeBack(org, fact)).resolves.toStrictEqual([
        "later_step_booked",
      ]);
      await expect(refusedToTakeBack(org, arrival)).resolves.toStrictEqual([
        "later_step_booked",
      ]);
      await settledPayout(db, org, takingBack(returned.fact));
      await expect(refusedToTakeBack(org, fact)).resolves.toStrictEqual([
        "later_step_booked",
      ]);
      await settledPayout(db, org, takingBack(arrival));
      await settledPayout(db, org, takingBack(fact));
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": 6000, "School meals": 2000, [own]: -100 },
        {},
        {},
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it.each([
      ["with a list", {}],
      ["without one", UNLISTED],
    ])(
      "keeps every step once the next payout %s took what came back",
      async (_, over) => {
        const books = await payoutBooks(db);
        const { org, water } = books;

        const { paid, fact, arrival, processor, becomesWhole } =
          await listedLater(books, { [water]: 8000 });

        await becomesWhole();
        const back = await processor.takesBack(paid, BACK);
        const returned = await stepOf(db, org, paid.id, "payout_returned");
        await releaseAll(db, org);
        await processor.pays(
          paidOn(AGAIN, AGAIN, 8000, over),
          "automatic" in over ? [] : [back],
        );
        await releaseAll(db, org);

        for (const step of [fact, arrival, returned.fact]) {
          await expect(refusedToTakeBack(org, step)).resolves.toStrictEqual([
            "payout_counted",
          ]);
        }

        expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
        await expect(atTheEndOf(db, org)).resolves.toMatchObject(
          "automatic" in over ? CLEAR : FUNDS_DIFFER,
        );
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      },
    );

    it("takes back a payout that reverses another before the one that it reverses", async () => {
      const books = await payoutBooks(db);
      const { org, water } = books;

      const { paid, fact, arrival, processor, becomesWhole } =
        await listedLater(books, { [water]: 8000 });

      await becomesWhole();

      const reversal = paidOn(BACK, AGAIN, -8000, {
        automatic: false,
        original_payout: paid.id,
        reconciliation_status: "not_applicable",
      });

      await processor.pays(reversal, []);
      const left = await stepOf(db, org, reversal.id);
      const there = await stepOf(db, org, reversal.id, "payout_arrived");
      await releaseAll(db, org);
      await expect(refusedToTakeBack(org, arrival)).resolves.toStrictEqual([
        "later_step_booked",
      ]);

      for (const step of [there.fact, left.fact, arrival, fact]) {
        await settledPayout(db, org, takingBack(step));
      }

      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": 6000, "School meals": 2000 },
        {},
        {},
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("finds no fault in an arrival that was booked again before the next payout took the money", async () => {
      const books = await payoutBooks(db);
      const { org, water, meals } = books;
      const shares = { [water]: 6000, [meals]: 2000 };
      const { paid, arrival, processor } = await listedLater(books, shares);
      await settledPayout(db, org, takingBack(arrival));
      await releaseAll(db, org);
      const back = await processor.takesBack(paid, BACK);
      await releaseAll(db, org);
      await processor.pays(paidOn(AGAIN, AGAIN, 8000), [back]);
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 6000, "School meals": 2000 },
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("names it only once everything in its list is released", async () => {
      const { org, water, meals } = await payoutBooks(db);

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 8000, fund: water },
      ]);

      const charge = chargeOf(gift, GIVEN, 8000, 0);
      const paid = paidOn(LEFT, ARRIVED, 8000);
      const processor = processorFor(db, org);
      await processor.counts(charge);
      await processor.pays(paid, []);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      const { fact } = await stepOf(db, org, paid.id);
      await settledPayout(db, org, sharing(fact, { [meals]: 8000 }));
      await releaseAll(db, org);

      const brief = await giftOn(db, org, GIVEN, [
        { amount: 2000, fund: meals },
      ]);

      await readAgain(db, org, paid.id);
      await processor.pays(paid, [
        charge,
        chargeOf(brief, GIVEN, 2000, 0, 1),
        await givenBack(db, org, brief, 2000, LEFT),
      ]);
      expect(JSON.stringify(await atTheEndOf(db, org))).not.toContain(DIFFERS);

      await releaseAll(db, org);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        amount: 8000,
        items: [{ id: paid.id, state: DIFFERS }],
      });
    });

    it("says nothing of a payout that Core booked itself", async () => {
      const { org, water, meals } = await payoutBooks(db);

      const gifts = [
        await giftOn(db, org, GIVEN, [{ amount: 8000, fund: water }]),
        await giftOn(db, org, GIVEN, [{ amount: 8000, fund: meals }]),
      ] as const;

      const first = chargeOf(gifts[0], GIVEN, 8000, 0);
      const second = chargeOf(gifts[1], GIVEN, 8000, 0, 1);
      const paid = paidOn(LEFT, ARRIVED, 8000);
      const processor = processorFor(db, org);
      await processor.pays(paid, [first]);
      await processor.counts(second);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await readAgain(db, org, paid.id);
      await processor.pays(paid, [second]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("says nothing once a later payout stands on what the person said", async () => {
      const { org, water, meals, teachers } = await payoutBooks(db);

      const gifts = [
        await giftOn(db, org, GIVEN, [{ amount: 6000, fund: water }]),
        await giftOn(db, org, GIVEN, [{ amount: 2000, fund: meals }]),
        await giftOn(db, org, GIVEN, [{ amount: 3000, fund: teachers }]),
      ] as const;

      const first = chargeOf(gifts[0], GIVEN, 6000, 0);
      const second = chargeOf(gifts[1], GIVEN, 2000, 0, 1);
      const paid = paidOn(LEFT, ARRIVED, 8000);
      const processor = processorFor(db, org);
      await processor.pays(paid, [first]);
      await processor.counts(second, chargeOf(gifts[2], GIVEN, 3000, 0, 2));
      await linkedChecking(db, org);
      await releaseAll(db, org);
      const { fact } = await stepOf(db, org, paid.id);
      await settledPayout(db, org, sharing(fact, { [water]: 8000 }));

      const unlisted = {
        automatic: false,
        reconciliation_status: "not_applicable",
      };

      await processor.pays(paidOn(BACK, AGAIN, 3000, unlisted), []);
      await releaseAll(db, org);
      await readAgain(db, org, paid.id);
      await processor.pays(paid, [first, second]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      expect(
        refusalsIn(await previewed(db, org, takingBack(fact))),
      ).toStrictEqual(["payout_counted"]);
    });

    it("names a payout whose list turns out to take more of the opening balances", async () => {
      const { org, water } = await booksOpenedWith(db, {
        processor: { water: 6000, meals: 4000 },
      });

      const processor = processorFor(db, org);
      const paid = paidOn(dayIn(-3, 5), dayIn(-3, 7), 8000);

      const before = [
        chargeOn(dayIn(-4, 20), 6000, 0),
        chargeOn(dayIn(-4, 21), 2000, 0),
        chargeOn(dayIn(-4, 22), 2000, 0),
      ] as const;

      await processor.counts(...before);
      await processor.pays(paid, [before[0]]);
      await linkedChecking(db, org);
      const { fact } = await stepOf(db, org, paid.id);
      await settledPayout(db, org, sharing(fact, { [water]: 8000 }));
      const arrival = await stepOf(db, org, paid.id, "payout_arrived");
      await releaseAll(db, org);
      await expect(atTheEndOf(db, org, OPENING)).resolves.toStrictEqual(CLEAR);

      await readAgain(db, org, paid.id);
      await processor.pays(paid, [before[0], before[1]]);
      await expect(atTheEndOf(db, org, OPENING)).resolves.toMatchObject({
        found: 1,
        amount: 3200,
        items: [{ id: paid.id, state: DIFFERS }],
      });

      await settledPayout(db, org, takingBack(arrival.fact));
      await settledPayout(db, org, takingBack(fact));
      const rest = paidOn(dayIn(-3, 12), dayIn(-3, 14), 2000);
      await processor.pays(rest, [before[2]]);
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 6000, "School meals": 4000 },
      ]);
      await expect(atTheEndOf(db, org, OPENING)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
    });

    it("names a payout whose list turns out to hold money from before the books opened", async () => {
      const { org, water } = await booksOpenedWith(db, {
        processor: { meals: 2000 },
      });

      const processor = processorFor(db, org);
      const given = dayIn(-3, 3);

      const gift = await giftOn(db, org, given, [
        { amount: 6000, fund: water },
      ]);

      const listed = chargeOf(gift, given, 6000, 0);
      const before = chargeOn(dayIn(-4, 20), 2000, 0);
      const paid = paidOn(dayIn(-3, 5), dayIn(-3, 7), 8000);
      await processor.pays(paid, [listed]);
      await processor.counts(before);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      const { fact } = await stepOf(db, org, paid.id);
      await settledPayout(db, org, sharing(fact, { [water]: 8000 }));
      const arrival = await stepOf(db, org, paid.id, "payout_arrived");
      await releaseAll(db, org);
      await readAgain(db, org, paid.id);
      await processor.pays(paid, [listed, before]);
      await expect(atTheEndOf(db, org, OPENING)).resolves.toMatchObject({
        found: 1,
        amount: 2000,
        items: [{ id: paid.id, state: DIFFERS, difference: 2000 }],
      });

      await settledPayout(db, org, takingBack(arrival.fact));
      await settledPayout(db, org, takingBack(fact));
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 6000, "School meals": 2000 },
      ]);
      await expect(atTheEndOf(db, org, OPENING)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
    });

    it("says nothing of a payout that takes more than the opening balances hold", async () => {
      const { org, water, meals } = await booksOpenedWith(db, {
        processor: { water: 7000 },
      });

      const processor = processorFor(db, org);
      const paid = paidOn(dayIn(-3, 5), dayIn(-3, 7), 8000);

      const before = [
        chargeOn(dayIn(-4, 20), 6000, 0),
        chargeOn(dayIn(-4, 21), 2000, 0),
      ] as const;

      await processor.counts(...before);
      await processor.pays(paid, [before[0]]);
      await linkedChecking(db, org);
      const { fact } = await stepOf(db, org, paid.id);
      const shares = { [water]: 7000, [meals]: 1000 };
      await settledPayout(db, org, sharing(fact, shares));
      await releaseAll(db, org);
      await readAgain(db, org, paid.id);
      await processor.pays(paid, [...before]);
      await expect(atTheEndOf(db, org, OPENING)).resolves.toMatchObject({
        found: 1,
        items: [{ kind: "opening", state: "opening_differs" }],
      });
    });

    it.each([
      { listed: 2, amount: 13_000, refusals: ["payout_counted"] },
      { listed: 1, amount: 10_000, refusals: [] },
    ])(
      "keeps a step only once later payouts took what it had given back to the opening: $amount",
      async ({ listed, amount, refusals }) => {
        const { org, water, meals } = await booksOpenedWith(db, {
          processor: { water: 10_000 },
        });

        const processor = processorFor(db, org);
        const paid = paidOn(dayIn(-3, 5), dayIn(-3, 7), 2000);

        const before = [
          chargeOn(dayIn(-4, 20), 10_000, 0),
          chargeOn(dayIn(-4, 20), 3000, 0, {}, 1),
        ];

        await processor.counts(...before);
        await processor.pays(paid, [
          chargeOn(dayIn(-4, 21), -3000, 0, {
            type: "refund",
            reporting_category: "refund",
            source_kind: "refund",
          }),
          chargeOn(dayIn(-3, 3), 5000, 0),
        ]);
        await linkedChecking(db, org);
        const { fact } = await stepOf(db, org, paid.id);
        const shares = { [water]: -3000, [meals]: 5000 };
        await settledPayout(db, org, sharing(fact, shares));
        await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
        expect(
          refusalsIn(await previewed(db, org, takingBack(fact))),
        ).toStrictEqual([]);

        const rest = paidOn(dayIn(-3, 12), dayIn(-3, 14), amount);
        await processor.pays(rest, before.slice(0, listed));
        const arrival = await stepOf(db, org, paid.id, "payout_arrived");
        await releaseAll(db, org);
        await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
        await settledPayout(db, org, takingBack(arrival.fact));
        expect(
          refusalsIn(await previewed(db, org, takingBack(fact))),
        ).toStrictEqual(refusals);
        await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
      },
    );

    it("takes a step back also where a Fund was short when the books opened", async () => {
      const { org, water, meals } = await booksOpenedWith(db, {
        processor: { water: 10_000, meals: -1000 },
      });

      const processor = processorFor(db, org);
      const paid = paidOn(dayIn(-3, 5), dayIn(-3, 7), 6000);
      await processor.pays(paid, [
        chargeOn(dayIn(-4, 28), 4000, 0),
        chargeOn(dayIn(-3, 3), 2000, 0),
      ]);
      const { fact } = await stepOf(db, org, paid.id);
      const shares = { [water]: 4000, [meals]: 2000 };
      await settledPayout(db, org, sharing(fact, shares));
      expect(
        refusalsIn(await previewed(db, org, takingBack(fact))),
      ).toStrictEqual([]);
    });
  },
);
