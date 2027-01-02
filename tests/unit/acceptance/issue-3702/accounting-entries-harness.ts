import { randomUUID } from "node:crypto";

import type { Database, Json, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";

import { createAccountingOperationsService } from "../../../../packages/api/src/admin/accounting/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import {
  addEntity,
  callerOf,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { asCaller, attempt, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { booksSince, month } from "./accounting-periods-harness";
import {
  accountFor,
  addFund,
  adding,
  asGuard,
  change,
} from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { rowsOf, sha256, startSetup } from "./native-books-harness";

export const ENTRIES = "private.accounting_entries";

export const LINES = "private.accounting_entry_lines";

export const SETTLE =
  "SET CONSTRAINTS private.accounting_entries_complete IMMEDIATE";

export const SETTLE_RESTRICTIONS =
  "SET CONSTRAINTS private.accounting_entries_restrictions IMMEDIATE";

const ARGUMENTS = {
  import_accounting_journals: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_request",
    "p_command_id",
    "p_correlation_id",
  ],
  read_accounting_entries: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_period_start",
    "p_fund_id",
    "p_chart_entry_id",
    "p_after_entry_id",
    "p_origin",
  ],
  read_accounting_entry: ["p_tenant_id", "p_legal_entity_id", "p_entry_id"],
  preview_accounting_entry: ["p_tenant_id", "p_legal_entity_id", "p_entry"],
  post_accounting_entry: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_entry",
    "p_preview_sha256",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

type EntryCall = keyof typeof ARGUMENTS;

export const ENTRY_CALLS = [
  "read_accounting_entries",
  "read_accounting_entry",
  "preview_accounting_entry",
  "post_accounting_entry",
] as const satisfies readonly EntryCall[];

const isEntryCall = (name: string): name is EntryCall => name in ARGUMENTS;

export async function callEntries(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isEntryCall(name)) {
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
    `SELECT public.${name}(${ARGUMENTS[name]
      .map((argument, index) => `${argument} => $${index + 1}`)
      .join(", ")}) AS r`,
    ARGUMENTS[name].map((argument) =>
      argument === "p_entry" || argument === "p_request"
        ? JSON.stringify(args[argument])
        : (args[argument] ?? null),
    ),
  );

  return answer.ok
    ? { data: answer.rows[0]?.r ?? null, error: null }
    : {
        data: null,
        error: {
          code: answer.code ?? null,
          message: answer.message ?? null,
          hint: answer.hint ?? null,
          details: answer.detail ?? null,
        },
      };
}

export function entriesServiceFor(db: Client, who: Staff) {
  return createAccountingOperationsService(
    { tenantId: who.tenant, correlationId: randomUUID() },
    createClient<Database>("http://database.test", "fixture", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: {
          "x-asym-tenant": who.tenant,
          "x-asym-assignment": who.assignment,
        },
        fetch: rpcFetch(
          callerOf(who, "finance"),
          async (name, args) => await callEntries(db, who, name, args),
        ),
      },
    }),
  );
}

export async function entryBooks(db: Client, started?: Org) {
  const org = await booksSince(db, 4, started);
  const general = await addFund(db, org);
  const relief = await addFund(db, org);
  const bank = await accountFor(db, org, "bank");
  const expense = await accountFor(db, org, "expense");
  await change(db, org, adding(org));

  return { org, general, relief, bank, expense };
}

export type Books = Awaited<ReturnType<typeof entryBooks>>;

export async function neighbourBooks(db: Client, { org }: Books) {
  const entity = await addEntity(db, org.tenant);
  await grantAllEntities(db, org.finance);
  await startSetup(db, org.tenant, entity, org.finance);

  return await entryBooks(db, { ...org, entity });
}

const EXPENSES = new Set(["expense", "processor_fee", "dispute_fee"]);

const AT_HOME = {
  expense_function: "program",
  activity_region: "united_states",
};

const NO_EXPENSE = { expense_function: null, activity_region: null };

