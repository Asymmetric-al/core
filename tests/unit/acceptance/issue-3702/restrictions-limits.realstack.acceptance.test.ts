import type { JsonObject } from "@asym/database/types";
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
  SETTLE_RESTRICTIONS,
  line,
  neighbourBooks,
  plant,
  post,
  posted,
  previewed,
  reversing,
  spending,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor, adding, change } from "./chart-of-accounts-harness";
import { rowsIn } from "./openings-harness";
import {
  WITH,
  bought,
  centsHeld,
  decideTerms,
  dueIn,
  entryWith,
  previewRelease,
  readEvidence,
  readRestrictions,
  received,
  receiving,
  refusalsOf,
  releaseOf,
  releasedFrom,
  restrictionBooks,
  review,
  spent,
} from "./restrictions-harness";
import type { Restricted, Restriction } from "./restrictions-harness";
import { lastDayBefore } from "./restrictions-paper-sample";

const TODAY = month(0);

const WITHOUT = "without_donor_restrictions";

const MOVED = "restriction_moved_by_hand";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-3702: the limits of a release", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const withWells = (
    run: (books: Restricted, wells: Restriction) => Promise<void>,
  ) =>
    inTx(db, async () => {
      const books = await restrictionBooks(db, {
        earlier_expense: "can_release",
      });

      const wells = await decideTerms(
        db,
        books.org,
        books.relief,
        "Wells",
        "purpose",
      );

      await received(db, books, wells, 100_000);
      await run(books, wells);
    });

  const giftWithReference = async (
    books: Restricted,
    restriction: Restriction,
    reference: string,
    date = month(-3),
  ) =>
    await posted(
      db,
      books.org,
      entryWith(books, {
        entry_date: date,
        reference,
        reason: "Gift for the named purpose.",
        lines: receiving(books, restriction, 100_000),
      }),
    );

  const invoice = async (
    books: Restricted,
    cents: number[],
    date = month(-2),
  ) =>
    await posted(
      db,
      books.org,
      entryWith(books, {
        entry_date: date,
        lines: [
          ...cents.map((one) =>
            line(books.expense, books.relief, "debit", one),
          ),
          line(
            books.bank,
            books.relief,
            "credit",
            cents.reduce((sum, one) => sum + one, 0),
          ),
        ],
      }),
    );

  const lowered = async (books: Restricted, id: string, cents: number) =>
    await posted(
      db,
      books.org,
      entryWith(books, {
        reason: "The invoice was too high.",
        correction: "adjustment",
        corrects_entry_id: id,
        lines: [
          line(books.bank, books.relief, "debit", cents),
          line(books.expense, books.relief, "credit", cents),
        ],
      }),
    );

  const expenseNamed = async (
    { org }: Restricted,
    number: string,
    name: string,
  ) => {
    const answer = await change(
      db,
      org,
      adding(org, { p_chart_role: "expense", p_number: number, p_name: name }),
    );

    return { id: readText(readRow(answer).account_id), accountRole: "expense" };
  };

  const lossOf = (
    { income, bank }: Restricted,
    { fund, key }: Restriction,
    cents: number,
  ) => [
    line(income, fund, "debit", cents, {
      donor_restriction: WITH,
      restriction_key: key,
    }),
    line(bank, fund, "credit", cents),
  ];

  const lost = async (books: Restricted, of: Restriction, cents: number) =>
    await posted(
      db,
      books.org,
      entryWith(books, {
        entry_date: TODAY,
        reason: "The bank took it back.",
        lines: lossOf(books, of, cents),
      }),
    );

  const dueOn = async (books: Restricted) =>
    (await dueIn(db, books.org, books.relief)).map(({ entry, cents }) => [
      entry,
      cents,
    ]);

  const refused = async (
    books: Restricted,
    ...args: Parameters<typeof releaseOf>
  ) => await refusalsOf(db, books.org, releaseOf(...args));

  describe("an expense with several lines", () => {
    it("is due once after a correction, and the refusal says what is left for its lines together", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await invoice(books, [6000, 4000]);
        await lowered(books, cost, 5000);

        const due = await dueOn(books);
        expect(due.reduce((sum, [, cents]) => sum + Number(cents), 0)).toBe(
          5000,
        );
        await expect(
          refused(books, wells, [
            { entry: cost, cents: 5000 },
            { entry: cost, ordinal: 2, cents: 4000 },
          ]),
        ).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 5000 },
          { reason: "evidence_used_up", line: 2, amount: 5000 },
        ]);
        await expect(readEvidence(db, org, relief)).resolves.toMatchObject({
          lines: [
            { ordinal: 1, remaining: 5000, left_together: 5000 },
            { ordinal: 2, remaining: 4000, left_together: 5000 },
          ],
        });
        await releasedFrom(db, org, wells, [
          { entry: cost, cents: 1000 },
          { entry: cost, ordinal: 2, cents: 4000 },
        ]);
        await expect(dueOn(books)).resolves.toStrictEqual([]);
        await expect(
          refused(books, wells, [{ entry: cost, cents: 1 }]),
        ).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 0 },
        ]);
      }));

    it("does not hide another expense behind money that is already counted", () =>
      inTx(db, async () => {
        const books = await restrictionBooks(db, {
          earlier_expense: "can_release",
        });

        const cost = await invoice(books, [40_000, 40_000]);
        await lowered(books, cost, 40_000);
        const other = await spent(db, books, books.relief, 20_050);

        await expect(dueOn(books)).resolves.toStrictEqual([
          [cost, 40_000],
          [other, 20_050],
        ]);
      }));

    it("is due once when the correction lowers it on an account of its own", () =>
      withWells(async (books) => {
        const { org, relief, expense, bank } = books;
        const travel = await expenseNamed(books, "5100", "Travel");
        const postage = await expenseNamed(books, "5200", "Postage");

        const cost = await posted(
          db,
          org,
          entryWith(books, {
            lines: [
              line(expense, relief, "debit", 6000),
              line(travel, relief, "debit", 4000),
              line(bank, relief, "credit", 10_000),
            ],
          }),
        );

        await posted(
          db,
          org,
          entryWith(books, {
            reason: "Half of it came back.",
            correction: "adjustment",
            corrects_entry_id: cost,
            lines: [
              line(bank, relief, "debit", 5000),
              line(postage, relief, "credit", 5000),
            ],
          }),
        );

        const due = await dueOn(books);
        expect(due.reduce((sum, [, cents]) => sum + Number(cents), 0)).toBe(
          5000,
        );
      }));

    it("is refused by the database itself when a release ignores the correction of another line", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await invoice(books, [6000, 4000]);
        await lowered(books, cost, 5000);
        const on = await accountFor(db, org, "release_from_restriction");

        await expect(
          plant(db, org, {
            origin: "restriction_release",
            preparation: 2,
            date: TODAY,
            lines: [
              {
                account: on,
                fund: relief,
                debit: 6000,
                restriction: WITH,
                key: wells.key,
                evidence: { entry: cost, ordinal: 1 },
              },
              {
                account: on,
                fund: relief,
                credit: 6000,
                restriction: WITHOUT,
              },
            ],
          }),
        ).resolves.toMatchObject({ ok: true });
        await role(db, null);
        await expect(db.query(SETTLE_RESTRICTIONS)).rejects.toThrow(
          "accounting_release_beyond_evidence",
        );
      }));

    it("waits for the rule on earlier expenses once for each restriction, up to what is left", () =>
      inTx(db, async () => {
        const books = await restrictionBooks(db);
        const { org, general } = books;
        const here = { ...books, relief: general };
        const cost = await invoice(here, [6000, 4000], month(-3));
        await lowered(here, cost, 5000);

        for (const words of ["Wells", "Schools"]) {
          const one = await decideTerms(db, org, general, words, "purpose");
          await giftWithReference(books, one, words, month(-1));
        }

        const { restrictions } = await readRestrictions(db, org, {
          p_fund_id: general,
        });

        expect(rowsIn(restrictions)).toMatchObject([
          { due_count: 0, waits_for_rule: 5000 },
          { due_count: 0, waits_for_rule: 5000 },
        ]);
      }));

    it("leaves a line that was set aside out before the rest is shared", () =>
      withWells(async (books) => {
        const cost = await invoice(books, [6000, 4000]);
        await lowered(books, cost, 5000);
        await review(db, books.org, {
          p_finding: "other_source",
          p_evidence_entry_id: cost,
          p_evidence_ordinal: 1,
        });
        await expect(dueOn(books)).resolves.toStrictEqual([[cost, 4000]]);
      }));

    it("is due once after its reversal was reversed", () =>
      withWells(async (books) => {
        const cost = await spent(db, books, books.relief, 10_000);
        const undone = await posted(db, books.org, reversing(cost));
        await expect(dueOn(books)).resolves.toStrictEqual([]);
        await posted(db, books.org, reversing(undone));

        const due = await dueOn(books);
        expect(due.map(([, cents]) => cents)).toStrictEqual([10_000]);
      }));

    it("shows one excess with every release that rests on it", () =>
      withWells(async (books, wells) => {
        const { org } = books;
        const cost = await invoice(books, [6000, 4000]);

        const first = await releasedFrom(db, org, wells, [
          { entry: cost, cents: 6000 },
        ]);

        const second = await releasedFrom(db, org, wells, [
          { entry: cost, ordinal: 2, cents: 4000 },
        ]);

        await lowered(books, cost, 5000);
        const answer = await readRestrictions(db, org);
        expect(answer).toMatchObject({
          beyond_evidence_count: 1,
          beyond_evidence: [
            { entry_id: cost, ordinal: 1, released: 10_000, excess: 5000 },
          ],
        });
        expect(
          rowsIn(answer.beyond_evidence).flatMap(({ releases }) => releases),
        ).toHaveLength(2);
        expect(rowsIn(answer.beyond_evidence)[0]?.releases).toStrictEqual(
          expect.arrayContaining([first, second]),
        );
      }));

    it("shows what was released on an account that a correction then took it from", () =>
      withWells(async (books, wells) => {
        const { org, relief, expense } = books;
        const cost = await invoice(books, [10_000]);
        await releasedFrom(db, org, wells, [{ entry: cost, cents: 10_000 }]);

        const travel = await expenseNamed(books, "5100", "Travel");

        await posted(
          db,
          org,
          entryWith(books, {
            reason: "Part of it was travel.",
            correction: "adjustment",
            corrects_entry_id: cost,
            lines: [
              line(travel, relief, "debit", 6000),
              line(expense, relief, "credit", 6000),
            ],
          }),
        );
        await expect(dueOn(books)).resolves.toStrictEqual([]);
        await expect(readRestrictions(db, org)).resolves.toMatchObject({
          beyond_evidence_count: 1,
          beyond_evidence: [{ entry_id: cost, released: 10_000, excess: 6000 }],
        });
      }));

    it("keeps the order between restrictions over all of its lines", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;

        const soon = await decideTerms(
          db,
          org,
          relief,
          "Wells this spring",
          "purpose_and_date",
          lastDayBefore(month(-2)),
        );

        await received(db, books, soon, 5000);
        const cost = await invoice(books, [6000, 4000]);
        await lowered(books, cost, 5000);
        await expect(
          refused(books, wells, [{ entry: cost, ordinal: 2, cents: 4000 }]),
        ).resolves.toStrictEqual([{ reason: "other_restriction_ends_first" }]);
      }));
  });

  describe("an expense by date", () => {
    it("is not released twice between a release and its later reversal", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await spent(db, books, relief, 10_000, month(-3));

        const first = await releasedFrom(
          db,
          org,
          wells,
          [{ entry: cost, cents: 10_000 }],
          { entry_date: month(-3) },
        );

        await posted(db, org, reversing(first, { entry_date: month(-1) }));

        const between = async (cents: number, date = month(-2)) =>
          await refused(books, wells, [{ entry: cost, cents }], {
            entry_date: date,
          });

        await expect(between(10_000)).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 0 },
        ]);
        await expect(between(10_000, month(-1))).resolves.toStrictEqual([]);
        await releasedFrom(db, org, wells, [{ entry: cost, cents: 10_000 }], {
          entry_date: month(-1),
        });
        await expect(dueOn(books)).resolves.toStrictEqual([]);
      }));

    it("uses only the money that was there when it was spent, over several expenses", () =>
      inTx(db, async () => {
        const books = await restrictionBooks(db, {
          earlier_expense: "cannot_release",
        });

        const { org, general } = books;

        const wells = await decideTerms(db, org, general, "Wells", "purpose");
        await received(db, books, wells, 5000, month(-3));
        const first = await spent(db, books, general, 4000, month(-2));

        await posted(
          db,
          org,
          entryWith(books, {
            entry_date: month(-2),
            lines: spending(books, general, 4000),
            separate: [first],
          }),
        );

        await received(db, books, wells, 9000, month(-1));

        const due = await dueIn(db, org, general);
        expect(due.map(({ cents }) => cents)).toStrictEqual([4000, 1000]);
      }));

    it("is used up for an earlier day once a later release took it", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await spent(db, books, relief, 10_000, month(-3));
        await releasedFrom(db, org, wells, [{ entry: cost, cents: 9000 }], {
          entry_date: month(-1),
        });

        const before = async (cents: number) =>
          await refused(books, wells, [{ entry: cost, cents }], {
            entry_date: month(-2),
          });

        await expect(before(1001)).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 1000 },
        ]);
        await expect(before(1000)).resolves.toStrictEqual([]);
      }));

    it("rests on nothing while its reversal stood", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await spent(db, books, relief, 10_000, month(-3));

        const undone = await posted(
          db,
          org,
          reversing(cost, { entry_date: month(-2) }),
        );

        await posted(db, org, reversing(undone, { entry_date: TODAY }));
        await expect(
          refused(books, wells, [{ entry: cost, cents: 10_000 }], {
            entry_date: month(-1),
          }),
        ).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 0 },
        ]);
        await expect(
          refused(books, wells, [{ entry: cost, cents: 10_000 }]),
        ).resolves.toStrictEqual([]);
      }));

    it("takes a release again once an old excess was put right", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await spent(db, books, relief, 10_000, month(-3));

        const first = await releasedFrom(
          db,
          org,
          wells,
          [{ entry: cost, cents: 10_000 }],
          { entry_date: month(-3) },
        );

        await posted(db, org, reversing(cost, { entry_date: month(-2) }));
        await posted(db, org, reversing(first, { entry_date: month(-1) }));
        const second = await spent(db, books, relief, 3000);
        await releasedFrom(db, org, wells, [{ entry: second, cents: 3000 }]);
        await expect(readRestrictions(db, org)).resolves.toMatchObject({
          beyond_evidence_count: 0,
        });
      }));

    it("is refused by the database itself when a release breaks it", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await spent(db, books, relief, 10_000, month(-3));

        const first = await releasedFrom(
          db,
          org,
          wells,
          [{ entry: cost, cents: 10_000 }],
          { entry_date: month(-3) },
        );

        await posted(db, org, reversing(first, { entry_date: month(-1) }));
        const account = await accountFor(db, org, "release_from_restriction");

        const release = {
          origin: "restriction_release",
          preparation: 2,
          date: month(-2),
          lines: [
            {
              account,
              fund: relief,
              debit: 10_000,
              restriction: WITH,
              key: wells.key,
              evidence: { entry: cost, ordinal: 1 },
            },
            { account, fund: relief, credit: 10_000, restriction: WITHOUT },
          ],
        };

        await expect(plant(db, org, release)).resolves.toMatchObject({
          ok: true,
        });
        await role(db, null);
        await expect(db.query(SETTLE_RESTRICTIONS)).rejects.toThrow(
          "accounting_release_beyond_evidence",
        );
      }));
  });

  describe("an asset that leaves the books", () => {
    const withClinic = (
      run: (
        books: Restricted,
        wells: Restriction,
        clinic: string,
      ) => Promise<void>,
    ) =>
      withWells(async (books, wells) => {
        const clinic = await bought(db, books, books.relief, 30_000);
        await releasedFrom(db, books.org, wells, [
          { entry: clinic, cents: 30_000, placedOn: month(-2) },
        ]);
        await run(books, wells, clinic);
      });

    it.each([
      ["entered on its own", false],
      ["entered as a correction of the purchase", true],
    ])("is not spent a second time when it is written off, %s", (_, linked) =>
      withClinic(async (books, wells, clinic) => {
        const { org, relief, expense, building } = books;

        const off = await posted(
          db,
          org,
          entryWith(books, {
            reason: "The clinic burned down.",
            lines: [
              line(expense, relief, "debit", 30_000),
              line(building, relief, "credit", 30_000),
            ],
            ...(linked && {
              correction: "adjustment",
              corrects_entry_id: clinic,
            }),
          }),
        );

        await expect(dueOn(books)).resolves.toStrictEqual([]);
        await expect(
          refused(books, wells, [{ entry: off, cents: 30_000 }]),
        ).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 0 },
        ]);
      }),
    );

    it("is not spent a second time when it is sold at a loss after depreciation", () =>
      withClinic(async (books, wells) => {
        const { org, relief, expense, building, bank, depreciation } = books;

        await posted(
          db,
          org,
          entryWith(books, {
            reason: "Depreciation.",
            lines: [
              line(expense, relief, "debit", 10_000),
              line(depreciation, relief, "credit", 10_000),
            ],
          }),
        );

        const sold = await posted(
          db,
          org,
          entryWith(books, {
            reason: "The clinic was sold.",
            lines: [
              line(expense, relief, "debit", 15_000),
              line(depreciation, relief, "debit", 10_000),
              line(bank, relief, "debit", 5000),
              line(building, relief, "credit", 30_000),
            ],
          }),
        );

        await expect(dueOn(books)).resolves.toStrictEqual([]);
        await expect(
          refused(books, wells, [{ entry: sold, cents: 1 }]),
        ).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 0 },
        ]);
      }));
  });

  describe("an entry by hand on restricted income", () => {
    const moving = (
      { income, relief }: Restricted,
      { key }: Restriction,
      cents: number,
      to: Restriction | null = null,
    ) => [
      line(income, relief, "debit", cents, {
        donor_restriction: WITH,
        restriction_key: key,
      }),
      line(income, relief, "credit", cents, {
        donor_restriction: to ? WITH : WITHOUT,
        restriction_key: to?.key ?? null,
      }),
    ];

    const refusalsBy = async (books: Restricted, extra: JsonObject) =>
      (
        await previewed(
          db,
          books.org,
          entryWith(books, {
            entry_date: TODAY,
            reason: "Another class.",
            ...extra,
          }),
        )
      ).refusals;

    const NO_WAY = [{ reason: MOVED, line: 1 }];

    it("cannot make money kept for ever free, nor move it to other terms", () =>
      withWells(async (books, wells) => {
        const { org, relief, bank } = books;

        const capital = await decideTerms(db, org, relief, "Capital", "never");
        await giftWithReference(books, capital, "Capital-1");
        await expect(
          refusalsBy(books, { lines: moving(books, capital, 1) }),
        ).resolves.toStrictEqual(NO_WAY);
        await expect(
          refusalsBy(books, { lines: moving(books, capital, 1, wells) }),
        ).resolves.toStrictEqual(NO_WAY);

        const [taken, given] = moving(books, capital, 700);
        await expect(
          refusalsBy(books, {
            lines: [
              taken ?? {},
              line(bank, relief, "credit", 300),
              { ...given, credit_amount: 400 },
            ],
          }),
        ).resolves.toStrictEqual(NO_WAY);
        await expect(
          post(
            db,
            org,
            entryWith(books, {
              entry_date: TODAY,
              reason: "Another class.",
              lines: moving(books, capital, 100_000),
            }),
          ),
        ).resolves.toMatchObject({ outcome: "refused", reason: MOVED });
        await expect(centsHeld(db, org, capital)).resolves.toBe(100_000);
      }));

    it("cannot lower an expense with it, on its own, in a correction or beside free income", () =>
      withWells(async (books, wells) => {
        const { relief, income, expense, bank } = books;
        const fee = await spent(db, books, relief, 700);
        const [taken] = lossOf(books, wells, 700);

        const against = [taken ?? {}, line(expense, relief, "credit", 700)];

        await expect(
          refusalsBy(books, { lines: against }),
        ).resolves.toStrictEqual(NO_WAY);
        await expect(
          refusalsBy(books, {
            lines: against,
            correction: "adjustment",
            corrects_entry_id: fee,
          }),
        ).resolves.toStrictEqual(NO_WAY);
        await expect(
          refusalsBy(books, {
            lines: [
              taken ?? {},
              line(income, relief, "credit", 700, {
                donor_restriction: WITHOUT,
              }),
              line(expense, relief, "debit", 700),
              line(bank, relief, "credit", 700),
            ],
          }),
        ).resolves.toStrictEqual(NO_WAY);
        await expect(
          refusalsBy(books, { lines: lossOf(books, wells, 700) }),
        ).resolves.toStrictEqual([]);
      }));

    it("takes a cost of money kept for good once its expense is reversed, and releases the rest for its expense", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const capital = await decideTerms(db, org, relief, "Capital", "never");
        await giftWithReference(books, capital, "Capital-1");
        const fee = await spent(db, books, relief, 700);
        await posted(db, org, reversing(fee));
        await lost(books, capital, 700);
        await expect(centsHeld(db, org, capital)).resolves.toBe(99_300);
        await expect(dueOn(books)).resolves.toStrictEqual([]);

        const rent = await spent(db, books, relief, 700);
        await releasedFrom(db, org, wells, [{ entry: rent, cents: 700 }]);
        await expect(centsHeld(db, org, wells)).resolves.toBe(99_300);
      }));

    it("still books a loss, and the exact reversal of an entry", () =>
      withWells(async (books, wells) => {
        const { org, relief, income, bank } = books;
        await lost(books, wells, 500);

        const both = await posted(
          db,
          org,
          entryWith(books, {
            lines: [
              line(bank, relief, "debit", 1000),
              ...receiving(books, wells, 3000).slice(1),
              line(income, relief, "debit", 2000, {
                donor_restriction: WITHOUT,
              }),
            ],
          }),
        );

        await posted(db, org, reversing(both, { entry_date: TODAY }));
        await expect(centsHeld(db, org, wells)).resolves.toBe(99_500);
      }));

    it("corrects the class of the entry by hand that booked it, up to its amount", () =>
      withWells(async (books, wells) => {
        const { org, food } = { ...books };
        const wrong = await received(db, books, wells, 5000);

        const adjusting = (
          id: string,
          cents: number,
          of: Restriction = wells,
        ): JsonObject => ({
          entry_date: TODAY,
          correction: "adjustment",
          corrects_entry_id: id,
          reason: "Another class.",
          lines: moving(books, of, cents),
        });

        await expect(
          refusalsBy(books, adjusting(wrong, 5001)),
        ).resolves.toStrictEqual(NO_WAY);
        await expect(
          refusalsBy(books, adjusting(wrong, 1, food)),
        ).resolves.toStrictEqual(NO_WAY);

        const part = await posted(
          db,
          org,
          entryWith(books, adjusting(wrong, 3000)),
        );

        await expect(
          refusalsBy(books, adjusting(part, 2001)),
        ).resolves.toStrictEqual(NO_WAY);
        await expect(
          refusalsBy(books, adjusting(part, 2000)),
        ).resolves.toStrictEqual([]);
      }));

    it("corrects all of an entry by hand and books more of it as a loss at once", () =>
      withWells(async (books, wells) => {
        const { relief, bank } = books;
        const wrong = await received(db, books, wells, 10_000);
        const [, free] = moving(books, wells, 10_000);
        const [taken] = lossOf(books, wells, 13_000);

        await expect(
          refusalsBy(books, {
            correction: "adjustment",
            corrects_entry_id: wrong,
            lines: [
              taken ?? {},
              free ?? {},
              line(bank, relief, "credit", 3000),
            ],
          }),
        ).resolves.toStrictEqual([]);
      }));
  });

  it("asks again about a dated restriction once new money came in, even below the old amount", () =>
    withWells(async (books) => {
      const { org, relief } = books;

      const summer = await decideTerms(
        db,
        org,
        relief,
        "This summer",
        "date",
        lastDayBefore(month(-1)),
      );

      await received(db, books, summer, 10_000);
      await review(db, org, {
        p_fund_id: relief,
        p_restriction_key: summer.key,
      });
      await lost(books, summer, 6000);
      await expect(dueOn(books)).resolves.toStrictEqual([]);
      await received(db, books, summer, 5000);
      await expect(dueOn(books)).resolves.toStrictEqual([[null, 9000]]);
    }));

  it("does not ask again about a dated restriction because of money in another Fund", () =>
    withWells(async (books) => {
      const { org, relief, general } = books;
      const on = lastDayBefore(month(-1));
      const here = await decideTerms(db, org, relief, "Summer", "date", on);
      const there = await decideTerms(db, org, general, "Summer", "date", on);
      await received(db, books, here, 10_000);
      await review(db, org, {
        p_fund_id: relief,
        p_restriction_key: here.key,
      });
      await expect(dueOn(books)).resolves.toStrictEqual([]);
      await received(db, books, there, 4000);
      await expect(dueOn(books)).resolves.toStrictEqual([]);
    }));

  it("reads what was set aside in parts, with the true number", () =>
    withWells(async (books) => {
      const { org } = books;
      await role(db, null);

      const cost = await invoice(
        books,
        Array.from({ length: 53 }, () => 10),
      );

      for (let ordinal = 1; ordinal <= 53; ordinal += 1) {
        await review(db, org, {
          p_finding: "other_source",
          p_evidence_entry_id: cost,
          p_evidence_ordinal: ordinal,
        });
      }

      const partFrom = async (skip: number) => {
        const answer = await readRestrictions(db, org, {
          p_set_aside_skip: skip,
        });

        return {
          count: answer.set_aside_count,
          ordinals: rowsIn(answer.set_aside).map(({ ordinal }) => ordinal),
        };
      };

      const first = await partFrom(0);
      expect(first.count).toBe(53);
      expect(first.ordinals).toHaveLength(50);
      expect(first.ordinals[0]).toBe(53);
      await expect(partFrom(50)).resolves.toStrictEqual({
        count: 53,
        ordinals: [3, 2, 1],
      });
    }));

  it("keeps the books of a second legal entity apart", () =>
    withWells(async (books, wells) => {
      const { org, relief } = books;
      const { general, bank, expense } = books;

      const theirs = await neighbourBooks(db, {
        org,
        general,
        relief,
        bank,
        expense,
      });

      const cost = await posted(db, theirs.org, {
        entry_date: month(-1),
        entry_kind: "ordinary",
        reason: "Their rent.",
        reference: null,
        correction: null,
        corrects_entry_id: null,
        lines: spending(theirs, theirs.relief, 7000),
      });

      await expect(dueOn(books)).resolves.toStrictEqual([]);
      await expect(
        refused(books, wells, [{ entry: cost, cents: 7000 }]),
      ).resolves.toStrictEqual([{ reason: "evidence_unknown", line: 1 }]);
      await expect(
        previewRelease(
          db,
          org,
          releaseOf(wells, [{ entry: cost, cents: 7000 }]),
        ),
      ).resolves.toMatchObject({ lines: [{ evidence_entry_date: null }, {}] });
      const own = await spent(db, books, relief, 500);
      await releasedFrom(db, org, wells, [{ entry: own, cents: 500 }]);
      await expect(readRestrictions(db, theirs.org)).resolves.toMatchObject({
        due_count: 0,
        restrictions: [],
      });
      await expect(
        readEvidence(db, theirs.org, theirs.relief),
      ).resolves.toMatchObject({ lines: [{ entry_id: cost, released: 0 }] });
    }));
});
