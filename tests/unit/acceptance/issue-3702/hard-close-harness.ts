import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { asCaller, attempt, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { CLOSES, softClose } from "./accounting-periods-harness";
import { filesFrom } from "./books-files";
import type { Org } from "./chart-of-accounts-harness";
import { rowsIn } from "./openings-harness";

export const HARD_CLOSE_MIGRATION = "20270357366908_al3702_hard_close.sql";

export const YEAR_END_MIGRATION = "20270357366909_al3702_year_end_close.sql";

export const BANK_ACCOUNTS_MIGRATION =
  "20270357366934_al3702_bank_accounts_at_close.sql";

export const CLOSE_MIGRATIONS = filesFrom(HARD_CLOSE_MIGRATION);

const ARGUMENTS = {
  read_accounting_close: ["p_tenant_id", "p_legal_entity_id", "p_period_start"],
  hard_close_accounting_period: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_period_start",
    "p_expected_revision",
    "p_view_sha256",
    "p_attestation",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

type CloseCall = keyof typeof ARGUMENTS;

export const CLOSE_CALLS = [
  "read_accounting_close",
  "hard_close_accounting_period",
] as const satisfies readonly CloseCall[];

const isCloseCall = (name: string): name is CloseCall => name in ARGUMENTS;

export const closeSql = (call: CloseCall) =>
  `SELECT public.${call}(${ARGUMENTS[call]
    .map((argument, index) => `${argument} => $${index + 1}`)
    .join(", ")}) AS r`;

export const closeParams = (call: CloseCall, args: JsonObject) =>
  ARGUMENTS[call].map((argument) =>
    argument === "p_attestation"
      ? JSON.stringify(args[argument])
      : (args[argument] ?? null),
  );

export async function callClose(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isCloseCall(name)) {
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
    closeSql(name),
    closeParams(name, args),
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

type Place = Pick<Org, "tenant" | "entity" | "finance">;

export async function rowsRead(db: Client, tables: string[]) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT COALESCE(sum(seq_tup_read + idx_tup_fetch), 0)::bigint AS visited
       FROM pg_stat_xact_user_tables
      WHERE relid = ANY($1::regclass[])`,
    [tables],
  );

  return Number(readRow(rows[0]).visited);
}

export async function readClose(
  db: Client,
  org: Place,
  start: string,
  who = org.finance,
) {
  const { data, error } = await callClose(db, who, "read_accounting_close", {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_period_start: start,
  });

  if (error) {
    throw new Error(`Accounting request failed (${error.code})`);
  }

  return readRow(data);
}

export const viewOf = async (db: Client, org: Place, start: string) =>
  readRow((await readClose(db, org, start)).view);

export async function findingsOf(db: Client, org: Place, start: string) {
  return rowsIn((await viewOf(db, org, start)).findings);
}

export async function findingOf(
  db: Client,
  org: Place,
  start: string,
  code: string,
) {
  const finding = (await findingsOf(db, org, start)).find(
    (one) => one.code === code,
  );

  if (!finding) {
    throw new Error(`Expected an answer for ${code}`);
  }

  return finding;
}

export const notClear = async (db: Client, org: Place, start: string) =>
  (await findingsOf(db, org, start))
    .filter(({ state }) => state !== "clear")
    .map(({ code }) => readText(code));

export const NO_CARDS = "We have no organization cards.";

export const CONFIRMED = [
  "pay_runs",
  "statements",
  "assets_in_service",
  "outside_systems",
  "promise_payments",
  "cards",
];

export const closing = async (
  db: Client,
  org: Place,
  start: string,
  extra: JsonObject = {},
  who = org.finance,
): Promise<JsonObject> => {
  const seen = await readClose(db, org, start, who);

  return {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_period_start: start,
    p_expected_revision: readInteger(readRow(seen.view).revision),
    p_view_sha256: readText(seen.view_sha256),
    p_attestation: { confirmed: CONFIRMED, cards: [], cards_text: NO_CARDS },
    p_reason: "I compared the month with the bank and the pay runs.",
    p_command_id: randomUUID(),
    p_correlation_id: randomUUID(),
    ...extra,
  };
};

export async function sendClose(
  db: Client,
  org: Place,
  args: JsonObject,
  who = org.finance,
) {
  const { data, error } = await callClose(
    db,
    who,
    "hard_close_accounting_period",
    args,
  );

  return error ? { error: error.code } : readRow(data);
}

export async function settleClose(db: Client) {
  await role(db, null);
  await db.query(
    "SET CONSTRAINTS private.accounting_closes_complete, private.accounting_period_changes_close_recorded IMMEDIATE",
  );
  await db.query("SET CONSTRAINTS ALL DEFERRED");
}

export const tryToClose = async (
  db: Client,
  org: Place,
  start: string,
  extra: JsonObject = {},
  who = org.finance,
) => await sendClose(db, org, await closing(db, org, start, extra, who), who);

export async function closed(
  db: Client,
  org: Place,
  start: string,
  who = org.finance,
) {
  const answer = await tryToClose(db, org, start, {}, who);

  if (!("outcome" in answer) || answer.outcome !== "applied") {
    throw new Error("Expected the month to close");
  }

  await settleClose(db);

  return answer;
}

export async function closedForGood(db: Client, org: Org, ...starts: string[]) {
  for (const start of starts) {
    await softClose(db, org, start);
    await closed(db, org, start);
  }
}

export const unfinished = (...codes: string[]) => ({
  outcome: "refused",
  reason: "close_unfinished",
  codes,
});

export async function slotsNotBuilt(db: Client) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT p.proname AS name
       FROM pg_proc AS p
      WHERE p.pronamespace = 'private'::regnamespace
        AND p.proname IN (SELECT r.area FROM private.accounting_close_reasons() AS r)
        AND p.prosrc LIKE '%not_built%'
      ORDER BY 1`,
  );

  return readRows(rows).map(({ name }) => readText(name));
}

const BANK_SLOT = "close_bank_accounts";

const PAYOUT_SLOT = "close_payouts";

const NO_PAYOUTS = `
  CREATE OR REPLACE FUNCTION private.${PAYOUT_SLOT}(
    p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_month DATE,
    OUT state TEXT, OUT found BIGINT, OUT amount BIGINT, OUT items JSONB)
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
  AS $$ SELECT 'clear'::TEXT, 0::BIGINT, NULL::BIGINT, '[]'::JSONB $$`;

async function definitionOf(db: Client, slot: string) {
  const { rows } = await db.query(
    `SELECT pg_get_functiondef(p.oid) AS definition
       FROM pg_proc AS p
      WHERE p.pronamespace = 'private'::regnamespace AND p.proname = $1`,
    [slot],
  );

  return `${readText(readRow(rows[0]).definition)};`;
}

export async function fillSlots(db: Client, keep: string[] = []) {
  const payouts = await definitionOf(db, PAYOUT_SLOT);
  const bank = await definitionOf(db, BANK_SLOT);

  if (!keep.includes(PAYOUT_SLOT)) {
    await db.query(NO_PAYOUTS);
  }

  if (!keep.includes(BANK_SLOT)) {
    await db.query(
      bank.includes("'not_built'")
        ? NO_PAYOUTS.replace(PAYOUT_SLOT, BANK_SLOT)
        : bank.replaceAll("WHERE s.status <> 'reconciled'", "WHERE FALSE"),
    );
  }

  return `${payouts}\n${bank}`;
}

export async function recordsOf(db: Client, { tenant }: { tenant: string }) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT sequence::int, period_start::text, entry_count::int, entries_sha256, chain_sha256,
            content
       FROM ${CLOSES} WHERE tenant_id = $1 ORDER BY sequence`,
    [tenant],
  );

  return readRows(rows).map(({ content, ...row }) => ({
    ...row,
    entries_sha256: readText(row.entries_sha256),
    chain_sha256: readText(row.chain_sha256),
    content: readRow(JSON.parse(readText(content))),
  }));
}

export async function unprovenIn(
  db: Client,
  org: Pick<Org, "tenant" | "entity">,
) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT u.period_start::text AS month
       FROM private.accounting_books_state($1, $2) AS b,
            private.accounting_closes_unproven($1, $2, b.native_preparation) AS u`,
    [org.tenant, org.entity],
  );

  return readRows(rows).map(({ month: one }) => readText(one));
}

export async function askForTwo(
  db: Client,
  tenant: string,
  mode: "separation_of_duties" | "one_approver" | "no_approval_required",
  aboveCents: number | null = null,
) {
  await role(db, null);

  const answer = await attempt(
    db,
    `INSERT INTO public.contribution_approval_policies
       (tenant_id, ownership_mode, second_approver_amount_cents)
     VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id) DO UPDATE
       SET ownership_mode = $2, second_approver_amount_cents = $3`,
    [tenant, mode, aboveCents],
  );

  if (!answer.ok) {
    throw new Error("Expected an approval policy");
  }
}

export function picker(seed: number) {
  let state = seed;

  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;

    return state % below;
  };
}