const answersOf = (accountRole = "bank") =>
  EXPENSES.has(accountRole) ? AT_HOME : NO_EXPENSE;

export const line = (
  account: { id: string; accountRole?: string },
  fund: string,
  side: "debit" | "credit",
  cents: Json,
  extra: JsonObject = {},
): JsonObject => ({
  account_id: account.id,
  fund_id: fund,
  [`${side}_amount`]: cents,
  ...answersOf(account.accountRole),
  ...extra,
});

export const spending = (
  { bank, expense }: Pick<Books, "bank" | "expense">,
  fund: string,
  cents = 12_500,
) => [line(expense, fund, "debit", cents), line(bank, fund, "credit", cents)];

export const LAST = month(-1);

export const entryOf = (
  books: Pick<Books, "bank" | "expense"> & { general: string },
  extra: JsonObject = {},
): JsonObject => ({
  entry_date: LAST,
  entry_kind: "ordinary",
  reason: "Rent for the office.",
  reference: "INV-204",
  correction: null,
  corrects_entry_id: null,
  lines: spending(books, books.general),
  ...extra,
});

export const reversing = (id: string, extra: JsonObject = {}): JsonObject => ({
  entry_date: LAST,
  entry_kind: "ordinary",
  reason: "Booked twice by mistake.",
  reference: null,
  correction: "reversal",
  corrects_entry_id: id,
  ...extra,
});

export const preview = async (
  db: Client,
  org: Org,
  entry: Json,
  who = org.finance,
) =>
  await callEntries(db, who, "preview_accounting_entry", {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_entry: entry,
  });

export const previewed = async (
  db: Client,
  org: Org,
  entry: Json,
  who = org.finance,
) => readRow((await preview(db, org, entry, who)).data);

export const posting = async (
  db: Client,
  org: Org,
  entry: Json,
  extra: JsonObject = {},
  who = org.finance,
): Promise<JsonObject> => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_entry: entry,
  p_preview_sha256:
    "p_preview_sha256" in extra
      ? null
      : readText((await previewed(db, org, entry, who)).preview_sha256),
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...extra,
});

export const send = async (
  db: Client,
  org: Org,
  args: JsonObject,
  who = org.finance,
) => (await callEntries(db, who, "post_accounting_entry", args)).data;

export const post = async (
  db: Client,
  org: Org,
  entry: Json,
  who = org.finance,
) => await send(db, org, await posting(db, org, entry, {}, who), who);

export async function posted(
  db: Client,
  org: Org,
  entry: Json,
  who = org.finance,
) {
  const answer = readRow(await post(db, org, entry, who));

  if (answer.outcome !== "applied") {
    throw new Error(`Expected the entry to post: ${JSON.stringify(answer)}`);
  }

  await role(db, null);
  await db.query(SETTLE);

  const { rowCount } = await db.query(
    "SELECT 1 FROM pg_constraint WHERE conname = 'accounting_entries_restrictions'",
  );

  if (rowCount === 1) {
    await db.query(SETTLE_RESTRICTIONS);
  }

  await db.query("SET CONSTRAINTS ALL DEFERRED");

  return readText(answer.entry_id);
}

export const listEntries = async (
  db: Client,
  org: Org,
  extra: JsonObject = {},
  who = org.finance,
) =>
  readRow(
    (
      await callEntries(db, who, "read_accounting_entries", {
        p_tenant_id: org.tenant,
        p_legal_entity_id: org.entity,
        p_period_start: null,
        p_fund_id: null,
        p_chart_entry_id: null,
        p_after_entry_id: null,
        p_origin: null,
        ...extra,
      })
    ).data,
  );

export async function idsOf(db: Client, org: Org, extra: JsonObject = {}) {
  const { entries } = await listEntries(db, org, extra);

  if (!Array.isArray(entries)) {
    throw new TypeError("Expected the entries");
  }

  return readRows(entries).map((one) => readText(one.entry_id));
}

