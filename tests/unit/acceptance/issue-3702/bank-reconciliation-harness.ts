import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { z } from "zod";

import {
  finishedReconciliationRow,
  reconciliationListRows,
  reconciliationRow,
  reconciliationsRow,
} from "../../../../packages/api/src/admin/accounting/reconciliation-rows";
import {
  addAccount,
  admitted,
  bankRow,
} from "../issue-1086/bank-evidence-harness";
import type { BankRow } from "../issue-1086/bank-evidence-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import { asCaller } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { entryBooks, line, posted } from "./accounting-entries-harness";
import { month, opensIn } from "./accounting-periods-harness";
import { accountFor, addFund } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { rowsOf } from "./native-books-harness";
import {
  BANK,
  NET_ASSETS,
  carried,
  opened,
  openingOrg,
  rowsIn,
  saved,
} from "./openings-harness";

const ARGUMENTS = {
  read_bank_reconciliations: ["p_tenant_id", "p_legal_entity_id"],
  read_bank_reconciliation: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_reconciliation_id",
  ],
  read_bank_reconciliation_list: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_reconciliation_id",
    "p_list",
    "p_only_open",
    "p_amount",
    "p_from",
    "p_to",
    "p_offset",
    "p_limit",
  ],
  read_finished_bank_reconciliation: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_reconciliation_id",
    "p_sequence",
    "p_offset",
    "p_limit",
  ],
  link_bank_ledger: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_bank_account_id",
    "p_chart_entry_id",
    "p_reason",
    "p_expected_revision",
    "p_command_id",
    "p_correlation_id",
  ],
  save_bank_reconciliation: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_bank_account_id",
    "p_reconciliation_id",
    "p_statement",
    "p_expected_revision",
    "p_command_id",
    "p_correlation_id",
  ],
  change_bank_matches: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_reconciliation_id",
    "p_matches",
    "p_undo",
    "p_expected_revision",
    "p_command_id",
    "p_correlation_id",
  ],
  settle_bank_reconciliation: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_reconciliation_id",
    "p_action",
    "p_reason",
    "p_expected_revision",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

export type ReconciliationCall = keyof typeof ARGUMENTS;

export const RECONCILIATION_CALLS = [
  "read_bank_reconciliations",
  "read_bank_reconciliation",
  "read_bank_reconciliation_list",
  "read_finished_bank_reconciliation",
  "link_bank_ledger",
  "save_bank_reconciliation",
  "change_bank_matches",
  "settle_bank_reconciliation",
] as const satisfies readonly ReconciliationCall[];

export const RECONCILIATION_TABLES = [
  "private.bank_ledger_links",
  "private.bank_reconciliations",
  "private.bank_reconciliation_open_items",
  "private.bank_reconciliation_members",
  "private.bank_reconciliation_events",
] as const;

const isCall = (name: string): name is ReconciliationCall => name in ARGUMENTS;

export const reconciliationSql = (call: ReconciliationCall) =>
  `SELECT public.${call}(${ARGUMENTS[call]
    .map((argument, index) => `${argument} => $${index + 1}`)
    .join(", ")}) AS r`;

export const reconciliationParams = (
  call: ReconciliationCall,
  args: JsonObject,
) =>
  ARGUMENTS[call].map((argument) =>
    argument === "p_statement" || argument === "p_matches"
      ? JSON.stringify(args[argument])
      : (args[argument] ?? null),
  );

export async function callReconciliation(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  if (
    Object.keys(args).toSorted().join(",") !==
    [...ARGUMENTS[name]].toSorted().join(",")
  ) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  const answer = await asCaller(
    db,
    who,
    reconciliationSql(name),
    reconciliationParams(name, args),
  );

  return answer.ok
    ? { data: answer.rows[0]?.r ?? null, error: null }
    : {
        data: null,
        error: {
          code: answer.code ?? null,
          message: answer.message ?? null,
          hint: answer.hint ?? null,
          details: null,
        },
      };
}

const listName = z.enum(["bank", "books", "matches"]);

function rowReadFrom(name: ReconciliationCall, args: JsonObject) {
  if (name === "read_bank_reconciliation_list") {
    return reconciliationListRows[listName.parse(args.p_list)];
  }

  return {
    read_bank_reconciliations: reconciliationsRow,
    read_bank_reconciliation: reconciliationRow,
    read_finished_bank_reconciliation: finishedReconciliationRow,
    link_bank_ledger: null,
    save_bank_reconciliation: null,
    change_bank_matches: null,
    settle_bank_reconciliation: null,
  }[name];
}

export const send = async (
  db: Client,
  org: Org,
  name: ReconciliationCall,
  args: JsonObject,
  who = org.finance,
) => {
  const { data, error } = await callReconciliation(db, who, name, args);

  if (error) {
    throw new Error(`${error.code} ${error.message}`);
  }

  const answer = readRow(data);

  if (answer.outcome === "found") {
    const read = rowReadFrom(name, args)?.safeParse(answer);

    if (read && !read.success) {
      throw new Error(`The API can't read ${name}: ${read.error.message}`);
    }
  }

  return answer;
};

