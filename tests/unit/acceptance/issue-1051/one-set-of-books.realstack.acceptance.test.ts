import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { giftOn, noonOf, refunded } from "../issue-1091/refunds-harness";
import {
  changed as changedFee,
  chargeOn,
  readAgain,
  readFees,
} from "../issue-1099/fees-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  claimEvent,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { addFund } from "../issue-3702/chart-of-accounts-harness";
import { setTaxTimeZone } from "../issue-3702/native-books-harness";
import {
  changeOfGift,
  givingKit,
  secondsAt,
} from "../issue-3702/openings-harness";
import {
  changed,
  changesOf,
  companyIn,
  daysPass,
  giftRecordedElsewhere,
  held,
  movedBooks,
  payoutOn,
  recordedOnItsDay,
} from "./change-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1051: what happened belongs to one set of books",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inMovedBooks = async (
      run: (moved: Awaited<ReturnType<typeof movedBooks>>) => Promise<void>,
    ) => {
      await inTx(db, async () => {
        await run(await movedBooks(db));
      });
    };

    it("counts every gift, refund, fee and payout once, by its own day", async () => {
      await inMovedBooks(async ({ world, on }) => {
        const first = await giftOn(db, world, on(-2), [{ amount: 12_000 }]);
        await giftOn(db, world, on(-1), [{ amount: 8000 }]);
        await giftOn(db, world, on(0), [{ amount: 6000 }]);
        await refunded(db, world, first, 3000, on(1));
        await readFees(db, world, [
          chargeOn(on(-2), 12_000, 378),
          chargeOn(on(-1), 8000, 262),
          chargeOn(on(0), 6000, 204),
          payoutOn(on(-1), 11_622),
          chargeOn(on(-1), 4000, 146),
          payoutOn(on(1), 14_388),
        ]);
        await recordedOnItsDay(db, world);
        await giftOn(db, world, on(-1), [{ amount: 4000 }]);

        await expect(changesOf(world.service)).resolves.toMatchObject({
          books: [
            {
              sequence: 1,
              untilDay: on(0),
              holds: [
                held("gift", 3, 24_000, 1, 4000),
                held("payout", 1, 11_622),
                held("processing_fee", 3, 786),
              ],
            },
            {
              sequence: 2,
              firstDay: on(0),
              holds: [
                held("gift", 1, 6000),
                held("gift_change", 1, -3000),
                held("payout", 1, 14_388),
                held("processing_fee", 1, 204),
              ],
            },
          ],
          beforeBooks: [],
          leftOut: [],
        });
      });
    });

    it("goes by the day in the time zone the change was confirmed with", async () => {
      await inTx(db, async () => {
        const { world, on } = await movedBooks(db, "America/New_York");
        const kit = givingKit(db);
        const { stage } = await kit.posted(world, `${on(-3)}T15:00:00Z`);

        const refund = async (at: string, cents: number) =>
          await kit.refund(world, stage, {
            status: "succeeded",
            cents,
            at,
            created: at,
          });

        await refund(`${on(0)}T03:30:00Z`, 100);
        await refund(`${on(0)}T05:30:00Z`, 200);
        await readFees(db, world, [
          chargeOn(on(0), 0, 30, { created: secondsAt(`${on(0)}T03:30:00Z`) }),
          chargeOn(on(0), 0, 40, { created: secondsAt(`${on(0)}T05:30:00Z`) }),
        ]);
        await recordedOnItsDay(db, world);

        const expected = {
          books: [
            {
              holds: [
                held("gift", 1, 10_000),
                held("gift_change", 1, -100),
                held("processing_fee", 1, 30),
              ],
            },
            {
              holds: [
                held("gift_change", 1, -200),
                held("processing_fee", 1, 40),
              ],
            },
          ],
        };

        await expect(changesOf(world.service)).resolves.toMatchObject(expected);
        await setTaxTimeZone(db, world.entity, "Pacific/Auckland");
        await expect(changesOf(world.service)).resolves.toMatchObject(expected);
      });
    });

    it("keeps a refund of several Funds and a lost and won dispute whole", async () => {
      await inMovedBooks(async ({ world, on }) => {
        const second = await addFund(db, world);

        const gift = await giftOn(db, world, on(-3), [
          { amount: 7000, fund: world.fund },
          { amount: 3000, fund: second },
        ]);

        await refunded(db, world, gift, 10_000, on(-1));
        const disputed = await giftOn(db, world, on(-3), [{ amount: 5000 }]);
        await changeOfGift(
          db,
          disputed.gift,
          "dispute_reversal",
          -5000,
          noonOf(on(-1)),
        );
        await changeOfGift(
          db,
          disputed.gift,
          "dispute_reinstatement",
          5000,
          noonOf(on(0)),
        );
        await recordedOnItsDay(db, world);

        await expect(changesOf(world.service)).resolves.toMatchObject({
          books: [
            {
              holds: [held("gift", 2, 15_000), held("gift_change", 2, -15_000)],
            },
            { holds: [held("gift_change", 1, 5000)] },
          ],
        });
      });
    });

    it.each([-1, 1])(
      "keeps the loss before the change and a win on day %i in its own books when a later open update arrived first",
      async (win) => {
        await inMovedBooks(async ({ world, on }) => {
          const kit = givingKit(db);
          const { stage } = await giftOn(db, world, on(-5));
          const hold = { cents: 4000, created: noonOf(on(-4)) };

          const { id } = await kit.dispute(world, stage, {
            ...hold,
            status: "needs_response",
            at: hold.created,
          });

          const report = async (status: string, day: number) => {
            await expect(
              kit.dispute(world, stage, {
                ...hold,
                id,
                status,
                at: noonOf(on(day)),
              }),
            ).resolves.toMatchObject({ outcome: "applied" });
          };

          await report("under_review", 2);
          await report("lost", -2);
          await report("won", win);

          const expected = {
            books: [
              {
                holds: [
                  held("gift", 1, 10_000, 1, 10_000),
                  win < 0
                    ? held("gift_change", 2, 0, 2)
                    : held("gift_change", 1, -4000, 1, -4000),
                ],
              },
              { holds: win < 0 ? [] : [held("gift_change", 1, 4000)] },
            ],
          };

          await expect(changesOf(world.service)).resolves.toMatchObject(
            expected,
          );
          await report("won", win < 0 ? 3 : -1);
          await expect(changesOf(world.service)).resolves.toMatchObject(
            expected,
          );
        });
      },
    );

    it("keeps both the refund and its return in the books of their own days", async () => {
      await inMovedBooks(async ({ world, on }) => {
        const kit = givingKit(db);
        const gift = await giftOn(db, world, on(-5));
        const id = await refunded(db, world, gift, 3000, on(-3));
        const failure = { id, cents: 3000, status: "failed" };
        await kit.refund(world, gift.stage, { ...failure, at: noonOf(on(-1)) });
        await recordedOnItsDay(db, world);

        const expected = {
          books: [
            { holds: [held("gift", 1, 10_000), held("gift_change", 2, 0)] },
            { holds: [] },
          ],
        };

        await expect(changesOf(world.service)).resolves.toMatchObject(expected);
        await kit.refund(world, gift.stage, { ...failure, at: noonOf(on(1)) });
        await expect(changesOf(world.service)).resolves.toMatchObject(expected);
      });
    });

    it("ignores a claimed message until accepted and never moves a posted refund on recovery", async () => {
      await inMovedBooks(async ({ world, on }) => {
        const kit = givingKit(db);
        const gift = await giftOn(db, world, on(-5));

        const earlier = await kit.refund(world, gift.stage, {
          status: "succeeded",
          cents: 3000,
          at: noonOf(on(-1)),
          worked: false,
        });

        const claim = await claimEvent(db, earlier.event);

        await kit.machine("select public.defer_payment_event($1,$2) r", [
          earlier.event,
          claim.attempt,
        ]);

        const job = await kit.machine(
          "select public.claim_deferred_refund($1) r",
          [earlier.event],
        );

        await refunded(db, world, gift, 3000, on(1), earlier.id);
        await recordedOnItsDay(db, world);

        const expected = {
          books: [
            { holds: [held("gift", 1, 10_000)] },
            { holds: [held("gift_change", 1, -3000)] },
          ],
        };

        await expect(changesOf(world.service)).resolves.toMatchObject(expected);

        const recover = () =>
          kit.machine("select public.reduce_deferred_refund($1,$2) r", [
            earlier.event,
            job.attempt,
          ]);

        await expect(recover()).resolves.toMatchObject({ outcome: "applied" });
        await expect(recover()).resolves.toMatchObject({ outcome: "applied" });
        await expect(changesOf(world.service)).resolves.toMatchObject(expected);
      });
    });

    it("keeps a fee the processor corrected in its books, once", async () => {
      await inMovedBooks(async ({ world, on }) => {
        const charge = chargeOn(on(-1), 8000, 262);
        await readFees(db, world, [charge]);
        await recordedOnItsDay(db, world);
        await readAgain(db, world, changedFee(charge, 250));

        await expect(changesOf(world.service)).resolves.toMatchObject({
          books: [{ holds: [held("processing_fee", 1, 250)] }, { holds: [] }],
        });
      });
    });

    it("gives each of three sets of books its own days", async () => {
      await inMovedBooks(async ({ world, on }) => {
        await changed(
          world,
          companyIn(world, "quickbooks_online", "Hope Mission East"),
          { firstDay: on(10) },
        );
        await daysPass(db, world, 4);
        const { books } = await changesOf(world.service);
        expect(
          books.map(({ firstDay, untilDay }) => [firstDay, untilDay]),
        ).toEqual([
          [null, on(-4)],
          [on(-4), on(6)],
          [on(6), null],
        ]);
        await daysPass(db, world, 6);
        await giftOn(db, world, on(-11), [{ amount: 100 }]);
        await giftOn(db, world, on(-10), [{ amount: 200 }]);
        await giftOn(db, world, on(-1), [{ amount: 400 }]);
        await giftOn(db, world, on(0), [{ amount: 800 }]);
        await recordedOnItsDay(db, world);

        await expect(changesOf(world.service)).resolves.toMatchObject({
          currentSequence: 3,
          refusal: null,
          books: [
            { state: "earlier", holds: [held("gift", 1, 100)] },
            { state: "earlier", holds: [held("gift", 2, 600)] },
            { state: "current", holds: [held("gift", 1, 800)] },
          ],
        });
      });
    });

    it("names what no set of books gets from Asym", async () => {
      await inMovedBooks(async ({ world, on }) => {
        await giftOn(db, world, on(-1), [{ amount: 100 }]);
        await giftRecordedElsewhere(db, world, on(1));
        await readFees(db, world, [chargeOn(on(1), 100, 33)]);
        await role(db, null);
        await db.query("UPDATE platform.environment SET kind = 'production'");

        await expect(changesOf(world.service)).resolves.toMatchObject({
          books: [{ holds: [] }, { holds: [] }],
          beforeBooks: [],
          leftOut: [
            { reason: "gift_recorded_outside_asym", count: 1 },
            { reason: "test_payment", count: 2 },
          ],
        });
      });
    });
  },
);
