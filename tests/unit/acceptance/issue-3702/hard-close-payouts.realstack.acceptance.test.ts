import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { releaseCosts } from "../issue-1099/fees-harness";
import { month, softClose } from "./accounting-periods-harness";
import {
  closed,
  closedForGood,
  fillSlots,
  findingOf,
  notClear,
  tryToClose,
  unfinished,
} from "./hard-close-harness";
import { rowsIn } from "./openings-harness";
import {
  ARRIVED,
  GIVEN,
  bookedMovements,
  chargeOf,
  linkedChecking,
  onePayout,
  paidOn,
  payoutBooks,
  processorFor,
  releasePayouts,
} from "./payouts-harness";
import { released } from "./posted-gifts-harness";

const LAST = month(-1);

const EARLIER = [month(-3), month(-2)];

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: a month closes for good once the payment processor's money agrees",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db, ["close_payouts"]);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const payoutsIn = async (org: Books, start: string) =>
      rowsIn((await findingOf(db, org, start, "payouts")).items).map(
        ({ kind, what }) => [kind, what],
      );

    it("stays open until a payout left, arrived and is booked for both, and then closes", () =>
      inTx(db, async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        await onePayout(db, books);
        await closedForGood(db, org, ...EARLIER);
        await released(db, org, {}, LAST);
        await softClose(db, org, LAST);
        await expect(tryToClose(db, org, LAST)).resolves.toStrictEqual(
          unfinished("payouts"),
        );
        await expect(payoutsIn(org, LAST)).resolves.toStrictEqual([
          ["payout", "payout_left"],
          ["processor_cost", null],
        ]);
        await releaseCosts(db, org);
        await releasePayouts(db, org);
        await expect(payoutsIn(org, LAST)).resolves.toStrictEqual([
          ["payout", "payout_arrived"],
        ]);
        await linkedChecking(db, org);
        await releasePayouts(db, org);
        await expect(notClear(db, org, LAST)).resolves.toStrictEqual([]);
        await closed(db, org, LAST);
      }));

    it("stays open for a gift in the books that the processor never counted", () =>
      inTx(db, async () => {
        const { org, water } = await payoutBooks(db);

        const gift = await giftOn(db, org, GIVEN, [
          { amount: 5000, fund: water },
        ]);

        const charge = chargeOf(gift, GIVEN, 5000, 0);
        await released(db, org, {}, LAST);
        await closedForGood(db, org, ...EARLIER);
        await softClose(db, org, LAST);
        await expect(tryToClose(db, org, LAST)).resolves.toStrictEqual(
          unfinished("payouts"),
        );
        await expect(payoutsIn(org, LAST)).resolves.toStrictEqual([
          ["entry", "gift_posted"],
        ]);
        await processorFor(db, org).counts(charge);
        await closed(db, org, LAST);
      }));

    it("closes a month whose payout is still on its way to the bank when the month ends", () =>
      inTx(db, async () => {
        const { org, water } = await payoutBooks(db);
        const then = dayIn(-2, 25);

        const gift = await giftOn(db, org, then, [
          { amount: 5000, fund: water },
        ]);

        const charge = chargeOf(gift, then, 5000, 180);
        await processorFor(db, org).pays(paidOn(dayIn(-2, 27), ARRIVED, 4820), [
          charge,
        ]);
        await bookedMovements(db, org, month(-2));
        await linkedChecking(db, org);
        await releasePayouts(db, org);
        await closedForGood(db, org, ...EARLIER);
        await softClose(db, org, LAST);
        await expect(tryToClose(db, org, LAST)).resolves.toStrictEqual(
          unfinished("payouts"),
        );
        await releasePayouts(db, org);
        await closed(db, org, LAST);
      }));
  },
);
