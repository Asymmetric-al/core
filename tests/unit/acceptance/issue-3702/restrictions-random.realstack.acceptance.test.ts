import * as fc from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  LINES,
  line,
  post,
  reversing,
  spending,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { rowsIn } from "./openings-harness";
import {
  decideTerms,
  entryWith,
  readRestrictions,
  receiving,
  releaseOf,
  releasing,
  restrictionBooks,
  sendRelease,
  settleAll,
  takenBack,
} from "./restrictions-harness";
import type { Restriction } from "./restrictions-harness";

const MONTHS = [-3, -2, -1, 0] as const;

const cents = fc.integer({ min: 1, max: 20_050 });

const when = fc.constantFrom(...MONTHS);

const step = fc.oneof(
  fc.record({ kind: fc.constant("gift"), of: fc.nat(2), cents, when }),
  fc.record({ kind: fc.constant("cost"), here: fc.boolean(), cents, when }),
  fc.record({ kind: fc.constant("lower"), cost: fc.nat(20), cents }),
  fc.record({ kind: fc.constant("refund"), of: fc.nat(2), cents, when }),
  fc.record({ kind: fc.constant("undo"), release: fc.nat(20) }),
  ...[0, 1, 2].map(() =>
    fc.record({
      kind: fc.constant("release"),
      of: fc.nat(2),
      cost: fc.nat(20),
      cents: fc.integer({ min: 1, max: 9050 }),
      when,
    }),
  ),
);

type Step =
  | { kind: "gift" | "refund"; of: number; cents: number; when: number }
  | { kind: "cost"; here: boolean; cents: number; when: number }
  | { kind: "lower"; cost: number; cents: number }
  | { kind: "undo"; release: number }
  | {
      kind: "release";
      of: number;
      cost: number;
      cents: number;
      when: number;
    };

const FIRST: Step[] = [
  { kind: "cost", here: true, cents: 20_050, when: -3 },
  { kind: "cost", here: false, cents: 15_010, when: -2 },
  { kind: "gift", of: 1, cents: 12_030, when: -3 },
  { kind: "gift", of: 2, cents: 9070, when: -2 },
];

interface Cost {
  id: string;
  last: string;
  fund: string;
  left: number;
  used: number;
  when: number;
}

interface Movement {
  of: number;
  when: number;
  cents: number;
}

interface Release {
  id: string;
  of: number;
  cost: Cost;
  cents: number;
  undone: boolean;
}

