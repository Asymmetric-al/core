import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  LINES,
  SETTLE_RESTRICTIONS,
  line,
  plant,
  post,
  posted,
  preview,
  previewed,
  readEntry,
  reversing,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor, auditsOf } from "./chart-of-accounts-harness";
import { sha256 } from "./native-books-harness";
import { rowsIn } from "./openings-harness";
import {
  WITH,
  bought,
  centsHeld,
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
  spent,
  takenBack,
} from "./restrictions-harness";
import type { Restricted, Restriction } from "./restrictions-harness";
import {
  TODAY,
  inBooksOn,
  refusalForOn,
  refusedBy,
  withWellsOn,
} from "./restrictions-rules-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: donor restriction releases and limits",
  () => {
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

    const refusalFor = async (
      books: Restricted,
      ...args: Parameters<typeof releaseOf>
    ) => await refusalForOn(db, books, ...args);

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

          const audits = await auditsOf(
            db,
            org.tenant,
            "accounting_entry_posted",
          );

          const released = audits.filter(
            ({ resource_id }) => resource_id === id,
          );

          expect(released).toHaveLength(1);
          expect(JSON.stringify(released)).not.toContain(wells.key);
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
                [
                  {
                    entry: clinic,
                    cents: 80_000,
                    ...(placedOn && { placedOn }),
                  },
                ],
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
          ).resolves.toStrictEqual([
            { reason: "restriction_unknown", line: 1 },
          ]);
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
          await releasedFrom(
            db,
            org,
            wells,
            [{ entry: early, cents: 100_000 }],
            {
              entry_date: TODAY,
            },
          );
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
  },
);
