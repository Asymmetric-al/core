import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  UNNAMED,
  booksWithAnOpening,
  dayIn,
  noonOf,
  releaseRefunds,
  stateOf,
  waitsFor,
} from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { reportsServiceFor } from "./accounting-reports-harness";
import {
  disputeTold,
  owedByTheProvider,
  paymentOf,
  stepsBooked,
} from "./dispute-books-harness";
import { disputesKit } from "./openings-disputes-harness";
import { givingKit } from "./openings-harness";
import { faultsIn } from "./restore-check-harness";
import { reference } from "./settle-message-harness";

const OPENED = dayIn(-2, 12);

const ENDED = dayIn(-2, 20);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: disputes around the opening of the books",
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

    const changed = async (org: Books) => {
      const answer = await reportsServiceFor(db, org.finance).getReportGaps({
        lastMonth: month(-2),
      });

      return answer.outcome === "found" ? answer.gaps.giftsChanged : null;
    };

    async function carriedDispute() {
      const id = reference("dp");

      const books = await booksWithAnOpening(db, async (org, gift) => {
        await disputeTold(
          db,
          org,
          { stage: { pi: await paymentOf(db, gift) } },
          { id, cents: 5000, status: "needs_response", on: dayIn(-4, 20) },
        );

        return disputesKit(db).holding(org.fund, 5000, { gift_id: gift });
      });

      return { ...books, id };
    }

    it("books the win of a dispute the opening held, without booking the hold again", () =>
      inTx(db, async () => {
        const { org, gift, id } = await carriedDispute();

        await expect(stateOf(db, org)).resolves.toStrictEqual([]);
        await disputeTold(db, org, gift, {
          status: "won",
          cents: 5000,
          on: ENDED,
          id,
        });
        await expect(stateOf(db, org)).resolves.toStrictEqual([
          ["dispute_won", "in", null, ENDED],
        ]);
        await releaseRefunds(db, org);
        await expect(stepsBooked(db, gift.gift)).resolves.toMatchObject([
          { event: "dispute_won" },
        ]);
      }));

    it("books a dispute of a gift from before the opening in the Fund that its terms name", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(db);
        const faults = await faultsIn(db, org);

        const id = await disputeTold(db, org, gift, {
          status: "needs_response",
          cents: 10_000,
          on: OPENED,
        });

        await releaseRefunds(db, org);
        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 10_000,
          on: ENDED,
          id,
        });
        await releaseRefunds(db, org);
        await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
        await expect(stepsBooked(db, gift.gift)).resolves.toMatchObject([
          { event: "dispute_opened" },
          { event: "dispute_lost" },
        ]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual(faults);
      }));

    it.each(["won", "prevented"] as const)(
      "leaves no step to book when the earlier %s message arrives before approval and puts the end before the opening",
      (status) =>
        inTx(db, async () => {
          const { org, gift } = await booksWithAnOpening(
            db,
            async (books, posted) => {
              const paid = { stage: { pi: await paymentOf(db, posted) } };

              const id = await disputeTold(db, books, paid, {
                status: "needs_response",
                cents: 5000,
                on: dayIn(-4, 15),
              });

              for (const on of [ENDED, dayIn(-4, 20)]) {
                await disputeTold(db, books, paid, {
                  id,
                  status,
                  cents: 5000,
                  on,
                });
              }

              return UNNAMED(books);
            },
          );

          await expect(changed(org)).resolves.toBe(0);
          await expect(stateOf(db, org)).resolves.toStrictEqual([]);
          await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([]);
        }),
    );

    it.each(["won", "prevented"])(
      "keeps a hold and its %s decision reported after approval out of the opening even after a date correction",
      (status) =>
        inTx(db, async () => {
          const { org, gift } = await booksWithAnOpening(db);
          const giving = givingKit(db);
          const opened = noonOf(dayIn(-4, 15));

          const { id } = await giving.dispute(org, gift.stage, {
            status: "needs_response",
            cents: 5000,
            at: opened,
            created: opened,
          });

          const end = { id, status, cents: 5000, created: opened };
          await giving.dispute(org, gift.stage, {
            ...end,
            at: noonOf(ENDED),
          });
          await expect(changed(org)).resolves.toBe(1);
          await expect(stateOf(db, org)).resolves.toStrictEqual([
            ["dispute_opened", "choose", "later_fiscal_year", null],
            ...waitsFor(
              "dispute_step_first",
              status === "won" ? "dispute_won" : "dispute_called_off",
            ),
          ]);

          await giving.dispute(org, gift.stage, {
            ...end,
            at: noonOf(dayIn(-4, 20)),
          });
          await expect(changed(org)).resolves.toBe(1);
          await expect(stateOf(db, org)).resolves.toStrictEqual([
            ["dispute_opened", "choose", "later_fiscal_year", null],
            ...waitsFor(
              "dispute_step_first",
              status === "won" ? "dispute_won" : "dispute_called_off",
            ),
          ]);
          await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([]);
        }),
    );

    it("keeps a loss and its return known at approval in the opening", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(
          db,
          async (owner, key) => {
            const prior = { stage: { pi: await paymentOf(db, key) } };
            const dispute = { id: reference("dp"), cents: 5000 };

            await disputeTold(db, owner, prior, {
              ...dispute,
              status: "lost",
              on: dayIn(-4, 20),
            });
            await disputeTold(db, owner, prior, {
              ...dispute,
              status: "won",
              on: dayIn(-4, 22),
            });

            return UNNAMED(owner);
          },
        );

        await expect(changed(org)).resolves.toBe(0);
        await expect(stateOf(db, org)).resolves.toStrictEqual([]);
        await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([]);
      }));

    it.each([false, true])(
      "keeps both a loss and its return in review when the transaction began before approval but Giving accepted them later (opened first %s)",
      (openedFirst) =>
        inTx(db, async () => {
          const { org, gift } = await booksWithAnOpening(db);
          const dispute = { id: reference("dp"), cents: 5000 };

          const events = openedFirst
            ? ["dispute_opened", "dispute_lost"]
            : ["dispute_lost"];

          if (openedFirst) {
            await disputeTold(db, org, gift, {
              ...dispute,
              status: "needs_response",
              on: dayIn(-4, 15),
            });
          }

          await disputeTold(db, org, gift, {
            ...dispute,
            status: "lost",
            on: dayIn(-4, 20),
          });
          await expect(changed(org)).resolves.toBe(1);
          expect(
            (await stateOf(db, org)).map(([event]) => event),
          ).toStrictEqual(events);
          await disputeTold(db, org, gift, {
            ...dispute,
            status: "won",
            on: dayIn(-4, 22),
          });
          await expect(changed(org)).resolves.toBe(1);
          expect(
            (await stateOf(db, org)).map(([event]) => event),
          ).toStrictEqual([...events, "dispute_won_after_loss"]);
          await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([]);
        }),
    );

    it("counts a dispute of a gift from before the opening once it isn't in the opening", () =>
      inTx(db, async () => {
        const { org, gift, id } = await carriedDispute();

        await expect(changed(org)).resolves.toBe(0);
        await disputeTold(db, org, gift, {
          cents: 5000,
          status: "won",
          on: ENDED,
          id,
        });
        await expect(changed(org)).resolves.toBe(1);
      }));
  },
);
