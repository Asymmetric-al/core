import { randomBytes, randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";

import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { ledgerKit } from "../issue-2681/void-order-line-names-harness";
import {
  ADMIN_URL,
  asCaller,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Line, Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { callDoorway } from "./accounting-doorway-harness";
import { confirm } from "./accounting-policy-harness";
import { declare } from "./accounting-source-readiness-harness";

export const INTENTS = "private.accounting_posting_intents";

export const LINES = "private.accounting_effect_lines";

export const UNITS = "private.accounting_coverage_units";

export const TABLES = [INTENTS, LINES, UNITS] as const;

export const TERMS_OWNER = `
CREATE OR REPLACE FUNCTION private.accounting_gift_line_terms(p_tenant_id UUID, p_posted_gift_id UUID)
RETURNS TABLE (posted_gift_line_id UUID, donor_restriction TEXT, support_condition TEXT, held_as TEXT, terms_key TEXT, terms_version BIGINT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.id,
         CASE WHEN l.is_fee_cover THEN 'not_applicable'
              ELSE COALESCE(t.given ->> 'restriction', 'without_donor_restrictions') END,
         CASE WHEN NOT l.is_fee_cover THEN COALESCE(t.given ->> 'condition', 'unconditional') END,
         CASE WHEN NOT l.is_fee_cover THEN COALESCE(t.given ->> 'held_as', 'own') END,
         CASE WHEN NOT l.is_fee_cover THEN 'no_words_saved' END,
         CASE WHEN NOT l.is_fee_cover THEN COALESCE((t.given ->> 'version')::BIGINT, 1) END
    FROM public.posted_gift_lines AS l
   CROSS JOIN LATERAL (
     SELECT COALESCE(NULLIF(pg_catalog.current_setting('fixture.terms', true), ''), '{}')::JSONB
              -> l.line_number::TEXT AS given
   ) AS t
   WHERE l.tenant_id = p_tenant_id AND l.posted_gift_id = p_posted_gift_id
$$;`;

const BOOKS_OWNER = `
CREATE OR REPLACE FUNCTION private.accounting_books_position(
  p_tenant_id UUID, p_legal_entity_id UUID, p_source_family TEXT, p_accounting_date DATE)
RETURNS TABLE (books_state TEXT, accounting_period TEXT, posting_owner TEXT, owned_from DATE, owned_until DATE)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT COALESCE(b.given ->> 'state', 'open'), 'FY26-P03', COALESCE(b.given ->> 'owner', 'asym'),
         COALESCE((b.given ->> 'from')::DATE, '2020-01-01'::DATE), (b.given ->> 'until')::DATE
    FROM (SELECT COALESCE(NULLIF(pg_catalog.current_setting('fixture.books', true), ''), '{}')::JSONB AS given) AS b
   WHERE b.given ->> 'state' IS DISTINCT FROM 'missing'
$$;`;

const databaseOn = (name: string) => {
  const address = new URL(ADMIN_URL);
  address.pathname = `/${name}`;

  return address.toString();
};

async function onServer(sql: string) {
  const db = new Client({ connectionString: databaseOn("template1") });
  await db.connect();

  try {
    await db.query(sql);
  } finally {
    await db.end();
  }
}

const RELEASED_ELSEWHERE = `
ALTER TABLE ${INTENTS} DISABLE TRIGGER accounting_posting_intents_released`;

const COPIES_LEFT_BEHIND = `
SELECT d.datname AS name
  FROM pg_catalog.pg_database AS d
 WHERE d.datname ~ '^al1053_[0-9a-f]{12}$'
   AND (pg_catalog.pg_stat_file('base/' || d.oid::text || '/PG_VERSION', true)).modification
       < pg_catalog.now() - INTERVAL '1 day'`;

async function removeCopiesLeftBehind() {
  const db = new Client({ connectionString: databaseOn("template1") });
  await db.connect();

  try {
    for (const { name } of readRows(
      (await db.query(COPIES_LEFT_BEHIND)).rows,
    )) {
      await db.query(`DROP DATABASE IF EXISTS ${readText(name)} WITH (FORCE)`);
    }
  } finally {
    await db.end();
  }
}

async function copyWith(...owners: string[]) {
  await removeCopiesLeftBehind();
  const name = `al1053_${randomBytes(6).toString("hex")}`;
  await onServer(
    `CREATE DATABASE ${name} TEMPLATE "${new URL(ADMIN_URL).pathname.slice(1)}"`,
  );
  const url = databaseOn(name);
  const db = new Client({ connectionString: url });
  await db.connect();

  for (const owner of owners) {
    await db.query(owner);
  }

  await db.end();

  return { url, drop: () => onServer(`DROP DATABASE ${name} WITH (FORCE)`) };
}

export const copyWithSourceOwners = () =>
  copyWith(TERMS_OWNER, BOOKS_OWNER, RELEASED_ELSEWHERE);

export const copyOfDatabase = () => copyWith();

export const copyWithTermsOwner = () => copyWith(TERMS_OWNER);

export const copyWithBooksOwner = () =>
  copyWith(BOOKS_OWNER, RELEASED_ELSEWHERE);

export interface Books extends Side {
  finance: Staff;
  admin: Staff;
}

export function effectsKit(db: Client, eventTime?: () => number) {
  const kit = ledgerKit(db, eventTime);

  async function books({
    ready = true,
    confirmed = true,
    answered = true,
  } = {}): Promise<Books> {
    const { A, admin } = await kit.world();
    await kit.rows("delete from public.legal_entities where id=$1", [
      A.otherEntity,
    ]);
    const finance = await staff(db, A, "finance");
    const org = { ...A, finance, admin };

    if (answered) {
      await kit.rows(
        "update public.legal_entities set deductibility_policy='fully_deductible' where id=$1",
        [A.entity],
      );
    }

    const { data } = await callDoorway(db, finance, "start_accounting_setup", {
      p_tenant_id: A.tenant,
      p_legal_entity_id: A.entity,
      p_expected_revision: 0,
      p_command_id: randomUUID(),
      p_correlation_id: randomUUID(),
    });

    if (readRow(data).outcome !== "applied") {
      throw new Error("Expected accounting setup to start");
    }

    if (ready) {
      await declare(db, org, "posted_contributions");
    }

    if (confirmed) {
      await confirm(db, org);
    }

    return org;
  }

  async function gift(org: Books, lines: Line[] = [{ amount: 5000 }]) {
    const stage = await kit.stage(org, org.admin, { lines });
    await kit.clearHolds(org.admin, stage.stageId);

    return (await kit.approve(stage)).posted_gift_id;
  }

  const setting = (name: "terms" | "books", value: JsonObject) =>
    kit.rows("select set_config($1, $2, true)", [
      `fixture.${name}`,
      JSON.stringify(value),
    ]);

  async function review(who: Staff, sql: string, args: unknown[]) {
    const done = await asCaller(db, who, sql, args);
    await role(db, null);

    if (!done.ok) {
      throw new Error(done.message);
    }
  }

  const answerFund = (org: Books, answer: JsonObject | null) =>
    review(
      org.admin,
      "select public.set_fund_deductibility($1,$2,$3::jsonb,'Reviewed') r",
      [org.tenant, org.fund, answer && JSON.stringify(answer)],
    );

  const answerDefault = (org: Books, entity: string | null, policy: string) =>
    review(
      org.admin,
      "select public.set_deductibility_default($1,$2,$3,'Reviewed') r",
      [org.tenant, entity, policy],
    );

  async function answerLine(
    org: Books,
    posted: string,
    line: number,
    answer: JsonObject | null,
  ) {
    const [row] = await kit.rows(
      `select i.id from public.donation_intake_lines i
         join public.posted_gifts g on (g.tenant_id,g.donation_id)=(i.tenant_id,i.donation_id)
        where g.id=$1 and i.line_number=$2`,
      [posted, line],
    );

    await review(
      org.admin,
      "select public.set_gift_line_deductibility($1,$2,$3::jsonb,'Reviewed') r",
      [org.tenant, readRowId(row), answer && JSON.stringify(answer)],
    );
  }

  async function storedFor(tenant: string) {
    const [row] = await kit.rows(
      `select (select count(*)::int from ${INTENTS} where tenant_id=$1) intents,
              (select count(*)::int from ${LINES} where tenant_id=$1) lines,
              (select count(*)::int from ${UNITS} where tenant_id=$1) units`,
      [tenant],
    );

    return row;
  }

  async function intentOf(posted: string) {
    const [row] = await kit.rows(
      `select *, policy_version::int policy, amount::text as total from ${INTENTS} where posted_gift_id=$1`,
      [posted],
    );

    return readRow(row);
  }

  async function termsUsedOf(posted: string) {
    return readRows(
      await kit.rows(
        `select l.is_fee_cover fee, a.answer ? 'terms_key' as named,
                a.answer ->> 'terms_key' as key, (a.answer ->> 'terms_version')::int as version
           from ${INTENTS} i
          cross join lateral jsonb_array_elements(i.intent_content::jsonb #> '{eligibility,lines}') as a(answer)
           join public.posted_gift_lines l on l.id = (a.answer ->> 'posted_gift_line_id')::uuid
          where i.posted_gift_id=$1 order by l.line_number`,
        [posted],
      ),
    );
  }

  const linesOf = (posted: string) =>
    kit.rows(
      `select l.ordinal, l.line_key, l.account_role, l.debit_amount::text debit, l.credit_amount::text credit,
              l.purpose, l.fund_id, l.donor_restriction
         from ${LINES} l join ${INTENTS} i on (i.tenant_id,i.id)=(l.tenant_id,l.posting_intent_id)
        where i.posted_gift_id=$1 order by l.ordinal`,
      [posted],
    );

  const unitsOf = (posted: string) =>
    kit.rows(
      `select u.posted_gift_line_id line, u.amount::text amount, u.disposition, u.exclusion_reason reason, u.covered_by_ordinal ordinal
         from ${UNITS} u join ${INTENTS} i on (i.tenant_id,i.id)=(u.tenant_id,u.posting_intent_id)
        where i.posted_gift_id=$1 order by u.covered_by_ordinal nulls last`,
      [posted],
    );

  const postedLines = async (posted: string) =>
    (
      await kit.rows(
        "select id, amount::text amount, fund_id, is_fee_cover from public.posted_gift_lines where posted_gift_id=$1 order by line_number",
        [posted],
      )
    ).map((row) => ({
      id: readRowId(row),
      amount: readText(row.amount),
      fund: row.fund_id,
      fee: row.is_fee_cover,
    }));

  return {
    ...kit,
    books,
    gift,
    setting,
    answerFund,
    answerDefault,
    answerLine,
    storedFor,
    intentOf,
    termsUsedOf,
    linesOf,
    unitsOf,
    postedLines,
  };
}

export interface Admission {
  tenant: string;
  entity: string;
  gift: string;
  revision?: number;
  command?: string;
}

export async function enter(db: Client, tenant: string) {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
    tenant,
  ]);
  await role(db, "tenant_guard");
}

