import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import { bankRow } from "../issue-1086/bank-evidence-harness";
import type { BankRow } from "../issue-1086/bank-evidence-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  bankId,
  begun,
  day,
  imported,
  lastDay,
  match,
  moved,
  settle,
  together,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import type { Org } from "./chart-of-accounts-harness";
import { CONFIRMED, NO_CARDS, findingOf, viewOf } from "./hard-close-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { rowsIn } from "./openings-harness";
import { behindTheGuards } from "./restore-check-harness";

export const EXCEPTIONS = "private.bank_evidence_exceptions";

export const OPENED_WITH = 1_000_000;

const ARGUMENTS = {
  read_bank_evidence_changes: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_reconciliation_id",
  ],
  accept_bank_evidence_change: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_reconciliation_id",
    "p_expected_revision",
    "p_changes_sha256",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

type EvidenceCall = keyof typeof ARGUMENTS;

export const EVIDENCE_CALLS = [
  "read_bank_evidence_changes",
  "accept_bank_evidence_change",
] as const satisfies readonly EvidenceCall[];

const isEvidenceCall = (name: string): name is EvidenceCall =>
  name in ARGUMENTS;

export const evidenceSql = (call: EvidenceCall) =>
  `SELECT public.${call}(${ARGUMENTS[call]
    .map((argument, index) => `${argument} => $${index + 1}`)
    .join(", ")}) AS r`;

export const evidenceParams = (call: EvidenceCall, args: JsonObject) =>
  ARGUMENTS[call].map((argument) => args[argument] ?? null);

export async function callEvidence(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isEvidenceCall(name)) {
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
    evidenceSql(name),
    evidenceParams(name, args),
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

const answered = async (
  db: Client,
  who: Staff,
  name: EvidenceCall,
  args: JsonObject,
) => {
  const { data, error } = await callEvidence(db, who, name, args);

  return error ? { error: error.code } : readRow(data);
};

export const changesOf = async (
  db: Client,
  org: Org,
  id: string,
  who = org.finance,
) =>
  readRow(
    await answered(db, who, "read_bank_evidence_changes", {
      p_tenant_id: org.tenant,
      p_legal_entity_id: org.entity,
      p_reconciliation_id: id,
    }),
  );

export const accepting = async (
  db: Client,
  org: Org,
  id: string,
  extra: JsonObject = {},
): Promise<JsonObject> => {
  const seen = await changesOf(db, org, id);

  return {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_reconciliation_id: id,
    p_expected_revision: readInteger(seen.revision),
    p_changes_sha256: readText(seen.changes_sha256),
    p_reason: "The bank only changed the wording of this line.",
    p_command_id: randomUUID(),
    p_correlation_id: randomUUID(),
    ...extra,
  };
};

export const sendAcceptance = async (
  db: Client,
  org: Org,
  args: JsonObject,
  who = org.finance,
) => await answered(db, who, "accept_bank_evidence_change", args);

export const accept = async (
  db: Client,
  org: Org,
  id: string,
  extra: JsonObject = {},
  who = org.finance,
) => await sendAcceptance(db, org, await accepting(db, org, id, extra), who);

export const BANK_CODE = "bank_accounts";

export const YEAR_CODE = "bank_accounts_at_year_end";

export async function bankFinding(
  db: Client,
  org: Org,
  start: string,
  code = BANK_CODE,
) {
  const { state, found, amount, items } = await findingOf(db, org, start, code);

  return {
    state,
    found,
    amount,
    items: rowsIn(items).map(({ kind: _, ...item }) => item),
  };
}

export async function banksIn(db: Client, org: Org, start: string) {
  return rowsIn((await viewOf(db, org, start)).bank_accounts);
}

export const withExceptions = (
  ...exceptions: { account_id: string; reason: string }[]
) => ({
  p_attestation: {
    confirmed: CONFIRMED,
    cards: [],
    cards_text: NO_CARDS,
    exceptions,
  },
});

export const because = (
  { ledger }: Pick<Desk, "ledger">,
  reason = "The bank owes us an answer about one line.",
) => ({ account_id: ledger.id, reason });

export async function yearEndsWith(db: Client, org: Org, start: string) {
  const next = (Number(start.slice(5, 7)) % 12) + 1;
  await role(db, null);
  await db.query(
    "ALTER TABLE private.accounting_native_preparations DROP CONSTRAINT accounting_native_preparations_opening_check",
  );

  await behindTheGuards(
    db,
    ["private.accounting_native_preparations"],
    `UPDATE private.accounting_native_preparations SET fiscal_year_first_month = $2
      WHERE tenant_id = $1`,
    [org.tenant, next],
  );
}

export const allowAtYearEnd = async (
  db: Client,
  org: Org,
  cents: number | "none",
) =>
  await confirmNativePolicy(db, org, {
    opening_restriction_evidence: "accountant_schedule",
    year_end_exception: cents,
  });

export async function begunMonth(
  db: Client,
  books: Desk,
  offset: number,
  closing: number,
  rows: BankRow[] = [],
) {
  if (rows.length > 0) {
    await imported(db, books, rows);
  }

  return await begun(db, books.org, books.bank, {
    end_date: lastDay(offset),
    closing_balance: closing,
    opening_balance: offset === -3 ? OPENED_WITH : null,
  });
}

export async function finish(db: Client, org: Org, id: string) {
  const answer = await settle(db, org, id, "finish");

  if (answer.outcome !== "applied") {
    throw new Error("Expected it to finish");
  }
}

export async function reconciledWith(
  db: Client,
  books: Desk,
  offset: number,
  before: number,
  { entry, cents }: { entry: string; cents: number },
) {
  const text = `Gift of month ${offset}`;

  const id = await begunMonth(db, books, offset, before + cents, [
    bankRow(day(offset, 11), cents, text),
  ]);

  await match(db, books.org, id, [
    together([await bankId(db, books.org, id, text)], [{ entry }]),
  ]);

  await finish(db, books.org, id);

  return { id, entry, text, after: before + cents };
}

export const finishedMonth = async (
  db: Client,
  books: Desk,
  offset: number,
  before: number,
  cents = 6592,
) =>
  await reconciledWith(db, books, offset, before, {
    entry: await moved(db, books, books.general, day(offset, 10), cents),
    cents,
  });

export async function acceptedRows(
  db: Client,
  { tenant }: Pick<Org, "tenant">,
) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT count(*)::int AS accepted FROM ${EXCEPTIONS} WHERE tenant_id = $1`,
    [tenant],
  );

  return readInteger(readRow(rows[0]).accepted);
}
