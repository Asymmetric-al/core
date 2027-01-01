import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { bankRow } from "../issue-1086/bank-evidence-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  line,
  plant,
  plantLines,
  post,
  postFromSource,
  posted,
  readEntry,
} from "./accounting-entries-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import {
  applied,
  bankId,
  begun,
  day,
  desk,
  held,
  imported,
  itemId,
  lastDay,
  linking,
  listed,
  match,
  matching,
  moved,
  moving,
  overview,
  saving,
  send,
  settle,
  settling,
  shown,
  together,
  workOf,
} from "./bank-reconciliation-harness";
import type { Desk, Statement } from "./bank-reconciliation-harness";
import { asGuard, auditsOf } from "./chart-of-accounts-harness";
import { rowsIn } from "./openings-harness";
import {
  APPLIED,
  CHECKED,
  KEEPS_THE_BALANCE,
  NOT_FOUND,
  PROTECTED,
  atDeskOn,
  finishedOn,
  oneMonthOn,
  refused,
  saveOn,
  settledOn,
  undoneOn,
} from "./bank-reconciliation-rules-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: finishing, protecting and reopening a reconciliation",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const atDesk = (run: (books: Desk) => Promise<void>) => atDeskOn(db, run);

    const save = (
      books: Desk,
      statement: Statement,
      work: { id: string; revision: number } | null = null,
    ) => saveOn(db, books, statement, work);

    const settled = () => settledOn(db);

    const undone = () => undoneOn(db);

    const oneMonth = (books: Desk, offset = -4) =>
      oneMonthOn(db, books, offset);

    const finished = (books: Desk, offset = -4) =>
      finishedOn(db, books, offset);

    describe("finishing", () => {
      it("says which sum is off and by how much, and takes nothing that is nearly right", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const { id } = await oneMonth(books);

          for (const off of [1, -1]) {
            await save(
              books,
              { end_date: lastDay(-4), closing_balance: 10_000 + off },
              await workOf(db, org, id),
            );
            await expect(settle(db, org, id, "finish")).resolves.toEqual({
              ...refused("bank_off"),
              refusals: ["bank_off", "books_off"],
            });
            expect((await shown(db, org, id)).figures).toMatchObject({
              bank_off: -off,
              books_off: -off,
            });
          }

          await imported(db, books, [
            bankRow(day(-4, 9), 300, "Unexplained in"),
            bankRow(day(-4, 9), -300, "Unexplained out"),
          ]);
          await save(
            books,
            { end_date: lastDay(-4), closing_balance: 10_000 },
            await workOf(db, org, id),
          );
          await expect(settle(db, org, id, "finish")).resolves.toEqual({
            ...refused("rows_open"),
            refusals: ["rows_open"],
          });
          expect((await shown(db, org, id)).figures).toMatchObject({
            bank_off: 0,
            books_off: 0,
            rows_open: 2,
          });
        });
      });

      const asksForTwo = async (
        { org }: Desk,
        mode: "separation_of_duties" | "one_approver",
        over: number | null = null,
      ) => {
        await role(db, null);
        await db.query(
          `INSERT INTO public.contribution_approval_policies
           (tenant_id, ownership_mode, second_approver_amount_cents)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id) DO UPDATE
           SET ownership_mode = $2, second_approver_amount_cents = $3`,
          [org.tenant, mode, over],
        );
      };

      it("waits where the organization asks for two people", async () => {
        await atDesk(async (books) => {
          const { id } = await oneMonth(books);
          await asksForTwo(books, "separation_of_duties");
          await expect(settle(db, books.org, id, "finish")).resolves.toEqual({
            ...refused("second_person_needed"),
            refusals: ["second_person_needed"],
          });
          await expect(shown(db, books.org, id)).resolves.toMatchObject({
            state: "working",
            figures: { refusals: ["second_person_needed"] },
          });
          await expect(overview(db, books.org)).resolves.toMatchObject({
            two_people: true,
            two_people_over: null,
          });
        });
      });

      it.each([
        ["the closing balance", [1000, -1000], -7000, 7000],
        ["the money in", [6000, 2500, -8000], 500, 8500],
        ["the money out", [6000, -4500, -4000], -2500, 8500],
      ])(
        "asks for two people above an amount of %s",
        async (_name, rows, closing, amount) => {
          await atDesk(async (books) => {
            const { org, bank } = books;
            await imported(
              db,
              books,
              rows.map((cents, index) =>
                bankRow(day(-4, 6 + index), cents, `Row ${index}`),
              ),
            );

            const id = await begun(db, org, bank, {
              end_date: lastDay(-4),
              closing_balance: closing,
            });

            const why = async () =>
              readRow((await shown(db, org, id)).figures).refusals;

            await asksForTwo(books, "one_approver", amount);
            await expect(why()).resolves.not.toContain("second_person_needed");
            await asksForTwo(books, "one_approver", amount - 1);
            await expect(why()).resolves.toContain("second_person_needed");
            await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
              refused("second_person_needed"),
            );
            await expect(overview(db, org)).resolves.toMatchObject({
              two_people: false,
              two_people_over: amount - 1,
            });
          });
        },
      );

      it("is one person's work up to that amount", async () => {
        await atDesk(async (books) => {
          const { id } = await oneMonth(books);
          await asksForTwo(books, "one_approver", 10_000);
          await expect(
            settle(db, books.org, id, "finish"),
          ).resolves.toMatchObject(APPLIED);
        });
      });

      it("keeps what was checked, in the event and in the audit log", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const { id } = await oneMonth(books);

          for (const [reason, code] of [
            [null, "reason_missing"],
            [" \n", "reason_missing"],
            ["x".repeat(501), "reason_too_long"],
          ] as const) {
            await expect(
              settle(db, org, id, "finish", { p_reason: reason }),
            ).resolves.toMatchObject(refused(code));
          }

          await expect(
            settle(db, org, id, "finish", { p_reason: ` ${CHECKED}\n` }),
          ).resolves.toMatchObject(APPLIED);
          await expect(shown(db, org, id)).resolves.toMatchObject({
            events: [{ event: "finished", reason: CHECKED }],
          });
          await expect(
            auditsOf(db, org.tenant, "bank_reconciliation_finished"),
          ).resolves.toMatchObject([{ details: { reason: CHECKED } }]);
          await role(db, null);
          await expect(
            attempt(
              db,
              `INSERT INTO private.bank_reconciliation_events
             SELECT (jsonb_populate_record(v, jsonb_build_object(
                      'sequence', 2, 'reason', NULL, 'command_id', gen_random_uuid()))).*
               FROM private.bank_reconciliation_events AS v WHERE v.tenant_id = $1`,
              [org.tenant],
            ),
          ).resolves.toMatchObject({ ok: false, code: "23502" });
        });
      });

      it("keeps its work as it was, for the owner of the database too", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const { id } = await finished(books);
          const work = await workOf(db, org, id);
          const [one] = await listed(db, org, id, "matches");
          await expect(
            send(
              db,
              org,
              "change_bank_matches",
              matching(org, work, [], [readText(one?.match_id)]),
            ),
          ).resolves.toEqual(refused("is_finished"));
          await expect(
            save(books, { end_date: lastDay(-4), closing_balance: 1 }, work),
          ).resolves.toEqual(refused("is_finished"));
          await expect(settle(db, org, id, "finish")).resolves.toEqual(
            refused("is_finished"),
          );
          await role(db, null);

          for (const sql of [
            "DELETE FROM private.bank_reconciliation_members WHERE tenant_id = $1",
            "DELETE FROM private.bank_reconciliations WHERE tenant_id = $1",
            "UPDATE private.bank_reconciliations SET closing_balance = 1, revision = revision + 1 WHERE tenant_id = $1",
            "UPDATE private.bank_reconciliations SET state = 'dropped', revision = revision + 1 WHERE tenant_id = $1",
            "UPDATE private.bank_reconciliation_events SET revision = 9 WHERE tenant_id = $1",
            "DELETE FROM private.bank_reconciliation_events WHERE tenant_id = $1",
            "DELETE FROM private.bank_ledger_links WHERE tenant_id = $1",
          ]) {
            expect((await attempt(db, sql, [org.tenant])).ok, sql).toBe(false);
          }
        });
      });
    });

    describe("the protected balance", () => {
      it("refuses an entry on or before the end date at commit, whoever posts it", async () => {
        await atDesk(async (books) => {
          const { org, general, ledger } = books;
          await finished(books);

          for (const date of [day(-4, 2), lastDay(-4)]) {
            await db.query("SAVEPOINT entry");
            await expect(
              post(db, org, moving(books, general, date, -100)),
            ).resolves.toMatchObject(APPLIED);
            await expect(settled(), date).resolves.toMatchObject({
              ok: false,
              code: "23R01",
              message: PROTECTED,
            });
            await undone();
          }

          await db.query("SAVEPOINT entry");
          await expect(
            postFromSource(
              db,
              org,
              "source_fact",
              moving(books, general, lastDay(-4), 100, { reason: null }),
              null,
            ),
          ).resolves.toMatchObject(APPLIED);
          await expect(settled()).resolves.toMatchObject({
            message: PROTECTED,
          });
          await undone();

          for (const mode of ["origin", "replica"]) {
            await db.query("SAVEPOINT entry");
            await db.query(`SET LOCAL session_replication_role = '${mode}'`);
            await expect(
              plant(db, org, {
                date: lastDay(-4),
                lines: [
                  {
                    account: books.other,
                    fund: general,
                    debit: 5,
                    restriction: "without_donor_restrictions",
                  },
                  { account: ledger, fund: general, credit: 5 },
                ],
              }),
              mode,
            ).resolves.toMatchObject({ ok: true });
            await expect(settled(), mode).resolves.toMatchObject({
              message: PROTECTED,
            });
            await undone();
          }

          const after = await moved(db, books, general, day(-3, 1), -100);
          await expect(settled()).resolves.toMatchObject({ ok: true });
          await expect(readEntry(db, org, after)).resolves.toMatchObject({
            outcome: "found",
          });
        });
      });

      it.each([
        ["after", 1, 2],
        ["before", 2, 1],
      ])(
        "looks at a line that comes last and is checked at once, numbered %s the others",
        async (_name, otherAt, bankAt) => {
          await atDesk(async (books) => {
            const { org, general, ledger, other } = books;
            const { entry } = await finished(books);
            await role(db, null);

            const { rows } = await db.query(
              `INSERT INTO private.accounting_entries
             SELECT (jsonb_populate_record(e, jsonb_build_object(
                      'id', gen_random_uuid(), 'command_id', gen_random_uuid()))).*
               FROM private.accounting_entries AS e
              WHERE e.tenant_id = $1 AND e.id = $2
             RETURNING id`,
              [org.tenant, entry],
            );

            const copy = readText(readRow(rows[0]).id);
            await db.query(KEEPS_THE_BALANCE);

            const spent = {
              account: other,
              fund: general,
              debit: 100,
              restriction: "without_donor_restrictions",
            };

            await expect(
              plantLines(db, org.tenant, copy, [spent], otherAt - 1),
            ).resolves.toMatchObject({ ok: true });
            await expect(
              plantLines(
                db,
                org.tenant,
                copy,
                [{ account: ledger, fund: general, credit: 100 }],
                bankAt - 1,
              ),
            ).resolves.toMatchObject({
              ok: false,
              code: "23R01",
              message: PROTECTED,
            });
          });
        },
      );

      it("lets a share move between Funds, and money of other accounts", async () => {
        await atDesk(async (books) => {
          const { org, general, relief, ledger, other } = books;
          const { id } = await finished(books);
          const date = day(-4, 9);
          await posted(
            db,
            org,
            moving(books, general, date, 1, {
              lines: [
                line(ledger, general, "credit", 400),
                line(other, general, "debit", 400),
                line(ledger, relief, "debit", 400),
                line(other, relief, "credit", 400),
              ],
            }),
          );
          await posted(
            db,
            org,
            moving(books, general, date, 1, {
              lines: [
                line(other, general, "credit", 100),
                line(other, general, "debit", 100),
              ],
            }),
          );
          await expect(settled()).resolves.toMatchObject({ ok: true });
          await expect(shown(db, org, id)).resolves.toMatchObject({
            state: "finished",
            figures: {
              lines_open: 2,
              lines_open_in: 400,
              lines_open_out: -400,
            },
          });
          expect(readRow((await held(db, org, id, 1)).figures)).toMatchObject({
            lines_open: 0,
          });
        });
      });

      it("names the account and the date in one function, for the check that will ask it", async () => {
        await atDesk(async (books) => {
          const { org, ledger, other, bank } = books;
          await finished(books);

          const label = rowsIn((await overview(db, org)).bank_accounts).find(
            (one) => one.bank_account_id === bank,
          )?.label;

          const asked = async (date: string, credit: number) =>
            await asGuard(db, org.tenant, async () =>
              readRow(
                (
                  await db.query(
                    `SELECT coalesce(jsonb_agg(jsonb_build_array(p.account_id, p.end_date, p.bank_account)), '[]') AS r
                     FROM private.reconciled_balance_problem($1, $2, $3) AS p`,
                    [
                      org.tenant,
                      date,
                      JSON.stringify([
                        { account_id: ledger.id, debit_amount: 5 },
                        { account_id: ledger.id, credit_amount: credit },
                        { account_id: other.id, credit_amount: 5 },
                      ]),
                    ],
                  )
                ).rows[0],
              ),
            );

          await expect(asked(lastDay(-4), 4)).resolves.toEqual({
            r: [[ledger.id, lastDay(-4), label]],
          });
          await expect(asked(lastDay(-4), 5)).resolves.toEqual({ r: [] });
          await expect(asked(day(-3, 1), 4)).resolves.toEqual({ r: [] });
        });
      });
    });

    describe("reopening", () => {
      it("opens only the last finished one, with a reason, and keeps what each finish held", async () => {
        await atDesk(async (books) => {
          const { org, general } = books;
          const first = await finished(books, -4);
          const second = await finished(books, -3);

          await expect(settle(db, org, first.id, "reopen")).resolves.toEqual(
            refused("later_is_finished"),
          );
          await expect(
            settle(db, org, second.id, "reopen", { p_reason: "  " }),
          ).resolves.toEqual(refused("reason_missing"));
          await expect(
            settle(db, org, second.id, "reopen", { p_reason: "x".repeat(501) }),
          ).resolves.toEqual(refused("reason_too_long"));

          const command = settling(
            org,
            await workOf(db, org, second.id),
            "reopen",
          );

          await expect(
            send(db, org, "settle_bank_reconciliation", command),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            send(db, org, "settle_bank_reconciliation", command),
          ).resolves.toMatchObject({ outcome: "exact_replay" });
          await expect(settle(db, org, second.id, "reopen")).resolves.toEqual(
            refused("is_not_finished"),
          );

          const fee = await moved(db, books, general, lastDay(-3), -25);
          await imported(db, books, [bankRow(lastDay(-3), -25, "Fee")]);
          await save(
            books,
            { end_date: lastDay(-3), closing_balance: 19_975 },
            await workOf(db, org, second.id),
          );
          await match(db, org, second.id, [
            together(
              [await bankId(db, org, second.id, "Fee")],
              [{ entry: fee }],
            ),
          ]);
          await expect(
            settle(db, org, second.id, "finish"),
          ).resolves.toMatchObject(APPLIED);
          await expect(held(db, org, second.id, 1)).resolves.toMatchObject({
            figures: { closing_balance: 20_000 },
            matches_total: 1,
            matches: [
              [
                { is_bank: true, amount: 10_000, text: "Gift B" },
                { is_bank: false, amount: 10_000, text: "Moved money." },
              ],
            ],
          });
          await expect(held(db, org, second.id, 2)).resolves.toEqual(NOT_FOUND);
          await expect(held(db, org, second.id, 3)).resolves.toMatchObject({
            figures: { closing_balance: 19_975 },
            matches_total: 2,
          });
          expect((await shown(db, org, second.id)).events).toMatchObject([
            { sequence: 3, event: "finished", reason: CHECKED },
            {
              sequence: 2,
              event: "reopened",
              reason: "A payment was matched twice.",
            },
            { sequence: 1, event: "finished", reason: CHECKED },
          ]);
        });
      });

      it("shows each finish as it was, whatever happens to its open items and its link", async () => {
        await inTx(db, async () => {
          const books = await desk(db);
          const { org, bank } = books;

          const items = [
            { date: day(-4, 25), reference: "Check 501", amount: -30_000 },
            { date: day(-4, 27), reference: "Check 502", amount: -20_000 },
          ];

          await imported(db, books, [
            bankRow(day(-3, 7), -30_000, "Check 501"),
            bankRow(day(-2, 7), -20_000, "Check 502"),
          ]);

          const reconciled = async (
            offset: number,
            reference: string,
            statement: Omit<Statement, "end_date">,
          ) => {
            const id = await begun(db, org, bank, {
              end_date: lastDay(offset),
              ...statement,
            });

            await match(db, org, id, [
              together(
                [await bankId(db, org, id, reference)],
                [{ item: await itemId(db, org, first ?? id, reference) }],
              ),
            ]);
            await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
              APPLIED,
            );

            return id;
          };

          let first: string | null = null;
          first = await reconciled(-3, "Check 501", {
            closing_balance: 1_020_000,
            opening_balance: 1_050_000,
            opening_list: items,
          });

          const second = await reconciled(-2, "Check 502", {
            closing_balance: 1_000_000,
          });

          const now = async () => {
            await role(db, null);

            const { rows } = await db.query(
              `SELECT v.reconciliation_id, v.content_sha256
               FROM private.bank_reconciliation_events AS v
              WHERE v.tenant_id = $1 AND v.outcome = 'finished'
              ORDER BY v.reconciliation_id`,
              [org.tenant],
            );

            return [
              await held(db, org, first ?? "", 1),
              await held(db, org, second, 1),
              rows,
            ];
          };

          const before = await now();
          expect(before[1]).toMatchObject({
            matches: [
              [
                { is_bank: true },
                { date: day(-4, 27), amount: -20_000, text: "Check 502" },
              ],
            ],
          });

          for (const id of [second, first]) {
            await expect(settle(db, org, id, "reopen")).resolves.toMatchObject(
              APPLIED,
            );
            const [one] = await listed(db, org, id, "matches");
            await match(db, org, id, [], [readText(one?.match_id)]);
          }

          await expect(now()).resolves.toEqual(before);
          await expect(
            save(
              books,
              {
                end_date: lastDay(-3),
                closing_balance: 1_020_000,
                opening_balance: 1_031_000,
                opening_list: [
                  {
                    open_item_id: await itemId(db, org, first, "Check 501"),
                    date: day(-4, 1),
                    reference: "Another check",
                    amount: -31_000,
                  },
                ],
              },
              await workOf(db, org, first),
            ),
          ).resolves.toMatchObject(APPLIED);
          await expect(now()).resolves.toEqual(before);
          await applied(
            db,
            org,
            "link_bank_ledger",
            linking(org, bank, null, 1),
          );
          await expect(now()).resolves.toEqual(before);
        });
      });

      it("keeps a given-up one with its history in the list, after those that count", async () => {
        await atDesk(async (books) => {
          const { org, bank, ledger } = books;
          const first = await finished(books, -4);
          const second = await finished(books, -3);
          const third = await oneMonth(books, -2);
          await settle(db, org, second.id, "reopen");
          await settle(db, org, first.id, "reopen");
          await applied(
            db,
            org,
            "link_bank_ledger",
            linking(org, bank, null, 1),
          );
          await applied(
            db,
            org,
            "link_bank_ledger",
            linking(org, bank, ledger.id, 2),
          );

          const fresh = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: 5,
          });

          expect((await overview(db, org)).bank_accounts).toMatchObject([
            {
              reconciliations: [
                { reconciliation_id: fresh, state: "working" },
                { reconciliation_id: second.id, state: "dropped" },
                {
                  reconciliation_id: first.id,
                  state: "dropped",
                  closing_balance: 10_000,
                },
              ],
            },
          ]);
          await expect(shown(db, org, first.id)).resolves.toMatchObject({
            state: "dropped",
            can_reopen: false,
            figures: { closing_balance: 10_000, rows: 1, books_off: 0 },
            events: [{ event: "reopened" }, { event: "finished" }],
          });
          await expect(held(db, org, first.id, 1)).resolves.toMatchObject({
            matches_total: 1,
          });
          await expect(shown(db, org, third.id)).resolves.toEqual(NOT_FOUND);
          const work = await workOf(db, org, first.id);

          for (const [call, command] of [
            [
              "save_bank_reconciliation",
              saving(
                org,
                bank,
                { end_date: lastDay(-4), closing_balance: 1 },
                work,
              ),
            ],
            ["change_bank_matches", matching(org, work, [], [randomUUID()])],
            ["settle_bank_reconciliation", settling(org, work, "finish")],
            ["settle_bank_reconciliation", settling(org, work, "reopen")],
          ] as const) {
            await expect(send(db, org, call, command), call).resolves.toEqual(
              NOT_FOUND,
            );
          }
        });
      });

      it("refuses while a month it covers is hard closed, and only then", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          await finished(books, -4);
          const second = await finished(books, -3);
          await db.query("SAVEPOINT closed");
          await softClose(db, org, month(-4));
          await hardClose(db, org, month(-4));
          await expect(
            settle(db, org, second.id, "reopen"),
          ).resolves.toMatchObject(APPLIED);
          await db.query("ROLLBACK TO SAVEPOINT closed");
          await softClose(db, org, month(-4), month(-3));
          await hardClose(db, org, month(-4), month(-3));
          await expect(settle(db, org, second.id, "reopen")).resolves.toEqual({
            ...refused("period_hard_closed"),
            period_start: month(-3),
          });
        });
      });

      it("leaves the work on the next statement in place", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const first = await finished(books, -4);
          const next = await oneMonth(books, -3);
          await expect(
            settle(db, org, first.id, "reopen"),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            listed(db, org, next.id, "matches"),
          ).resolves.toHaveLength(1);
          await expect(
            settle(db, org, first.id, "finish"),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            settle(db, org, next.id, "finish"),
          ).resolves.toMatchObject(APPLIED);
        });
      });

      it("keeps a line for the later statement that already matched it", async () => {
        await atDesk(async (books) => {
          const { org, general } = books;

          const both = together(
            [],
            [
              { entry: await moved(db, books, general, day(-4, 7), 5000) },
              { entry: await moved(db, books, general, day(-4, 8), -5000) },
            ],
          );

          const first = await finished(books, -4);
          const next = await oneMonth(books, -3);
          await expect(match(db, org, next.id, [both])).resolves.toMatchObject(
            APPLIED,
          );
          await expect(
            settle(db, org, first.id, "reopen"),
          ).resolves.toMatchObject(APPLIED);
          await expect(match(db, org, first.id, [both])).resolves.toEqual(
            refused("match_member_taken"),
          );
        });
      });
    });
  },
);
