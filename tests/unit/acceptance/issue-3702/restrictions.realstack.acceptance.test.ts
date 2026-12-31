import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { JsonObject } from "@asym/database/types";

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
  post,
  posted,
  posting,
  preview,
  previewed,
  readEntry,
  reversing,
  send,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor, auditsOf } from "./chart-of-accounts-harness";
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
  REVIEWS,
  WITH,
  bought,
  centsHeld,
  contentOf,
  decideTerms,
  dueIn,
  entryWith,
  heldIn,
  linesOf,
  readEvidence,
  readRestrictions,
  received,
  receiving,
  refusalsOf,
  releaseOf,
  releasedFrom,
  releasing,
  restrictionBooks,
  review,
  sendRelease,
  settleAll,
  spent,
  takenBack,
} from "./restrictions-harness";
import type { Restricted, Restriction } from "./restrictions-harness";
import { lastDayBefore } from "./restrictions-paper-sample";

const TODAY = month(0);

const APPLIED = { outcome: "applied" };

const refusedBy = (reason: string) => ({ outcome: "refused", reason });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const byId = ([one]: unknown[], [other]: unknown[]) =>
  String(one).localeCompare(String(other));

describe.skipIf(!ADMIN_URL)("AL-3702: donor restrictions", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const inBooks = (
    run: (books: Restricted) => Promise<void>,
    choices: JsonObject = {},
  ) =>
    inTx(db, async () => {
      await run(await restrictionBooks(db, choices));
    });

  const withWells = (
    run: (books: Restricted, wells: Restriction) => Promise<void>,
    choices: JsonObject = {},
  ) =>
    inBooks(
      async (books) => {
        const wells = await decideTerms(
          db,
          books.org,
          books.relief,
          "Wells",
          "purpose",
        );

        await received(db, books, wells, 100_010);
        await run(books, wells);
      },
      { earlier_expense: "can_release", ...choices },
    );

  const refusalFor = async (
    books: Restricted,
    ...args: Parameters<typeof releaseOf>
  ) => await refusalsOf(db, books.org, releaseOf(...args));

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

  describe("a release", () => {
    it("moves money between the two columns of one Fund and nothing else", () =>
      withWells(async (books, wells) => {
        const { org, relief, general } = books;
        const here = await spent(db, books, relief, 30_000);
        const elsewhere = await spent(db, books, general, 20_050);

        const id = await releasedFrom(
          db,
          org,
          wells,
          [
            { entry: here, cents: 30_000 },
            { entry: elsewhere, cents: 1050 },
          ],
          { reference: "Report 12" },
        );

        await expect(linesOf(db, id)).resolves.toStrictEqual([
          {
            account_role: "release_from_restriction",
            debit: 30_000,
            credit: null,
            fund_id: relief,
            donor_restriction: WITH,
            restriction_key: wells.key,
            evidence_entry_id: here,
            evidence_ordinal: 1,
            evidence_on: null,
          },
          {
            account_role: "release_from_restriction",
            debit: 1050,
            credit: null,
            fund_id: relief,
            donor_restriction: WITH,
            restriction_key: wells.key,
            evidence_entry_id: elsewhere,
            evidence_ordinal: 1,
            evidence_on: null,
          },
          {
            account_role: "release_from_restriction",
            debit: null,
            credit: 31_050,
            fund_id: relief,
            donor_restriction: "without_donor_restrictions",
            restriction_key: null,
            evidence_entry_id: null,
            evidence_ordinal: null,
            evidence_on: null,
          },
        ]);
        await expect(readEntry(db, org, id)).resolves.toMatchObject({
          origin: "restriction_release",
          amount: 31_050,
          reference: "Report 12",
          lines: [
            {
              restriction_key: wells.key,
              evidence_entry_id: here,
              evidence_entry_date: month(-1),
            },
            { evidence_entry_id: elsewhere },
            { evidence_entry_id: null },
          ],
        });
        await expect(centsHeld(db, org, wells)).resolves.toBe(68_960);

        const [audit] = await auditsOf(
          db,
          org.tenant,
          "accounting_entry_posted",
        );

        expect(JSON.stringify(audit)).not.toContain(wells.key);
      }));

    it("needs the day an asset came into service, not the day it was bought", () =>
      inBooks(async (books) => {
        const { org, relief, building, depreciation, expense } = books;
        const clinic = await bought(db, books, relief, 80_000);

        const terms = await decideTerms(
          db,
          org,
          relief,
          "A clinic",
          "placed_in_service",
        );

        await received(db, books, terms, 80_000);

        const asked = async (placedOn?: string, on = TODAY) =>
          await refusalsOf(
            db,
            org,
            releaseOf(
              terms,
              [{ entry: clinic, cents: 80_000, ...(placedOn && { placedOn }) }],
              { entry_date: on },
            ),
          );

        await expect(asked()).resolves.toStrictEqual([
          { reason: "service_day_missing", line: 1 },
        ]);
        await expect(asked(TODAY, month(-1))).resolves.toStrictEqual([
          { reason: "evidence_after_release", line: 1 },
        ]);
        await expect(dueIn(db, org, relief)).resolves.toStrictEqual([]);

        const worn = await posted(
          db,
          org,
          entryWith(books, {
            entry_date: month(-1),
            reason: "Depreciation.",
            lines: [
              line(expense, relief, "debit", 700),
              line(depreciation, relief, "credit", 700),
            ],
          }),
        );

        await expect(
          refusalFor(books, terms, [{ entry: worn, cents: 700 }]),
        ).resolves.toMatchObject([{ reason: "evidence_does_not_fit" }]);

        const id = await releasedFrom(db, org, terms, [
          { entry: clinic, cents: 80_000, placedOn: month(-1) },
        ]);

        await expect(linesOf(db, id)).resolves.toMatchObject([
          { evidence_entry_id: clinic, evidence_on: month(-1) },
          {},
        ]);
        await posted(
          db,
          org,
          entryWith(books, {
            entry_date: TODAY,
            reason: "The bill was too high.",
            correction: "adjustment",
            corrects_entry_id: clinic,
            lines: [
              line(books.bank, relief, "debit", 3000),
              line(building, relief, "credit", 3000),
            ],
          }),
        );
        await expect(readRestrictions(db, org)).resolves.toMatchObject({
          beyond_evidence: [{ entry_id: clinic, excess: 3000 }],
        });
      }));

    it("never names depreciation as money spent", () =>
      withWells(async (books, wells) => {
        const { org, relief, depreciation, expense } = books;

        const worn = await posted(
          db,
          org,
          entryWith(books, {
            reason: "Depreciation.",
            lines: [
              line(expense, relief, "debit", 700),
              line(depreciation, relief, "credit", 700),
            ],
          }),
        );

        await expect(
          refusalFor(books, wells, [{ entry: worn, cents: 700 }]),
        ).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 0 },
        ]);
        await expect(dueIn(db, org, relief)).resolves.toStrictEqual([]);
        await expect(readEvidence(db, org, relief)).resolves.toMatchObject({
          lines: [],
        });
      }));

    it("refuses evidence that is no posted expense, and one from after the release", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await spent(db, books, relief, 5000, month(-1));

        for (const [proof, reason] of [
          [{ entry: randomUUID(), cents: 1050 }, "evidence_unknown"],
          [{ entry: cost, ordinal: 2, cents: 1050 }, "evidence_unknown"],
          [{ entry: cost, ordinal: 9, cents: 1050 }, "evidence_unknown"],
          [
            { entry: cost, cents: 1050, placedOn: month(-1) },
            "evidence_does_not_fit",
          ],
        ] as const) {
          await expect(
            refusalFor(books, wells, [proof]),
            reason,
          ).resolves.toStrictEqual([{ reason, line: 1 }]);
        }

        await expect(
          refusalFor(books, wells, [{ entry: cost, cents: 1050 }], {
            entry_date: month(-2),
          }),
        ).resolves.toStrictEqual([
          { reason: "evidence_after_release", line: 1 },
        ]);
        await expect(
          refusalFor(
            books,
            { ...wells, key: sha256("nobody gave under this") },
            [{ entry: cost, cents: 1050 }],
          ),
        ).resolves.toStrictEqual([{ reason: "restriction_unknown", line: 1 }]);
        expect(org.tenant).toBeTruthy();
      }));

    it.each([
      ["no evidence", { evidence: [] }],
      ["an unknown key", { note: "x" }],
      ["no amount", { evidence: [{ passed_on: "2026-01-31" }] }],
      [
        "a fraction of a cent",
        { evidence: [{ passed_on: "2026-01-31", amount: 10.5 }] },
      ],
      [
        "a date and an expense at once",
        {
          evidence: [
            {
              passed_on: "2026-01-31",
              entry_id: randomUUID(),
              ordinal: 1,
              amount: 1050,
            },
          ],
        },
      ],
      ["no order", { other_order: null }],
      ["a reconciling entry", { entry_kind: "reconciling" }],
      ["a broken key", { restriction_key: "wells" }],
    ])("does not take %s", (_what, extra) =>
      withWells(async (books, wells) => {
        await expect(
          refusalFor(
            books,
            wells,
            [{ passedOn: "2026-01-31", cents: 1 }],
            extra,
          ),
        ).rejects.toThrow("22023 accounting_entry_invalid");
      }),
    );

    it("cannot be written by hand, nor adjusted, nor carry its evidence onto another entry", () =>
      withWells(async (books, wells) => {
        const { org, relief, bank } = books;
        const account = await accountFor(db, org, "release_from_restriction");

        const lines = [
          line(account, relief, "debit", 1050, {
            donor_restriction: WITH,
            restriction_key: wells.key,
          }),
          line(account, relief, "credit", 1050, {
            donor_restriction: "without_donor_restrictions",
          }),
        ];

        const byHand = await previewed(db, org, entryWith(books, { lines }));
        expect(rowsIn(byHand.refusals)).toContainEqual({
          reason: "restriction_release_account",
          line: 1,
        });

        const cost = await spent(db, books, relief, 5000);

        const id = await releasedFrom(db, org, wells, [
          { entry: cost, cents: 5000 },
        ]);

        const adjusted = await previewed(
          db,
          org,
          entryWith(books, {
            entry_date: TODAY,
            correction: "adjustment",
            corrects_entry_id: id,
            lines: [
              line(bank, relief, "debit", 100),
              line(bank, relief, "credit", 100),
            ],
          }),
        );

        expect(adjusted.refusals).toStrictEqual([
          { reason: "entry_is_release" },
        ]);

        const { error } = await preview(
          db,
          org,
          entryWith(books, {
            lines: [
              line(books.expense, relief, "debit", 100, {
                evidence_entry_id: cost,
                evidence_ordinal: 1,
              }),
              line(bank, relief, "credit", 100),
            ],
          }),
        );

        expect(error).toMatchObject({
          code: "22023",
          message: "accounting_entry_invalid",
        });
      }));

    it("is refused by the database itself when it breaks a limit, from its owner too", () =>
      withWells(async (books, wells) => {
        const { org, relief, general, income } = books;
        const account = await accountFor(db, org, "release_from_restriction");
        const cost = await spent(db, books, relief, 200_000);
        const small = await spent(db, books, relief, 5000);

        const planted = async (
          cents: number,
          evidence: { entry?: string; ordinal?: number; on?: string },
          extra: {
            date?: string;
            fund?: string;
            origin?: string;
            credited?: string;
            account?: typeof account;
          } = {},
        ) => {
          await db.query("SAVEPOINT one");

          const on = extra.account ?? account;

          const credited = {
            account: on,
            fund: relief,
            credit: cents,
            restriction: "without_donor_restrictions",
          };

          const answer = await plant(db, org, {
            preparation: 2,
            origin: extra.origin ?? "restriction_release",
            kind: extra.origin ? "release" : "ordinary",
            date: extra.date ?? TODAY,
            lines: [
              {
                account: on,
                fund: relief,
                debit: cents,
                restriction: WITH,
                key: wells.key,
                evidence,
              },
              extra.credited
                ? {
                    ...credited,
                    restriction: extra.credited,
                    key: wells.key,
                    evidence,
                  }
                : credited,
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
          await expect(
            planted(5000, { entry: small, ordinal: 1 }),
          ).resolves.toBe("kept");
          await expect(
            planted(5001, { entry: small, ordinal: 1 }),
          ).resolves.toBe("accounting_release_beyond_evidence");
          await expect(
            planted(5000, { entry: small, ordinal: 2 }),
          ).resolves.toBe("accounting_release_beyond_evidence");
          await expect(
            planted(5000, { entry: small, ordinal: 1 }, { date: month(-2) }),
          ).resolves.toBe("accounting_release_beyond_evidence");
          await expect(planted(5000, { on: TODAY })).resolves.toBe(
            "accounting_release_beyond_evidence",
          );
          await expect(
            planted(100_011, { entry: cost, ordinal: 1 }),
          ).resolves.toBe("accounting_restriction_overdrawn");
          await expect(
            planted(5000, { entry: small, ordinal: 1 }, { credited: WITH }),
          ).resolves.toBe("accounting_release_malformed");
          await expect(planted(5000, {}, { account: income })).resolves.toBe(
            "accounting_entry_role_refused",
          );
          await expect(
            planted(
              5000,
              { entry: small, ordinal: 1 },
              { origin: "source_fact" },
            ),
          ).resolves.toBe("accounting_entry_evidence_without_release");
        }

        expect(general).toBeTruthy();
        await releasedFrom(db, org, wells, [{ entry: cost, cents: 100_000 }]);

        for (const [cents, answer] of [
          [10, "kept"],
          [11, "accounting_restriction_overdrawn"],
        ] as const) {
          await expect(
            planted(cents, { entry: small, ordinal: 1 }, { date: month(-1) }),
          ).resolves.toBe(answer);
        }
      }));
  });

  describe("the two limits", () => {
    it("share one expense between restrictions and never past what is left of it", () =>
      withWells(async (books, wells) => {
        const { org, relief, food } = books;
        const cost = await spent(db, books, relief, 10_050);
        await releasedFrom(db, org, food, [{ entry: cost, cents: 6000 }]);
        await expect(
          refusalFor(books, wells, [{ entry: cost, cents: 4051 }]),
        ).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 4050 },
        ]);
        await expect(
          refusalFor(books, wells, [
            { entry: cost, cents: 4000 },
            { entry: cost, cents: 51 },
          ]),
        ).resolves.toMatchObject([
          { reason: "evidence_used_up", line: 1, amount: 4050 },
          { reason: "evidence_used_up", line: 2, amount: 4050 },
        ]);
        await releasedFrom(db, org, wells, [{ entry: cost, cents: 4050 }]);
        await expect(readEvidence(db, org, relief)).resolves.toMatchObject({
          lines: [],
        });
      }));

    it("count what a correction left of the expense, on the line and in its entry", () =>
      withWells(async (books, wells) => {
        const { org, relief, expense, bank, general } = books;
        const cost = await spent(db, books, relief, 10_000);

        const lower = await posted(
          db,
          org,
          entryWith(books, {
            correction: "adjustment",
            corrects_entry_id: cost,
            lines: [
              line(bank, relief, "debit", 4000),
              line(expense, relief, "credit", 4000),
            ],
          }),
        );

        await expect(
          refusalFor(books, wells, [{ entry: cost, cents: 6001 }]),
        ).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 6000 },
        ]);
        await posted(
          db,
          org,
          entryWith(books, {
            correction: "adjustment",
            corrects_entry_id: lower,
            lines: [
              line(expense, relief, "debit", 1000),
              line(bank, relief, "credit", 1000),
            ],
          }),
        );
        await expect(
          refusalFor(books, wells, [{ entry: cost, cents: 7001 }]),
        ).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 7000 },
        ]);
        const gone = await spent(db, books, general, 5000);
        await posted(db, org, reversing(gone));
        await expect(
          refusalFor(books, wells, [{ entry: gone, cents: 1 }]),
        ).resolves.toStrictEqual([
          { reason: "evidence_used_up", line: 1, amount: 0 },
        ]);
      }));

    it("keep a restriction at 0.00 or more on its day and on every later day", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const early = await spent(db, books, relief, 200_000, month(-3));
        await releasedFrom(db, org, wells, [{ entry: early, cents: 100_000 }], {
          entry_date: TODAY,
        });
        await expect(centsHeld(db, org, wells)).resolves.toBe(10);

        const backdated = async (cents: number) =>
          await refusalFor(books, wells, [{ entry: early, cents }], {
            entry_date: month(-2),
          });

        await expect(backdated(11)).resolves.toStrictEqual([
          { reason: "restriction_short", fund_id: relief, amount: 10 },
        ]);
        await expect(backdated(10)).resolves.toStrictEqual([]);

        await received(db, books, wells, 5000, TODAY);
        await expect(backdated(11)).resolves.toStrictEqual([]);
        await expect(backdated(5011)).resolves.toStrictEqual([
          { reason: "restriction_short", fund_id: relief, amount: 5010 },
        ]);
      }));

    it("refuse an entry by hand that would take spent money back out", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await spent(db, books, relief, 200_000);
        await releasedFrom(db, org, wells, [{ entry: cost, cents: 100_000 }]);
        const gift = await received(db, books, wells, 5000);
        await posted(db, org, reversing(gift, { entry_date: TODAY }));

        const { rows } = await db.query<{ entry_id: string }>(
          `SELECT l.entry_id FROM ${LINES} AS l
             JOIN private.accounting_entries AS e ON e.id = l.entry_id
            WHERE l.restriction_key = $1 AND l.credit_amount = 100010`,
          [wells.key],
        );

        const first = String(rows[0]?.entry_id);
        await expect(
          post(db, org, reversing(first, { entry_date: TODAY })),
        ).resolves.toMatchObject({
          ...refusedBy("restriction_short"),
          refusals: [
            { reason: "restriction_short", fund_id: relief, amount: 10 },
          ],
        });
      }));

    it("let Giving take back what was spent, show the shortfall and release nothing more", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await spent(db, books, relief, 200_000);
        await releasedFrom(db, org, wells, [{ entry: cost, cents: 100_000 }]);
        await takenBack(db, books, wells, 30_000);
        await expect(heldIn(db, org, wells)).resolves.toMatchObject({
          held: -29_990,
          lowest: -29_990,
          due: [],
        });
        await expect(
          refusalFor(books, wells, [{ entry: cost, cents: 1 }]),
        ).resolves.toStrictEqual([
          { reason: "restriction_short", fund_id: relief, amount: 0 },
        ]);
        await posted(
          db,
          org,
          entryWith(books, {
            entry_date: TODAY,
            lines: receiving(books, wells, 1000),
          }),
        );
        await expect(centsHeld(db, org, wells)).resolves.toBe(-28_990);
      }));
  });

  describe("the order", () => {
    const dated = async (books: Restricted, fund = books.relief) => {
      const { org } = books;

      const school = await decideTerms(
        db,
        org,
        fund,
        "The school year",
        "purpose_and_date",
        lastDayBefore(month(-1)),
      );

      await received(db, books, school, 5000);

      return school;
    };

    it("keeps an expense of another Fund for a restriction of that Fund that ends first", () =>
      inBooks(async (books) => {
        const { org, general, food } = books;
        const school = await dated(books, general);
        const cost = await spent(db, books, general, 7000);
        await expect(dueIn(db, org, general)).resolves.toStrictEqual([
          { key: school.key, entry: cost, cents: 5000, since: month(-1) },
        ]);
        await expect(
          refusalFor(books, food, [{ entry: cost, cents: 2000 }]),
        ).resolves.toStrictEqual([]);
        await expect(
          refusalFor(books, food, [{ entry: cost, cents: 2001 }]),
        ).resolves.toStrictEqual([{ reason: "other_restriction_ends_first" }]);
        await expect(
          refusalFor(books, food, [{ entry: cost, cents: 2001 }], {
            other_order: true,
          }),
        ).resolves.toStrictEqual([]);
      }));

    it("takes the restriction that ends first, unless a person says otherwise", () =>
      inBooks(async (books) => {
        const { org, relief, food } = books;
        const school = await dated(books);
        const cost = await spent(db, books, relief, 7000);
        await expect(dueIn(db, org, relief)).resolves.toStrictEqual([
          { key: school.key, entry: cost, cents: 5000, since: month(-1) },
          { key: food.key, entry: cost, cents: 2000, since: month(-1) },
        ]);
        await expect(
          refusalFor(books, food, [{ entry: cost, cents: 2000 }]),
        ).resolves.toStrictEqual([]);
        await expect(
          refusalFor(books, food, [{ entry: cost, cents: 2001 }]),
        ).resolves.toStrictEqual([{ reason: "other_restriction_ends_first" }]);
        await expect(
          refusalFor(books, school, [{ entry: cost, cents: 5000 }]),
        ).resolves.toStrictEqual([]);

        const id = await releasedFrom(
          db,
          org,
          food,
          [{ entry: cost, cents: 7000 }],
          { other_order: true, reason: "The invoice names emergency food." },
        );

        const audits = await auditsOf(
          db,
          org.tenant,
          "accounting_entry_posted",
        );

        expect(
          audits.filter((one) => JSON.stringify(one).includes("other_order")),
        ).toHaveLength(1);
        expect(id).toBeTruthy();
        await expect(dueIn(db, org, relief)).resolves.toStrictEqual([]);
      }));

    it("does not suggest an expense that another source paid, until somebody opens it again", () =>
      withWells(async (books, wells) => {
        const { org, relief, food } = books;
        const cost = await spent(db, books, relief, 7000);

        const evidence = {
          p_evidence_entry_id: cost,
          p_evidence_ordinal: 1,
        };

        await expect(
          review(db, org, { p_finding: "other_source", ...evidence }),
        ).resolves.toMatchObject(APPLIED);
        await expect(dueIn(db, org, relief)).resolves.toStrictEqual([]);
        await expect(
          refusalFor(books, wells, [{ entry: cost, cents: 1050 }]),
        ).resolves.toStrictEqual([{ reason: "evidence_set_aside", line: 1 }]);
        await expect(readRestrictions(db, org)).resolves.toMatchObject({
          set_aside: [
            {
              finding: "other_source",
              entry_id: cost,
              reason: "Paid from the government grant.",
              evidence_amount: 7000,
            },
          ],
        });
        await expect(
          review(db, org, { p_finding: "other_source", ...evidence }),
        ).resolves.toMatchObject(refusedBy("nothing_changed"));
        await expect(
          review(db, org, {
            p_finding: "open_again",
            p_reason: "It was our own money after all.",
            ...evidence,
          }),
        ).resolves.toMatchObject(APPLIED);
        await expect(dueIn(db, org, relief)).resolves.toMatchObject([
          { key: food.key, entry: cost, cents: 7000 },
        ]);
        await expect(
          review(db, org, { p_finding: "open_again", ...evidence }),
        ).resolves.toMatchObject(refusedBy("nothing_changed"));
      }));

    it("keeps why one restriction is not released for one expense, and offers the next one", () =>
      withWells(async (books, wells) => {
        const { org, relief, food } = books;
        const cost = await spent(db, books, relief, 7000);

        const subject = {
          p_fund_id: relief,
          p_restriction_key: food.key,
          p_evidence_entry_id: cost,
          p_evidence_ordinal: 1,
        };

        await expect(
          review(db, org, { ...subject, p_reason: "  " }),
        ).resolves.toMatchObject(refusedBy("reason_missing"));
        await expect(
          review(db, org, { ...subject, p_reason: "x".repeat(501) }),
        ).resolves.toMatchObject(refusedBy("reason_too_long"));
        const command = randomUUID();

        const first = await review(db, org, {
          ...subject,
          p_command_id: command,
        });

        expect(first).toMatchObject(APPLIED);
        await expect(
          review(db, org, { ...subject, p_command_id: command }),
        ).resolves.toMatchObject({
          outcome: "exact_replay",
          sequence: first.sequence,
        });
        await expect(
          review(db, org, {
            ...subject,
            p_command_id: command,
            p_reason: "Another reason.",
          }),
        ).resolves.toMatchObject({ outcome: "semantic_conflict" });
        await expect(dueIn(db, org, relief)).resolves.toMatchObject([
          { key: wells.key, cents: 7000 },
        ]);
        await expect(
          refusalFor(books, food, [{ entry: cost, cents: 1 }]),
        ).resolves.toStrictEqual([{ reason: "evidence_set_aside", line: 1 }]);
        await role(db, null);

        for (const change of [
          `UPDATE ${REVIEWS} SET reason = 'x' WHERE tenant_id = $1`,
          `DELETE FROM ${REVIEWS} WHERE tenant_id = $1`,
        ]) {
          await expect(
            attempt(db, change, [org.tenant]),
          ).resolves.toMatchObject({ ok: false });
        }
      }));

    it("asks again about a dated restriction once it holds more than was left alone", () =>
      inBooks(async (books) => {
        const { org, relief } = books;

        const summer = await decideTerms(
          db,
          org,
          relief,
          "This summer",
          "date",
          lastDayBefore(month(-1)),
        );

        const subject = {
          p_fund_id: relief,
          p_restriction_key: summer.key,
        };

        await received(db, books, summer, 5000);
        await expect(review(db, org, subject)).resolves.toMatchObject(APPLIED);
        await expect(dueIn(db, org, relief)).resolves.toStrictEqual([]);
        await expect(review(db, org, subject)).resolves.toMatchObject(
          refusedBy("nothing_changed"),
        );
        await received(db, books, summer, 50);
        await expect(dueIn(db, org, relief)).resolves.toMatchObject([
          { cents: 5050 },
        ]);
        await expect(review(db, org, subject)).resolves.toMatchObject(APPLIED);
        await expect(dueIn(db, org, relief)).resolves.toStrictEqual([]);
      }));

    it("refuses a review of nothing that is there", () =>
      withWells(async (books, wells) => {
        const { org, relief, general } = books;
        const cost = await spent(db, books, relief, 7000);

        for (const [extra, reason] of [
          [
            {
              p_finding: "other_source",
              p_evidence_entry_id: cost,
              p_evidence_ordinal: 2,
            },
            "evidence_unknown",
          ],
          [
            {
              p_fund_id: general,
              p_restriction_key: wells.key,
              p_evidence_entry_id: cost,
              p_evidence_ordinal: 1,
            },
            "restriction_unknown",
          ],
          [{ p_fund_id: relief, p_restriction_key: wells.key }, "nothing_due"],
        ] as const) {
          await expect(review(db, org, extra), reason).resolves.toMatchObject(
            refusedBy(reason),
          );
        }

        for (const extra of [
          { p_finding: "other_source" },
          {
            p_finding: "other_source",
            p_fund_id: relief,
            p_restriction_key: wells.key,
          },
          { p_fund_id: relief },
          { p_finding: "maybe", p_evidence_entry_id: cost },
        ]) {
          await expect(review(db, org, extra)).rejects.toThrow(
            "22023 accounting_release_review_invalid",
          );
        }
      }));
  });

  describe("an expense from before the gift", () => {
    const early = async (books: Restricted) => {
      const { org, general } = books;
      const terms = await decideTerms(db, org, general, "Office", "purpose");
      const cost = await spent(db, books, general, 7000, month(-3));
      await received(db, books, terms, 5000, month(-1));

      return { terms, cost };
    };

    it.each([
      ["can_release", [], 5000, 0],
      ["cannot_release", [{ reason: "expense_before_gift" }], null, 0],
      ["not_decided", [{ reason: "earlier_expense_not_decided" }], null, 5000],
    ] as const)("follows the rule %s", (rule, refusals, suggested, waiting) =>
      inBooks(
        async (books) => {
          const { org, general } = books;
          const { terms, cost } = await early(books);
          await expect(
            refusalFor(books, terms, [{ entry: cost, cents: 5000 }]),
          ).resolves.toStrictEqual(refusals);
          await expect(dueIn(db, org, general)).resolves.toStrictEqual(
            suggested === null
              ? []
              : [
                  {
                    key: terms.key,
                    entry: cost,
                    cents: suggested,
                    since: month(-1),
                  },
                ],
          );
          await expect(heldIn(db, org, terms)).resolves.toMatchObject({
            waits_for_rule: waiting,
          });
          await expect(readRestrictions(db, org)).resolves.toMatchObject({
            earlier_expense: rule,
            due_count: suggested === null ? 0 : 1,
          });
        },
        { earlier_expense: rule },
      ),
    );

    it("releases only what the restriction held on the day of the expense", () =>
      inBooks(
        async (books) => {
          const { org, general } = books;

          const terms = await decideTerms(
            db,
            org,
            general,
            "Office",
            "purpose",
          );

          await received(db, books, terms, 1050, month(-3));
          const cost = await spent(db, books, general, 7000, month(-2));
          await received(db, books, terms, 5000, month(-1));
          await expect(dueIn(db, org, general)).resolves.toMatchObject([
            { cents: 1050 },
          ]);
          await expect(
            refusalFor(books, terms, [{ entry: cost, cents: 1051 }]),
          ).resolves.toStrictEqual([{ reason: "expense_before_gift" }]);
          await releasedFrom(db, org, terms, [{ entry: cost, cents: 1050 }]);
          await expect(dueIn(db, org, general)).resolves.toStrictEqual([]);
        },
        { earlier_expense: "cannot_release" },
      ));
  });

  describe("undoing a release", () => {
    it("frees the expense and fills the restriction again, once", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await spent(db, books, relief, 5000);

        const id = await releasedFrom(db, org, wells, [
          { entry: cost, cents: 5000 },
        ]);

        const back = await posted(
          db,
          org,
          reversing(id, { entry_date: TODAY }),
        );

        await expect(readEntry(db, org, back)).resolves.toMatchObject({
          origin: "restriction_release",
          correction: "reversal",
          lines: [
            {
              credit_amount: 5000,
              restriction_key: wells.key,
              evidence_entry_id: cost,
            },
            { debit_amount: 5000, restriction_key: null },
          ],
        });
        await expect(centsHeld(db, org, wells)).resolves.toBe(100_010);
        await expect(readEvidence(db, org, relief)).resolves.toMatchObject({
          lines: [{ entry_id: cost, released: 0, remaining: 5000 }],
        });
        await expect(
          post(db, org, reversing(id, { entry_date: TODAY })),
        ).resolves.toMatchObject(refusedBy("entry_already_corrected"));
        await releasedFrom(db, org, wells, [{ entry: cost, cents: 5000 }]);

        await expect(
          post(db, org, reversing(back, { entry_date: TODAY })),
        ).resolves.toMatchObject(refusedBy("evidence_used_up"));
      }));

    it("can itself be undone while both limits still hold", () =>
      withWells(async (books, wells) => {
        const { org, relief, food } = books;
        const cost = await spent(db, books, relief, 200_000);

        const id = await releasedFrom(db, org, wells, [
          { entry: cost, cents: 100_010 },
        ]);

        const back = await posted(
          db,
          org,
          reversing(id, { entry_date: month(0) }),
        );

        await releasedFrom(db, org, food, [{ entry: cost, cents: 60_050 }]);
        await releasedFrom(db, org, wells, [{ entry: cost, cents: 11 }]);
        await expect(
          post(db, org, reversing(back, { entry_date: TODAY })),
        ).resolves.toMatchObject({
          outcome: "refused",
          refusals: [
            { reason: "restriction_short", fund_id: relief, amount: 99_999 },
          ],
        });
      }));
  });

  describe("who may do it", () => {
    it("refuses as entries by hand are refused where the organization asks for two people", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await spent(db, books, relief, 5000);

        for (const [mode, above, refusals] of [
          ["separation_of_duties", null, [{ reason: "second_person_needed" }]],
          ["one_approver", 4999, [{ reason: "second_person_needed" }]],
          ["one_approver", 5000, []],
        ] as const) {
          await role(db, null);
          await db.query(
            `INSERT INTO public.contribution_approval_policies
               (tenant_id, ownership_mode, second_approver_amount_cents)
             VALUES ($1, $2, $3)
             ON CONFLICT (tenant_id) DO UPDATE
               SET ownership_mode = EXCLUDED.ownership_mode,
                   second_approver_amount_cents = EXCLUDED.second_approver_amount_cents`,
            [org.tenant, mode, above],
          );
          await expect(
            refusalFor(books, wells, [{ entry: cost, cents: 5000 }]),
          ).resolves.toStrictEqual(refusals);
        }
      }));

    it("posts one command once and refuses a release that is no longer the one checked", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await spent(db, books, relief, 5000);
        const release = releaseOf(wells, [{ entry: cost, cents: 4000 }]);
        const command = await releasing(db, org, release);
        const stale = await releasing(db, org, release);
        const first = await sendRelease(db, org, command);
        expect(first).toMatchObject(APPLIED);
        await settleAll(db);
        await expect(sendRelease(db, org, command)).resolves.toStrictEqual({
          ...first,
          outcome: "exact_replay",
        });
        await expect(
          sendRelease(db, org, {
            ...command,
            p_release: releaseOf(wells, [{ entry: cost, cents: 1000 }]),
          }),
        ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
        await expect(sendRelease(db, org, stale)).resolves.toMatchObject(
          refusedBy("evidence_used_up"),
        );

        const later = await releasing(
          db,
          org,
          releaseOf(wells, [{ entry: cost, cents: 500 }]),
        );

        await decideTerms(
          db,
          org,
          relief,
          "Wells",
          "purpose_and_date",
          lastDayBefore(month(-1)),
        );
        await expect(sendRelease(db, org, later)).resolves.toStrictEqual({
          outcome: "stale",
        });
      }));

    it("keeps a release out of a closed month and out of the future", () =>
      withWells(async (books, wells) => {
        const { org, relief } = books;
        const cost = await spent(db, books, relief, 5000, month(-3));
        await expect(
          refusalFor(books, wells, [{ entry: cost, cents: 1050 }], {
            entry_date: month(1),
          }),
        ).resolves.toStrictEqual([{ reason: "date_in_future" }]);
        expect(org.tenant).toBeTruthy();
      }));
  });

  it("sends an entry by hand that names a restriction and keeps the old commands' digests", () =>
    withWells(async (books, wells) => {
      const { org } = books;

      const command = await posting(
        db,
        org,
        entryWith(books, { lines: receiving(books, wells, 1050) }),
      );

      await expect(send(db, org, command)).resolves.toMatchObject(APPLIED);
      await role(db, null);

      const { rows } = await db.query<{ request: unknown }>(
        `SELECT private.native_entry_request_within($1::jsonb, 200) -> 'lines' -> 0 AS request`,
        [JSON.stringify(entryWith(books, {}))],
      );

      expect(Object.keys(rows[0]?.request ?? {}).toSorted()).toStrictEqual([
        "account_id",
        "account_role",
        "activity_region",
        "credit_amount",
        "debit_amount",
        "donor_restriction",
        "expense_function",
        "fund_id",
        "missionary_id",
        "ordinal",
      ]);
    }));
});
