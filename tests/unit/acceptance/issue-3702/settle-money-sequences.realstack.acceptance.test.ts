import * as fc from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { fillSlots } from "./hard-close-harness";
import { sequenceBooks, sequenceIn } from "./settle-money-sequences-harness";
import { CHANGES, PAIR_NAMES } from "./settle-money-sequences-model";
import type { Pair } from "./settle-money-sequences-model";

const DEFAULT_SEED = 3702;

const SEED = fc.readConfigureGlobal().seed ?? DEFAULT_SEED;

const GROUPS = 8;

const RUNS = 19;

const often = fc.integer({ min: 0, max: 3 }).map((one) => one > 0);

const arrives = fc.record({
  kind: fc.constant("arrives" as const),
  pair: fc.nat(2),
  back: fc.boolean(),
  named: often,
  heard: often,
  later: often.map((one) => !one),
});

const decides = fc.record({
  kind: fc.constant("decides" as const),
  row: fc.nat(5),
  to: fc.nat(3),
  fund: fc.nat(2),
});

const changes = fc.record({
  kind: fc.constant("changes" as const),
  of: fc.nat(11),
  how: fc.constantFrom(...CHANGES),
  both: fc.boolean(),
});

const releases = fc.record({ kind: fc.constant("releases" as const) });

const step = fc.oneof(
  { weight: 7, arbitrary: arrives },
  { weight: 4, arbitrary: decides },
  { weight: 3, arbitrary: changes },
  { weight: 3, arbitrary: releases },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("takes_back" as const),
      row: fc.nat(3),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("hears" as const),
      of: fc.nat(3),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant("loses" as const) }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("pays" as const),
      but: fc.nat(255),
    }),
  },
);

type Drawn = typeof step extends fc.Arbitrary<infer One> ? One : never;

const bookings = fc.oneof(
  { weight: 3, arbitrary: releases },
  { weight: 1, arbitrary: decides },
);

const ofTheFirst = arrives.map((one) => ({ ...one, pair: 0 }));

const revises = fc.record({
  kind: fc.constant("changes" as const),
  of: fc.nat(1),
  how: fc.constantFrom("less" as const, "more" as const),
  both: often,
});

const pair = fc.oneof(
  { weight: 3, arbitrary: fc.constant("dispute" as const) },
  { weight: 13, arbitrary: fc.constantFrom(...PAIR_NAMES) },
);

const pairs = fc.uniqueArray(pair, { minLength: 1, maxLength: 3 });

const anyOrder = fc.record({
  pairs,
  steps: fc.array(step, { minLength: 4, maxLength: 9 }),
});

const storyOf = (first: fc.Arbitrary<Pair>, books: fc.Arbitrary<Drawn>) =>
  fc.record({
    pairs: fc.tuple(first, pair),
    steps: fc
      .tuple(
        ofTheFirst,
        fc.option(books, { freq: 4 }),
        ofTheFirst,
        fc.option(books, { freq: 4 }),
        fc.option(revises, { freq: 3 }),
        fc.option(books, { freq: 4 }),
        fc.option(step, { freq: 2 }),
      )
      .map((all) => all.flatMap((one) => one ?? [])),
  });

const toldToGiving = fc.oneof(
  { weight: 1, arbitrary: fc.constant("dispute" as const) },
  { weight: 1, arbitrary: pair },
);

const onlyByHand = fc.constantFrom(
  "outside" as const,
  "outside_dispute" as const,
  "outside_charge" as const,
  "top_up" as const,
);

const sequence = fc
  .record({
    above: fc.boolean(),
    drawn: fc.oneof(
      { weight: 2, arbitrary: anyOrder },
      { weight: 1, arbitrary: storyOf(toldToGiving, bookings) },
      { weight: 1, arbitrary: storyOf(onlyByHand, decides) },
    ),
  })
  .map(({ above, drawn: { pairs: names, steps } }) => ({
    above,
    steps: steps.map((one) =>
      one.kind === "arrives"
        ? { ...one, pair: names[one.pair % names.length] ?? "refund" }
        : one,
    ),
  }));

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: money at the processor, in any order",
  () => {
    const copies: Awaited<ReturnType<typeof copyWithTermsOwner>>[] = [];

    beforeAll(async () => {
      for (const _ of Array.from({ length: GROUPS })) {
        copies.push(await copyWithTermsOwner());
      }
    }, 180_000);

    afterAll(async () => {
      await Promise.all(copies.map(async (copy) => await copy.drop()));
    }, 180_000);

    async function group(url: string, number: number) {
      const db = new Client({ connectionString: url });
      await db.connect();
      const counted = { taken: 0, closed: 0, open: 0 };

      try {
        await db.query("BEGIN");
        await fillSlots(db, ["close_payouts"]);
        const books = await sequenceBooks(db);
        const start = await sequenceIn(books, false).check(null);
        await role(db, null);

        await fc.assert(
          fc.asyncProperty(sequence, async ({ above, steps }) => {
            await db.query("SAVEPOINT sequence");

            try {
              const { taken, end } = await sequenceIn(books, above).run(
                steps,
                start,
              );

              counted.taken += taken;
              counted[end] += 1;
            } finally {
              await db.query("ROLLBACK TO SAVEPOINT sequence");
            }
          }),
          {
            numRuns: RUNS,
            seed: SEED + number,
            plugins: [
              fc.interruptAfterTimeLimit(840_000, { failOnInterrupt: true }),
            ],
          },
        );
      } finally {
        await db.query("ROLLBACK");
        await db.end();
      }

      return counted;
    }

    it("stands for each movement once, and a month closes only when all is told", async () => {
      const groups = await Promise.all(
        copies.map(async ({ url }, number) => await group(url, number)),
      );

      const total = (of: "taken" | "closed" | "open") =>
        groups.reduce((sum, counted) => sum + counted[of], 0);

      expect(total("closed") + total("open")).toBe(GROUPS * RUNS);

      if (SEED !== DEFAULT_SEED) {
        return;
      }

      expect(total("taken")).toBeGreaterThan(500);
      expect(total("closed")).toBeGreaterThan(80);
      expect(total("open")).toBeGreaterThan(40);
    }, 900_000);
  },
);
