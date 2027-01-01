import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { z } from "zod";

import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { callFieldAccounts } from "../issue-1133/field-accounts-harness";
import { creationArguments } from "../issue-1133/support-assignment-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { attempt, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { addDonor } from "../issue-3702/native-books-harness";

export const OCCURRENCES_MIGRATION =
  "20270357366687_al1140_field_account_occurrences.sql";

export const LIVE_BALANCE_MIGRATION = "20270357366785_al1144_live_balance.sql";

export const GIFTS_AT_THE_START_MIGRATION =
  "20270357366917_al1144_gifts_at_the_start.sql";

export const OCCURRENCES = "private.field_account_occurrences";

export const ENTRIES = "private.field_account_entries";

export const COVERAGE = "private.field_account_coverage";

export const POLICIES = "private.field_account_assessment_policies";

export const MONEY_TABLES = [OCCURRENCES, ENTRIES, COVERAGE] as const;

export const NONE = { occurrences: 0, entries: 0, coverage: 0 };

export const ONE = { occurrences: 1, entries: 2, coverage: 1 };

export const CLOSED = {
  code: "23514",
  message: "field_account_occurrence_closed",
};

export const APPEND = `SELECT private.append_field_account_occurrence(
  p_tenant_id => $1, p_legal_entity_id => $2, p_currency => $3, p_kind => $4,
  p_posted_gift_id => $5, p_occurred_on => $6, p_entries => $7, p_coverage => $8) AS id`;

export interface Scope {
  readonly tenant: string;
  readonly entity: string;
}

export interface Gift {
  readonly id: string;
  readonly lines: readonly string[];
}

export const firstLine = ({ lines }: Gift) => readText(lines[0]);

export interface Occurrence {
  readonly gift: string;
  readonly entries: readonly JsonObject[];
  readonly coverage: readonly JsonObject[];
  readonly kind?: string;
  readonly on?: string | null;
  readonly currency?: string;
}

const failure = z.object({
  code: z.string(),
  message: z.string(),
  constraint: z.string().optional(),
});

export const onAccount = (
  account: string,
  line: string,
  amount: number | string,
): JsonObject => ({
  side: "account",
  field_account_id: account,
  posted_gift_line_id: line,
  amount_minor: amount,
});

export const onControl = (
  line: string,
  amount: number | string,
): JsonObject => ({
  side: "control",
  posted_gift_line_id: line,
  amount_minor: amount,
});

export const covered = (
  line: string,
  source = line,
  kind = "line",
): JsonObject => ({
  source_kind: kind,
  source_id: source,
  posted_gift_line_id: line,
});

export async function append(
  db: Client,
  { tenant, entity }: Scope,
  {
    gift,
    entries,
    coverage,
    kind = "gift",
    on = "2026-03-04",
    currency = "usd",
  }: Occurrence,
) {
  const { rows } = await db.query(APPEND, [
    tenant,
    entity,
    currency,
    kind,
    gift,
    on,
    JSON.stringify(entries),
    JSON.stringify(coverage),
  ]);

  return readText(readRow(rows[0]).id);
}

export async function atCommit(db: Client, run: () => Promise<string>) {
  await role(db, null);
  await db.query("SAVEPOINT at_commit");

  try {
    await run();
    await db.query("SET CONSTRAINTS ALL IMMEDIATE");
    await db.query("SET CONSTRAINTS ALL DEFERRED");
    await db.query("RELEASE SAVEPOINT at_commit");

    return "committed";
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT at_commit");
    const { code, message, constraint } = failure.parse(error);

    return constraint ?? (code === "23514" ? message : `${code} ${message}`);
  }
}

export async function openAccount(
  db: Client,
  org: Scope & { readonly finance: Staff },
  label: string,
  { first = true, currency = "usd" } = {},
) {
  const { data, error } = await callFieldAccounts(
    db,
    org.finance,
    "create_field_support_assignment",
    creationArguments(org, {
      p_label: label,
      p_currency: currency,
      p_currency_version: first ? 0 : 1,
      p_confirm_currency: first,
    }),
  );

  const answer = readRow(data);

  if (error || answer.outcome !== "applied") {
    throw new Error(`No account was opened: ${JSON.stringify(error ?? data)}`);
  }

  await role(db, null);

  return readText(answer.field_account_id);
}

export async function giftWithLines(
  db: Client,
  org: Scope,
  amounts: readonly (number | bigint)[],
  { date = "2026-03-04", currency = "usd" } = {},
): Promise<Gift> {
  const donor = await addDonor(db, org.tenant);
  const fund = await addFund(db, org, `Field work ${randomUUID()}`);
  const gift = randomUUID();
  const lines = amounts.map(() => randomUUID());

  await db.query(
    `INSERT INTO public.posted_gifts
       (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
        amount, currency, gift_date, receipt_eligibility, posted_by_mode)
     SELECT $1::uuid, $2::uuid, 'manual:' || $1::uuid::text, 'manual', $3, $4, sum(a), $5, $6, 'eligible', 'human'
       FROM unnest($7::bigint[]) AS a`,
    [gift, org.tenant, donor, org.entity, currency, date, amounts],
  );

  const { rows } = await db.query(
    `INSERT INTO public.posted_gift_lines
       (id, tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount)
     SELECT l.id, $1, $2, $3, $4, l.place, $5, l.amount
       FROM ROWS FROM (unnest($6::uuid[]), unnest($7::bigint[])) WITH ORDINALITY AS l(id, amount, place)
     RETURNING id`,
    [org.tenant, gift, org.entity, currency, fund, lines, amounts],
  );

  if (rows.length !== amounts.length) {
    throw new Error("Expected every line of the gift to be posted");
  }

  return { id: gift, lines };
}

