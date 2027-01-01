import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  activities,
  financialPosition,
} from "../../../../packages/api/src/admin/accounting/reports-figures";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { line, posted, reversing } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { reportOf } from "./accounting-reports-harness";
import { rowsIn } from "./openings-harness";
import {
  FOOD_CENTS,
  centsHeld,
  decideTerms,
  dueIn,
  entryWith,
  heldIn,
  readRestrictions,
  received,
  refusalsOf,
  releaseOf,
  releasedFrom,
  restrictionBooks,
  spent,
  takenBack,
} from "./restrictions-harness";
import type { Restricted, Restriction } from "./restrictions-harness";
import { PAPER } from "./restrictions-paper-sample";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the restrictions of one Fund, worked out on paper first",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function paperFund() {
      const books = await restrictionBooks(db);
      const { org, relief, general, food } = books;
      const { income, expenses } = PAPER;

      const named = {
        food,
        wells: await decideTerms(db, org, relief, "Wells", "purpose"),
        school: await decideTerms(
          db,
          org,
          relief,
          "The school year",
          "purpose_and_date",
          income.school.lastDay,
        ),
        summer: await decideTerms(
          db,
          org,
          relief,
          "This summer",
          "date",
          income.summer.lastDay,
        ),
        capital: await decideTerms(db, org, relief, "Capital", "never"),
      };

      for (const name of ["wells", "school", "summer", "capital"] as const) {
        await received(
          db,
          books,
          named[name],
          income[name].cents,
          income[name].on,
        );
      }

      const costOf = async (
        { cents, on }: { cents: number; on: string },
        fund = relief,
      ) => await spent(db, books, fund, cents, on);

      return {
        books,
        named,
        first: await costOf(expenses.first),
        second: await costOf(expenses.second),
        third: await costOf(expenses.third),
        elsewhere: await costOf(expenses.elsewhere, general),
      };
    }

    async function expectReportsAgree(
      { org, relief }: Restricted,
      held: number,
    ) {
      const report = await reportOf(db, org, {
        firstMonth: PAPER.opens,
        lastMonth: month(0),
      });

      const position = financialPosition(report, relief);
      const change = activities(report, relief);
      expect(position.withRestrictions.cents).toBe(held);
      expect(change.end.with.cents).toBe(held);
      expect(change.releasesTotal.total.cents).toBe(0);
      expect(position.assets.cents).toBe(
        position.liabilitiesAndNetAssets.cents,
      );

      return change.releasesTotal.without.cents;
    }

    const sumOf = async (books: Restricted) =>
      rowsIn(
        (await readRestrictions(db, books.org, { p_fund_id: books.relief }))
          .restrictions,
      ).reduce((sum, { held }) => sum + Number(held), 0);

    it("holds, suggests, releases, corrects and shows what paper says", () =>
      inTx(db, async () => {
        const { books, named, first, second, third, elsewhere } =
          await paperFund();

        const { org, relief, expense, bank } = books;
        const { school, summer, food, wells, capital } = named;
        const held = async (of: Restriction) => await centsHeld(db, org, of);

        await expect(held(food)).resolves.toBe(FOOD_CENTS);
        await expect(held(wells)).resolves.toBe(PAPER.income.wells.cents);

        const nameOf = new Map(
          Object.entries(named).map(([name, { key }]) => [key, name]),
        );

        const costOf = new Map([
          [first, "first"],
          [second, "second"],
          [third, "third"],
        ]);

        const due = await dueIn(db, org, relief);
        expect(
          due.map(({ key, entry, cents, since }) => [
            nameOf.get(key),
            entry === null ? null : costOf.get(entry),
            cents,
            since,
          ]),
        ).toStrictEqual(PAPER.due);
        await expect(readRestrictions(db, org)).resolves.toMatchObject({
          due_count: PAPER.due.length,
          due_amount: PAPER.dueCents,
        });
        const before = await sumOf(books);
        await expectReportsAgree(books, before);

        for (const { key, entry, cents } of due) {
          await releasedFrom(db, org, { fund: relief, key }, [
            entry === null
              ? { passedOn: PAPER.income.summer.lastDay, cents }
              : { entry, cents },
          ]);
        }

        const after = PAPER.heldAfterReleases;
        expect({
          food: await held(food),
          wells: await held(wells),
          school: await held(school),
          summer: await held(summer),
          capital: await held(capital),
        }).toStrictEqual(after);
        await expect(dueIn(db, org, relief)).resolves.toStrictEqual([]);
        expect(before - (await sumOf(books))).toBe(PAPER.dueCents);
        await expect(
          expectReportsAgree(books, await sumOf(books)),
        ).resolves.toBe(PAPER.dueCents);

        await expect(
          refusalsOf(db, org, releaseOf(wells, [{ entry: first, cents: 1 }])),
        ).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 0 },
        ]);

        await releasedFrom(db, org, wells, [
          { entry: elsewhere, cents: PAPER.expenses.elsewhere.cents },
        ]);
        await expect(held(wells)).resolves.toBe(PAPER.wellsAfterElsewhere);

        async function wellsReleaseOf(cost: string) {
          const { rows } = await db.query<{ id: string }>(
            `SELECT entry_id AS id FROM private.accounting_entry_lines
              WHERE evidence_entry_id = $1 AND restriction_key = $2`,
            [cost, wells.key],
          );

          return String(rows[0]?.id);
        }

        const release = await wellsReleaseOf(third);
        await posted(
          db,
          org,
          entryWith(books, {
            entry_date: month(0),
            reason: "The invoice was too high.",
            correction: "adjustment",
            corrects_entry_id: third,
            lines: [
              line(bank, relief, "debit", PAPER.correction.by),
              line(expense, relief, "credit", PAPER.correction.by),
            ],
          }),
        );
        await expect(readRestrictions(db, org)).resolves.toMatchObject({
          beyond_evidence_count: 1,
          beyond_evidence: [
            {
              entry_id: third,
              released: PAPER.expenses.third.cents,
              excess: PAPER.correction.excess,
              releases: [release],
            },
          ],
        });

        await posted(db, org, reversing(release, { entry_date: month(0) }));
        await expect(held(wells)).resolves.toBe(PAPER.wellsAfterReversal);
        await expect(readRestrictions(db, org)).resolves.toMatchObject({
          beyond_evidence_count: 0,
          due_amount: PAPER.expenses.third.cents - PAPER.correction.by,
        });
        await releasedFrom(db, org, wells, [
          {
            entry: third,
            cents: PAPER.expenses.third.cents - PAPER.correction.by,
          },
        ]);
        await expect(held(wells)).resolves.toBe(PAPER.wellsAfterSmaller);

        await takenBack(db, books, wells, PAPER.refund.cents);
        await expect(heldIn(db, org, wells)).resolves.toMatchObject({
          held: PAPER.refund.wells,
          lowest: PAPER.refund.wells,
        });
        await expectReportsAgree(books, await sumOf(books));
      }));
  },
);
