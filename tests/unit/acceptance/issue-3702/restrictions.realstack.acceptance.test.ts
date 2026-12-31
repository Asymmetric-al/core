import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  LINES,
  SETTLE_RESTRICTIONS,
  line,
  plant,
  posted,
  previewed,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { sha256 } from "./native-books-harness";
import {
  RESTRICTED_NET_ASSETS,
  carried,
  openingOrg,
  rowsIn,
  saved,
} from "./openings-harness";
import {
  FOOD_CENTS,
  WITH,
  bought,
  centsHeld,
  contentOf,
  decideTerms,
  dueIn,
  entryWith,
  heldIn,
  linesOf,
  readRestrictions,
  received,
  refusalsOf,
  releaseOf,
  restrictionBooks,
  spent,
} from "./restrictions-harness";
import type { Restricted, Restriction } from "./restrictions-harness";
import { lastDayBefore } from "./restrictions-paper-sample";
import {
  TODAY,
  byId,
  inBooksOn,
  withWellsOn,
} from "./restrictions-rules-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-3702: donor restrictions", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const inBooks = (
    run: (books: Restricted) => Promise<void>,
    choices: JsonObject = {},
  ) => inBooksOn(db, run, choices);

  const withWells = (
    run: (books: Restricted, wells: Restriction) => Promise<void>,
    choices: JsonObject = {},
  ) => withWellsOn(db, run, choices);

  describe("which restriction a posted line belongs to", () => {
    it("is the line of the opening, and stands in the entry's text", () =>
      inBooks(async ({ org, relief, food }) => {
        const { rows } = await db.query<{ entry_id: string }>(
          `SELECT entry_id FROM ${LINES} WHERE tenant_id = $1 AND restriction_key IS NOT NULL`,
          [org.tenant],
        );

        expect(rows).toHaveLength(1);
        const id = String(rows[0]?.entry_id);
        expect(
          (await linesOf(db, id)).map((one) => one.restriction_key),
        ).toStrictEqual([null, null, null, food.key]);
        const content = await contentOf(db, id);
        expect(content.format).toBe("native_entry.v5");
        expect(rowsIn(content.lines)[3]).toMatchObject({
          fund_id: relief,
          restriction_key: food.key,
          evidence_entry_id: null,
        });
        await expect(centsHeld(db, org, food)).resolves.toBe(FOOD_CENTS);
      }));

    it("has to be named by hand, and has to be one of the Fund's own", () =>
      withWells(async (books, wells) => {
        const { org, general, income, bank, relief, expense } = books;
        const other = await decideTerms(db, org, general, "Office", "purpose");

        const asking = async (key: string | null, extra: JsonObject = {}) =>
          (
            await previewed(
              db,
              org,
              entryWith(books, {
                lines: [
                  line(bank, relief, "debit", 1050),
                  line(income, relief, "credit", 1050, {
                    donor_restriction: WITH,
                    restriction_key: key,
                    ...extra,
                  }),
                ],
              }),
            )
          ).refusals;

        await expect(asking(null)).resolves.toStrictEqual([
          { reason: "restriction_not_named", line: 2 },
        ]);

        for (const key of [
          other.key,
          "opening:3",
          "missionary:no_words_saved",
          sha256("nobody gave under this"),
        ]) {
          await expect(asking(key), key).resolves.toStrictEqual([
            { reason: "restriction_unknown", line: 2 },
          ]);
        }

        await expect(
          asking(wells.key, {
            donor_restriction: "without_donor_restrictions",
          }),
        ).resolves.toStrictEqual([{ reason: "restriction_unknown", line: 2 }]);
        await expect(asking(wells.key)).resolves.toStrictEqual([]);

        const unrestricted = await posted(
          db,
          org,
          entryWith(books, {
            lines: [
              line(expense, relief, "debit", 700),
              line(bank, relief, "credit", 700),
            ],
          }),
        );

        expect((await contentOf(db, unrestricted)).format).toBe(
          "native_entry.v4",
        );
      }));

    it("is refused by the database itself when it is missing, invented or not the source's", () =>
      withWells(async (books, wells) => {
        const { org, relief, bank, income } = books;

        const planted = async (
          key: string | null,
          origin: string,
          extra: JsonObject = {},
        ) => {
          await db.query("SAVEPOINT one");

          const answer = await plant(db, org, {
            preparation: 2,
            origin,
            kind: origin === "source_fact" ? "release" : "ordinary",
            lines: [
              { account: bank, fund: relief, debit: 1050 },
              {
                account: income,
                fund: relief,
                credit: 1050,
                restriction: WITH,
                key,
                ...extra,
              },
            ],
          });

          const settled = answer.ok
            ? await attempt(db, SETTLE_RESTRICTIONS)
            : answer;

          await db.query("ROLLBACK TO SAVEPOINT one");
          await db.query("SET CONSTRAINTS ALL DEFERRED");

          return settled.ok ? "kept" : settled.message;
        };

        for (const mode of ["origin", "replica"]) {
          await db.query(
            "SELECT set_config('session_replication_role', $1, true)",
            [mode],
          );
          await expect(planted(wells.key, "by_hand")).resolves.toBe("kept");
          await expect(planted(null, "by_hand")).resolves.toContain(
            "accounting_entry_lines_restriction_check",
          );
          await expect(planted(sha256("invented"), "by_hand")).resolves.toBe(
            "accounting_entry_restriction_unknown",
          );
          await expect(planted(wells.key, "source_fact")).resolves.toBe(
            "accounting_entry_restriction_not_of_source",
          );
          await expect(
            planted(wells.key, "by_hand", {
              evidence: { on: "2020-01-31" },
            }),
          ).resolves.toContain("accounting_entry_lines_evidence_check");
        }
      }));
  });

  describe("how a restriction ends", () => {
    const deciding = async (
      books: Restricted,
      ends: Parameters<typeof decideTerms>[4],
      endsOn: string | null = null,
    ) => {
      const { org, relief } = books;
      const terms = await decideTerms(db, org, relief, "Wells", ends, endsOn);
      await received(db, books, terms, 100_010);

      return terms;
    };

    const costs = async (books: Restricted) => {
      const { org, relief } = books;
      const cost = await spent(db, books, relief, 5000);
      const clinic = await bought(db, books, relief, 5000);
      const passed = lastDayBefore(month(-1));

      return async (terms: Restriction) => ({
        expense: await refusalsOf(
          db,
          org,
          releaseOf(terms, [{ entry: cost, cents: 5000 }]),
        ),
        date: await refusalsOf(
          db,
          org,
          releaseOf(terms, [{ passedOn: passed, cents: 5000 }]),
        ),
        asset: await refusalsOf(
          db,
          org,
          releaseOf(terms, [
            { entry: clinic, cents: 5000, placedOn: month(-1) },
          ]),
        ),
      });
    };

    const NO_FIT = [{ reason: "evidence_does_not_fit", line: 1 }];

    const nothing = (reason: string) => ({
      expense: [{ reason }],
      date: [{ reason }],
      asset: [{ reason }],
    });

    it.each([
      [null, null, nothing("end_not_decided")],
      ["never", null, nothing("restriction_never_ends")],
      ["purpose", null, { expense: [], date: NO_FIT, asset: [] }],
      [
        "date",
        lastDayBefore(month(-1)),
        { expense: NO_FIT, date: [], asset: NO_FIT },
      ],
      [
        "purpose_and_date",
        lastDayBefore(month(-1)),
        { expense: [], date: NO_FIT, asset: [] },
      ],
      ["purpose_and_date", TODAY, nothing("end_not_reached")],
      ["date", TODAY, nothing("end_not_reached")],
      ["placed_in_service", null, { expense: NO_FIT, date: NO_FIT, asset: [] }],
    ] as const)(
      "by %s until %s takes only the evidence that fits",
      (ends, endsOn, expected) =>
        inBooks(async (books) => {
          const ask = await costs(books);
          await expect(
            ask(await deciding(books, ends, endsOn)),
          ).resolves.toStrictEqual(expected);
        }),
    );

    it.each([
      ["never", null, true, null, nothing("restriction_never_ends")],
      [
        "purpose_and_date",
        lastDayBefore(month(-1)),
        false,
        false,
        { expense: [], date: NO_FIT, asset: [] },
      ],
      ["purpose_and_date", TODAY, false, false, nothing("end_not_reached")],
      [
        "date",
        lastDayBefore(month(-1)),
        false,
        true,
        { expense: NO_FIT, date: [], asset: NO_FIT },
      ],
      ["date", TODAY, false, true, nothing("end_not_reached")],
      ["purpose", null, false, null, { expense: [], date: NO_FIT, asset: [] }],
    ] as const)(
      "is read as %s from an opening line that lasts until %s (kept for good: %s, by the date alone: %s)",
      (endsBy, endsOn, perpetual, dateAlone, expected) =>
        inTx(db, async () => {
          const books = await restrictionBooks(db, {}, 4, {
            perpetual,
            ends_on: endsOn,
            date_alone: dateAlone,
          });

          const ask = await costs(books);
          await expect(
            heldIn(db, books.org, books.food),
          ).resolves.toMatchObject({
            ends_by: endsBy,
            ends_on: endsOn,
            version: null,
          });
          await expect(ask(books.food)).resolves.toStrictEqual(expected);
        }),
    );

    it("is read as purpose_and_date from an opening line that never said what its last day does", () =>
      inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const endsOn = lastDayBefore(month(-1));

        const preparation = await saved(db, org, [
          carried(RESTRICTED_NET_ASSETS, fund, -5000, {
            purpose: "Emergency food",
            ends_on: endsOn,
            perpetual: false,
          }),
        ]);

        await role(db, null);

        const { rows } = await db.query(
          `SELECT restriction_key, ends_by, ends_on::TEXT
             FROM private.native_restriction_ends($1, $2, $3)`,
          [org.tenant, org.entity, preparation],
        );

        expect(rows).toStrictEqual([
          {
            restriction_key: "opening:1",
            ends_by: "purpose_and_date",
            ends_on: endsOn,
          },
        ]);
      }));

    it("lasts through its last day and is over the day after", () =>
      inBooks(async (books) => {
        const { org, relief } = books;
        const last = lastDayBefore(month(0));
        const terms = await deciding(books, "date", last);

        const on = async (date: string) =>
          await refusalsOf(
            db,
            org,
            releaseOf(terms, [{ passedOn: last, cents: 1050 }], {
              entry_date: date,
            }),
          );

        await expect(on(last)).resolves.toStrictEqual([
          { reason: "end_not_reached" },
        ]);
        await expect(on(month(0))).resolves.toStrictEqual([]);
        await expect(dueIn(db, org, relief)).resolves.toStrictEqual([
          { key: terms.key, entry: null, cents: 100_010, since: month(0) },
        ]);
      }));

    it("is not due on its last day, neither by the day alone nor with an expense", () =>
      inBooks(async (books) => {
        const { org, relief } = books;
        const today = readText((await readRestrictions(db, org)).today);
        const yesterday = lastDayBefore(today);

        const wells = await decideTerms(
          db,
          org,
          relief,
          "Wells",
          "date",
          today,
        );

        await received(db, books, wells, 100_010);

        const roof = await decideTerms(
          db,
          org,
          relief,
          "Roof",
          "purpose_and_date",
          today,
        );

        await received(db, books, roof, 20_020);
        const cost = await spent(db, books, relief, 70_000);

        const keysDue = async () =>
          (await dueIn(db, org, relief)).map(({ key, cents }) => [key, cents]);

        await expect(keysDue()).resolves.toStrictEqual([
          [books.food.key, FOOD_CENTS],
        ]);
        await decideTerms(db, org, relief, "Wells", "date", yesterday);
        await decideTerms(
          db,
          org,
          relief,
          "Roof",
          "purpose_and_date",
          yesterday,
        );
        expect((await keysDue()).toSorted(byId)).toStrictEqual(
          [
            [roof.key, 20_020],
            [books.food.key, 70_000 - 20_020],
            [wells.key, 100_010],
          ].toSorted(byId),
        );
        await expect(
          refusalsOf(
            db,
            org,
            releaseOf(roof, [{ entry: cost, cents: 20_020 }], {
              entry_date: today,
            }),
          ),
        ).resolves.toStrictEqual([]);
      }));

    it("follows the newest decision, and a decision that takes the restriction away releases nothing", () =>
      inBooks(async (books) => {
        const { org, relief } = books;
        const ask = await costs(books);
        const terms = await deciding(books, "never");
        await decideTerms(db, org, relief, "Wells", "purpose");
        await expect(ask(terms)).resolves.toMatchObject({ expense: [] });

        await db.query(
          `INSERT INTO private.accounting_terms_decisions
           SELECT (jsonb_populate_record(d, jsonb_build_object(
                    'version', 3, 'replaces_version', 2, 'command_id', gen_random_uuid(),
                    'donor_restriction', 'without_donor_restrictions',
                    'ends_by', null))).*
             FROM private.accounting_terms_decisions AS d
            WHERE d.tenant_id = $1 AND d.terms_key = $2 AND d.version = 2`,
          [org.tenant, terms.key],
        );
        await expect(ask(terms)).resolves.toStrictEqual(
          nothing("terms_do_not_restrict"),
        );
        await expect(heldIn(db, org, terms)).resolves.toMatchObject({
          restricted: false,
          held: 100_010,
          due: [],
        });
      }));

    it("shows a restriction nobody decided as money it holds with nothing due", () =>
      inBooks(async (books) => {
        const { org, relief } = books;
        const terms = await deciding(books, null);
        await spent(db, books, relief, 200_000);
        await expect(heldIn(db, org, terms)).resolves.toMatchObject({
          held: 100_010,
          ends_by: null,
          version: 1,
          due: [],
          due_count: 0,
        });
      }));
  });
});
