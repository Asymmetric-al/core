import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  TERMS_OWNER,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import { addAccount, bankRow } from "../issue-1086/bank-evidence-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { line, posted } from "./accounting-entries-harness";
import { month, periodAt, softClose } from "./accounting-periods-harness";
import {
  applied,
  begun,
  day,
  desk,
  imported,
  lastDay,
  linking,
  match,
  moved,
  together,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { filesFrom, undoing } from "./books-files";
import { adding, change } from "./chart-of-accounts-harness";
import {
  HARD_CLOSE_MIGRATION,
  YEAR_END_MIGRATION,
  closed,
  closing,
  fillSlots,
  readClose,
  sendClose,
  tryToClose,
  unprovenIn,
  viewOf,
} from "./hard-close-harness";
import { ledgerDefinitions } from "./ledger-definitions";
import { rowsIn } from "./openings-harness";
import { sessionsOn } from "./two-sessions-harness";
import {
  BANK_CODE,
  OPENED_WITH,
  accept,
  accepting,
  allowAtYearEnd,
  bankFinding,
  because,
  begunMonth,
  changesOf,
  finish,
  finishedMonth,
  reconciledWith,
  sendAcceptance,
  withExceptions,
  yearEndsWith,
} from "./year-end-harness";

const THIRD = month(-3);

const SECOND = month(-2);

const APPLIED = { outcome: "applied" };

const STALE = { outcome: "stale" };

const CENTS = 6592;

const PAIRS = 2000;

const PAIRS_IN_A_FILE = 500;

const MORE_ACCOUNTS = 10;

const LIMIT_MS = 2000;

const migration = (name: string) =>
  readFileSync(
    path.resolve(import.meta.dirname, "../../../../supabase/migrations", name),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const late = (offset: number) => [
  bankRow(day(offset, 27), -40, `Fee ${offset}`),
  bankRow(day(offset, 28), 40, `Given back ${offset}`),
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: bank accounts in the close, at the same moment, at size and undone",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;
    let asShipped: string;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      asShipped = await fillSlots(db, ["close_bank_accounts"]);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const { committed, withSessions, race } = sessionsOn(
      () => copy.url,
      () => db,
    );

    const reconciled = async () => {
      const { books, entry } = await committed(async () => {
        const made = await desk(db);

        return {
          books: made,
          entry: await moved(db, made, made.general, day(-3, 10), CENTS),
        };
      });

      return await committed(async () => {
        const third = await reconciledWith(db, books, -3, OPENED_WITH, {
          entry,
          cents: CENTS,
        });

        await softClose(db, books.org, THIRD);

        return { books, third };
      });
    };

    const closedBooks = async () => {
      const made = await reconciled();
      await committed(async () => {
        await closed(db, made.books.org, THIRD);
        await imported(db, made.books, late(-3));
      });

      return made;
    };

    it("will not accept a reason in place of linking an account with money", () =>
      inTx(db, async () => {
        const books = await desk(db);
        const { org, general, other } = books;
        await finishedMonth(db, books, -3, OPENED_WITH);

        const made = readRow(
          await change(
            db,
            org,
            adding(org, { p_number: "1010", p_name: "Other bank" }),
          ),
        );

        const id = readText(made.account_id);
        await posted(db, org, {
          entry_date: lastDay(-3),
          entry_kind: "ordinary",
          reason: "Cash of the summer camp.",
          reference: null,
          correction: null,
          corrects_entry_id: null,
          lines: [
            line({ id, accountRole: "bank" }, general, "debit", 500),
            line(other, general, "credit", 500),
          ],
        });
        await softClose(db, org, THIRD);
        await expect(bankFinding(db, org, THIRD)).resolves.toMatchObject({
          state: "open",
          found: 1,
          items: [{ id, why: "account_not_linked", difference: null }],
        });
        await expect(
          tryToClose(
            db,
            org,
            THIRD,
            withExceptions({
              account_id: id,
              reason: "No statement yet.",
            }),
          ),
        ).resolves.toMatchObject({
          outcome: "refused",
          reason: "close_unfinished",
          codes: [BANK_CODE],
        });
      }));

    describe("the migrations", () => {
      const REFUSED = { ok: false, code: "23514" };

      const stack = filesFrom(YEAR_END_MIGRATION);

      const down = migration(`rollback_${YEAR_END_MIGRATION}`);

      it("go back and forward while nothing was accepted", () =>
        inTx(db, async () => {
          await role(db, null);
          await db.query(asShipped);
          const now = await ledgerDefinitions(db);
          await db.query(undoing(stack).map(migration).join("\n"));
          const before = JSON.stringify(await ledgerDefinitions(db));
          expect(before).toContain("accounting_close_view");
          expect(before).not.toMatch(
            /bank_evidence_exceptions|accept_bank_evidence|close_year_end_exception/u,
          );
          await db.query([...stack.map(migration), TERMS_OWNER].join("\n"));
          await expect(ledgerDefinitions(db)).resolves.toStrictEqual(now);
        }));

      it("refuse to go back over an accepted change", () =>
        inTx(db, async () => {
          const books = await desk(db);
          const { org } = books;
          const third = await finishedMonth(db, books, -3, OPENED_WITH);
          await softClose(db, org, THIRD);
          await closed(db, org, THIRD);
          await imported(db, books, late(-3));
          await expect(accept(db, org, third.id)).resolves.toMatchObject(
            APPLIED,
          );
          await role(db, null);
          await expect(attempt(db, down)).resolves.toMatchObject(REFUSED);
        }));

      it("refuse to go back over a month that closed on an exception, and over any closed month", () =>
        inTx(db, async () => {
          const books = await desk(db);
          const { org } = books;
          await begunMonth(db, books, -3, OPENED_WITH + 100);
          await softClose(db, org, THIRD);
          await expect(
            tryToClose(db, org, THIRD, withExceptions(because(books))),
          ).resolves.toMatchObject(APPLIED);
          await role(db, null);
          await expect(attempt(db, down)).resolves.toMatchObject(REFUSED);
          await expect(
            attempt(db, migration(`rollback_${HARD_CLOSE_MIGRATION}`)),
          ).resolves.toMatchObject({ ok: false, code: "55000" });
        }));
    });

    describe("the bank and a person at the same moment", () => {
      it("bank rows that come first make the close look again", () =>
        withSessions(async (sessions) => {
          const { books } = await reconciled();
          const { org } = books;

          const args = await committed(
            async () => await closing(db, org, THIRD),
          );

          const [, answer] = await race(
            sessions,
            async (session) => await imported(session, books, late(-3)),
            async (session) => await sendClose(session, org, args),
          );

          expect(answer).toStrictEqual(STALE);
          await inTx(db, async () => {
            await expect(periodAt(db, org, THIRD)).resolves.toMatchObject({
              state: "soft_closed",
            });
          });
        }));

      it("a close that comes first holds, and the next month finds the rows", () =>
        withSessions(async (sessions) => {
          const { books, third } = await reconciled();
          const { org } = books;

          const args = await committed(
            async () => await closing(db, org, THIRD),
          );

          const [answer] = await race(
            sessions,
            async (session) => await sendClose(session, org, args),
            async (session) => await imported(session, books, late(-3)),
          );

          expect(answer).toMatchObject(APPLIED);
          await inTx(db, async () => {
            await expect(unprovenIn(db, org)).resolves.toStrictEqual([]);
            await expect(changesOf(db, org, third.id)).resolves.toMatchObject({
              closed_month: THIRD,
              is_accepted: false,
              found: 2,
            });
            await expect(
              bankFinding(db, org, SECOND, BANK_CODE),
            ).resolves.toMatchObject({ state: "open" });
          });
        }));

      it("an acceptance never covers rows that came while the person decided", () =>
        withSessions(async (sessions) => {
          const { books, third } = await closedBooks();
          const { org } = books;

          const args = await committed(
            async () => await accepting(db, org, third.id),
          );

          const [, answer] = await race(
            sessions,
            async (session) =>
              await imported(session, books, [
                bankRow(day(-3, 26), -5, "One more fee"),
              ]),
            async (session) => await sendAcceptance(session, org, args),
          );

          expect(answer).toStrictEqual(STALE);
        }));

      it("one request that arrives twice is accepted once", () =>
        withSessions(async (sessions) => {
          const { books, third } = await closedBooks();
          const { org } = books;

          const args = await committed(
            async () => await accepting(db, org, third.id),
          );

          const send = async (session: Client) =>
            readRow(await sendAcceptance(session, org, args)).outcome;

          await expect(race(sessions, send, send)).resolves.toStrictEqual([
            "applied",
            "exact_replay",
          ]);
          await inTx(db, async () => {
            await expect(changesOf(db, org, third.id)).resolves.toMatchObject({
              exceptions: [{ sequence: 1 }],
            });
          });
        }));

      it("an amount of the policy that changes first makes the end of the year look again", () =>
        withSessions(async (sessions) => {
          const books = await committed(async () => {
            const made = await desk(db);
            await yearEndsWith(db, made.org, THIRD);
            await allowAtYearEnd(db, made.org, 100);
            await begunMonth(db, made, -3, OPENED_WITH + 100);
            await softClose(db, made.org, THIRD);

            return made;
          });

          const { org } = books;

          const args = await committed(
            async () =>
              await closing(db, org, THIRD, withExceptions(because(books))),
          );

          const [, answer] = await race(
            sessions,
            async (session) => await allowAtYearEnd(session, org, 99),
            async (session) => await sendClose(session, org, args),
          );

          expect(answer).toStrictEqual(STALE);
        }));
    });

    const rowsMatched = async ({ org }: Desk, id: string) => {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT o.observation_id AS id
           FROM private.bank_evidence_observations AS o
           JOIN private.bank_reconciliations AS r
             ON r.tenant_id = o.tenant_id AND r.bank_account_id = o.bank_account_id
          WHERE r.id = $1 AND o.bank_date <= r.end_date
            AND o.bank_date >= date_trunc('month', r.end_date)`,
        [id],
      );

      const bank = readRows(rows).map((row) => readText(row.id));
      await expect(
        match(db, org, id, [together(bank, [])]),
      ).resolves.toMatchObject(APPLIED);

      return id;
    };

    it(
      `answers for ${MORE_ACCOUNTS + 1} bank accounts, one with ${PAIRS * 2} bank rows a month, within two seconds`,
      () =>
        inTx(db, async () => {
          const books = await desk(db);
          const { org } = books;

          for (let n = 0; n < MORE_ACCOUNTS; n += 1) {
            const made = readRow(
              await change(
                db,
                org,
                adding(org, {
                  p_number: String(1010 + n),
                  p_name: `Bank ${n}`,
                }),
              ),
            );

            expect(made).toMatchObject(APPLIED);

            const bank = await addAccount(db, org, { p_label: `Bank ${n}` });
            await applied(
              db,
              org,
              "link_bank_ledger",
              linking(org, bank, readText(made.account_id)),
            );
            await finish(
              db,
              org,
              await begun(db, org, bank, {
                end_date: lastDay(-3),
                closing_balance: 0,
                opening_balance: 0,
              }),
            );
          }

          for (const offset of [-3, -2]) {
            for (let at = 0; at < PAIRS; at += PAIRS_IN_A_FILE) {
              await imported(
                db,
                books,
                Array.from({ length: PAIRS_IN_A_FILE }, (_, n) => [
                  bankRow(day(offset, 2 + (n % 25)), 100 + n, `In ${at + n}`),
                  bankRow(day(offset, 2 + (n % 25)), -100 - n, `Out ${at + n}`),
                ]).flat(),
              );
            }

            await finish(
              db,
              org,
              await rowsMatched(
                books,
                await begunMonth(db, books, offset, OPENED_WITH),
              ),
            );
          }

          await softClose(db, org, THIRD);
          await role(db, null);
          await db.query("ANALYZE");
          const started = performance.now();
          await readClose(db, org, THIRD);
          const read = performance.now() - started;
          const args = await closing(db, org, THIRD);
          const again = performance.now();
          await expect(sendClose(db, org, args)).resolves.toMatchObject(
            APPLIED,
          );
          const wrote = performance.now() - again;
          expect(read).toBeLessThan(LIMIT_MS);
          expect(wrote).toBeLessThan(LIMIT_MS);
          const view = await viewOf(db, org, THIRD);
          expect(rowsIn(view.bank_accounts)).toHaveLength(MORE_ACCOUNTS + 1);
        }),
      300_000,
    );
  },
);
