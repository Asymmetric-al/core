import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { OPENING, dayAfter } from "./native-books-answers";
import {
  CHANGED,
  GIVEN,
  INCOMPLETE,
  LAST_MOMENT_BEFORE,
  LATER,
  disputed,
  noonFromOpening,
} from "./openings-disputes-harness";
import { saved, secondsAt } from "./openings-harness";
import {
  BEGAN,
  SECOND_DAY,
  THIRD_DAY,
  PREVENTED,
  providerDaysKit,
} from "./openings-provider-days-harness";
import { reference } from "./settle-message-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: an opening goes by the day the provider's money moved",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      giving,
      holding,
      opening,
      reports,
      withGift,
      heldGift,
      changesSince,
      stagedAt,
    } = providerDaysKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    describe("a dispute", () => {
      it.each([false, true])(
        "checks both movements when the withdrawal was later than creation (proof arrived after the decisions %s)",
        async (late) => {
          await inTx(db, async () => {
            const { org, stage, review } = await withGift(false);
            const gift = { A: org, pi: stage.pi };
            const created = noonFromOpening(-27);

            const hold = {
              id: reference("dp"),
              amount: 4000,
              created: secondsAt(created),
            };

            const first = await reports.dispute(
              gift,
              hold,
              secondsAt(late ? created : BEGAN),
            );

            const withdrawal = () =>
              reports.dispute(
                gift,
                {
                  ...hold,
                  status: "under_review",
                  balance_transactions: [
                    { amount: -4000, created: secondsAt(BEGAN) },
                  ],
                },
                secondsAt(noonFromOpening(-11)),
              );

            const tell = (status: string, at: string) =>
              reports.dispute(gift, { ...hold, status }, secondsAt(at));

            const early = late ? undefined : await withdrawal();
            const loss = await tell("lost", noonFromOpening(-20));
            const win = await tell("won", noonFromOpening(-8));
            const updated = early ?? (await withdrawal());
            const debit = await tell("lost", SECOND_DAY);
            const credit = await tell("won", THIRD_DAY);
            const changes = await changesSince(org, OPENING);

            const { rows } = await db.query(
              `SELECT kind, event_id, applied_event_id, happened_at, applied_happened_at
               FROM private.effective_gift_dispute_steps WHERE tenant_id = $1 ORDER BY step`,
              [org.tenant],
            );

            expect(rows).toMatchObject([
              {
                kind: "opened",
                event_id: updated.id,
                applied_event_id: first.id,
                happened_at: new Date(BEGAN),
                applied_happened_at: new Date(created),
              },
              {
                kind: "lost",
                event_id: debit.id,
                applied_event_id: loss.id,
                happened_at: new Date(SECOND_DAY),
              },
              {
                kind: "won_after_loss",
                event_id: credit.id,
                applied_event_id: win.id,
                happened_at: new Date(THIRD_DAY),
              },
            ]);
            const after = dayAfter(OPENING, 3);
            await expect(
              stagedAt(org, stage.donation, OPENING),
            ).resolves.toEqual([{ amount: 10_000 }]);
            await expect(
              stagedAt(org, stage.donation, THIRD_DAY.slice(0, 10)),
            ).resolves.toEqual([{ amount: 6000 }]);
            await expect(stagedAt(org, stage.donation, after)).resolves.toEqual(
              [{ amount: 10_000 }],
            );
            await expect(changesSince(org, after)).resolves.toEqual([
              { changed: false },
            ]);
            await expect(review()).resolves.toMatchObject({
              open_disputes: [
                { amount: 4000, parts: [{ amount: 4000, fund_id: org.fund }] },
              ],
            });
            await expect(opening(org)).resolves.toMatchObject(INCOMPLETE);
            await saved(
              db,
              org,
              holding(org.fund, 4000, { gift_reference: stage.donation }),
              { attested: true },
            );
            expect({ changes, approval: await opening(org) }).toMatchObject({
              changes: [{ changed: true }],
              approval: CHANGED,
            });
          });
        },
      );

      it.each([
        ["without a prevention", false],
        ["after a prevention", true],
      ] as const)(
        "ignores a repeated loss predating the hold %s",
        async (_when, reopened) => {
          await inTx(db, async () => {
            const { tell, giftsBefore } = await heldGift(
              reopened ? BEGAN : SECOND_DAY,
            );

            if (reopened) {
              await tell("prevented", PREVENTED);
              await tell("needs_response", SECOND_DAY);
            }

            await tell("lost", THIRD_DAY);
            await tell("won", LATER);
            await tell("lost", LAST_MOMENT_BEFORE);
            await expect(giftsBefore()).resolves.toEqual([10_000]);
            await tell("won", SECOND_DAY);
            await expect(giftsBefore()).resolves.toEqual([10_000]);
          });
        },
      );

      it.each([false, true])(
        "never restores a gift before the loss (older win delivered first %s)",
        async (olderFirst) => {
          await inTx(db, async () => {
            const { org, tell, giftsBefore } = await heldGift();
            const loss = await tell("lost", SECOND_DAY);

            const first = await tell(
              "won",
              olderFirst ? LAST_MOMENT_BEFORE : THIRD_DAY,
            );

            const second = await tell(
              "won",
              olderFirst ? THIRD_DAY : LAST_MOMENT_BEFORE,
            );

            await expect(giftsBefore()).resolves.toEqual([10_000]);
            await role(db, null);

            const effective = await db.query(
              `SELECT kind, event_id, applied_event_id, happened_at
                 FROM private.effective_gift_dispute_steps
                WHERE tenant_id = $1 AND step > 1 ORDER BY step`,
              [org.tenant],
            );

            expect(effective.rows).toEqual([
              {
                kind: "lost",
                event_id: loss.event,
                applied_event_id: loss.event,
                happened_at: new Date(SECOND_DAY),
              },
              {
                kind: "won_after_loss",
                event_id: olderFirst ? second.event : first.event,
                applied_event_id: first.event,
                happened_at: new Date(THIRD_DAY),
              },
            ]);
          });
        },
      );

      it("keeps the reversal when its only loss report predates the accepted hold", async () => {
        await inTx(db, async () => {
          const { tell, giftsBefore } = await heldGift();
          await tell("lost", GIVEN);
          await tell("won", SECOND_DAY);
          await expect(giftsBefore()).resolves.toEqual([]);
        });
      });

      it("keeps an immediate loss despite a later ignored open message", async () => {
        await inTx(db, async () => {
          const { org, stage, giftsBefore } = await withGift(true);
          const lost = { ...disputed(15_000, "lost"), at: BEGAN };
          const { id } = await giving.dispute(org, stage, lost);
          await giving.dispute(org, stage, {
            ...lost,
            id,
            status: "under_review",
            at: SECOND_DAY,
          });
          await giving.dispute(org, stage, {
            ...lost,
            id,
            status: "won",
            at: THIRD_DAY,
          });
          await expect(giftsBefore()).resolves.toEqual([]);
        });
      });
    });
  },
);
