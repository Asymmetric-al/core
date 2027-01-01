import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";
import {
  admitted,
  bankRow,
  callBank,
  withdrawing,
} from "../issue-1086/bank-evidence-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { post } from "./accounting-entries-harness";
import {
  applied,
  bankId,
  begun,
  day,
  imported,
  lastDay,
  linking,
  listed,
  match,
  moved,
  moving,
  overview,
  settle,
  shown,
  together,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { rowsIn } from "./openings-harness";
import {
  APPLIED,
  PROTECTED,
  answerForOn,
  atDeskOn,
  finishedOn,
  oneMonthOn,
  refused,
  settledOn,
  undoneOn,
} from "./bank-reconciliation-rules-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: when bank evidence changes after a reconciliation",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const atDesk = (run: (books: Desk) => Promise<void>) => atDeskOn(db, run);

    const settled = () => settledOn(db);

    const undone = () => undoneOn(db);

    const oneMonth = (books: Desk, offset = -4) =>
      oneMonthOn(db, books, offset);

    const finished = (books: Desk, offset = -4) =>
      finishedOn(db, books, offset);

    const answerFor = (books: Desk, offset: number) =>
      answerForOn(db, books, offset);

    describe("when the bank evidence changes afterwards", () => {
      it("answers for each month whether the account is reconciled through it, or why not", async () => {
        await atDesk(async (books) => {
          const { org, other, bank, ledger } = books;
          const { id } = await finished(books);
          await expect(answerFor(books, -4)).resolves.toEqual({
            status: "reconciled",
            end_date: lastDay(-4),
            id,
          });
          await expect(answerFor(books, -3)).resolves.toEqual({
            status: "not_reconciled",
            end_date: lastDay(-4),
            id,
          });
          await expect(
            answerFor({ ...books, ledger: other }, -4),
          ).resolves.toMatchObject({ status: "account_not_bank" });
          await settle(db, org, id, "reopen");
          await expect(answerFor(books, -4)).resolves.toEqual({
            status: "not_reconciled",
            end_date: null,
            id: null,
          });
          await applied(
            db,
            org,
            "link_bank_ledger",
            linking(org, bank, null, 1),
          );
          await expect(
            answerFor({ ...books, ledger }, -4),
          ).resolves.toMatchObject({ status: "account_not_linked" });
        });
      });

      it("doesn't count a month as reconciled when the statement ends within it", async () => {
        await atDesk(async (books) => {
          const { org, bank } = books;
          await finished(books);

          const id = await begun(db, org, bank, {
            end_date: day(-3, 15),
            closing_balance: 10_000,
          });

          await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
            APPLIED,
          );
          await expect(answerFor(books, -4)).resolves.toMatchObject({
            status: "reconciled",
          });
          await expect(answerFor(books, -3)).resolves.toEqual({
            status: "not_reconciled",
            end_date: day(-3, 15),
            id,
          });
        });
      });

      it("says that a withdrawn row changed it, still protects the balance, and is put right by reopening", async () => {
        await atDesk(async (books) => {
          const { org, general } = books;
          const { id, statement, entry } = await finished(books);
          expect(
            (
              await callBank(
                db,
                org.finance,
                "withdraw_bank_statement",
                withdrawing(org, statement),
              )
            ).data,
          ).toMatchObject(APPLIED);
          await expect(shown(db, org, id)).resolves.toMatchObject({
            state: "finished",
            evidence_changes: [
              { change: "gone", amount: 10_000, description: "Gift A" },
            ],
            figures: {
              matches_broken: 1,
              refusals: ["evidence_changed", "bank_off"],
            },
            broken_matches: [],
          });
          expect((await overview(db, org)).bank_accounts).toMatchObject([
            {
              reconciliations: [
                { evidence_changed: true, earlier_changed_to: null },
              ],
            },
          ]);
          await expect(answerFor(books, -4)).resolves.toMatchObject({
            status: "evidence_changed",
            end_date: lastDay(-4),
          });
          await db.query("SAVEPOINT entry");
          await post(db, org, moving(books, general, lastDay(-4), -1));
          await expect(settled()).resolves.toMatchObject({
            message: PROTECTED,
          });
          await undone();

          await settle(db, org, id, "reopen");
          await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
            refused("evidence_changed"),
          );
          await imported(db, books, [
            bankRow(day(-4, 7), 10_000, "Gift A, as the bank corrected it"),
          ]);
          const [broken] = await listed(db, org, id, "matches");
          expect(broken).toMatchObject({ is_broken: true });
          await expect(
            match(
              db,
              org,
              id,
              [
                together(
                  [
                    await bankId(
                      db,
                      org,
                      id,
                      "Gift A, as the bank corrected it",
                    ),
                  ],
                  [{ entry }],
                ),
              ],
              [readText(broken?.match_id)],
            ),
          ).resolves.toMatchObject(APPLIED);
          await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
            APPLIED,
          );
          await expect(answerFor(books, -4)).resolves.toMatchObject({
            status: "reconciled",
          });
        });
      });

      it("names the matches that no longer count, 200 at a time, to take them apart in one act", async () => {
        await atDesk(async (books) => {
          const { org, bank } = books;

          const statement = await imported(
            db,
            books,
            Array.from({ length: 201 }, (_, index) => [
              bankRow(day(-4, 6), 100 + index, `In ${index}`),
              bankRow(day(-4, 7), -100 - index, `Out ${index}`),
            ]).flat(),
          );

          const id = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: 0,
          });

          const rows = new Map(
            (
              await Promise.all(
                [0, 200, 400].map((offset) =>
                  listed(db, org, id, "bank", { p_offset: offset }),
                ),
              )
            )
              .flat()
              .map((one) => [
                readText(one.description),
                readText(one.observation_id),
              ]),
          );

          await expect(
            match(
              db,
              org,
              id,
              Array.from({ length: 201 }, (_, index) =>
                together(
                  [`In ${index}`, `Out ${index}`].map((text) =>
                    readText(rows.get(text)),
                  ),
                  [],
                ),
              ),
            ),
          ).resolves.toMatchObject(APPLIED);

          const broken = async () => {
            const { broken_matches: matches, figures } = await shown(
              db,
              org,
              id,
            );

            return {
              total: readRow(figures).matches_broken,
              ids: z.array(z.string()).parse(matches),
            };
          };

          await expect(broken()).resolves.toEqual({ total: 0, ids: [] });
          await callBank(
            db,
            org.finance,
            "withdraw_bank_statement",
            withdrawing(org, statement),
          );

          const many = await broken();
          expect(many).toMatchObject({ total: 201 });
          expect(new Set(many.ids).size).toBe(200);
          await expect(match(db, org, id, [], many.ids)).resolves.toMatchObject(
            APPLIED,
          );

          const one = await broken();
          expect(one).toMatchObject({ total: 1 });
          await match(db, org, id, [], one.ids);
          await expect(broken()).resolves.toEqual({ total: 0, ids: [] });
        });
      });

      it("says the same of a row that came in late, for every later month too", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const { id } = await finished(books);
          const later = await finished(books, -3);
          await imported(db, books, [bankRow(day(-4, 28), -40, "Late fee")]);
          await expect(shown(db, org, id)).resolves.toMatchObject({
            evidence_changes: [{ change: "added", amount: -40 }],
          });
          await expect(shown(db, org, id)).resolves.toMatchObject({
            earlier_changed_to: null,
          });
          await expect(shown(db, org, later.id)).resolves.toMatchObject({
            evidence_changes: [],
            earlier_changed_to: lastDay(-4),
          });
          expect((await overview(db, org)).bank_accounts).toMatchObject([
            {
              reconciliations: [
                { evidence_changed: false, earlier_changed_to: lastDay(-4) },
                { evidence_changed: true, earlier_changed_to: null },
              ],
            },
          ]);

          await imported(db, books, [bankRow(day(-3, 28), -50, "Another")]);
          await expect(shown(db, org, later.id)).resolves.toMatchObject({
            evidence_changes: [{ change: "added", amount: -50 }],
            earlier_changed_to: lastDay(-4),
          });

          for (const offset of [-4, -3]) {
            await expect(answerFor(books, offset)).resolves.toMatchObject({
              status: "evidence_changed",
              id,
            });
          }
        });
      });

      it("says on the one being worked on that an earlier one changed, and lets nobody finish it until that one is right", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const first = await finished(books);
          const next = await oneMonth(books, -3);
          await expect(shown(db, org, next.id)).resolves.toMatchObject({
            earlier_changed_to: null,
            figures: { refusals: [] },
          });
          await imported(db, books, [
            bankRow(day(-4, 27), -40, "Late fee"),
            bankRow(day(-4, 28), 40, "Late fee, given back"),
          ]);
          await expect(shown(db, org, next.id)).resolves.toMatchObject({
            evidence_changes: [],
            earlier_changed_to: lastDay(-4),
            match_to_take_apart: null,
            figures: { refusals: ["earlier_changed"] },
          });
          expect((await overview(db, org)).bank_accounts).toMatchObject([
            {
              reconciliations: [
                {
                  state: "working",
                  evidence_changed: false,
                  earlier_changed_to: lastDay(-4),
                },
                {
                  state: "finished",
                  evidence_changed: true,
                  earlier_changed_to: null,
                },
              ],
            },
          ]);
          await expect(answerFor(books, -3)).resolves.toMatchObject({
            status: "not_reconciled",
          });
          await expect(
            settle(db, org, next.id, "finish"),
          ).resolves.toMatchObject(refused("earlier_changed"));

          await expect(
            settle(db, org, first.id, "reopen"),
          ).resolves.toMatchObject(APPLIED);
          await expect(shown(db, org, next.id)).resolves.toMatchObject({
            earlier_changed_to: null,
            figures: { refusals: ["earlier_not_finished"] },
          });

          const late: string[] = [];

          for (const text of ["Late fee", "Late fee, given back"]) {
            late.push(await bankId(db, org, first.id, text));
          }

          await match(db, org, first.id, [together(late, [])]);

          for (const { id } of [first, next]) {
            await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
              APPLIED,
            );
          }

          await expect(answerFor(books, -3)).resolves.toMatchObject({
            status: "reconciled",
          });
        });
      });

      it("says it until the match that lost its bank row is taken apart, also when the earlier one is reopened", async () => {
        await atDesk(async (books) => {
          const { org, bank, general } = books;
          const entry = await moved(db, books, general, day(-4, 28), 10_000);

          const row = (date: string) =>
            bankRow(date, 10_000, "Gift", { reference: "G1" });

          await imported(db, books, [row(day(-4, 28))]);

          const first = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: 10_000,
          });

          await match(db, org, first, [
            together([await bankId(db, org, first, "Gift")], [{ entry }]),
          ]);
          await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
            APPLIED,
          );

          const next = await begun(db, org, bank, {
            end_date: lastDay(-3),
            closing_balance: 20_000,
          });

          await admitted(
            db,
            org,
            { account: bank, rows: [row(day(-3, 1))] },
            { p_accepts_changes: true },
          );

          const later = async () => {
            const {
              earlier_changed_to: to,
              earlier_changed_state: state,
              match_to_take_apart: apart,
              figures,
              proposals,
            } = await shown(db, org, next);

            return {
              to,
              state,
              apart,
              refusals: z.array(z.string()).parse(readRow(figures).refusals),
              offered: rowsIn(readRow(proposals).shown).map(
                ({ entry_id: id }) => id,
              ),
              lines: (await listed(db, org, next, "books")).map(
                ({ entry_id: id }) => id,
              ),
            };
          };

          await expect(later()).resolves.toEqual({
            to: lastDay(-4),
            state: "finished",
            apart: {
              reconciliation_id: first,
              end_date: lastDay(-4),
              state: "finished",
            },
            refusals: ["earlier_changed", "rows_open", "books_off"],
            offered: [],
            lines: [],
          });

          await expect(settle(db, org, first, "reopen")).resolves.toMatchObject(
            APPLIED,
          );
          await expect(later()).resolves.toEqual({
            to: lastDay(-4),
            state: "working",
            apart: {
              reconciliation_id: first,
              end_date: lastDay(-4),
              state: "working",
            },
            refusals: [
              "earlier_changed",
              "earlier_not_finished",
              "rows_open",
              "books_off",
            ],
            offered: [],
            lines: [],
          });
          await expect(settle(db, org, next, "finish")).resolves.toMatchObject(
            refused("earlier_changed"),
          );
          expect((await overview(db, org)).bank_accounts).toMatchObject([
            {
              reconciliations: [
                { evidence_changed: false, earlier_changed_to: lastDay(-4) },
                { evidence_changed: false, earlier_changed_to: null },
              ],
            },
          ]);

          const reopened = await shown(db, org, first);
          expect(reopened).toMatchObject({
            evidence_changes: [],
            earlier_changed_to: null,
            earlier_changed_state: null,
            figures: { matches_broken: 1 },
          });
          await expect(
            match(
              db,
              org,
              first,
              [],
              z.array(z.string()).parse(reopened.broken_matches),
            ),
          ).resolves.toMatchObject(APPLIED);
          await expect(later()).resolves.toEqual({
            to: null,
            state: null,
            apart: null,
            refusals: ["earlier_not_finished", "rows_open", "books_off"],
            offered: [entry],
            lines: [entry],
          });
        });
      });

      it("doesn't take a pending row that came in late for a change", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const { id } = await finished(books);
          await imported(db, books, [
            bankRow(day(-4, 28), -40, "Not booked yet", { status: "pending" }),
          ]);
          await expect(shown(db, org, id)).resolves.toMatchObject({
            state: "finished",
            evidence_changes: [],
          });
          await expect(answerFor(books, -4)).resolves.toMatchObject({
            status: "reconciled",
          });
        });
      });
    });
  },
);
