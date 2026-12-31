import type { Client } from "pg";

import { role } from "../issue-2681/wp8a-rest2a-harness";
import type { Restricted } from "./restrictions-harness";

type Filled = Pick<Restricted, "relief" | "bank" | "income" | "expense"> & {
  org: { tenant: string };
};

const FILLED = [
  "private.accounting_entries",
  "private.accounting_entry_lines",
  "private.accounting_terms_decisions",
];

export async function onEach(db: Client, run: (table: string) => string) {
  await role(db, null);

  for (const table of FILLED) {
    await db.query(run(table));
  }
}

export async function copied(
  db: Client,
  { org, relief, bank, income, expense }: Filled,
  template: string,
  tenant: string,
) {
  await db.query(
    `INSERT INTO private.accounting_entries
     SELECT (jsonb_populate_record(e, jsonb_build_object(
              'tenant_id', $2::uuid, 'id', b.id, 'command_id', gen_random_uuid(),
              'content_seal', gen_random_uuid(), 'entry_date', b.day, 'amount', b.cents,
              'correction', CASE WHEN b.corrects IS NOT NULL THEN 'adjustment' END,
              'corrects_entry_id', b.corrects))).*
       FROM private.accounting_entries AS e, bulk AS b
      WHERE e.tenant_id = $3 AND e.id = $1`,
    [template, tenant, org.tenant],
  );
  await db.query(
    `INSERT INTO private.accounting_entry_lines
       (tenant_id, entry_id, ordinal, account_id, account_role, debit_amount, credit_amount,
        fund_id, donor_restriction, expense_function, activity_region, restriction_key)
     SELECT $1::uuid, b.id, 1, $2::uuid, 'bank',
            CASE WHEN b.kind <> 'cost' THEN b.cents END,
            CASE WHEN b.kind = 'cost' THEN b.cents END,
            $5::uuid, 'not_applicable', NULL, NULL, NULL
       FROM bulk AS b
     UNION ALL
     SELECT $1, b.id, 2, $3::uuid, 'other_income', NULL, b.cents, $5,
            'with_donor_restrictions', NULL, NULL, b.key
       FROM bulk AS b WHERE b.kind = 'gift'
     UNION ALL
     SELECT $1, b.id, 2, $4::uuid, 'expense',
            CASE WHEN b.kind = 'cost' THEN b.cents END,
            CASE WHEN b.kind = 'lower' THEN b.cents END,
            $5, 'without_donor_restrictions', 'program', 'south_asia', NULL
       FROM bulk AS b WHERE b.kind <> 'gift'`,
    [tenant, bank.id, income.id, expense.id, relief],
  );
}
