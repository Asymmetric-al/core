import type { Client } from "pg";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { readRows } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { LINES } from "./accounting-entries-harness";
import { RESTRICTED } from "./donor-terms-harness";
import { RESTRICTED_NET_ASSETS, carried, kept } from "./openings-harness";

export const NORTH = "Wells in the northern region";

export const ENDS_WITH_ITS_PURPOSE = {
  p_donor_restriction: RESTRICTED.donor_restriction,
  p_support_condition: RESTRICTED.support_condition,
  p_held_as: RESTRICTED.held_as,
  p_ends_by: "purpose",
};

export const restrictedTo = async (
  db: Client,
  org: Books,
  purpose: string,
  cents = 10_000,
  fund = org.fund,
) =>
  carried(RESTRICTED_NET_ASSETS, fund, -cents, {
    purpose,
    perpetual: false,
    file_id: await kept(db, org),
  });

const CENTS = "COALESCE(l.debit_amount, -l.credit_amount)";

export async function booksOf(db: Client, org: Pick<Books, "tenant">) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT l.account_role AS account, l.fund_id AS fund, l.restriction_key AS key,
                sum(${CENTS})::int AS cents
           FROM ${LINES} AS l
          WHERE l.tenant_id = $1
          GROUP BY 1, 2, 3
         HAVING sum(${CENTS}) <> 0
          ORDER BY 1, 3 NULLS FIRST, 4, 2`,
        [org.tenant],
      )
    ).rows,
  ).map(({ account, fund, key, cents }) => [account, fund, key, cents]);
}
