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
import { accountId, readAll } from "../issue-1080/settlement-kit";
import type { PayoutFacts } from "../issue-1080/settlement-kit";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { changed, chargeOn } from "../issue-1099/fees-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  AGAIN,
  fromTheStart,
  stepsIn,
  waitsIn,
  payoutReview,
  ARRIVED,
  BACK,
  GIVEN,
  LEFT,
  atTheEndOf,
  chargeOf,
  linkedChecking,
  money,
  paidOn,
  payoutBooks,
  processorFor,
  releaseAll,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";
import { faultsIn } from "./restore-check-harness";

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const INSTANT = {
  automatic: false,
  method: "instant",
  reconciliation_status: "not_applicable",
} as const;

const withOwnFee = (paid: PayoutFacts, fee: number) =>
  chargeOn(LEFT, -paid.amount, fee, {
    id: paid.balance_transaction ?? "",
    type: "payout",
    reporting_category: "payout",
    source_id: paid.id,
    source_kind: "payout",
    payment_intent: null,
  });

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: the costs that stand between a payout and its entry",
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

    const tenThousand = async ({ org, water }: PayoutBooks) =>
      await giftOn(db, org, GIVEN, [{ amount: 10_000, fund: water }]);

    it("says at the end of the month how much of a payout's fee the provider took back", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const gift = await tenThousand(books);
      const processor = processorFor(db, org);
      const fast = paidOn(LEFT, ARRIVED, 9800, INSTANT);
      const debit = withOwnFee(fast, 200);
      await processor.counts(chargeOf(gift, GIVEN, 10_000, 0));
      await processor.pays(fast, [], debit);
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await processor.counts(changed(debit, 0));
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        found: 1,
        items: [
          {
            kind: "processor_cost",
            id: debit.id,
            amount: -200,
            currency: "usd",
            state: "no_cost",
          },
        ],
      });
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        { [own]: 200 },
        {},
        { "Clean water": 10_000, [own]: -200 },
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("books what the provider takes for an instant payout with the payout itself", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const gift = await tenThousand(books);
      const processor = processorFor(db, org);
      const fast = paidOn(LEFT, LEFT, 9500, INSTANT);
      await processor.counts(chargeOf(gift, GIVEN, 10_000, 300));
      await processor.pays(fast, []);
      await processor.counts(withOwnFee(fast, 200));
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 10_000, [own]: -500 },
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    const returnedWithFee = async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const charge = chargeOf(await tenThousand(books), GIVEN, 10_000, 0);
      const processor = processorFor(db, org);
      const paid = paidOn(LEFT, ARRIVED, 10_000);
      const debit = await processor.pays(paid, [charge]);
      await linkedChecking(db, org);
      const back = await processor.takesBack(paid, BACK, { fee: 100 });

      const failed = await processor.says(paid, {
        status: "failed",
        failure_code: "account_closed",
        failure_balance_transaction: back.id,
      });

      await releaseAll(db, org);

      return { ...books, back, charge, debit, failed, paid, processor };
    };

    const afterRelease = async (
      { org }: Pick<PayoutBooks, "org">,
      payout: string,
    ) => {
      await releaseAll(db, org);
      const review = await payoutReview(db, org);
      const steps = stepsIn(review);
      const index = steps.findIndex(([id]) => id === payout);
      expect(steps[index]).toStrictEqual([
        payout,
        "payout_left",
        "waits",
        "movements_waiting",
        9900,
        null,
      ]);

      return {
        waits: waitsIn(review)[index],
        money: await money(db, org),
      };
    };

    const heldAt = (own: string, waiting: number) => ({
      waits: [["movement_not_ready", 1, waiting]],
      money: [{ "Clean water": 10_000, [own]: -100 }, {}, {}],
    });

    it("holds the next payout while two readings disagree about the return it lists", async () => {
      const { back, charge, debit, failed, processor, ...books } =
        await returnedWithFee();

      const { org } = books;
      const next = paidOn(AGAIN, AGAIN, 9900);
      const left = await processor.pays(next, [back]);
      const again = { ...changed(back, 40), created: debit.created - 1 };

      await fromTheStart(db, org);

      const { answer } = await readAll(
        db,
        await accountId(db, org.account),
        org.account,
        {
          components: [left, back, debit, again, charge],
          payouts: [failed, next],
          members: { [failed.id]: [debit, charge], [next.id]: [left, back] },
          pageSize: 3,
        },
      );

      expect(answer).toMatchObject({ outcome: "kept" });
      await role(db, null);
      await expect(afterRelease(books, next.id)).resolves.toStrictEqual(
        heldAt(books.own, 10_000),
      );
    });

    it("holds the next payout when no payout names the return it lists any more", async () => {
      const { back, paid, processor, ...books } = await returnedWithFee();
      await processor.says(paid, { failure_balance_transaction: null });
      const next = paidOn(AGAIN, AGAIN, 9900);
      await processor.pays(next, [back]);
      await expect(afterRelease(books, next.id)).resolves.toStrictEqual(
        heldAt(books.own, 10_000),
      );
    });

    it("asks once for the fee of a return that changed after a payout with a list took the return", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const gift = await tenThousand(books);
      const processor = processorFor(db, org);
      const paid = paidOn(LEFT, ARRIVED, 10_000);
      await processor.pays(paid, [chargeOf(gift, GIVEN, 10_000, 0)]);
      await linkedChecking(db, org);
      const back = await processor.takesBack(paid, BACK, { fee: 100 });
      await processor.pays(paidOn(AGAIN, AGAIN, 9900), [back]);
      await releaseAll(db, org);
      await processor.counts(changed(back, 40));
      const rest = dayIn(-1, 24);
      await processor.pays(paidOn(rest, rest, 60, INSTANT), []);
      expect(waitsIn(await payoutReview(db, org))[0]).toStrictEqual([
        ["cost_not_released", 1, 60],
      ]);
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 10_000, [own]: -40 },
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("takes a confirmed return with its own fee into the next listed payout", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const gift = await tenThousand(books);
      const processor = processorFor(db, org);
      const first = paidOn(LEFT, ARRIVED, 9700);
      await processor.pays(first, [chargeOf(gift, GIVEN, 10_000, 300)]);
      await linkedChecking(db, org);
      await releaseAll(db, org);

      const failure = await processor.takesBack(first, BACK, { fee: 100 });
      await processor.pays(paidOn(AGAIN, AGAIN, 9600), [failure]);
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 10_000, [own]: -400 },
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
    });

    it("books what the provider takes for a payout that came back", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const gift = await tenThousand(books);
      const processor = processorFor(db, org);
      const fast = paidOn(LEFT, ARRIVED, 9700, INSTANT);
      await processor.counts(chargeOf(gift, GIVEN, 10_000, 300));
      await processor.pays(fast, []);
      await processor.takesBack(fast, BACK, { fee: 100 });
      await linkedChecking(db, org);
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": 10_000, [own]: -400 },
        {},
        {},
      ]);

      await processor.pays(paidOn(AGAIN, AGAIN, 9600, INSTANT), []);
      await releaseAll(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 10_000, [own]: -400 },
      ]);
      await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });
  },
);
