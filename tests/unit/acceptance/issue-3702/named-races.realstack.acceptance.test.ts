import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { release } from "../issue-1041/accounting-release-harness";
import {
  dayIn,
  refundReview,
  refunded,
  releasingRefunds,
  standingOf,
  statesIn,
  waitsFor,
} from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { month, softClose } from "./accounting-periods-harness";
import {
  closing,
  fillSlots,
  sendClose,
  settleClose,
} from "./hard-close-harness";
import {
  agentGift,
  conditionMet,
  conditionalGift,
  fromHistory,
  importedGift,
  namedBooks,
  ownIn,
  passedOn,
  postingNamed,
  sendNamed,
  settleNamed,
} from "./named-entries-harness";
import { sessionsOn } from "./two-sessions-harness";

const THIRD = month(-3);

const APPLIED = { outcome: "applied" };

const STALE = { outcome: "stale" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: two people move what one gift has at the same moment",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const { committed, withSessions, race } = sessionsOn(
      () => copy.url,
      () => db,
    );

    it("lets one of two moves of the same liability through and tells the other what stands now", () =>
      withSessions(async (sessions) => {
        const { org, gift, args } = await committed(async () => {
          const books = await namedBooks(db);
          const { gift: made, general } = await conditionalGift(db, books);

          const asking = async (cents: number) =>
            await postingNamed(
              db,
              books.org,
              conditionMet([{ line: general, cents }]),
            );

          return {
            org: books.org,
            gift: made,
            args: [await asking(4000), await asking(3000), await asking(6000)],
          };
        });

        const [first, second, third] = args;

        if (!first || !second || !third) {
          throw new Error("Expected three requests");
        }

        await expect(
          race(
            sessions,
            (s1) => sendNamed(s1, org, first),
            (s2) => sendNamed(s2, org, second),
          ),
        ).resolves.toMatchObject([
          APPLIED,
          { outcome: "refused", reason: "more_than_stands" },
        ]);

        await expect(
          inTx(db, () => standingOf(db, org, gift.gift)),
        ).resolves.toStrictEqual([
          ["liability", 6000],
          ["revenue", 4000],
        ]);

        await expect(
          inTx(db, () => sendNamed(db, org, third)),
        ).resolves.toMatchObject({ reason: "more_than_stands" });
      }));

    it("counts one move once when it is sent twice at the same moment", () =>
      withSessions(async (sessions) => {
        const { org, args } = await committed(async () => {
          const books = await namedBooks(db);
          const { line } = await agentGift(db, books);

          return {
            org: books.org,
            args: await postingNamed(
              db,
              books.org,
              passedOn(books.bank, [{ line, cents: 20_000 }]),
            ),
          };
        });

        await expect(
          race(
            sessions,
            (s1) => sendNamed(s1, org, args),
            (s2) => sendNamed(s2, org, args),
          ),
        ).resolves.toMatchObject([APPLIED, { outcome: "exact_replay" }]);
      }));

    it("books a gift of another system once when two people pick it", () =>
      withSessions(async (sessions) => {
        const { org, one, two } = await committed(async () => {
          const books = await namedBooks(db);

          const gift = await importedGift(db, books.org, dayIn(-2, 3), [
            { amount: 5000, fund: books.org.fund },
          ]);

          await ownIn(db, books.org, books.org.fund);

          const asking = async () =>
            await postingNamed(db, books.org, fromHistory(books.bank, [gift]));

          return { org: books.org, one: await asking(), two: await asking() };
        });

        await expect(
          race(
            sessions,
            (s1) => sendNamed(s1, org, one),
            (s2) => sendNamed(s2, org, two),
          ),
        ).resolves.toMatchObject([
          APPLIED,
          { outcome: "refused", reason: "gift_already_booked" },
        ]);
      }));

    const withRefund = async () =>
      await committed(async () => {
        const books = await namedBooks(db);
        const { gift, line } = await agentGift(db, books);
        await refunded(db, books.org, gift, 20_000, dayIn(-1, 10));

        return {
          org: books.org,
          gift,
          refund: releasingRefunds(
            books.org,
            await refundReview(db, books.org),
          ),
          move: await postingNamed(
            db,
            books.org,
            passedOn(books.bank, [{ line, cents: 20_000 }]),
          ),
        };
      });

    it("gives the money to a refund's release or to the recipient, never to both", () =>
      withSessions(async (sessions) => {
        const early = await withRefund();

        const [, moved] = await race(
          sessions,
          (s1) => release(s1, early.org, early.refund),
          (s2) => sendNamed(s2, early.org, early.move),
        );

        expect(moved).toMatchObject({
          outcome: "refused",
          reason: "nothing_stands",
        });

        const late = await withRefund();

        await expect(
          race(
            sessions,
            (s1) => sendNamed(s1, late.org, late.move),
            (s2) => release(s2, late.org, late.refund),
          ),
        ).resolves.toMatchObject([APPLIED, STALE]);

        await expect(
          inTx(db, async () => statesIn(await refundReview(db, late.org))),
        ).resolves.toStrictEqual(waitsFor("nothing_left"));
      }));

    it("puts a move into the month before it closes, or into none", () =>
      withSessions(async (sessions) => {
        const books = async () =>
          await committed(async () => {
            const made = await namedBooks(db);

            const { general } = await conditionalGift(db, made, dayIn(-3, 10));

            const act = conditionMet([{ line: general, cents: 1000 }], {
              entry_date: dayIn(-3, 20),
              entry_kind: "adjusting",
            });

            await softClose(db, made.org, THIRD);

            return {
              org: made.org,
              move: await postingNamed(db, made.org, act),
              close: await closing(db, made.org, THIRD),
            };
          });

        const first = await books();

        await expect(
          race(
            sessions,
            async (s1) => {
              const answer = await sendNamed(s1, first.org, first.move);
              await settleNamed(s1);

              return answer;
            },
            (s2) => sendClose(s2, first.org, first.close),
          ),
        ).resolves.toMatchObject([APPLIED, STALE]);

        const second = await books();

        await expect(
          race(
            sessions,
            async (s1) => {
              const answer = await sendClose(s1, second.org, second.close);
              await settleClose(s1);

              return answer;
            },
            (s2) =>
              sendNamed(s2, second.org, {
                ...second.move,
                p_command_id: randomUUID(),
              }),
          ),
        ).resolves.toMatchObject([
          APPLIED,
          { outcome: "refused", reason: "period_hard_closed" },
        ]);
      }));
  },
);