export const ADMIT =
  "SELECT tenant_guard.admit_posted_gift_to_accounting($1, $2, $3, $4, $5) AS r";

export const admitArguments = (work: Admission) => [
  work.tenant,
  work.entity,
  work.gift,
  work.revision ?? 0,
  work.command ?? randomUUID(),
];

export async function admit(db: Client, work: Admission) {
  await enter(db, work.tenant);
  const { rows } = await db.query(ADMIT, admitArguments(work));
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', '', true)");

  return readRow(readRow(rows[0]).r);
}

export const CONTENT =
  "SELECT intent, effect, coverage FROM private.accounting_gift_content($1::jsonb, $2::jsonb)";

export function contentFacts(amount: number, extra: JsonObject = {}) {
  return {
    tenant_id: "00000000-0000-4000-8000-000000000001",
    legal_entity_id: "00000000-0000-4000-8000-000000000002",
    posted_gift_id: "00000000-0000-4000-8000-000000000003",
    source_family: "posted_contributions",
    contract_version: 1,
    occurrence_type: "posted_contribution",
    event: "gift_posted",
    source_revision: 0,
    currency: "usd",
    amount_scale: 2,
    amount,
    source_date_basis: "gift_date_as_giving_decides",
    delivery_basis: "settlement",
    economic_event_date: "2026-03-04",
    accounting_date_basis: "source_date",
    accounting_date: "2026-03-04",
    accounting_period: "FY26-P03",
    policy_version: 1,
    policy_sha256: "a".repeat(64),
    rules_version: 2,
    debit_role: "processor_clearing",
    credit_roles: {
      gift_posted: "contribution_income",
      conditional_gift: "conditional_gift_liability",
      gift_held_as_agent: "agent_gift_liability",
    },
    posting_owner: "asym",
    owned_from: "2020-01-01",
    owned_until: null,
    readiness_revision: 1,
    readiness_sha256: "b".repeat(64),
    dating_fact_id: "00000000-0000-4000-8000-000000000004",
    dating_fact_revision: 1,
    dating_fact_sha256: "c".repeat(64),
    receipt_facts_version: 1,
    ...extra,
  } satisfies JsonObject;
}

export async function contentOf(
  db: Client,
  facts: JsonObject,
  lines: JsonObject[],
) {
  const row = readRows(
    (
      await db.query(CONTENT, [
        JSON.stringify(facts),
        JSON.stringify(lines.map((line) => ({ missionary_id: null, ...line }))),
      ])
    ).rows,
  )[0];

  return {
    intent: readText(readRow(row).intent),
    effect: readText(readRow(row).effect),
    coverage: readText(readRow(row).coverage),
  };
}

export const countOf = async (db: Client, sql: string, args: unknown[] = []) =>
  readInteger(readRow((await db.query(sql, args)).rows[0]).n);
