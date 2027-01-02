import { stored } from "./accounting-entries-harness";
import { lostPosting } from "./lost-posting-harness";
import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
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

import { addEntity } from "../issue-1041/accounting-doorway-harness";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { listOf } from "../issue-1041/accounting-release-harness";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { releaseCosts } from "../issue-1099/fees-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  feeFund,
} from "../issue-2681/wp8a-rest2a-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import { addFund } from "./chart-of-accounts-harness";
import { workerFund } from "./openings-harness";
import {
  digestOf,
  previewed,
  readAgain,
  refusalsIn,
  sendSettled,
  settledPayout,
  settling,
  sharing,
  stepOf,
  takingBack,
  UNKNOWN,
  withUnknownMoney,
} from "./payouts-by-hand-harness";
import type { Shares } from "./payouts-by-hand-harness";
import {
  AGAIN,
  ARRIVED,
  BACK,
  GIVEN,
  LEFT,
  atTheEndOf,
  bookedMovements,
  bookedSteps,
  chargeOf,
  linkedChecking,
  money,
  onePayout,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releasePayouts,
  stepsIn,
  waitsIn,
} from "./payouts-harness";
import { released } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";

const FROM = "processor_clearing";

const TO = "payout_in_transit";

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: a person books a payout that Core can't, and takes it back",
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

    it("tells whose money it knows of a payout that waits for a person, and books what the person says", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { paid, fact, shares } = await withUnknownMoney(db, books);
      const review = await payoutReview(db, org);
      expect(waitsIn(review)[0]).toStrictEqual([["not_in_giving", 1, UNKNOWN]]);
      const { by_hand: open } = await stepOf(db, org, paid.id);

      const known: unknown = expect.arrayContaining([
        expect.objectContaining({ fund_id: books.water, amount: 6000 }),
        expect.objectContaining({ fund_id: books.operating, amount: 3700 }),
      ]);

      expect(open).toMatchObject({ known });

      const preview = await previewed(db, org, sharing(fact, shares));
      expect(preview).toMatchObject({
        outcome: "found",
        refusals: [],
        payout: {
          payout_id: paid.id,
          event: "payout_left",
          state: "in",
          amount: 11_700,
          accounting_date: LEFT,
        },
      });

      const releaseId = await settledPayout(db, org, sharing(fact, shares));
      expect(releaseId).toMatch(/^[0-9a-f-]{36}$/u);
      await expect(bookedSteps(db, org)).resolves.toStrictEqual([
        {
          payout: paid.id,
          event: "payout_left",
          date: LEFT,
          lines: [
            [TO, "Clean water", 6000],
            [TO, own, 3700],
            [TO, "School meals", UNKNOWN],
            [FROM, "Clean water", -6000],
            [FROM, own, -3700],
            [FROM, "School meals", -UNKNOWN],
          ],
        },
      ]);

      await linkedChecking(db, org);
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "School meals": -UNKNOWN },
        {},
        { "Clean water": 6000, "School meals": UNKNOWN, [own]: 3700 },
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("keeps one payout and one take-back if the form is filled in again after each went through", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { fact, shares } = await withUnknownMoney(db, books);

      for (const ask of [sharing(fact, shares), takingBack(fact)]) {
        const command = settling(org, ask, await previewed(db, org, ask));
        const lost = lostPosting(command);
        const first = await sendSettled(db, org, lost.first);
        expect(first).toMatchObject({ outcome: "applied" });
        const once = await stored(db, org);
        const newer = await previewed(db, org, ask);
        expect(newer.review_sha256).not.toBe(command.p_review_sha256);
        await expect(
          sendSettled(db, org, lost.retryOriginal()),
        ).resolves.toEqual({ ...first, outcome: "exact_replay" });
        await expect(stored(db, org)).resolves.toEqual(once);
      }
    });

    it("keeps Core's release off what a person booked, and a person off what Core booked or can book", async () => {
      const books = await payoutBooks(db);
      const { org, water, operating } = books;

      const { paid: other } = await onePayout(db, books, {}, [
        BACK,
        BACK,
        AGAIN,
      ]);

      const { fact, shares, paid } = await withUnknownMoney(db, books);
      const both = sharing(fact, shares);
      const asked = settling(org, both, await previewed(db, org, both));
      await settledPayout(db, org, both);
      expect(
        stepsIn(await payoutReview(db, org)).filter(
          ([id, event]) => id === paid.id && event === "payout_left",
        ),
      ).toStrictEqual([]);
      await expect(sendSettled(db, org, asked)).resolves.toStrictEqual({
        outcome: "stale",
      });
      await expect(previewed(db, org, both)).resolves.toMatchObject({
        outcome: "stale",
      });

      const { fact: plain } = await stepOf(db, org, other.id);
      const known = { [water]: 6000, [operating]: 3700 };
      expect(
        refusalsIn(await previewed(db, org, sharing(plain, known))),
      ).toStrictEqual(["core_books_it"]);
      await releasePayouts(db, org);
      await expect(
        previewed(db, org, sharing(plain, known)),
      ).resolves.toMatchObject({ outcome: "stale" });
      expect(
        refusalsIn(await previewed(db, org, takingBack(plain))),
      ).toStrictEqual(["payout_not_by_hand"]);
      await expect(
        previewed(db, org, sharing(randomUUID(), known)),
      ).resolves.toMatchObject({ outcome: "not_found" });
    });

    it("leaves a payout to Core that only waits for something to be released", async () => {
      const books = await payoutBooks(db);
      const { org, water, operating } = books;
      const { paid } = await onePayout(db, books);
      await released(db, org, {}, month(-1));
      const { fact } = await stepOf(db, org, paid.id);

      const preview = await previewed(
        db,
        org,
        sharing(fact, { [water]: 6000, [operating]: 3700 }),
      );

      expect(refusalsIn(preview)).toStrictEqual(["release_first"]);
      expect(digestOf(preview)).toBeNull();
      expect(preview).toMatchObject({
        payout: { waits: [{ reason: "cost_not_released" }], by_hand: null },
      });
    });

    it("refuses an earlier review after booking and taking back the same payout", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { fact, shares } = await withUnknownMoney(db, books);
      const payout = sharing(fact, shares);
      const earlier = settling(org, payout, await previewed(db, org, payout));
      await settledPayout(db, org, payout);
      await settledPayout(db, org, takingBack(fact));
      await expect(sendSettled(db, org, earlier)).resolves.toStrictEqual({
        outcome: "stale",
      });
      await settledPayout(db, org, payout);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("refuses another legal entity’s Fund in the same organization", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { fact } = await withUnknownMoney(db, books);
      const entity = await addEntity(db, org.tenant);
      const another = await addFund(db, { tenant: org.tenant, entity });
      const payout = sharing(fact, { [another]: 11_700 });
      await expect(previewed(db, org, payout)).resolves.toMatchObject({
        outcome: "found",
        refusals: [{ reason: "fund_unknown", fund_id: another }],
      });
      await expect(
        sendSettled(
          db,
          org,
          settling(org, payout, await previewed(db, org, payout)),
        ),
      ).resolves.toMatchObject({
        outcome: "refused",
        reason: "fund_unknown",
      });
    });

    it("takes a share of the Fund for added fees, but no shares that don't add up, nor a Fund that isn't the organization's to use", async () => {
      const books = await payoutBooks(db);
      const { org, water, operating } = books;
      const { fact } = await withUnknownMoney(db, books);
      const elsewhere = await payoutBooks(db);
      const worker = await workerFund(db, org);
      const fees = await feeFund(db, org);

      const asked: readonly (readonly [Shares, readonly JsonObject[]])[] = [
        [{ [water]: 11_699 }, [{ reason: "shares_differ", difference: 1 }]],
        [
          { [water]: 12_700, [operating]: -999 },
          [{ reason: "shares_differ", difference: -1 }],
        ],
        [
          { [elsewhere.water]: 11_700 },
          [{ reason: "fund_unknown", fund_id: elsewhere.water }],
        ],
        [{ [worker]: 11_700 }, [{ reason: "fund_unknown", fund_id: worker }]],
        [{ [water]: 12_700, [operating]: -1000 }, []],
        [{ [water]: 11_000, [fees]: 700 }, []],
      ];

      for (const [shares, refusals] of asked) {
        await expect(
          previewed(db, org, sharing(fact, shares)),
        ).resolves.toMatchObject({ outcome: "found", refusals });
      }
    });

    it("takes a wrong share back, and Core books the payout once it can", async () => {
      const books = await payoutBooks(db);
      const { org, own, water, operating, meals } = books;

      const gift = await giftOn(db, org, GIVEN, [
        { amount: 6000, fund: water },
        { amount: 4000, fund: operating },
      ]);

      const late = await giftOn(db, org, GIVEN, [
        { amount: 2000, fund: water },
      ]);

      const first = chargeOf(gift, GIVEN, 10_000, 300);
      const second = chargeOf(late, GIVEN, 2000, 0, 1);
      const paid = paidOn(LEFT, ARRIVED, 11_700);
      const processor = processorFor(db, org);
      await processor.pays(paid, [first]);
      await processor.counts(second);
      await bookedMovements(db, org);
      const { fact, reason } = await stepOf(db, org, paid.id);
      expect(reason).toBe("payout_differs");
      const wrong = { [water]: 6000, [operating]: 3700, [meals]: 2000 };
      await settledPayout(db, org, sharing(fact, wrong));

      const preview = await previewed(db, org, takingBack(fact));
      expect(preview).toMatchObject({
        refusals: [],
        payout: {
          event: "payout_taken_back",
          state: "in",
          amount: 11_700,
          accounting_date: LEFT,
        },
      });
      await settledPayout(db, org, takingBack(fact));
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": 8000, [own]: 3700 },
        {},
        {},
      ]);
      await expect(previewed(db, org, takingBack(fact))).resolves.toMatchObject(
        { outcome: "stale" },
      );

      await readAgain(db, org, paid.id);
      await processor.pays(paid, [first, second]);
      expect(stepsIn(await payoutReview(db, org))[0]).toStrictEqual([
        paid.id,
        "payout_left",
        "in",
        null,
        11_700,
        LEFT,
      ]);
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { "Clean water": 8000, [own]: 3700 },
        {},
      ]);
      await linkedChecking(db, org);
      await releasePayouts(db, org);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org)).resolves.toMatchObject({
        state: "clear",
      });
      expect(
        (await bookedSteps(db, org)).map(({ event, date }) => [event, date]),
      ).toStrictEqual([
        ["payout_left", LEFT],
        ["payout_left", LEFT],
        ["payout_taken_back", LEFT],
        ["payout_arrived", ARRIVED],
      ]);
    });

    it("takes the arrival back before the leaving, and lets both be booked again", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { fact, shares, paid } = await withUnknownMoney(db, books);
      await linkedChecking(db, org);
      await settledPayout(db, org, sharing(fact, shares));

      const { fact: arrival } = await stepOf(
        db,
        org,
        paid.id,
        "payout_arrived",
      );

      await releasePayouts(db, org);
      expect(
        refusalsIn(await previewed(db, org, takingBack(fact))),
      ).toStrictEqual(["later_step_booked"]);
      await settledPayout(db, org, takingBack(arrival));
      await expect(money(db, org)).resolves.toStrictEqual([
        { "School meals": -UNKNOWN },
        { "Clean water": 6000, "School meals": UNKNOWN, [own]: 3700 },
        {},
      ]);
      await settledPayout(db, org, takingBack(fact));
      await settledPayout(db, org, sharing(fact, { [books.water]: 11_700 }));
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": -5700, [own]: 3700 },
        {},
        { "Clean water": 11_700 },
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("gives the same shares back when a payout that a person booked fails", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;

      const { fact, shares, paid, processor } = await withUnknownMoney(
        db,
        books,
      );

      await settledPayout(db, org, sharing(fact, shares));
      await processor.takesBack(paid, BACK);
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": 6000, [own]: 3700 },
        {},
        {},
      ]);
      expect(
        refusalsIn(await previewed(db, org, takingBack(fact))),
      ).toStrictEqual(["later_step_booked"]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("takes back into the first open month what a closed month holds, and books it there again", async () => {
      const books = await payoutBooks(db);
      const { org, own, water } = books;
      const then = dayIn(-2, 10);

      const gift = await giftOn(db, org, then, [{ amount: 5000, fund: water }]);

      const processor = processorFor(db, org);
      const charge = chargeOf(gift, then, 5000, 100);
      const paid = paidOn(dayIn(-2, 20), dayIn(-2, 22), 4900);
      await processor.pays(paid, []);
      await processor.counts(charge);
      await bookedMovements(db, org, month(-2));
      const { fact } = await stepOf(db, org, paid.id);
      await settledPayout(db, org, sharing(fact, { [books.meals]: 4900 }));
      await softClose(db, org, month(-3), month(-2));
      await hardClose(db, org, month(-3), month(-2));

      const preview = await previewed(db, org, takingBack(fact));
      expect(preview).toMatchObject({
        refusals: [],
        payout: { accounting_date: month(-1), happened_on: dayIn(-2, 20) },
      });
      await settledPayout(db, org, takingBack(fact));
      await readAgain(db, org, paid.id);
      await processor.pays(paid, [charge]);
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { "Clean water": 5000, [own]: -100 },
        {},
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await expect(atTheEndOf(db, org, month(-2))).resolves.toMatchObject({
        items: [{ kind: "payout", what: "payout_arrived" }],
      });
    });

    it("asks for a reason, for the reviewed shares and for a right to book by hand", async () => {
      const books = await payoutBooks(db);
      const { org, water } = books;
      const { fact, shares } = await withUnknownMoney(db, books);
      const asked = sharing(fact, shares);
      const preview = await previewed(db, org, asked);

      for (const [reason, problem] of [
        [" ", "reason_missing"],
        ["x".repeat(501), "reason_too_long"],
      ] as const) {
        await expect(
          sendSettled(
            db,
            org,
            settling(org, asked, preview, { p_reason: reason }),
          ),
        ).resolves.toStrictEqual({ outcome: "invalid", reason: problem });
      }

      await expect(
        sendSettled(
          db,
          org,
          settling(org, sharing(fact, { [water]: 11_700 }), preview),
        ),
      ).resolves.toStrictEqual({ outcome: "stale" });

      const sent = settling(org, asked, preview);
      const answer = await sendSettled(db, org, sent);
      expect(answer).toMatchObject({ outcome: "applied" });
      await expect(sendSettled(db, org, sent)).resolves.toStrictEqual({
        ...answer,
        outcome: "exact_replay",
      });
      await expect(
        sendSettled(db, org, {
          ...sent,
          p_payout: sharing(fact, { [water]: 11_700 }),
        }),
      ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
      await expect(
        sendSettled(db, org, {
          ...sent,
          p_payout: { ...asked, treatment: "first_open_month" },
        }),
      ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
      await expect(
        sendSettled(db, org, { ...sent, p_reason: "Another reason." }),
      ).resolves.toStrictEqual({ outcome: "semantic_conflict" });

      for (const payout of [
        {},
        { fact_id: fact },
        { fact_id: fact, shares: [] },
        { fact_id: fact, shares: "all" },
        { fact_id: fact, take_back: false },
        { ...asked, take_back: true },
        { ...asked, amount: 11_700 },
        { fact_id: fact, shares: [{ fund_id: water, amount: 0 }] },
        { fact_id: fact, shares: [{ fund_id: water, amount: 1.5 }] },
        {
          fact_id: fact,
          shares: [
            { fund_id: water, amount: 1 },
            { fund_id: water, amount: 2 },
          ],
        },
      ]) {
        await db.query("SAVEPOINT asked");
        await expect(
          previewed(db, org, payout),
          JSON.stringify(payout),
        ).resolves.toStrictEqual({ error: "22023" });
        await db.query("ROLLBACK TO SAVEPOINT asked");
      }
    });

    it("lists a payout that a person booked in its release, and says so at its entry", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { fact, shares, paid } = await withUnknownMoney(db, books);
      const releaseId = await settledPayout(db, org, sharing(fact, shares));

      const { rows } = await db.query(
        `SELECT i.payout_by_hand, i.payout_round,
                i.intent_content::jsonb #> '{payout,by_hand}' AS by_hand, r.reason
           FROM private.accounting_posting_intents AS i
           JOIN private.accounting_release_gifts AS g ON g.posting_intent_id = i.id
           JOIN private.accounting_releases AS r ON r.id = g.release_id
          WHERE r.id = $1`,
        [releaseId],
      );

      expect(rows).toStrictEqual([
        {
          payout_by_hand: true,
          payout_round: 1,
          by_hand: {
            because: "movements_waiting",
            snapshot_revision: 1,
            waits: [{ reason: "not_in_giving", count: 1, amount: UNKNOWN }],
          },
          reason: "The bank statement and the agency's letter say whose it is.",
        },
      ]);
      expect(paid.amount).toBe(11_700);
    });

    it("books again by hand what was taken back, and counts a cost that came late only once", async () => {
      const books = await payoutBooks(db);
      const { org, own, water, operating } = books;
      const { paid } = await onePayout(db, books, { amount: 9800 });
      await released(db, org, {}, month(-1));
      await releaseCosts(db, org, { p_month_start: month(-1) });
      const { fact, reason } = await stepOf(db, org, paid.id);
      expect(reason).toBe("payout_differs");
      const one = sharing(fact, { [water]: 9800 });
      const two = sharing(fact, { [water]: 6100, [operating]: 3700 });
      await settledPayout(db, org, one);
      await settledPayout(db, org, takingBack(fact));
      await settledPayout(db, org, two);
      await settledPayout(db, org, takingBack(fact));
      await settledPayout(db, org, two);
      await expect(money(db, org)).resolves.toStrictEqual([
        { "Clean water": -100 },
        { "Clean water": 6100, [own]: 3700 },
        {},
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      expect(listOf((await payoutReview(db, org)).payouts)).toMatchObject([
        { event: "payout_arrived" },
      ]);
    });
  },
);
