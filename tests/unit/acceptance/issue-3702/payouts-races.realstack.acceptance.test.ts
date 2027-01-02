import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { release } from "../issue-1041/accounting-release-harness";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { providerFeeOn, releaseCosts } from "../issue-1099/fees-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { begun, lastDay, settle } from "./bank-reconciliation-harness";
import {
  AGAIN,
  GIVEN,
  LEFT,
  bookedMovements,
  bookedSteps,
  chargeOf,
  givenBack,
  link,
  linkedChecking,
  money,
  onItsWay,
  onePayout,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releasePayouts,
  releasingPayouts,
  stepsIn,
  waitsIn,
} from "./payouts-harness";
import {
  afterInstant,
  nextGift,
  NEXT,
  NO_LIST,
} from "./instant-payouts-harness";
import { released } from "./posted-gifts-harness";

const UNLISTED = {
  automatic: false,
  reconciliation_status: "not_applicable",
} as const;

const APPLIED = { outcome: "applied" };

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: two people and one payout at the same moment",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function together<Scene>(
      prepare: () => Promise<Scene>,
      run: (
        scene: Scene,
        sessions: { s1: Client; s2: Client; pid2: number },
      ) => Promise<void>,
    ) {
      const s1 = new Client({ connectionString: copy.url });
      const s2 = new Client({ connectionString: copy.url });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        await db.query("BEGIN");
        const scene = await prepare();
        await role(db, null);
        await db.query("COMMIT");
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        await run(scene, { s1, s2, pid2: await pidOf(s2) });
      } finally {
        await Promise.all([s1.end(), s2.end()]);
      }
    }

    const commit = async (session: Client) => {
      await role(session, null);
      await session.query("COMMIT");
      await session.query("BEGIN");
    };

    it("books a payout once when two people release it at once", () =>
      together(
        async () => {
          const books = await payoutBooks(db);
          await onePayout(db, books);
          await bookedMovements(db, books.org);

          return books;
        },
        async ({ org }, { s1, s2, pid2 }) => {
          const review = await payoutReview(s1, org);
          await commit(s1);
          await expect(
            release(s1, org, releasingPayouts(org, review)),
          ).resolves.toMatchObject(APPLIED);
          const second = release(s2, org, releasingPayouts(org, review));
          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await commit(s1);
          await expect(second).resolves.not.toMatchObject(APPLIED);
          await commit(s2);
          await expect(bookedSteps(db, org)).resolves.toHaveLength(1);
        },
      ));

    it("leaves the unavailable money once when two people release the automatic payout", () =>
      together(
        async () => {
          const books = await afterInstant(db);
          await nextGift(db, books);
          const paid = paidOn(NEXT, NEXT, 20_000, NO_LIST);
          await books.processor.pays(paid, []);
          await released(db, books.org, {}, month(-1));

          return { org: books.org, paid };
        },
        async ({ org, paid }, { s1, s2, pid2 }) => {
          const review = await payoutReview(s1, org);
          await commit(s1);
          await expect(
            release(s1, org, releasingPayouts(org, review)),
          ).resolves.toMatchObject(APPLIED);
          const second = release(s2, org, releasingPayouts(org, review));
          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await commit(s1);
          await expect(second).resolves.not.toMatchObject(APPLIED);
          await commit(s2);
          expect(
            (await bookedSteps(db, org)).filter(
              (step) => step.payout === paid.id && step.event === "payout_left",
            ),
          ).toHaveLength(1);
          expect(stepsIn(await payoutReview(s1, org))).toStrictEqual([]);
        },
      ));

    it("waits for the release of its last movement and then books it", () =>
      together(
        async () => {
          const books = await payoutBooks(db);
          await onePayout(db, books);
          await released(db, books.org, {}, month(-1));

          return books;
        },
        async ({ org }, { s1, s2, pid2 }) => {
          await releaseCosts(s1, org);
          const early = payoutReview(s2, org);
          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await commit(s1);
          expect(stepsIn(await early)[0]?.[2]).toBe("in");
          await releasePayouts(s2, org);
          await commit(s2);
          await expect(bookedSteps(db, org)).resolves.toHaveLength(1);
        },
      ));

    it("books the arrival that was reviewed while the provider takes it back, and the return after it", () =>
      together(
        async () => {
          const books = await payoutBooks(db);
          const one = await onItsWay(db, books);
          await linkedChecking(db, books.org);

          return { ...books, ...one };
        },
        async ({ org, own, paid, processor }, { s1, s2 }) => {
          const review = await payoutReview(s2, org);
          await db.query("BEGIN");
          await processor.takesBack(paid, dayIn(-1, 18));
          await expect(
            release(s2, org, releasingPayouts(org, review)),
          ).resolves.toMatchObject(APPLIED);
          await commit(s2);
          await db.query("COMMIT");
          await releasePayouts(s1, org);
          await commit(s1);
          await expect(money(db, org)).resolves.toStrictEqual([
            { "Clean water": 6000, [own]: 3700 },
            {},
            {},
          ]);
        },
      ));

    it("never books an arrival after its return", () =>
      together(
        async () => {
          const books = await payoutBooks(db);
          const one = await onItsWay(db, books);
          await linkedChecking(db, books.org);
          const review = await payoutReview(db, books.org);
          await one.processor.takesBack(one.paid, dayIn(-1, 18));

          return { ...books, ...one, review };
        },
        async ({ org, own, review }, { s1, s2, pid2 }) => {
          await releasePayouts(s1, org);
          const late = release(s2, org, releasingPayouts(org, review));
          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await commit(s1);
          await expect(late).resolves.not.toMatchObject(APPLIED);
          await commit(s2);
          await expect(money(db, org)).resolves.toStrictEqual([
            { "Clean water": 6000, [own]: 3700 },
            {},
            {},
          ]);
        },
      ));

    it("lets an arrival wait for the end of a reconciliation of its day, and then keeps it out", () =>
      together(
        async () => {
          const books = await payoutBooks(db);
          await onItsWay(db, books);
          const { bank } = await linkedChecking(db, books.org);

          const work = await begun(db, books.org, bank, {
            end_date: lastDay(-1),
            closing_balance: 0,
          });

          const review = await payoutReview(db, books.org);

          return { ...books, work, review };
        },
        async ({ org, work, review }, { s1, s2, pid2 }) => {
          await expect(settle(s1, org, work, "finish")).resolves.toMatchObject(
            APPLIED,
          );
          const late = release(s2, org, releasingPayouts(org, review));
          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await commit(s1);
          await expect(late).resolves.not.toMatchObject(APPLIED);
          await commit(s2);
          expect(stepsIn(await payoutReview(s2, org))[0]?.[3]).toBe(
            "bank_balance_reconciled",
          );
          await commit(s2);
        },
      ));

    it("books the bank account that was linked when it is released, not the one that is being chosen", () =>
      together(
        async () => {
          const books = await payoutBooks(db);
          await onItsWay(db, books);
          await linkedChecking(db, books.org);
          const review = await payoutReview(db, books.org);

          return { ...books, review };
        },
        async ({ org, review }, { s1, s2, pid2 }) => {
          await expect(
            link(s1, org, null, { p_expected_revision: 1 }),
          ).resolves.toMatchObject(APPLIED);
          const late = release(s2, org, releasingPayouts(org, review));
          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await commit(s1);
          await expect(late).resolves.not.toMatchObject(APPLIED);
          await commit(s2);
          expect(stepsIn(await payoutReview(s2, org))[0]?.[3]).toBe(
            "destination_not_linked",
          );
          await commit(s2);
        },
      ));

    it("takes a refund into the payout that holds it, not into the one that is being booked", () =>
      together(
        async () => {
          const books = await payoutBooks(db);
          const one = await onePayout(db, books);
          await bookedMovements(db, books.org);

          const refund = await givenBack(
            db,
            books.org,
            one.gift,
            1000,
            dayIn(-1, 13),
          );

          const later = paidOn(dayIn(-1, 22), dayIn(-1, 23), -1000);
          await one.processor.pays(later, [refund]);

          return { ...books, ...one, later };
        },
        async ({ org, paid, later }, { s1 }) => {
          const review = await payoutReview(s1, org);
          expect(
            stepsIn(review)
              .filter((step) => step[1] === "payout_left")
              .map((step) => [step[0], step[2]]),
          ).toStrictEqual([
            [paid.id, "in"],
            [later.id, "waits"],
          ]);
          await releasePayouts(s1, org);
          await commit(s1);
          expect((await bookedSteps(db, org))[0]?.lines).toContainEqual([
            "payout_in_transit",
            "Clean water",
            6000,
          ]);
        },
      ));

    describe("while the provider tells of an older fee", () => {
      const byBalance = (left: string, amount: number) =>
        paidOn(left, left, amount, UNLISTED);

      const fee = () => providerFeeOn(dayIn(-1, 13), 200);

      const readyToLeave = async () => {
        const { org, water } = await payoutBooks(db);
        const processor = processorFor(db, org);

        const gift = await giftOn(db, org, GIVEN, [
          { amount: 10_000, fund: water },
        ]);

        await processor.counts(chargeOf(gift, GIVEN, 10_000, 0));
        await processor.pays(byBalance(LEFT, 5000), []);
        await released(db, org);

        return { org, processor };
      };

      const asked = [["cost_not_released", 1, -200]];

      it("waits for the end of the reading, and then for the fee", () =>
        together(readyToLeave, async ({ org, processor }, { s2, pid2 }) => {
          const review = await payoutReview(s2, org);
          await commit(s2);
          await db.query("BEGIN");
          await processor.counts(fee());
          const late = release(s2, org, releasingPayouts(org, review));
          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await db.query("COMMIT");
          await expect(late).resolves.not.toMatchObject(APPLIED);
          await commit(s2);
          expect(waitsIn(await payoutReview(s2, org))[0]).toStrictEqual(asked);
        }));

      it("lets the reading wait for the release, and asks for the fee before the next payout", () =>
        together(readyToLeave, async ({ org, processor }, { s1, s2 }) => {
          await releasePayouts(s1, org);
          await db.query("BEGIN");
          const reading = processor.counts(fee());
          await expect(blockedBy(s2, await pidOf(db))).resolves.toBe(true);
          await commit(s1);
          await reading;
          await processor.pays(byBalance(AGAIN, 4800), []);
          await db.query("COMMIT");
          expect(waitsIn(await payoutReview(s2, org))).toContainEqual(asked);
        }));
    });
  },
);
