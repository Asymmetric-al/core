import type { Json } from "@asym/database/types";
import * as fc from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  dayIn,
  giftOn,
  refundFailed,
  refunded,
  releaseRefunds,
  standingOf,
} from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  LINES,
  posted,
  previewed,
  reversing,
} from "./accounting-entries-harness";
import { disputeTold } from "./dispute-books-harness";
import { NO_WORDS_TO_A_FUND, decided } from "./missionary-gifts-harness";
import {
  CONDITION,
  FOR_OTHERS,
  HELD,
  ON_CONDITION,
  RESTRICTED_ON_CONDITION,
  conditionMet,
  lineIn,
  named,
  namedBooks,
  passedOn,
  refusedAs,
  settleNamed,
} from "./named-entries-harness";
import type { NamedBooks } from "./named-entries-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { rowsIn } from "./openings-harness";
import { released } from "./posted-gifts-harness";

const share = fc.record({
  of: fc.nat(3),
  cents: fc.integer({ min: 1, max: 2500 }),
});

const step = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant("met"),
      first: share,
      second: share,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("passed"),
      cents: fc.integer({ min: 1, max: 9000 }),
    }),
  },
  ...(["refund", "loss"] as const).map((kind) => ({
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant(kind),
      gift: fc.nat(2),
      fifths: fc.integer({ min: 1, max: 1500 }),
    }),
  })),
  {
    weight: 2,
    arbitrary: fc.record({ kind: fc.constant("back"), take: fc.nat(20) }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("undo"),
      move: fc.nat(20),
      returned: fc.boolean(),
    }),
  },
);

interface Share {
  of: number;
  cents: number;
}

type Step =
  | { kind: "met"; first: Share; second: Share }
  | { kind: "passed"; cents: number }
  | { kind: "refund" | "loss"; gift: number; fifths: number }
  | { kind: "back"; take: number }
  | { kind: "undo"; move: number; returned: boolean };

const GENERAL = 0;

const RESTRICTED = 1;

const OTHERS = 4;

const FIFTHS = [
  [
    [0, 3],
    [1, 2],
  ],
  [
    [2, 3],
    [3, 2],
  ],
  [[OTHERS, 5]],
] as const;

interface Holding {
  id: string;
  fund: string;
  liability: number;
  income: number;
  used: { step: number; by: number; cents: number }[];
}

interface Move {
  entry: string;
  step: number;
  shares: Share[];
  undone: boolean;
}

interface Take {
  step: number;
  kind: "refund" | "loss";
  id: string;
  gift: number;
  cents: number;
  from: { of: number; liability: number; income: number }[];
  back: boolean;
}

function usedSince({ used }: Holding, move: Move) {
  const taken = new Map<number, number>();

  for (const { step: when, by, cents } of used) {
    if (when > move.step) {
      taken.set(by, (taken.get(by) ?? 0) + cents);
    }
  }

  return [...taken.values()].reduce(
    (sum, cents) => sum + Math.max(cents, 0),
    0,
  );
}

function at<One>(list: readonly One[], index: number): One {
  const found = list[index];

  if (found === undefined) {
    throw new Error(`Expected number ${index}`);
  }

  return found;
}

const isGivenBack = (holdings: readonly Holding[], move: Move) =>
  !move.undone &&
  move.shares.some(
    ({ of }) =>
      of !== OTHERS &&
      usedSince(at(holdings, of), move) <= 0 &&
      at(holdings, of).used.some(
        ({ step: when, cents }) => when > move.step && cents > 0,
      ),
  );

const nothingYet = () => ({
  taken: 0,
  refused: 0,
  undone: 0,
  again: 0,
  used: 0,
  refund: 0,
  loss: 0,
  back: 0,
  returned: 0,
});

