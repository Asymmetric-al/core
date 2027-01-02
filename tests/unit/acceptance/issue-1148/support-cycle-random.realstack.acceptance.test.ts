import {
  array,
  assert,
  asyncProperty,
  constant,
  constantFrom,
  integer,
  nat,
  oneof,
  record,
} from "fast-check";
import type { Arbitrary } from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  balances,
  capture,
  change,
  chosenOn,
  closedRows,
  determinationRows,
  faultyParts,
  flush,
  frozen,
  give,
  lineRows,
  startedOrg,
  uncovered,
} from "./support-cycle-harness";
import type { Given } from "./support-cycle-harness";
import { plusDays, supportCycles } from "./support-cycle-model";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

const FROM = "2026-01-01";

const step = oneof(
  {
    weight: 6,
    arbitrary: record({
      act: constant("gift" as const),
      who: nat({ max: 1 }),
      amount: integer({ min: 1, max: 50_000 }),
      on: nat({ max: 110 }),
    }),
  },
  {
    weight: 4,
    arbitrary: record({
      act: constant("change" as const),
      of: nat({ max: 40 }),
      percent: integer({ min: -100, max: 60 }),
      later: nat({ max: 45 }),
    }),
  },
  { weight: 4, arbitrary: record({ act: constant("close" as const) }) },
  { weight: 2, arbitrary: record({ act: constant("capture" as const) }) },
);

const histories = record({
  choices: array(
    record({
      cadence: constantFrom("monthly" as const, "biweekly" as const),
      after: integer({ min: 1, max: 40 }),
    }),
    { maxLength: 4 },
  ),
  steps: array(step, { minLength: 10, maxLength: 26 }),
});

type History = typeof histories extends Arbitrary<infer Value> ? Value : never;

interface Posted {
  readonly given: Given;
  readonly account: string;
  readonly day: string;
  left: number;
}

describe.skipIf(!ADMIN_URL)("AL-1148 over histories nobody wrote", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it.each([1148, 2026])(
    "locks what an independent count of the same history says, each item once (seed %i)",
    (seed) =>
      inTx(db, async () => {
        const { org, ana, water, cycles } = await startedOrg(db, FROM);
        const givers = [ana, water];
        const accounts = givers.map(({ account }) => account).toSorted();
        let closes = 0;

        const replay = async ({ choices, steps }: History) => {
          let chosen = FROM;

          const days = choices.map(({ cadence, after }) => {
            chosen = plusDays(chosen, after);

            return { cadence, day: chosen };
          });

          for (const [index, { cadence, day }] of days.entries()) {
            await chosenOn(db, org, index + 1, cadence, day);
          }

          const model = supportCycles(FROM, accounts, days);
          const gifts: Posted[] = [];
          const closed: ReturnType<typeof model.close>[] = [];
          const kept: boolean[] = [];

          for (const one of steps) {
            if (one.act === "gift") {
              const { account, fund } = givers[one.who] ?? ana;
              const day = plusDays(FROM, one.on);
              const given = await give(db, org, fund, one.amount, day);
              gifts.push({ given, account, left: one.amount, day });
              model.moved({ account, amount: one.amount, day });
            } else if (one.act === "change") {
              const gift = gifts[one.of % Math.max(gifts.length, 1)];

              const amount = Math.trunc(
                ((gift?.left ?? 0) * one.percent) / 100,
              );

              if (gift && amount !== 0) {
                const day = plusDays(gift.day, one.later);
                await change(db, org, gift.given, amount, day);
                gift.left += amount;
                model.moved({ account: gift.account, amount, day });
              }
            } else if (one.act === "capture") {
              await capture(db, org);
            } else {
              const locked = await frozen(db, org.tenant);
              await cycles.closeNext();
              const now = new Set(await frozen(db, org.tenant));
              kept.push(locked.every((row) => now.has(row)));
              closed.push(model.close());
            }

            await flush(db);
          }

          return { model, closed, kept };
        };

        await assert(
          asyncProperty(histories, async (history) => {
            await role(db, null);
            await db.query("SAVEPOINT history");
            const { model, closed, kept } = await replay(history);
            closes += closed.length;
            expect(kept).toEqual(closed.map(() => true));

            expect(
              (await closedRows(db, org.tenant)).map((row) => [
                row.number,
                row.cycle_start,
                row.cycle_end,
                row.previous_cursor,
                row.captured_cursor,
              ]),
            ).toEqual(
              closed.map(({ number, start, end, after, upTo }) => [
                number,
                start,
                end,
                after,
                upTo,
              ]),
            );

            for (const { number, lines } of closed) {
              const written = await lineRows(db, org.tenant, number);

              expect(
                Object.fromEntries(written.map((row) => [row.account, row])),
              ).toEqual(
                Object.fromEntries(
                  lines.map((line) => [
                    line.account,
                    {
                      ...line,
                      opening: String(line.opening),
                      increase: String(line.increase),
                      decrease: String(line.decrease),
                      closing: String(line.closing),
                      late_minor: String(line.late_minor),
                    },
                  ]),
                ),
              );
            }

            expect(
              (await determinationRows(db, org.tenant)).map(
                ({ number, account, month }) => [number, account, month],
              ),
            ).toEqual(
              closed.flatMap(({ number, month }) =>
                month === null
                  ? []
                  : accounts.map((account) => [number, account, month]),
              ),
            );
            await expect(balances(db, org.tenant)).resolves.toEqual(
              Object.fromEntries(
                [...model.live()].map(([account, minor]) => [
                  account,
                  String(minor),
                ]),
              ),
            );
            await expect(uncovered(db, org.tenant)).resolves.toHaveLength(
              model.stillOpen(),
            );
            await expect(faultyParts(db, org)).resolves.toEqual([]);
            await db.query("ROLLBACK TO SAVEPOINT history");
          }),
          { numRuns: 8, seed, endOnFailure: true },
        );

        expect(closes).toBeGreaterThan(15);
      }),
  );
});