const scope = (org: Org) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
});

const ids = () => ({
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
});

export const day = (offset: number, date: number) =>
  `${month(offset).slice(0, 8)}${String(date).padStart(2, "0")}`;

export function lastDay(offset: number) {
  const next = new Date(`${month(offset + 1)}T00:00:00Z`);
  next.setUTCDate(0);

  return next.toISOString().slice(0, 10);
}

export const linking = (
  org: Org,
  bank: string,
  ledger: string | null,
  revision = 0,
  extra: JsonObject = {},
): JsonObject => ({
  ...scope(org),
  p_bank_account_id: bank,
  p_chart_entry_id: ledger,
  p_reason: "The bank's name is on the account.",
  p_expected_revision: revision,
  ...ids(),
  ...extra,
});

export type Statement = {
  end_date: string;
  closing_balance: number;
  opening_balance?: number | null;
  opening_list?: JsonObject[];
};

export const saving = (
  org: Org,
  bank: string,
  statement: Statement,
  work: { id: string; revision: number } | null = null,
  extra: JsonObject = {},
): JsonObject => ({
  ...scope(org),
  p_bank_account_id: bank,
  p_reconciliation_id: work?.id ?? null,
  p_statement: { opening_balance: null, opening_list: [], ...statement },
  p_expected_revision: work?.revision ?? 0,
  ...ids(),
  ...extra,
});

export const matching = (
  org: Org,
  work: { id: string; revision: number },
  matches: Json[],
  undo: string[] = [],
  extra: JsonObject = {},
): JsonObject => ({
  ...scope(org),
  p_reconciliation_id: work.id,
  p_matches: matches,
  p_undo: undo,
  p_expected_revision: work.revision,
  ...ids(),
  ...extra,
});

export const settling = (
  org: Org,
  work: { id: string; revision: number },
  action: "finish" | "reopen",
  extra: JsonObject = {},
): JsonObject => ({
  ...scope(org),
  p_reconciliation_id: work.id,
  p_action: action,
  p_reason:
    action === "reopen"
      ? "A payment was matched twice."
      : "Checked against the paper statement.",
  p_expected_revision: work.revision,
  ...ids(),
  ...extra,
});

export const overview = async (db: Client, org: Org, who = org.finance) =>
  await send(db, org, "read_bank_reconciliations", scope(org), who);

export const shown = async (
  db: Client,
  org: Org,
  id: string,
  who = org.finance,
) =>
  await send(
    db,
    org,
    "read_bank_reconciliation",
    { ...scope(org), p_reconciliation_id: id },
    who,
  );

export const listing = (
  org: Org,
  id: string,
  list: "bank" | "books" | "matches",
  extra: JsonObject = {},
): JsonObject => ({
  ...scope(org),
  p_reconciliation_id: id,
  p_list: list,
  p_only_open: false,
  p_amount: null,
  p_from: null,
  p_to: null,
  p_offset: 0,
  p_limit: 200,
  ...extra,
});

export const listed = async (
  db: Client,
  org: Org,
  id: string,
  list: "bank" | "books" | "matches",
  extra: JsonObject = {},
) =>
  rowsIn(
    (
      await send(
        db,
        org,
        "read_bank_reconciliation_list",
        listing(org, id, list, extra),
      )
    ).items,
  );

export const held = async (
  db: Client,
  org: Org,
  id: string,
  sequence: number,
  extra: JsonObject = {},
) =>
  await send(db, org, "read_finished_bank_reconciliation", {
    ...scope(org),
    p_reconciliation_id: id,
    p_sequence: sequence,
    p_offset: 0,
    p_limit: 200,
    ...extra,
  });

export async function workOf(db: Client, org: Org, id: string) {
  const { revision } = await shown(db, org, id);

  return { id, revision: readInteger(revision) };
}

export async function applied(
  db: Client,
  org: Org,
  name: ReconciliationCall,
  args: JsonObject,
) {
  const answer = await send(db, org, name, args);

  if (answer.outcome !== "applied") {
    throw new Error(`Expected ${name} to apply: ${JSON.stringify(answer)}`);
  }

  return answer;
}

export async function begun(
  db: Client,
  org: Org,
  bank: string,
  statement: Statement,
) {
  const answer = await applied(
    db,
    org,
    "save_bank_reconciliation",
    saving(org, bank, statement),
  );

  return readText(answer.reconciliation_id);
}

type BookSide = { entry: string; ordinal?: number } | { item: string };

export const together = (bank: string[], books: BookSide[]): JsonObject => ({
  bank,
  books: books.map((one) =>
    "item" in one
      ? { open_item_id: one.item }
      : { entry_id: one.entry, ordinal: one.ordinal ?? 1 },
  ),
});

export const match = async (
  db: Client,
  org: Org,
  id: string,
  matches: JsonObject[],
  undo: string[] = [],
) =>
  await send(
    db,
    org,
    "change_bank_matches",
    matching(org, await workOf(db, org, id), matches, undo),
  );

export const settle = async (
  db: Client,
  org: Org,
  id: string,
  action: "finish" | "reopen",
  extra: JsonObject = {},
) =>
  await send(
    db,
    org,
    "settle_bank_reconciliation",
    settling(org, await workOf(db, org, id), action, extra),
  );

