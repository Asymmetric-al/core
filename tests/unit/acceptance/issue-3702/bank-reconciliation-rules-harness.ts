import type { Client } from "pg";
import { expect } from "vitest";

import { bankRow } from "../issue-1086/bank-evidence-harness";
import { readRow } from "../issue-2681/postgres-result";
import { attempt, inTx, role } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  bankId,
  begun,
  day,
  imported,
  lastDay,
  match,
  moved,
  overview,
  plainDesk,
  saving,
  send,
  settle,
  together,
} from "./bank-reconciliation-harness";
import type { Desk, Statement } from "./bank-reconciliation-harness";
import { asGuard } from "./chart-of-accounts-harness";
import { rowsIn } from "./openings-harness";

export const APPLIED = { outcome: "applied" };

export const NOT_FOUND = { outcome: "not_found" };

export const STALE = { outcome: "stale" };

export const DENIED = { code: "42501" };

export const INVALID = { code: "22023" };

export const PROTECTED = "accounting_entry_changes_reconciled_balance";

export const CHECKED = "Checked against the paper statement.";

export const KEEPS_THE_BALANCE =
  "SET CONSTRAINTS private.accounting_entry_lines_reconciled IMMEDIATE";

export const refused = (reason: string) => ({ outcome: "refused", reason });

export const dayAfter = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

export const atDeskOn = async (
  db: Client,
  run: (books: Desk) => Promise<void>,
) => {
  await inTx(db, async () => {
    await run(await plainDesk(db));
  });
};

export const saveOn = async (
  db: Client,
  { org, bank }: Desk,
  statement: Statement,
  work: { id: string; revision: number } | null = null,
) =>
  await send(
    db,
    org,
    "save_bank_reconciliation",
    saving(org, bank, statement, work),
  );

export const settledOn = async (db: Client) => {
  await role(db, null);
  const answer = await attempt(db, KEEPS_THE_BALANCE);

  if (answer.ok) {
    await db.query("SET CONSTRAINTS ALL DEFERRED");
  }

  return answer;
};

export const undoneOn = async (db: Client) => {
  await db.query("ROLLBACK TO SAVEPOINT entry");
  await db.query("SET CONSTRAINTS ALL DEFERRED");
};

export const oneMonthOn = async (db: Client, books: Desk, offset = -4) => {
  const { org, bank, general } = books;
  const entry = await moved(db, books, general, day(offset, 5), 10_000);

  const statement = await imported(db, books, [
    bankRow(day(offset, 6), 10_000, `Gift ${offset === -4 ? "A" : "B"}`),
  ]);

  const before = rowsIn(
    rowsIn((await overview(db, org)).bank_accounts).find(
      (one) => one.bank_account_id === bank,
    )?.reconciliations,
  )[0]?.closing_balance;

  const id = await begun(db, org, bank, {
    end_date: lastDay(offset),
    closing_balance: Number(before ?? 0) + 10_000,
  });

  await match(db, org, id, [
    together(
      [await bankId(db, org, id, `Gift ${offset === -4 ? "A" : "B"}`)],
      [{ entry }],
    ),
  ]);

  return { id, entry, statement };
};

export const finishedOn = async (db: Client, books: Desk, offset = -4) => {
  const one = await oneMonthOn(db, books, offset);
  await expect(settledOn(db)).resolves.toMatchObject({ ok: true });
  await expect(settle(db, books.org, one.id, "finish")).resolves.toMatchObject(
    APPLIED,
  );

  return one;
};

export const answerForOn = async (
  db: Client,
  { org, ledger }: Desk,
  offset: number,
) =>
  await asGuard(db, org.tenant, async () =>
    readRow(
      (
        await db.query(
          `SELECT r.status, r.end_date::text AS end_date, r.reconciliation_id AS id
             FROM private.account_reconciled_through_month($1, $2, $3, $4) AS r`,
          [org.tenant, org.entity, ledger.id, month(offset)],
        )
      ).rows[0],
    ),
  );
