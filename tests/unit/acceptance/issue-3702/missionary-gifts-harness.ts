import { readFileSync } from "node:fs";

import { toJsonObject } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import {
  INTENTS,
  LINES,
  UNITS,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  EVIDENCE,
  RELEASES,
  RELEASE_GIFTS,
  keptBooks,
  listOf,
  release,
  releasing,
  reviewOf,
} from "../issue-1041/accounting-release-harness";
import {
  activate,
  addFund,
  addMissionary,
  assign,
} from "../issue-1055/fund-mapping-harness";
import type { MappedOrg } from "../issue-1055/fund-mapping-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { attempt, role } from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, LINES as ENTRY_LINES } from "./accounting-entries-harness";
import { PLAIN, RESTRICTED, decide } from "./donor-terms-harness";
import { POSTING_MIGRATION } from "./posted-gifts-harness";

export const MISSIONARY_MIGRATION =
  "20270357366140_al3702_missionary_gifts.sql";

export const DISPUTE_FUND_MIGRATION =
  "20270357366770_al3702_dispute_program_fund.sql";

export const LOCKS_MIGRATION =
  "20270357366771_al3702_books_locks_and_speed.sql";

export const NO_WORDS_TO_A_FUND = "no_words_saved";

export const NO_WORDS_TO_MISSIONARIES = "missionary:no_words_saved";

export interface Mission {
  org: Books;
  program: string;
  ada: string;
  ben: string;
}

const terms = (choices: typeof PLAIN | typeof RESTRICTED) => ({
  p_donor_restriction: choices.donor_restriction,
  p_support_condition: choices.support_condition,
  p_held_as: choices.held_as,
});

export async function decided(
  db: Client,
  org: Books,
  fund: string,
  key: string,
  extra: JsonObject = {},
) {
  const { data, error } = await decide(db, org, { fund, key }, extra);

  if (error || readRow(data).outcome !== "applied") {
    throw new Error(`Expected a decision: ${JSON.stringify(data ?? error)}`);
  }
}

export async function assigned(
  db: Client,
  org: MappedOrg,
  changes: Record<string, string | null>,
) {
  const { data, error } = await activate(
    db,
    org,
    Object.entries(changes).map(([missionary, fund]) =>
      assign(missionary, fund),
    ),
  );

  if (error || readRow(data).outcome !== "applied") {
    throw new Error(`Expected a mapping: ${JSON.stringify(data ?? error)}`);
  }
}

export async function missionBooks(db: Client): Promise<Mission> {
  const org = await keptBooks(db);
  const program = await addFund(db, org, "Field work in Asia");
  const ada = await addMissionary(db, org, "Ada Field");
  const ben = await addMissionary(db, org, "Ben Field");
  await assigned(db, org, { [ada]: program, [ben]: program });

  return { org, program, ada, ben };
}

export async function settleTerms(db: Client, { org, program }: Mission) {
  await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, terms(PLAIN));
  await decided(db, org, program, NO_WORDS_TO_MISSIONARIES, terms(RESTRICTED));
}

export const statesOf = async (db: Client, org: Books) =>
  listOf((await reviewOf(db, org)).gifts).map(({ state, reason }) => [
    state,
    reason,
  ]);

const bookedLines = (from: string) => `
  SELECT l.account_role AS role, l.fund_id AS fund, l.debit_amount::int AS debit,
         l.credit_amount::int AS credit, l.donor_restriction AS restriction,
         l.missionary_id AS missionary
    FROM ${from} AS l`;

const inFull = (row: JsonObject) => [
  readText(row.role),
  row.fund,
  row.debit === null ? "credit" : "debit",
  row.debit ?? row.credit,
  row.restriction,
  row.missionary,
];

export async function entryLinesOf(db: Client, gift: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `${bookedLines(ENTRY_LINES)}
           JOIN ${ENTRIES} AS e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
           JOIN ${INTENTS} AS i ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
          WHERE i.posted_gift_id = $1 ORDER BY l.ordinal`,
        [gift],
      )
    ).rows,
  ).map((row) => inFull(toJsonObject(row)));
}

export async function effectLinesOf(db: Client, gift: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `${bookedLines(LINES)}
           JOIN ${INTENTS} AS i ON i.tenant_id = l.tenant_id AND i.id = l.posting_intent_id
          WHERE i.posted_gift_id = $1 ORDER BY l.ordinal`,
        [gift],
      )
    ).rows,
  ).map((row) => inFull(toJsonObject(row)));
}

const GIVING = [
  "public.posted_gifts",
  "public.posted_gift_lines",
  "public.posted_gift_entries",
  "public.posted_gift_successors",
  "public.posted_gift_effective_lines",
  "public.gift_receipt_facts",
  "public.staged_gifts",
  "public.donations",
  "public.funds",
  "public.missionaries",
] as const;

