import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import { addAccount, bankRow } from "../issue-1086/bank-evidence-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { staff } from "../issue-2681/wp8a-rest1-harness";
import { line, posted } from "./accounting-entries-harness";
import { month, opensIn } from "./accounting-periods-harness";
import {
  START,
  applied,
  bankId,
  begun,
  imported,
  itemId,
  lastDay,
  linking,
  match,
  together,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import {
  accountFor,
  accountsOf,
  addFund,
  adding,
  change,
} from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { CHART } from "./native-books-answers";
import {
  BANK,
  NET_ASSETS,
  carried,
  opened,
  openingOrg,
  saved,
} from "./openings-harness";
import { finish } from "./year-end-harness";

export const SAVINGS = "1010";

export async function adminOfOneEntity(db: Client, org: Org) {
  const who = await staff(db, org, "admin");
  await role(db, null);
  await db.query(
    `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
     VALUES ($1, $2, 'legal_entity', $3)`,
    [org.tenant, who.assignment, org.entity],
  );

  return who;
}

export type LedgerAccount = { id: string; accountRole: string };

export async function ledgerAt(
  db: Client,
  org: Org,
  number: string,
): Promise<LedgerAccount & { revision: number }> {
  const found = (await accountsOf(db, org)).find(
    (one) => one.number === number,
  );

  return {
    id: readText(found?.account_id),
    accountRole: readText(found?.account_role),
    revision: Number(found?.revision),
  };
}

export async function added(
  db: Client,
  org: Org,
  number: string,
  name: string,
  accountRole = "bank",
): Promise<LedgerAccount> {
  const made = readRow(
    await change(
      db,
      org,
      adding(org, {
        p_number: number,
        p_name: name,
        p_chart_role: accountRole,
      }),
    ),
  );

  return { id: readText(made.account_id), accountRole };
}

export async function openedWithSavings(
  db: Client,
  checking: number,
  savings: number,
) {
  const { org, fund } = await openingOrg(db);
  const relief = await addFund(db, org);

  await saved(
    db,
    org,
    [
      carried(BANK, fund, checking),
      carried(SAVINGS, fund, savings),
      carried(NET_ASSETS, fund, -checking - savings),
    ],
    {
      attested: true,
      answers: {
        ...opensIn(month(START)),
        chart: [
          ...CHART,
          { account_role: "bank", number: SAVINGS, name: "Old savings" },
        ],
      },
    },
  );
  await opened(db, org);

  const ledger = await ledgerAt(db, org, BANK);
  const bank = await addAccount(db, org, { p_label: "Checking" });
  await applied(db, org, "link_bank_ledger", linking(org, bank, ledger.id));

  const books: Desk = {
    org,
    general: fund,
    relief,
    ledger,
    other: await accountFor(db, org, "expense"),
    bank,
  };

  return { books, savings: await ledgerAt(db, org, SAVINGS) };
}

export type Moving = {
  from: LedgerAccount;
  to: LedgerAccount;
  fund: string;
  date: string;
  cents: number;
};

export const bothLines = ({ from, to, fund, cents }: Moving) => [
  line(to, fund, "debit", cents),
  line(from, fund, "credit", cents),
];

export const between = (
  moving: Moving,
  extra: JsonObject = {},
): JsonObject => ({
  entry_date: moving.date,
  entry_kind: "ordinary",
  reason: "Moved money.",
  reference: null,
  correction: null,
  corrects_entry_id: null,
  lines: bothLines(moving),
  ...extra,
});

export const sent = async (db: Client, org: Org, moving: Moving) =>
  await posted(db, org, between(moving));

export const earned = async (
  db: Client,
  org: Org,
  { to, fund, date, cents }: Omit<Moving, "from">,
) =>
  await posted(db, org, {
    ...between({ from: to, to, fund, date, cents }),
    lines: [
      line(to, fund, "debit", cents),
      line(await accountFor(db, org, "other_income"), fund, "credit", cents, {
        donor_restriction: "without_donor_restrictions",
      }),
    ],
  });

export type OnTheStatement = {
  text: string;
  date: string;
  cents: number;
  entry: string;
  ordinal: number;
};

type Paper = {
  closing: number;
  opening?: number | null;
  items?: JsonObject[];
  rows?: OnTheStatement[];
  offset?: number;
};

export async function onPaper(
  db: Client,
  { org, bank }: Pick<Desk, "org" | "bank">,
  { closing, opening = null, items = [], rows = [], offset = START }: Paper,
) {
  if (rows.length > 0) {
    await imported(
      db,
      { org, bank },
      rows.map(({ date, cents, text }) => bankRow(date, cents, text)),
    );
  }

  const id = await begun(db, org, bank, {
    end_date: lastDay(offset),
    closing_balance: closing,
    opening_balance: opening,
    opening_list: items,
  });

  for (const { text, entry, ordinal } of rows) {
    await match(db, org, id, [
      together([await bankId(db, org, id, text)], [{ entry, ordinal }]),
    ]);
  }

  return id;
}

export async function reconciled(
  db: Client,
  books: Pick<Desk, "org" | "bank">,
  paper: Paper,
) {
  const id = await onPaper(db, books, paper);
  await finish(db, books.org, id);

  return id;
}

export const matchedWithItem = async (
  db: Client,
  org: Org,
  id: string,
  { reference, entry }: { reference: string; entry: string },
) =>
  await match(db, org, id, [
    together([], [{ item: await itemId(db, org, id, reference) }, { entry }]),
  ]);
