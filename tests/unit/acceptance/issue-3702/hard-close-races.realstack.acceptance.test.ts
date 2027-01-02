import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  copyWithTermsOwner,
  effectsKit,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  mapFunds,
  release,
  releasing,
  reviewOf,
} from "../issue-1041/accounting-release-harness";
import { giftOn, refundBooks } from "../issue-1091/refunds-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  line,
  posted,
  posting,
  reversing,
  send,
} from "./accounting-entries-harness";
import {
  booksSince,
  changing,
  month,
  periodAt,
  revisionOf,
  send as sendPeriod,
  softClose,
  tenantAdmin,
} from "./accounting-periods-harness";
import {
  closed,
  closing,
  fillSlots,
  findingOf,
  recordsOf,
  sendClose,
  settleClose,
  unprovenIn,
  picker,
} from "./hard-close-harness";
import { rowsIn } from "./openings-harness";
import { entryWith, restrictionBooks } from "./restrictions-harness";
import { sessionsOn } from "./two-sessions-harness";
import type { Sessions } from "./two-sessions-harness";

const THIRD = month(-3);

const SECOND = month(-2);

const APPLIED = { outcome: "applied" };

const STALE = { outcome: "stale" };

const INTERLEAVINGS = 60;

const MONTHS = 10;

const SEED = 20_270_357;

