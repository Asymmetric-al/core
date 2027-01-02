import { expect } from "vitest";
import type { Client } from "pg";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import { readText } from "../issue-2681/postgres-result";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold } from "./dispute-books-harness";
import {
  BACK,
  atTheEndOf,
  chargeOf,
  disputeMoved,
  linkedChecking,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  refundOf,
  releaseAll,
  waitsIn,
} from "./payouts-harness";
import {
  CLEAR,
  UNLISTED,
  notPosted,
  refundTold,
} from "./payouts-undone-harness";
import type { Staged } from "./payouts-undone-harness";
import { faultsIn } from "./restore-check-harness";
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

export const GIVEN = dayIn(-2, 10);

const EARLY = dayIn(-2, 14);

export const GONE = dayIn(-2, 16);

export const OUT = dayIn(-2, 20);

export const EARLIER = month(-2);

export async function refundThatFailed(
  db: Client,
  org: Books,
  gift: Staged,
  cents: number,
) {
  const id = await refundTold(db, org, gift, cents, "succeeded", {
    created: GONE,
  });

  return {
    gone: refundOf(gift, id, GONE, cents),
    comesBack: async () => {
      await refundTold(db, org, gift, cents, "failed", {
        created: GONE,
        at: BACK,
        id,
      });

      return refundOf(gift, id, BACK, cents, true);
    },
  };
}

const disputeThatWas =
  (status: "needs_response" | "lost") =>
  async (db: Client, org: Books, gift: Staged, cents: number) => {
    const id = await disputeTold(db, org, gift, { status, cents, on: GONE });

    return {
      gone: disputeMoved(gift, id, GONE, cents),
      comesBack: async () => {
        await disputeTold(db, org, gift, {
          status: "won",
          cents,
          on: BACK,
          id,
        });

        return disputeMoved(gift, id, BACK, cents, { back: true });
      },
    };
  };

export const REFUND = {
  what: "a refund that failed",
  waits: "refund_not_released",
  taken: refundThatFailed,
};

export const WON = {
  what: "a dispute that was won",
  waits: "dispute_not_released",
  taken: disputeThatWas("needs_response"),
};

export const WON_AFTER_ALL = {
  what: "a dispute that was lost and won after all",
  waits: "dispute_not_released",
  taken: disputeThatWas("lost"),
};

export type Way = (typeof WON)["taken"] | (typeof REFUND)["taken"];

export const BOTH_HALVES = (cents: number) => [
  ["movement", -cents, null],
  ["movement", cents, "decide_the_other_first"],
];

export async function nothingIsOpen(db: Client, org: Books) {
  await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
  expect(waitsIn(await payoutReview(db, org))).toStrictEqual([]);
  await expect(atTheEndOf(db, org, EARLIER)).resolves.toStrictEqual(CLEAR);
  await expect(atTheEndOf(db, org)).resolves.toStrictEqual(CLEAR);
  await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
}

export const bothMonths = async (db: Client, org: Books) => [
  (await atTheEndOf(db, org, EARLIER)).state,
  (await atTheEndOf(db, org)).state,
];

export async function bothHalvesBooked(db: Client, org: Books, fund: string) {
  const [gone] = await decidedBy(db, org);
  await bookedAsCost(db, org, fund, readText(gone?.money_id));
  await settledMoney(db, org, confirming(await onlyMoney(db, org)));
}

export async function outBeforeItWentBack(db: Client, taken: Way) {
  const { org, water, meals } = await payoutBooks(db);
  const processor = processorFor(db, org);
  const kept = await giftOn(db, org, GIVEN, [{ amount: 5000, fund: water }]);
  const late = await notPosted(db, org, meals, 3000, GIVEN);
  await processor.counts(
    chargeOf(kept, GIVEN, 5000, 0),
    chargeOf(late, GIVEN, 3000, 0, 1),
  );
  await processor.pays(paidOn(EARLY, EARLY, 8000, UNLISTED), []);
  await linkedChecking(db, org);
  const way = await taken(db, org, late, 3000);
  await processor.counts(way.gone);

  return {
    org,
    water,
    meals,
    late,
    processor,
    gone: way.gone,
    comesBack: async () => {
      const back = await way.comesBack();
      await processor.counts(back);

      return back;
    },
  };
}

export async function bookedByHand(db: Client, org: Books, fund: string) {
  const [came] = await decidedBy(db, org);
  const { id } = await accountFor(db, org, "other_income");
  await settledMoney(
    db,
    org,
    goingTo(readText(came?.money_id), "other_income", id, fund),
  );
  await settledMoney(db, org, confirming(await onlyMoney(db, org)));
  await releaseAll(db, org);
}

export async function takenOutAgain(
  db: Client,
  org: Books,
  amounts: readonly number[],
  state: string,
) {
  for (const amount of amounts) {
    const row = (await settledIn(db, org)).find(
      (one) => one.state === state && one.amount === amount,
    );

    await settledMoney(db, org, takingMoneyBack(readText(row?.money_id)));
  }

  await releaseAll(db, org);
}
