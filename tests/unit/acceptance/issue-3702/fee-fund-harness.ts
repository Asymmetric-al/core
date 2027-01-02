import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { booksWithAnOpening } from "../issue-1091/refunds-harness";
import {
  chargeOn,
  confirmFeeRule,
  feeRule,
  readFees,
  releaseCosts,
} from "../issue-1099/fees-harness";
import {
  readInteger,
  readRowId,
  readText,
} from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { entryOf, line, posted } from "./accounting-entries-harness";
import { accountFor } from "./chart-of-accounts-harness";
import {
  BANK,
  NET_ASSETS,
  RESTRICTED_NET_ASSETS,
  carried,
  kept,
  rowsIn,
} from "./openings-harness";
import { readEvidence } from "./restrictions-harness";
import type { Restriction } from "./restrictions-harness";

export const FEE_FUND_MIGRATION = "20270358101000_al3702_fee_fund.sql";

export const SPONSORED = 60_050;

export const PURPOSE = "purpose_restricted";

export const givenAPurpose = async (db: Client, who: Staff, fund: string) =>
  await asCaller(
    db,
    who,
    `SELECT public.update_organization_fund($1, $2, NULL, NULL, '${PURPOSE}') AS r`,
    [who.tenant, fund],
  );

export async function named(
  db: Client,
  org: Books,
  fund: string,
  extra: JsonObject = {},
) {
  const answer = await confirmFeeRule(
    db,
    org,
    feeRule(org, { fund_id: fund }),
    extra,
  );

  if (!("outcome" in answer) || answer.outcome !== "applied") {
    throw new Error("Expected the Fund to be named");
  }
}

export async function organizationFund(
  db: Client,
  { tenant, entity }: Pick<Books, "tenant" | "entity">,
  name: string,
  kind = "organization",
) {
  await role(db, null);

  const { rows } = await db.query(
    `INSERT INTO public.funds
       (tenant_id, legal_entity_id, name, fund_kind, restriction_class, public_visibility)
     VALUES ($1, $2, $3, $4, 'unrestricted', 'direct_link_only') RETURNING id`,
    [tenant, entity, name, kind],
  );

  return readRowId(rows[0]);
}

export async function booksWithARestrictedGeneral(db: Client) {
  const { org } = await booksWithAnOpening(db, async (books) => [
    carried(BANK, books.fund, 1_000_000 + SPONSORED),
    carried(NET_ASSETS, books.fund, -1_000_000),
    carried(RESTRICTED_NET_ASSETS, books.fund, -SPONSORED, {
      purpose: "Card costs of the appeal",
      perpetual: false,
      file_id: await kept(db, books),
    }),
  ]);

  await named(db, org, org.fund, {
    opening_restriction_evidence: "accountant_schedule",
  });

  return {
    org,
    sponsored: { fund: org.fund, key: "opening:3" } satisfies Restriction,
  };
}

export async function charged(
  db: Client,
  org: Books,
  date: string,
  amount: number,
  fee: number,
) {
  await readFees(db, org, [chargeOn(date, amount, fee)]);
  await releaseCosts(db, org);
}

export const rentPaid = async (
  db: Client,
  org: Books,
  fund: string,
  cents: number,
  date: string,
) => {
  const bank = await accountFor(db, org, "bank");
  const expense = await accountFor(db, org, "expense");

  return await posted(
    db,
    org,
    entryOf(
      { bank, expense, general: fund },
      {
        entry_date: date,
        lines: [
          line(expense, fund, "debit", cents),
          line(bank, fund, "credit", cents),
        ],
      },
    ),
  );
};

export async function costNamed(
  db: Client,
  org: Books,
  fund: string,
  cents: number,
) {
  const found = rowsIn((await readEvidence(db, org, fund)).lines).find(
    (one) => one.amount === cents,
  );

  if (!found) {
    throw new Error(`Expected a cost of ${cents}`);
  }

  return {
    entry: readText(found.entry_id),
    ordinal: readInteger(found.ordinal),
    cents,
  };
}
