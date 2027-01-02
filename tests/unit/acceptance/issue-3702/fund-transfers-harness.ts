import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import { readRow, readText } from "../issue-2681/postgres-result";
import { asCaller } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import type { Org } from "./chart-of-accounts-harness";
import { runWithProof } from "./native-books-harness";
import { settleAll } from "./restrictions-harness";
import type { Restriction } from "./restrictions-harness";

const ARGUMENTS = {
  read_fund_loans: ["p_tenant_id", "p_legal_entity_id"],
  record_opening_fund_loan: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_opening_entry_id",
    "p_lender_id",
    "p_borrower_id",
    "p_amount",
    "p_command_id",
    "p_correlation_id",
  ],
  preview_fund_transfer: ["p_tenant_id", "p_legal_entity_id", "p_transfer"],
  post_fund_transfer: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_transfer",
    "p_preview_sha256",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

type TransferCall = keyof typeof ARGUMENTS;

const transferSql = (call: TransferCall) =>
  `SELECT public.${call}(${ARGUMENTS[call]
    .map((argument, index) => `${argument} => $${index + 1}`)
    .join(", ")}) AS r`;

const transferParams = (call: TransferCall, args: JsonObject) =>
  ARGUMENTS[call].map((argument) =>
    argument === "p_transfer"
      ? JSON.stringify(args[argument])
      : (args[argument] ?? null),
  );

const isTransferCall = (name: string): name is TransferCall =>
  name in ARGUMENTS;

export async function askTransfers(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
  proof: "fresh" | "missing" | "old" = "fresh",
) {
  if (!isTransferCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  if (
    Object.keys(args).toSorted().join(",") !==
    [...ARGUMENTS[name]].toSorted().join(",")
  ) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  const sql = transferSql(name);
  const params = transferParams(name, args);

  const answer =
    proof === "fresh"
      ? await asCaller(db, who, sql, params)
      : await runWithProof(db, who, proof, sql, params);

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

async function callTransfers(
  db: Client,
  call: TransferCall,
  args: JsonObject,
  who: Staff,
) {
  const { data, error } = await askTransfers(db, who, call, args);

  if (error) {
    throw new Error(`Accounting request failed (${error.code})`);
  }

  return readRow(data);
}

export const transferOf = (
  { bank }: { bank: { id: string } },
  from: { fund: string; key: string | null },
  to: string,
  cents: number,
  extra: JsonObject = {},
): JsonObject => ({
  entry_date: month(0),
  entry_kind: "ordinary",
  reason: "Both funds ask for the same work.",
  reference: null,
  account_id: bank.id,
  from_fund_id: from.fund,
  to_fund_id: to,
  restriction_key: from.key,
  amount: cents,
  same_terms: from.key !== null,
  ...extra,
});

export const free = (fund: string) => ({ fund, key: null });

export const movedKey = ({ fund, key }: Restriction) => `fund:${fund}:${key}`;

const scope = (org: Pick<Org, "tenant" | "entity">) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
});

export const previewTransfer = async (
  db: Client,
  org: Org,
  transfer: Json,
  who = org.finance,
) =>
  await callTransfers(
    db,
    "preview_fund_transfer",
    { ...scope(org), p_transfer: transfer },
    who,
  );

export const transferring = async (
  db: Client,
  org: Org,
  transfer: Json,
  extra: JsonObject = {},
): Promise<JsonObject> => ({
  ...scope(org),
  p_transfer: transfer,
  p_preview_sha256: readText(
    (await previewTransfer(db, org, transfer)).preview_sha256,
  ),
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...extra,
});

export const sendTransfer = async (
  db: Client,
  org: Org,
  args: JsonObject,
  who = org.finance,
) => await callTransfers(db, "post_fund_transfer", args, who);

export async function moved(db: Client, org: Org, transfer: Json) {
  const answer = await sendTransfer(
    db,
    org,
    await transferring(db, org, transfer),
  );

  if (answer.outcome !== "applied") {
    throw new Error("Expected the transfer to post");
  }

  await settleAll(db);

  return readText(answer.entry_id);
}