export async function supportOrg(db: Client) {
  const org = await oneEntityTenant(db);
  const x = await openAccount(db, org, "Ana and Bo, Tirana");
  const y = await openAccount(db, org, "Water project", { first: false });

  return { ...org, x, y };
}

export const received = (
  account: string,
  { id, lines }: Gift,
  amount: number,
): Occurrence => {
  const [line = ""] = lines;

  return {
    gift: id,
    entries: [onAccount(account, line, amount), onControl(line, -amount)],
    coverage: [covered(line)],
  };
};

export async function positions(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT coalesce(field_account_id::text, side) AS place, sum(amount_minor)::text AS minor
       FROM ${ENTRIES} WHERE tenant_id = $1 GROUP BY 1`,
    [tenant],
  );

  return Object.fromEntries(
    readRows(rows).map(({ place, minor }) => [readText(place), minor]),
  );
}

export async function countsOf(db: Client, tenants: readonly string[]) {
  await role(db, null);
  const counts: number[] = [];

  for (const table of MONEY_TABLES) {
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = ANY($1::uuid[])`,
      [tenants],
    );

    counts.push(rows[0]?.n ?? -1);
  }

  const [occurrences, entries, coverage] = counts;

  return { occurrences, entries, coverage };
}

interface LineAmounts {
  readonly account: string;
  readonly amount: number;
  readonly control?: number;
}

export const both = (
  first: LineAmounts,
  second: LineAmounts,
  { id, lines }: Gift,
): Occurrence => {
  const [one = "", two = ""] = lines;

  return {
    gift: id,
    entries: [
      onAccount(first.account, one, first.amount),
      onControl(one, first.control ?? -first.amount),
      onAccount(second.account, two, second.amount),
      onControl(two, second.control ?? -second.amount),
    ],
    coverage: [covered(one), covered(two)],
  };
};

export async function allowOldEntries(db: Client) {
  await db.query(
    "ALTER TABLE public.posted_gift_entries DROP CONSTRAINT IF EXISTS posted_gift_entries_line_required",
  );
}

export async function postEntry(
  db: Client,
  org: Scope,
  gift: string,
  line: string | null,
  amount: number,
) {
  const { rows } = await db.query(
    `INSERT INTO public.posted_gift_entries
       (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
        entry_kind, amount_delta_cents, source_key, created_at)
     VALUES ($1, $2, $3, $4, 'usd', 'correction_delta', $5, gen_random_uuid()::text, clock_timestamp()) RETURNING id`,
    [org.tenant, gift, line, org.entity, amount],
  );

  return readText(readRow(rows[0]).id);
}

export async function postSuccessor(
  db: Client,
  org: Scope & { readonly finance: Staff },
  gift: string,
  line: string | null,
) {
  const { rows } = await db.query(
    `INSERT INTO public.posted_gift_successors
       (tenant_id, posted_gift_id, revision, command_id, command_digest, action,
        posted_gift_line_id, designation, reason, actor_user_id, actor_assignment_id)
     SELECT $1, $2, 1 + count(*), gen_random_uuid(), decode(repeat('01', 32), 'hex'),
            CASE WHEN $3::uuid IS NULL THEN 'amount_correction' ELSE 'designation_correction' END,
            $3::uuid, CASE WHEN $3::uuid IS NOT NULL THEN 'Moved' END, 'Put right', $4, $5
       FROM public.posted_gift_successors WHERE posted_gift_id = $2
     RETURNING id`,
    [org.tenant, gift, line, org.finance.user, org.finance.assignment],
  );

  return readText(readRow(rows[0]).id);
}

export interface Written {
  readonly id: string;
  readonly gift: Gift;
  readonly account: string;
}

export async function addEntry(
  db: Client,
  { tenant, entity }: Scope,
  { id, gift, account }: Written,
) {
  return await attempt(
    db,
    `INSERT INTO ${ENTRIES}
       (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
        posted_gift_line_id, side, field_account_id, amount_minor)
     VALUES ($1, $2, 'usd', $3, $4, $5, 'account', $6, 5)`,
    [tenant, entity, id, gift.id, readText(gift.lines[0]), account],
  );
}

export async function addCoverage(
  db: Client,
  { tenant, entity }: Scope,
  { id, gift }: Written,
) {
  return await attempt(
    db,
    `INSERT INTO ${COVERAGE}
       (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
        posted_gift_line_id, source_kind, source_id)
     VALUES ($1, $2, 'usd', $3, $4, $5, 'entry', gen_random_uuid())`,
    [tenant, entity, id, gift.id, readText(gift.lines[0])],
  );
}

export async function catchingSettler(db: Client) {
  await db.query(
    `CREATE FUNCTION pg_temp.settle(uuid, uuid, text, text, uuid, date, jsonb, jsonb)
     RETURNS text LANGUAGE plpgsql AS $$
     BEGIN
       PERFORM private.append_field_account_occurrence($1, $2, $3, $4, $5, $6, $7, $8);
       RETURN 'stored';
     EXCEPTION WHEN OTHERS THEN
       RETURN SQLERRM;
     END $$`,
  );

  return async (
    { tenant, entity }: Scope,
    { gift, entries, coverage }: Occurrence,
  ) => {
    const { rows } = await db.query(
      "SELECT pg_temp.settle($1, $2, 'usd', 'gift', $3, '2026-03-04', $4, $5) AS said",
      [tenant, entity, gift, JSON.stringify(entries), JSON.stringify(coverage)],
    );

    return readText(readRow(rows[0]).said);
  };
}