export async function givingOf(db: Client, tenant: string) {
  await role(db, null);
  const seen: [string, JsonObject[]][] = [];

  for (const table of GIVING) {
    const { rows } = await db.query(
      `SELECT to_jsonb(t) AS r FROM ${table} AS t WHERE t.tenant_id = $1 ORDER BY to_jsonb(t)::text`,
      [tenant],
    );

    seen.push([table, readRows(rows).map((row) => toJsonObject(row))]);
  }

  return seen;
}

export async function balanceOf(db: Client, missionary: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT COALESCE(sum(effective_amount_cents), 0)::int AS cents
       FROM public.posted_gift_effective_lines WHERE missionary_id = $1`,
    [missionary],
  );

  return readRow(rows[0]).cents;
}

export async function underSecondRules<Answer>(
  db: Client,
  run: () => Promise<Answer>,
) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT pg_get_functiondef('private.accounting_policy_content(text, integer, jsonb)'::regprocedure) AS source",
  );

  const [second] =
    /CREATE OR REPLACE FUNCTION private\.accounting_policy_content\(.*?\n\$\$;/su.exec(
      readFileSync(
        new URL(
          `../../../../supabase/migrations/${POSTING_MIGRATION}`,
          import.meta.url,
        ),
        "utf-8",
      ),
    ) ?? [];

  if (!second) {
    throw new Error("Expected the second rules");
  }

  await db.query(second);
  const answer = await run();
  await role(db, null);
  await db.query(readText(readRow(rows[0]).source));

  return answer;
}

export const GRAPH = [
  INTENTS,
  LINES,
  UNITS,
  RELEASES,
  RELEASE_GIFTS,
  EVIDENCE,
  ENTRIES,
  ENTRY_LINES,
] as const;

type Table = (typeof GRAPH)[number];

export type Graph = Record<Table, JsonObject[]>;

export function graphFrom(text: string): Graph {
  const read: unknown = JSON.parse(text);
  const tables = readRow(read);

  const rowsOf = (table: Table) =>
    listOf(tables[table]).map((row) => toJsonObject(row));

  return {
    [INTENTS]: rowsOf(INTENTS),
    [LINES]: rowsOf(LINES),
    [UNITS]: rowsOf(UNITS),
    [RELEASES]: rowsOf(RELEASES),
    [RELEASE_GIFTS]: rowsOf(RELEASE_GIFTS),
    [EVIDENCE]: rowsOf(EVIDENCE),
    [ENTRIES]: rowsOf(ENTRIES),
    [ENTRY_LINES]: rowsOf(ENTRY_LINES),
  };
}

export async function wholeRelease(db: Client, org: Books): Promise<Graph> {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");
  await db.query("SAVEPOINT before_release");

  const answer = await release(
    db,
    org,
    releasing(org, await reviewOf(db, org)),
  );

  if (!("outcome" in answer) || answer.outcome !== "applied") {
    throw new Error(`Expected a release: ${JSON.stringify(answer)}`);
  }

  await role(db, null);

  const rowsOf = async (table: Table) =>
    readRows(
      (
        await db.query(
          `SELECT to_jsonb(t) AS r FROM ${table} AS t WHERE tenant_id = $1`,
          [org.tenant],
        )
      ).rows,
    ).map(({ r }) => toJsonObject(readRow(r)));

  const graph: Graph = {
    [INTENTS]: await rowsOf(INTENTS),
    [LINES]: await rowsOf(LINES),
    [UNITS]: await rowsOf(UNITS),
    [RELEASES]: await rowsOf(RELEASES),
    [RELEASE_GIFTS]: await rowsOf(RELEASE_GIFTS),
    [EVIDENCE]: await rowsOf(EVIDENCE),
    [ENTRIES]: await rowsOf(ENTRIES),
    [ENTRY_LINES]: await rowsOf(ENTRY_LINES),
  };

  await db.query("ROLLBACK TO SAVEPOINT before_release");

  return graph;
}

const PAYOUT_TABLES = [
  "private.accounting_payout_sources",
  "private.accounting_payout_balances",
  "private.accounting_payout_counted",
] as const;

export async function commitOf(
  db: Client,
  graph: Graph,
  payouts: Partial<Record<(typeof PAYOUT_TABLES)[number], JsonObject[]>> = {},
) {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL DEFERRED");

  const rows = { ...graph, ...payouts };

  for (const table of [...GRAPH, ...PAYOUT_TABLES]) {
    if (rows[table] === undefined) {
      continue;
    }

    const planted = await attempt(
      db,
      `INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`,
      [JSON.stringify(rows[table])],
    );

    if (!planted.ok) {
      return planted.message;
    }
  }

  const done = await attempt(db, "SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");

  return done.ok ? "committed" : done.message;
}