const total = (list: readonly Holding[], what: "liability" | "income") =>
  list.reduce((sum, one) => sum + one[what], 0);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: books with conditions met, money passed on, refunds, lost disputes, returns and undos at random",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function giftsIn() {
      const books = await namedBooks(db);
      const { org, relief, bank } = books;
      const others = await addFund(db, org, "Held for others");
      await confirmNativePolicy(db, org, {
        gifts_held_as_agent: "accepted_terms_decide",
      });
      const day = dayIn(-2, 10);

      const large = await giftOn(db, org, day, [
        { amount: 6000 },
        { amount: 4000, fund: relief },
      ]);

      const small = await giftOn(db, org, day, [
        { amount: 3000 },
        { amount: 2000, fund: relief },
      ]);

      const held = await giftOn(db, org, day, [
        { amount: 20_000, fund: others },
      ]);

      await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, ON_CONDITION);
      await decided(
        db,
        org,
        relief,
        NO_WORDS_TO_A_FUND,
        RESTRICTED_ON_CONDITION,
      );
      await decided(db, org, others, NO_WORDS_TO_A_FUND, FOR_OTHERS);
      await released(db, org, {}, dayIn(-2, 1));

      const holding = async (
        gift: typeof large,
        fund: string,
        cents: number,
      ): Promise<Holding> => ({
        id: await lineIn(db, org, gift, fund),
        fund,
        liability: cents,
        income: 0,
        used: [],
      });

      return {
        org,
        bank,
        gifts: [large, small, held],
        holdings: [
          await holding(large, org.fund, 6000),
          await holding(large, relief, 4000),
          await holding(small, org.fund, 3000),
          await holding(small, relief, 2000),
          await holding(held, others, 20_000),
        ],
      };
    }

    async function taken(
      org: NamedBooks["org"],
      gift: Gift,
      kind: Take["kind"],
      cents: number,
      on: string,
    ) {
      const told = { cents, on };

      const id =
        kind === "refund"
          ? await refunded(db, org, gift, cents, on)
          : await disputeTold(db, org, gift, {
              ...told,
              status: "needs_response",
            });

      if (kind === "loss") {
        await disputeTold(db, org, gift, { ...told, status: "lost", id });
      }

      await releaseRefunds(db, org);
      await settleNamed(db);

      return { kind, id };
    }

    async function givenBack(
      org: NamedBooks["org"],
      gift: Gift,
      { kind, cents, id }: Pick<Take, "kind" | "cents" | "id">,
      on: string,
    ) {
      await (kind === "refund"
        ? refundFailed(db, org, gift, cents, on, id)
        : disputeTold(db, org, gift, { status: "won", cents, on, id }));
      await releaseRefunds(db, org);
      await settleNamed(db);
    }

    async function standingIn(org: NamedBooks["org"], gifts: Gift[]) {
      const standing: Awaited<ReturnType<typeof standingOf>>[] = [];

      for (const { gift } of gifts) {
        standing.push(await standingOf(db, org, gift));
      }

      return standing;
    }

    async function fill(steps: Step[]) {
      const { org, bank, gifts, holdings } = await giftsIn();
      const moves: Move[] = [];
      const takes: Take[] = [];
      const counted = nothingYet();
      const refusals: ReturnType<typeof rowsIn>[] = [];
      const wanted: Json[] = [];

      const holdingsOf = (gift: number) =>
        at(FIFTHS, gift).map(([of]) => at(holdings, of));

      const comesBack = async (take: Take, index: number) => {
        await givenBack(org, at(gifts, take.gift), take, dayIn(-1, index + 1));
        take.back = true;
        counted.back += 1;

        for (const { of, liability, income } of take.from) {
          const holding = at(holdings, of);
          holding.liability += liability;
          holding.income += income;
          holding.used.push({ step: index, by: take.step, cents: -income });
        }
      };

      for (const [index, one] of steps.entries()) {
        const entry_date = dayIn(-1, index + 1);

        if (one.kind === "met" || one.kind === "passed") {
          const shares =
            one.kind === "passed"
              ? [{ of: OTHERS, cents: one.cents }]
              : [
                  one.first,
                  ...(one.second.of === one.first.of ? [] : [one.second]),
                ];

          const parts = shares.map(({ of, cents }) => ({
            line: at(holdings, of).id,
            cents,
          }));

          const act =
            one.kind === "passed"
              ? passedOn(bank, parts, { entry_date })
              : conditionMet(parts, { entry_date });

          const beyond = shares.flatMap(({ of, cents }, place) => {
            const { liability } = at(holdings, of);

            if (cents <= liability) {
              return [];
            }

            return [
              liability === 0
                ? { reason: "nothing_stands", part: place + 1 }
                : {
                    reason: "more_than_stands",
                    part: place + 1,
                    amount: liability,
                  },
            ];
          });

          if (beyond.length > 0) {
            refusals.push(rowsIn(await refusedAs(db, org, act)));
            wanted.push(beyond);
            counted.refused += 1;
          } else {
            moves.push({
              entry: await named(db, org, act),
              step: index,
              shares,
              undone: false,
            });

            for (const { of, cents } of shares) {
              at(holdings, of).liability -= cents;
              at(holdings, of).income += one.kind === "met" ? cents : 0;
            }

            counted.taken += 1;
          }
        } else if (one.kind === "refund" || one.kind === "loss") {
          const own = holdingsOf(one.gift);
          const stands = total(own, "liability") + total(own, "income");
          const fifths = Math.min(one.fifths, Math.floor(stands / 5));

          if (fifths > 0) {
            const cents = fifths * 5;

            takes.push({
              ...(await taken(
                org,
                at(gifts, one.gift),
                one.kind,
                cents,
                entry_date,
              )),
              step: index,
              gift: one.gift,
              cents,
              back: false,
              from: at(FIFTHS, one.gift).map(([of, parts]) => {
                const holding = at(holdings, of);
                const whole = parts * fifths;
                const liability = Math.min(whole, holding.liability);
                const income = whole - liability;
                holding.liability -= liability;
                holding.income -= income;
                holding.used.push({ step: index, by: index, cents: income });

                return { of, liability, income };
              }),
            });
            counted[one.kind] += 1;
          }
        } else if (one.kind === "back") {
          const take = takes
            .filter(({ back }) => !back)
            .at(-1 - (one.take % 3));

          if (take) {
            await comesBack(take, index);
          }
        } else if (one.kind === "undo" && moves.length > 0) {
          const move = at(moves, one.move % moves.length);

          if (one.returned && !move.undone) {
            for (const take of takes) {
              if (!take.back && take.step > move.step) {
                await comesBack(take, index);
              }
            }
          }

          const isReturned = isGivenBack(holdings, move);

          const may =
            !move.undone &&
            move.shares.every(
              ({ of }) =>
                of === OTHERS || usedSince(at(holdings, of), move) <= 0,
            );

          const undo = reversing(move.entry, { entry_date });

          if (may) {
            await posted(db, org, undo);
            await settleNamed(db);
            move.undone = true;
            counted.undone += 1;
            counted.returned += isReturned ? 1 : 0;

            for (const { of, cents } of move.shares) {
              at(holdings, of).liability += cents;
              at(holdings, of).income -= of === OTHERS ? 0 : cents;
            }
          } else {
            const answer = rowsIn((await previewed(db, org, undo)).refusals);

            const why = move.undone
              ? "entry_already_corrected"
              : "income_used_since";

            refusals.push(
              answer.flatMap(({ reason }) =>
                reason === why ? [{ reason }] : [],
              ),
            );
            wanted.push([{ reason: why }]);
            counted[move.undone ? "again" : "used"] += 1;
          }
        }

        expect(
          Math.min(
            ...holdings.flatMap(({ liability, income }) => [liability, income]),
          ),
        ).toBeGreaterThanOrEqual(0);
        await expect(standingIn(org, gifts)).resolves.toStrictEqual(
          gifts.map((_, gift) =>
            [
              ["liability", total(holdingsOf(gift), "liability")],
              ["revenue", total(holdingsOf(gift), "income")],
            ].filter(([, cents]) => cents !== 0),
          ),
        );
      }

      expect(refusals).toStrictEqual(wanted);

      await role(db, null);

      const rows = readRows(
        (
          await db.query(
            `SELECT l.account_role, l.fund_id,
                    sum(COALESCE(l.credit_amount, -l.debit_amount))::int AS cents
               FROM ${LINES} AS l JOIN ${ENTRIES} AS e ON e.id = l.entry_id
              WHERE e.tenant_id = $1 AND l.account_role = ANY ($2)
              GROUP BY l.account_role, l.fund_id`,
            [org.tenant, [CONDITION, HELD]],
          )
        ).rows,
      );

      const balance = (account_role: string, fund: string) =>
        rows.find(
          (row) => row.account_role === account_role && row.fund_id === fund,
        )?.cents;

      const inFund = (of: number) =>
        total(
          holdings.filter(({ fund }) => fund === at(holdings, of).fund),
          "liability",
        );

      expect(rows).toHaveLength(3);
      expect([
        balance(CONDITION, at(holdings, GENERAL).fund),
        balance(CONDITION, at(holdings, RESTRICTED).fund),
        balance(HELD, at(holdings, OTHERS).fund),
      ]).toStrictEqual([inFund(GENERAL), inFund(RESTRICTED), inFund(OTHERS)]);

      return counted;
    }

    it("keep each liability equal to what its gifts still have in it, and take a move exactly when the gift has the money and an undo exactly when no refund or dispute used the income since", async () => {
      const all = nothingYet();

      await fc.assert(
        fc.asyncProperty(
          fc.array(step, { minLength: 16, maxLength: 20 }),
          async (steps) => {
            await inTx(db, async () => {
              const counted = await fill(steps);
              all.taken += counted.taken;
              all.refused += counted.refused;
              all.undone += counted.undone;
              all.again += counted.again;
              all.used += counted.used;
              all.refund += counted.refund;
              all.loss += counted.loss;
              all.back += counted.back;
              all.returned += counted.returned;
            });
          },
        ),
        { numRuns: 24, seed: 3702, endOnFailure: true },
      );

      expect(Math.min(...Object.values(all))).toBeGreaterThan(3);
    }, 300_000);
  },
);
