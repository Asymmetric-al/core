import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  bookedFor,
  dayIn,
  giftOn,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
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
import { disputeTold } from "./dispute-books-harness";
import { lastDay } from "./bank-reconciliation-harness";
import { givingKit, rowsIn } from "./openings-harness";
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
  refundOf,
  releaseAll,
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

    async function refundAtBoundary(offset: number) {
      const { org, water } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const start = month(-3);
      const next = month(-2);
      const given = dayIn(-3, 6);

      const gift = await giftOn(db, org, given, [
        { amount: 10_000, fund: water },
      ]);

      await processor.counts(chargeOf(gift, given, 10_000, 0));
      await releaseAll(db, org);
      await role(db, null);

      const {
        rows: [boundary],
      } = await db.query<{ seconds: number }>(
        "SELECT extract(epoch FROM $2::date::timestamp AT TIME ZONE tax_time_zone)::int AS seconds FROM private.accounting_native_decisions WHERE tenant_id = $1 AND outcome = 'approved'",
        [org.tenant, next],
      );

      if (!boundary) {
        throw new Error("Expected an approved opening with a time zone");
      }

      const move = async (seconds: number, id?: string) => {
        const time = boundary.seconds + seconds;
        const at = new Date(time * 1000).toISOString();

        const refund = await givingKit(db).refund(org, gift.stage, {
          status: id ? "failed" : "succeeded",
          cents: 4000,
          at,
          created: at,
          id,
        });

        await processor.counts({
          ...refundOf(gift, refund.id, next, 4000, Boolean(id)),
          created: time,
          available_on: time,
        });

        return refund.id;
      };

      const id = await move(offset);
      await softClose(db, org, start);

      return {
        org,
        gift,
        start,
        next,
        fail: (seconds: number) => move(seconds, id),
      };
    }

    it("leaves a refund one second into next month for that month", () =>
      inTx(db, async () => {
        const { org, start, next } = await refundAtBoundary(1);
        await closed(db, org, start);
        await expect(
          findingOf(db, org, next, "gift_changes"),
        ).resolves.toMatchObject({ state: "open", found: 1 });
      }));

    it("lets a refund and its failure cancel on the last day", () =>
      inTx(db, async () => {
        const { org, start, fail } = await refundAtBoundary(-2);
        await expect(tryToClose(db, org, start)).resolves.toStrictEqual(
          unfinished("gift_changes"),
        );
        await fail(-1);
        await closed(db, org, start);
      }));

    it("keeps the last day open until the refund is booked even when it failed the next day", () =>
      inTx(db, async () => {
        const { org, gift, start, next, fail } = await refundAtBoundary(-2);
        await expect(tryToClose(db, org, start)).resolves.toStrictEqual(
          unfinished("gift_changes"),
        );
        await fail(1);
        await expect(tryToClose(db, org, start)).resolves.toStrictEqual(
          unfinished("gift_changes"),
        );
        await releaseRefunds(db, org);
        await expect(
          findingOf(db, org, next, "gift_changes"),
        ).resolves.toMatchObject({ state: "open", found: 1 });
        await closed(db, org, start);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          { event: "refund", date: lastDay(-3) },
          { event: "refund_returned", date: next },
        ]);
        await expect(
          findingOf(db, org, next, "gift_changes"),
        ).resolves.toMatchObject({ state: "clear" });
      }));

    it("leaves a future dispute for its own month", () =>
      inTx(db, async () => {
        const { org } = await payoutBooks(db);
        const gift = await giftOn(db, org, dayIn(-3, 6));
        await processorFor(db, org).counts(
          chargeOf(gift, dayIn(-3, 6), 10_000, 0),
        );
        await releaseAll(db, org);
        await disputeTold(db, org, gift, {
          on: month(-2),
          status: "needs_response",
          cents: 4000,
        });
        await softClose(db, org, month(-3));
        await closed(db, org, month(-3));

        for (const code of ["gift_changes", "ended_disputes"] as const) {
          await expect(
            findingOf(db, org, month(-2), code),
          ).resolves.toMatchObject({ state: "open", found: 1 });
        }
      }));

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