export const readEntry = async (
  db: Client,
  org: Org,
  id: string,
  who = org.finance,
) =>
  readRow(
    (
      await callEntries(db, who, "read_accounting_entry", {
        p_tenant_id: org.tenant,
        p_legal_entity_id: org.entity,
        p_entry_id: id,
      })
    ).data,
  );

export async function stored(db: Client, org: Pick<Org, "tenant">) {
  return {
    entries: (await rowsOf(db, ENTRIES, [org.tenant])).length,
    lines: (await rowsOf(db, LINES, [org.tenant])).length,
  };
}

export type PlantedLine = {
  account: { id: string; accountRole: string };
  fund: string;
  missionary?: string;
  debit?: number;
  credit?: number;
  restriction?: string;
  accountRole?: string;
  purpose?: string | null;
  region?: string | null;
  key?: string | null;
  evidence?: { entry?: string; ordinal?: number; on?: string };
};

export const ITSELF = "itself";

type Planted = {
  origin?: string;
  kind?: string;
  date?: string;
  preparation?: number;
  amount?: number;
  correction?: string | null;
  corrects?: string | null;
  lines: PlantedLine[];
  text?: (content: string) => string;
  digest?: string;
  extraLines?: PlantedLine[];
  seal?: string | null;
};

export const plantedSpending = (
  { bank, expense }: Pick<Books, "bank" | "expense">,
  fund: string,
  cents = 12_500,
): [PlantedLine, PlantedLine] => [
  {
    account: expense,
    fund,
    debit: cents,
    restriction: "without_donor_restrictions",
  },
  { account: bank, fund, credit: cents },
];

const keyOf = ({ key, restriction }: PlantedLine) =>
  key === undefined && restriction === "with_donor_restrictions"
    ? "no_words_saved"
    : (key ?? null);

const evidenceOf = (one: PlantedLine, accountRole: string) =>
  one.evidence ??
  (accountRole === "release_from_restriction" && keyOf(one) !== null
    ? { on: "2020-01-31" }
    : {});

const plantedRow = (one: PlantedLine, index: number) => {
  const accountRole = one.accountRole ?? one.account.accountRole;
  const answers = answersOf(accountRole);
  const evidence = evidenceOf(one, accountRole);

  return {
    ordinal: index + 1,
    account_id: one.account.id,
    account_role: accountRole,
    debit_amount: one.debit ?? null,
    credit_amount: one.credit ?? null,
    fund_id: one.fund,
    missionary_id: one.missionary ?? null,
    donor_restriction: one.restriction ?? "not_applicable",
    expense_function:
      one.purpose === undefined ? answers.expense_function : one.purpose,
    activity_region:
      one.region === undefined ? answers.activity_region : one.region,
    restriction_key: keyOf(one),
    evidence_entry_id: evidence.entry ?? null,
    evidence_ordinal: evidence.ordinal ?? null,
    evidence_on: evidence.on ?? null,
  };
};

export async function plantLines(
  db: Client,
  tenant: string,
  entry: string,
  lines: PlantedLine[],
  first = 0,
) {
  return await attempt(
    db,
    `INSERT INTO ${LINES}
       (tenant_id, entry_id, ordinal, account_id, account_role, debit_amount, credit_amount,
        fund_id, missionary_id, donor_restriction, expense_function, activity_region,
        restriction_key, evidence_entry_id, evidence_ordinal, evidence_on)
     SELECT $1, $2, l.ordinal, l.account_id, l.account_role, l.debit_amount, l.credit_amount,
            l.fund_id, l.missionary_id, l.donor_restriction, l.expense_function, l.activity_region,
            l.restriction_key, l.evidence_entry_id, l.evidence_ordinal, l.evidence_on
       FROM jsonb_to_recordset($3::jsonb) AS l(ordinal INTEGER, account_id UUID,
         account_role TEXT, debit_amount BIGINT, credit_amount BIGINT, fund_id UUID,
         missionary_id UUID, donor_restriction TEXT, expense_function TEXT, activity_region TEXT,
         restriction_key TEXT, evidence_entry_id UUID, evidence_ordinal INTEGER, evidence_on DATE)`,
    [
      tenant,
      entry,
      JSON.stringify(lines.map((one, index) => plantedRow(one, first + index))),
    ],
  );
}