function at<One>(list: readonly One[], index: number): One {
  const found = list[index];

  if (found === undefined) {
    throw new Error(`Expected number ${index}`);
  }

  return found;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const byId = ([one]: unknown[], [other]: unknown[]) =>
  String(one).localeCompare(String(other));

describe.skipIf(!ADMIN_URL)("AL-3702: books filled at random", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  async function fill(steps: Step[]) {
    const books = await restrictionBooks(db, {
      earlier_expense: "can_release",
    });

    const { org, relief, general, food, bank, expense } = books;

    const named: Restriction[] = [
      food,
      await decideTerms(db, org, relief, "Wells", "purpose"),
      await decideTerms(db, org, general, "Office", "purpose"),
    ];

    const moves: Movement[] = [{ of: 0, when: -4, cents: 60_050 }];
    const costs: Cost[] = [];
    const releases: Release[] = [];
    const overdrawn = new Set<number>();
    const counted = { taken: 0, refused: 0 };

    const lowestFrom = (of: number, from: number) =>
      Math.min(
        ...[from, ...MONTHS.filter((one) => one > from)].map((until) =>
          moves
            .filter((one) => one.of === of && one.when <= until)
            .reduce((sum, one) => sum + one.cents, 0),
        ),
      );

    const entered = async (entry: Parameters<typeof post>[2]) => {
      const answer = readRow(await post(db, org, entry));
      expect(answer).toMatchObject({ outcome: "applied" });
      await settleAll(db);

      return readText(answer.entry_id);
    };

    for (const one of [...FIRST, ...steps]) {
      if (one.kind === "gift") {
        await entered(
          entryWith(books, {
            entry_date: month(one.when),
            lines: receiving(books, at(named, one.of), one.cents),
          }),
        );
        moves.push({ of: one.of, when: one.when, cents: one.cents });
      } else if (one.kind === "refund") {
        await takenBack(
          db,
          books,
          at(named, one.of),
          one.cents,
          month(one.when),
        );
        moves.push({ of: one.of, when: one.when, cents: -one.cents });
        overdrawn.add(one.of);
      } else if (one.kind === "cost") {
        const fund = one.here ? relief : general;

        const id = await entered(
          entryWith(books, {
            entry_date: month(one.when),
            lines: spending(books, fund, one.cents),
          }),
        );

        costs.push({
          id,
          last: id,
          fund,
          left: one.cents,
          used: 0,
          when: one.when,
        });
      } else if (one.kind === "lower" && costs.length > 0) {
        const cost = at(costs, one.cost % costs.length);
        const by = Math.min(one.cents, cost.left);

        if (by > 0) {
          cost.last = await entered(
            entryWith(books, {
              entry_date: month(0),
              correction: "adjustment",
              corrects_entry_id: cost.last,
              lines: [
                line(bank, cost.fund, "debit", by),
                line(expense, cost.fund, "credit", by),
              ],
            }),
          );
          cost.left -= by;
        }
      } else if (one.kind === "undo" && releases.length > 0) {
        const release = at(releases, one.release % releases.length);

        if (!release.undone) {
          await entered(reversing(release.id, { entry_date: month(0) }));
          release.undone = true;
          release.cost.used -= release.cents;
          moves.push({ of: release.of, when: 0, cents: release.cents });
        }
      } else if (one.kind === "release" && costs.length > 0) {
        const cost = at(costs, one.cost % costs.length);

        const fits =
          cost.when <= one.when &&
          cost.used + one.cents <= cost.left &&
          lowestFrom(one.of, one.when) >= one.cents;

        const answer = await sendRelease(
          db,
          org,
          await releasing(
            db,
            org,
            releaseOf(
              at(named, one.of),
              [{ entry: cost.id, cents: one.cents }],
              { entry_date: month(one.when), other_order: true },
            ),
          ),
        );

        if ((answer.outcome === "applied") !== fits) {
          throw new Error(`Judged wrongly: ${JSON.stringify({ one, answer })}`);
        }

        counted[fits ? "taken" : "refused"] += 1;

        if (fits) {
          await settleAll(db);
          cost.used += one.cents;
          moves.push({ of: one.of, when: one.when, cents: -one.cents });
          releases.push({
            id: readText(answer.entry_id),
            of: one.of,
            cost,
            cents: one.cents,
            undone: false,
          });
        }
      }
    }

    const answer = await readRestrictions(db, org);
    const shown = rowsIn(answer.restrictions);

    for (const [index, { key }] of named.entries()) {
      const own = moves.filter(({ of }) => of === index);
      const found = shown.find((one) => one.restriction_key === key);
      expect(found?.held ?? 0).toBe(
        own.reduce((sum, one) => sum + one.cents, 0),
      );

      expect(overdrawn.has(index) || lowestFrom(index, -4) >= 0).toBe(true);
    }

    const beyond = costs.filter(({ used, left }) => used > left);
    expect(
      rowsIn(answer.beyond_evidence)
        .map((one) => [one.entry_id, one.excess])
        .toSorted(byId),
    ).toStrictEqual(
      beyond.map(({ id, used, left }) => [id, used - left]).toSorted(byId),
    );

    await role(db, null);

    const { rows } = await db.query(
      `SELECT l.fund_id,
              sum(COALESCE(l.credit_amount, -l.debit_amount))::int AS change
         FROM ${LINES} AS l JOIN ${ENTRIES} AS e ON e.id = l.entry_id
        WHERE e.tenant_id = $1 AND e.origin = 'restriction_release'
        GROUP BY l.fund_id HAVING sum(COALESCE(l.credit_amount, -l.debit_amount)) <> 0`,
      [org.tenant],
    );

    expect(rows).toStrictEqual([]);

    return counted;
  }

  it("take a release exactly when the evidence and the restriction still have it, on every day", async () => {
    let taken = 0;
    let refused = 0;

    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { minLength: 18, maxLength: 30 }),
        async (steps) => {
          await inTx(db, async () => {
            const counted = await fill(steps);
            taken += counted.taken;
            refused += counted.refused;
          });
        },
      ),
      { numRuns: 12, seed: 3702, endOnFailure: true },
    );

    expect(taken).toBeGreaterThan(20);
    expect(refused).toBeGreaterThan(20);
  }, 300_000);
});
