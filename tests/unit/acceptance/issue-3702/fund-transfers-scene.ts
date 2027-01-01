import type { Client } from "pg";

import type { Json } from "@asym/database/types";

import { readRow } from "../issue-2681/postgres-result";
import { inTx, role } from "../issue-2681/wp8a-rest2a-harness";
import { line, posted } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { addFund } from "./chart-of-accounts-harness";
import { movedKey, previewTransfer } from "./fund-transfers-harness";
import {
  decideTerms,
  entryWith,
  received,
  restrictionBooks,
} from "./restrictions-harness";
import type { Restricted, Restriction } from "./restrictions-harness";

const WITHOUT = "without_donor_restrictions";

export interface Scene {
  books: Restricted;
  wells: Restriction;
  other: string;
  there: Restriction;
}

export function transferScene(db: Client) {
  const withWells = (run: (scene: Scene) => Promise<void>) =>
    inTx(db, async () => {
      const books = await restrictionBooks(db, {
        earlier_expense: "can_release",
      });

      const { org, relief } = books;
      const wells = await decideTerms(db, org, relief, "Wells", "purpose");
      await received(db, books, wells, 100_010);
      const other = await addFund(db, org);
      await decideTerms(db, org, other, "Wells of others", "purpose");

      await run({
        books,
        wells,
        other,
        there: { fund: other, key: movedKey(wells) },
      });
    });

  const refusals = async (
    { org }: Restricted,
    transfer: Json,
    who = org.finance,
  ) => (await previewTransfer(db, org, transfer, who)).refusals;

  const interest = async (books: Restricted, fund: string, cents: number) =>
    await posted(
      db,
      books.org,
      entryWith(books, {
        entry_date: month(-3),
        reason: "Interest of the bank.",
        lines: [
          line(books.bank, fund, "debit", cents),
          line(books.income, fund, "credit", cents, {
            donor_restriction: WITHOUT,
          }),
        ],
      }),
    );

  const sums = async ({ org }: Restricted, fund: string | null = null) => {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT account_role, donor_restriction,
              sum(COALESCE(debit_amount, -credit_amount))::int AS net
         FROM private.accounting_entry_lines
        WHERE tenant_id = $1 AND ($2::uuid IS NULL OR fund_id = $2)
        GROUP BY account_role, donor_restriction
       HAVING sum(COALESCE(debit_amount, -credit_amount)) <> 0
        ORDER BY account_role, donor_restriction`,
      [org.tenant, fund],
    );

    return rows.map((row) => readRow(row));
  };

  return { withWells, refusals, interest, sums };
}