export async function plant(
  db: Client,
  org: Org,
  {
    origin = "by_hand",
    kind = "ordinary",
    date = LAST,
    preparation = 1,
    correction = null,
    corrects: named = null,
    lines,
    amount = lines.reduce((sum, { debit = 0 }) => sum + debit, 0),
    text = (content) => content,
    digest,
    extraLines = [],
    seal = randomUUID(),
  }: Planted,
) {
  await role(db, null);
  await db.query("SAVEPOINT planted");
  const id = randomUUID();
  const corrects = named === ITSELF ? id : named;
  const person = origin === "source_fact" ? null : org.finance;

  const { rows } = await db.query(
    `SELECT private.native_entry_content(
              ROW($1::uuid, $2::uuid, $3::uuid, $4::bigint, $5::text, $6::text, $7::date,
                'usd', $8::bigint, 'Planted.', NULL, $9::text, $10::uuid, 1::bigint, $11::text,
                $11::text, NULL, NULL, $12::uuid, transaction_timestamp(), $13::uuid,
                $14::uuid, NULL, $16::uuid, NULL, NULL)::${ENTRIES}, $15::jsonb) AS content`,
    [
      org.tenant,
      id,
      org.entity,
      preparation,
      origin,
      kind,
      date,
      amount,
      correction,
      corrects,
      "0".repeat(64),
      id,
      person?.user ?? null,
      person?.assignment ?? null,
      JSON.stringify(lines.map((one, index) => plantedRow(one, index))),
      seal,
    ],
  );

  const content = text(readText(readRow(rows[0]).content));

  const header = await attempt(
    db,
    `INSERT INTO ${ENTRIES}
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'usd', $8, 'Planted.', NULL, $9, $10, 1, $11, $11,
             $12, $13, $2, transaction_timestamp(), $14, $15, NULL, $16)`,
    [
      org.tenant,
      id,
      org.entity,
      preparation,
      origin,
      kind,
      date,
      amount,
      correction,
      corrects,
      "0".repeat(64),
      content,
      digest ?? sha256(content),
      person?.user ?? null,
      person?.assignment ?? null,
      seal,
    ],
  );

  if (!header.ok) {
    await db.query("ROLLBACK TO SAVEPOINT planted");

    return { ...header, id };
  }

  const rowsWritten = await plantLines(db, org.tenant, id, [
    ...lines,
    ...extraLines,
  ]);

  if (!rowsWritten.ok) {
    await db.query("ROLLBACK TO SAVEPOINT planted");

    return { ...rowsWritten, id };
  }

  const settled = await attempt(db, SETTLE);

  if (!settled.ok) {
    await db.query("ROLLBACK TO SAVEPOINT planted");
  }

  await db.query("SET CONSTRAINTS ALL DEFERRED");

  return { ...settled, id };
}

export const postFromSource = async (
  db: Client,
  org: Org,
  origin: string,
  entry: JsonObject,
  person: Staff | null,
  command: string = randomUUID(),
) =>
  await asGuard(db, org.tenant, async () => {
    const answer = await attempt(
      db,
      `SELECT private.post_native_entry($1, $2, $3,
         CASE WHEN $4::uuid IS NOT NULL THEN
           ROW($4::uuid, $1::uuid, $5::uuid, NULL, NULL, NULL)::tenant_guard.command_context END,
         $6::jsonb, NULL, $7, gen_random_uuid()) AS r`,
      [
        org.tenant,
        org.entity,
        origin,
        person?.user ?? null,
        person?.assignment ?? null,
        JSON.stringify(entry),
        command,
      ],
    );

    return answer.ok
      ? readRow(readRow(answer.rows[0]).r)
      : { code: answer.code, message: answer.message };
  });