export async function bankId(
  db: Client,
  org: Org,
  id: string,
  text: string,
): Promise<string> {
  const found = (await listed(db, org, id, "bank")).filter(
    (one) => one.description === text,
  );

  if (found.length !== 1) {
    throw new Error(`Expected one bank row for ${text}: ${found.length}`);
  }

  return readText(found[0]?.observation_id);
}

export async function itemId(
  db: Client,
  org: Org,
  id: string,
  reference: string,
) {
  const item = rowsIn((await shown(db, org, id)).opening_list).find(
    (one) => one.reference === reference,
  );

  return readText(item?.open_item_id);
}

export type Desk = {
  org: Org;
  general: string;
  relief: string;
  ledger: { id: string; accountRole: string };
  other: { id: string; accountRole: string };
  bank: string;
};

export const START = -3;

export async function deskOn(
  db: Client,
  org: Org,
  general: string,
  relief: string,
): Promise<Desk> {
  const ledger = await accountFor(db, org, "bank");
  const other = await accountFor(db, org, "expense");

  const bank = await addAccount(db, org, {
    p_label: `Checking ${randomUUID().replaceAll(/\d/gu, "x")}`,
  });

  await applied(db, org, "link_bank_ledger", linking(org, bank, ledger.id));

  return { org, general, relief, ledger, other, bank };
}

export async function desk(
  db: Client,
  { opening = [700_000, 300_000] }: { opening?: [number, number] } = {},
): Promise<Desk> {
  const { org, fund: general } = await openingOrg(db);
  const relief = await addFund(db, org);

  await saved(
    db,
    org,
    [
      carried(BANK, general, opening[0]),
      carried(NET_ASSETS, general, -opening[0]),
      carried(BANK, relief, opening[1]),
      carried(NET_ASSETS, relief, -opening[1]),
    ],
    { attested: true, answers: opensIn(month(START)) },
  );
  await opened(db, org);

  return await deskOn(db, org, general, relief);
}

export async function plainDesk(db: Client): Promise<Desk> {
  const { org, general, relief } = await entryBooks(db);

  return await deskOn(db, org, general, relief);
}

export const moving = (
  { ledger, other }: Pick<Desk, "ledger" | "other">,
  fund: string,
  date: string,
  cents: number,
  extra: JsonObject = {},
): JsonObject => ({
  entry_date: date,
  entry_kind: "ordinary",
  reason: "Moved money.",
  reference: null,
  correction: null,
  corrects_entry_id: null,
  lines: [
    line(ledger, fund, cents > 0 ? "debit" : "credit", Math.abs(cents)),
    line(other, fund, cents > 0 ? "credit" : "debit", Math.abs(cents)),
  ],
  ...extra,
});

export const moved = async (
  db: Client,
  books: Desk,
  fund: string,
  date: string,
  cents: number,
  extra: JsonObject = {},
) => await posted(db, books.org, moving(books, fund, date, cents, extra));

export const imported = async (
  db: Client,
  { org, bank }: Pick<Desk, "org" | "bank">,
  rows: BankRow[],
) => await admitted(db, org, { account: bank, rows });

export async function sample(db: Client) {
  const books = await desk(db);
  const { general, relief } = books;

  const entries = {
    first: await moved(db, books, general, day(-3, 3), 10_000),
    second: await moved(db, books, relief, day(-3, 3), 25_050),
    third: await moved(db, books, general, day(-3, 3), 4925),
    rent: await moved(db, books, general, day(-3, 10), -125_000, {
      reference: "CHK 503",
    }),
    late: await moved(db, books, general, day(-3, 27), -42_000, {
      reference: "CHK 504",
    }),
    twice: await moved(db, books, general, day(-3, 15), -8000),
    wrong: await moved(db, books, general, day(-3, 20), -7501),
  };

  await imported(db, books, [
    bankRow(day(-3, 5), 39_975, "Deposit of three gifts"),
    bankRow(day(-3, 7), -30_000, "Check 501"),
    bankRow(day(-3, 12), -125_000, "Rent", { reference: "CHK 503" }),
    bankRow(day(-3, 20), -7500, "Printing"),
    bankRow(day(-3, 28), -1500, "Monthly fee"),
  ]);

  return { books, entries };
}

export const FIRST: Statement = {
  end_date: lastDay(-3),
  closing_balance: 925_975,
  opening_balance: 1_050_000,
  opening_list: [
    { date: day(-4, 25), reference: "Check 501", amount: -30_000 },
    { date: day(-4, 27), reference: "Check 502", amount: -20_000 },
  ],
};

export const sharesOf = (figures: unknown) =>
  Object.fromEntries(
    rowsIn(readRow(figures).funds).map((one) => [
      readText(one.fund_id),
      readInteger(one.amount),
    ]),
  );

export async function kept(db: Client, tenant: string) {
  const counts: number[] = [];

  for (const table of RECONCILIATION_TABLES) {
    counts.push((await rowsOf(db, table, [tenant])).length);
  }

  return counts;
}