const dayOf = (start: string, day: number) =>
  `${start.slice(0, 8)}${String(day).padStart(2, "0")}`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a close and a change at the same moment",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const { commit, committed, withSessions, race } = sessionsOn(
      () => copy.url,
      () => db,
    );

    const giftsLeft = async (org: Books, start: string) =>
      await inTx(db, async () =>
        rowsIn((await findingOf(db, org, start, "gifts")).items).map(({ id }) =>
          readText(id),
        ),
      );

    const stateOf = async (org: Books, start: string) =>
      await inTx(db, async () => (await periodAt(db, org, start)).state);

    describe("a gift that Giving posts", () => {
      const books = async () =>
        await committed(async () => {
          const org = await refundBooks(db);
          await softClose(db, org, THIRD);

          return org;
        });

      it("before the close is counted: what the person saw is out of date", () =>
        withSessions(async ({ s1, s2 }) => {
          const org = await books();

          const args = await committed(
            async () => await closing(db, org, THIRD),
          );

          await s1.query("BEGIN");
          const gift = await giftOn(s1, org, dayOf(THIRD, 9));
          await commit(s1);
          await s2.query("BEGIN");
          await expect(sendClose(s2, org, args)).resolves.toStrictEqual(STALE);
          await commit(s2);
          await expect(giftsLeft(org, THIRD)).resolves.toStrictEqual([
            gift.gift,
          ]);
          await expect(stateOf(org, THIRD)).resolves.toBe("soft_closed");
        }));

      it("while the month closes neither waits nor is lost: the next month finds it", () =>
        withSessions(async ({ s1, s2 }) => {
          const org = await books();

          const args = await committed(
            async () => await closing(db, org, THIRD),
          );

          await s1.query("BEGIN");
          const gift = await giftOn(s1, org, dayOf(THIRD, 9));
          await s2.query("BEGIN");
          await expect(sendClose(s2, org, args)).resolves.toMatchObject(
            APPLIED,
          );
          await commit(s1);
          await commit(s2);
          await expect(giftsLeft(org, SECOND)).resolves.toStrictEqual([
            gift.gift,
          ]);
          await expect(stateOf(org, THIRD)).resolves.toBe("hard_closed");
        }));

      it("while the close is not committed yet, and after it, is late", () =>
        withSessions(async ({ s1, s2 }) => {
          const org = await books();

          const args = await committed(
            async () => await closing(db, org, THIRD),
          );

          await s2.query("BEGIN");
          await expect(sendClose(s2, org, args)).resolves.toMatchObject(
            APPLIED,
          );
          await s1.query("BEGIN");
          const during = await giftOn(s1, org, dayOf(THIRD, 9));
          await commit(s1);
          await commit(s2);

          const after = await committed(
            async () => await giftOn(db, org, dayOf(THIRD, 10)),
          );

          await expect(giftsLeft(org, SECOND)).resolves.toStrictEqual([
            during.gift,
            after.gift,
          ]);
          await inTx(db, async () => {
            await expect(unprovenIn(db, org)).resolves.toStrictEqual([]);
          });
        }));
    });

    const entryScene = async () =>
      await committed(async () => {
        const books = await restrictionBooks(
          db,
          { earlier_expense: "can_release" },
          3,
        );

        const { org } = books;

        const entry = await posted(
          db,
          org,
          entryWith(books, {
            entry_date: THIRD,
            reason: "Interest of the bank.",
            lines: [
              line(books.bank, books.relief, "debit", 500),
              line(books.income, books.relief, "credit", 500, {
                donor_restriction: "without_donor_restrictions",
              }),
            ],
          }),
        );

        await softClose(db, org, THIRD);

        const undo = await posting(
          db,
          org,
          reversing(entry, { entry_date: THIRD, entry_kind: "adjusting" }),
        );

        return {
          org,
          undo,
          close: await closing(db, org, THIRD),
          again: await closing(db, org, THIRD),
          reopen: changing(
            org,
            "reopen_to_open",
            THIRD,
            await revisionOf(db, org),
          ),
          admin: await tenantAdmin(db, org),
        };
      });

    it("a reversal in the month: before the close it makes the close out of date, after it the month refuses it", () =>
      withSessions(async (sessions) => {
        const one = await entryScene();
        await expect(
          race(
            sessions,
            async (session) => await send(session, one.org, one.undo),
            async (session) => await sendClose(session, one.org, one.close),
          ),
        ).resolves.toMatchObject([APPLIED, STALE]);
        const two = await entryScene();
        await expect(
          race(
            sessions,
            async (session) => await sendClose(session, two.org, two.close),
            async (session) => await send(session, two.org, two.undo),
          ),
        ).resolves.toMatchObject([APPLIED, { outcome: "refused" }]);
        await inTx(db, async () => {
          await expect(unprovenIn(db, two.org)).resolves.toStrictEqual([]);
        });
      }));

    it("two closes of one month: the second finds the month changed", () =>
      withSessions(async (sessions) => {
        const { org, close, again } = await entryScene();
        await expect(
          race(
            sessions,
            async (session) => await sendClose(session, org, close),
            async (session) => await sendClose(session, org, again),
          ),
        ).resolves.toMatchObject([APPLIED, STALE]);
        await inTx(db, async () => {
          await expect(recordsOf(db, org)).resolves.toHaveLength(1);
        });
      }));

    it("a close and a reopening, in both orders", () =>
      withSessions(async (sessions) => {
        const one = await entryScene();
        await expect(
          race(
            sessions,
            async (session) => await sendClose(session, one.org, one.close),
            async (session) =>
              await sendPeriod(session, one.org, one.reopen, one.admin),
          ),
        ).resolves.toMatchObject([APPLIED, STALE]);
        const two = await entryScene();
        await expect(
          race(
            sessions,
            async (session) =>
              await sendPeriod(session, two.org, two.reopen, two.admin),
            async (session) => await sendClose(session, two.org, two.close),
          ),
        ).resolves.toMatchObject([APPLIED, STALE]);
      }));

    it("a release of the month: before the close it is counted, after a refused close it goes through", () =>
      withSessions(async (sessions) => {
        const scene = async () =>
          await committed(async () => {
            const org = await refundBooks(db);
            await giftOn(db, org, dayOf(THIRD, 9));
            await softClose(db, org, THIRD);

            return {
              org,
              close: await closing(db, org, THIRD),
              args: releasing(org, await reviewOf(db, org, THIRD)),
            };
          });

        const one = await scene();
        await expect(
          race(
            sessions,
            async (session) => await release(session, one.org, one.args),
            async (session) => await sendClose(session, one.org, one.close),
          ),
        ).resolves.toMatchObject([APPLIED, STALE]);
        const two = await scene();
        await expect(
          race(
            sessions,
            async (session) => await sendClose(session, two.org, two.close),
            async (session) => await release(session, two.org, two.args),
          ),
        ).resolves.toMatchObject([
          { outcome: "refused", codes: ["gifts"] },
          APPLIED,
        ]);

        await committed(async () => {
          await closed(db, one.org, THIRD);
          await closed(db, two.org, THIRD);
        });
      }));

    const inTheBooks = async (gift: string) =>
      readRows(
        (
          await db.query(
            "SELECT id FROM private.accounting_posting_intents WHERE posted_gift_id = $1",
            [gift],
          )
        ).rows,
      ).length > 0;

    const movedToToday = async (gifts: string[]) => {
      await db.query("BEGIN");
      await db.query("ALTER TABLE public.posted_gifts DISABLE TRIGGER USER");
      await db.query(
        "UPDATE public.posted_gifts SET gift_date = CURRENT_DATE WHERE id = ANY ($1)",
        [gifts],
      );
      await db.query("ALTER TABLE public.posted_gifts ENABLE TRIGGER USER");
      await db.query("COMMIT");
    };

    it(
      `counts every gift once or finds it late, in ${INTERLEAVINGS} random interleavings from seed ${SEED}`,
      async () => {
        const pick = picker(SEED);
        const seen = new Map<string, number>();
        const giving = new Client({ connectionString: copy.url });
        await giving.connect();

        const once = async (
          { s1: closer, s2: releaser }: Sessions,
          org: Books,
          offset: number,
        ) => {
          const start = month(offset);

          const early = await committed(async () => {
            await softClose(db, org, start);

            return pick(3) === 0
              ? [(await giftOn(db, org, dayOf(start, 5))).gift]
              : [];
          });

          let late = "";
          let closeArgs: JsonObject = {};
          let review: Awaited<ReturnType<typeof reviewOf>> | null = null;
          let said = "";

          const attempt = [
            async () => {
              await closer.query("BEGIN");
              closeArgs = await closing(closer, org, start);
              await commit(closer);
            },
            async () => {
              await closer.query("BEGIN");

              if (said !== "applied") {
                const answer = await sendClose(closer, org, closeArgs);
                said = String(
                  "outcome" in answer ? answer.outcome : answer.error,
                );
                seen.set(said, (seen.get(said) ?? 0) + 1);
              }
            },
            async () => await commit(closer),
          ];

          const steps = new Map([
            [
              "giving",
              [
                async () => {
                  await giving.query("BEGIN");
                  late = (await giftOn(giving, org, dayOf(start, 9))).gift;
                },
                async () => await commit(giving),
              ],
            ],
            ["closer", [...attempt, ...attempt]],
            [
              "releaser",
              [
                async () => {
                  await releaser.query("BEGIN");
                  review = await reviewOf(releaser, org, start);
                  await commit(releaser);
                },
                async () => {
                  await releaser.query("BEGIN");

                  if (
                    review !== null &&
                    review.review_sha256 !== null &&
                    review.review_sha256 !== undefined &&
                    readText(review.review_sha256).length > 0
                  ) {
                    await release(releaser, org, releasing(org, review));
                  }
                },
                async () => await commit(releaser),
              ],
            ],
          ]);

          const busy = new Map<string, Promise<string>>();

          while (
            busy.size > 0 ||
            [...steps.values()].some((left) => left.length)
          ) {
            const ready = [...steps.keys()].filter(
              (name) => (steps.get(name)?.length ?? 0) > 0 && !busy.has(name),
            );

            if (ready.length > 0 && (busy.size === 0 || pick(2) === 0)) {
              const name = ready[pick(ready.length)] ?? "";
              const step = steps.get(name)?.shift();

              if (step) {
                busy.set(
                  name,
                  (async () => {
                    await step();

                    return name;
                  })(),
                );
              }
            } else {
              busy.delete(
                await Promise.race(
                  ready.length > 0
                    ? [
                        ...busy.values(),
                        new Promise<string>((resolve) => {
                          setTimeout(resolve, pick(20), "");
                        }),
                      ]
                    : busy.values(),
                ),
              );
            }
          }

          await role(db, null);
          const all = [...early, late];
          const booked = [];

          for (const gift of all) {
            if (await inTheBooks(gift)) {
              booked.push(gift);
            }
          }

          const state = await stateOf(org, start);
          expect(state).toBe(
            said === "applied" ? "hard_closed" : "soft_closed",
          );
          const following = month(offset + 1);
          const left = await giftsLeft(org, following);
          expect([...left, ...booked].toSorted()).toStrictEqual(all.toSorted());
          await inTx(db, async () => {
            await expect(unprovenIn(db, org)).resolves.toStrictEqual([]);
          });
          await movedToToday(left);

          if (said !== "applied") {
            await committed(async () => {
              await closed(db, org, start);
              await settleClose(db);
            });
          }
        };

        const newBooks = async () =>
          await committed(async () => {
            const started = await effectsKit(db).books({
              confirmed: false,
              ready: true,
            });

            await booksSince(db, MONTHS + 1, started);
            await mapFunds(db, started);

            return started;
          });

        try {
          await withSessions(async (sessions) => {
            for (let done = 0; done < INTERLEAVINGS; done += MONTHS) {
              const org = await newBooks();

              for (let ago = MONTHS + 1; ago > 1; ago -= 1) {
                await once(sessions, org, -ago);
              }
            }
          });
        } finally {
          await giving.end();
        }

        process.stdout.write(`closes: ${JSON.stringify([...seen])}\n`);
        expect([...seen.keys()].toSorted()).toStrictEqual([
          "applied",
          "refused",
          "stale",
        ]);
      },
      INTERLEAVINGS * 5000,
    );
  },
);
