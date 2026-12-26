import type { Client } from "pg";

import {
  readCommand,
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { attempt, inTx, role } from "../issue-2681/wp8a-rest2a-harness";
import { admissionOf } from "./accounting-source-readiness-harness";
import type { Scope } from "./accounting-source-readiness-harness";

export const TRAIL = "private.accounting_source_readiness_changes";

export const CHECK = "SELECT public.check_posted_gifts_contract($1) AS r";

export const GUARDED = [
  "posted_gifts",
  "posted_gift_lines",
  "posted_gift_entries",
  "contribution_dating_facts",
] as const;

export type Guarded = (typeof GUARDED)[number];

export const tableRows = async (
  db: Client,
  sql: string,
  args: unknown[] = [],
) => {
  await role(db, null);

  return readRows((await db.query(sql, args)).rows);
};

export const inTxAlone = <T>(db: Client, run: () => Promise<T>) =>
  inTx(db, async () => {
    await tableRows(
      db,
      "UPDATE public.tenants SET status = 'closed' WHERE status = 'active'",
    );

    return await run();
  });

export type Rows = Awaited<ReturnType<typeof tableRows>>;

export const leaveTenant = async (db: Client) => {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', '', true)");
};

export async function tryCheck(db: Client, entity: string, as: string | null) {
  await role(db, as);
  const answer = await attempt(db, CHECK, [entity]);
  await leaveTenant(db);

  return answer;
}

export async function check(db: Client, entity: string) {
  await role(db, "service_role");
  const { rows } = await db.query(CHECK, [entity]);
  await leaveTenant(db);

  return readCommand(rows[0]);
}

export async function dueList(db: Client, limit = 50) {
  await role(db, "service_role");

  const { rows } = await db.query(
    "SELECT legal_entity_id FROM public.posted_gifts_contract_due($1)",
    [limit],
  );

  await role(db, null);

  return readRows(rows).map((row) => readText(row.legal_entity_id));
}

export async function dueAt(db: Client, at: string, limit = 500) {
  await role(db, null);
  await db.query("SAVEPOINT clock");

  const definition = await definitionOf(
    db,
    "SELECT pg_get_functiondef('public.posted_gifts_contract_due(integer)'::regprocedure) AS definition",
    [],
  );

  await db.query(
    definition.replaceAll(
      "pg_catalog.statement_timestamp()",
      `'${at}'::pg_catalog.timestamptz`,
    ),
  );
  const due = await dueList(db, limit);
  await db.query("ROLLBACK TO SAVEPOINT clock");

  return due;
}

export const hoursAfter = (start: string, count: number) =>
  Array.from({ length: count }, (_, hour) =>
    new Date(Date.parse(start) + hour * 3_600_000).toISOString(),
  );

export const inZone = (db: Client, entity: string, zone: string | null) =>
  tableRows(
    db,
    "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE id = $1",
    [entity, zone],
  );

export async function zoneAtHour(db: Client, hour: number) {
  const [row] = await tableRows(
    db,
    `SELECT name FROM pg_timezone_names
      WHERE name ~ '^Etc/GMT[+-][0-9]+$'
        AND extract(hour FROM now() AT TIME ZONE name) = $1
      ORDER BY name LIMIT 1`,
    [hour],
  );

  return readText(readRow(row).name);
}

export const daytime = async (db: Client, entity: string) =>
  await inZone(db, entity, await zoneAtHour(db, 12));

export async function rulesInCatalog(db: Client, tables: string[]) {
  const rows = await tableRows(
    db,
    `SELECT r.relname AS table_name, x.name
       FROM pg_class AS r
      CROSS JOIN LATERAL (
        SELECT c.conname FROM pg_constraint AS c
         WHERE c.conrelid = r.oid AND c.contype NOT IN ('n', 't')
        UNION ALL
        SELECT n.relname FROM pg_index AS i JOIN pg_class AS n ON n.oid = i.indexrelid
         WHERE i.indrelid = r.oid AND i.indisunique
           AND NOT EXISTS (SELECT 1 FROM pg_constraint AS c
                            WHERE c.conindid = i.indexrelid AND c.conrelid = r.oid)
        UNION ALL
        SELECT g.tgname FROM pg_trigger AS g WHERE g.tgrelid = r.oid AND NOT g.tgisinternal
      ) AS x(name)
      WHERE r.relnamespace = 'public'::regnamespace AND r.relname = ANY ($1)`,
    [tables],
  );

  return rows.map((row) => `${readText(row.table_name)}.${readText(row.name)}`);
}

export const stateOf = (db: Client, scope: Scope) =>
  admissionOf(db, scope, { family: "posted_contributions" });

export const givingTrail = (db: Client, { entity }: Scope) =>
  tableRows(
    db,
    `SELECT revision::int, environment, is_enabled, owner_domain, contract_version,
            attributes_legal_entity, occurrence_types, evidence_sha256, change_reason,
            recorded_by, (valid_until - proved_at)::text AS holds
       FROM ${TRAIL}
      WHERE legal_entity_id = $1 AND source_family = 'posted_contributions'
      ORDER BY revision`,
    [entity],
  );

export const reasonsOf = async (db: Client, scope: Scope) =>
  (await givingTrail(db, scope)).map((row) => readText(row.change_reason));

export async function settleChecks(db: Client) {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");
}

export async function unguarded(
  db: Client,
  tables: readonly Guarded[],
  change: () => Promise<Rows>,
) {
  await settleChecks(db);
  const put: string[] = [];

  for (const table of tables) {
    const triggers = await tableRows(
      db,
      `SELECT quote_ident(tgname) AS name, tgenabled AS mode FROM pg_trigger
        WHERE tgrelid = $1::regclass AND tgenabled <> 'D'`,
      [`public.${table}`],
    );

    await db.query(`ALTER TABLE public.${table} DISABLE TRIGGER ALL`);
    put.push(
      ...triggers.map(
        ({ name, mode }) =>
          `ALTER TABLE public.${table} ENABLE ${mode === "A" ? "ALWAYS " : ""}TRIGGER ${readText(name)}`,
      ),
    );
  }

  await change();

  for (const sql of put) {
    await db.query(sql);
  }
}

export interface Rule {
  table: string;
  name: string;
  kind: "column" | "constraint" | "index" | "trigger" | "function";
}

const definitionOf = async (db: Client, sql: string, args: unknown[]) =>
  readText(readRow((await tableRows(db, sql, args))[0]).definition);

export async function takeAway(db: Client, { table, name, kind }: Rule) {
  await settleChecks(db);
  const target = `public.${table}`;

  if (kind === "column") {
    await db.query(`ALTER TABLE ${target} ALTER COLUMN ${name} DROP NOT NULL`);

    return `ALTER TABLE ${target} ALTER COLUMN ${name} SET NOT NULL`;
  }

  if (kind === "trigger") {
    const [row] = await tableRows(
      db,
      "SELECT tgenabled AS mode FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = $2",
      [target, name],
    );

    await db.query(`ALTER TABLE ${target} DISABLE TRIGGER ${name}`);

    return `ALTER TABLE ${target} ENABLE ${readRow(row).mode === "A" ? "ALWAYS " : ""}TRIGGER ${name}`;
  }

  if (kind === "index") {
    const definition = await definitionOf(
      db,
      "SELECT pg_get_indexdef($1::regclass) AS definition",
      [`public.${name}`],
    );

    await db.query(`DROP INDEX public.${name}`);

    return definition;
  }

  if (kind === "function") {
    const definition = await definitionOf(
      db,
      "SELECT pg_get_functiondef($1::regprocedure) AS definition",
      [`private.${name}()`],
    );

    await db.query(
      `CREATE OR REPLACE FUNCTION private.${name}() RETURNS trigger
        LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'`,
    );

    return definition;
  }

  const definition = await definitionOf(
    db,
    `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = $1::regclass AND conname = $2`,
    [target, name],
  );

  await db.query(`ALTER TABLE ${target} DROP CONSTRAINT ${name}`);

  return `ALTER TABLE ${target} ADD CONSTRAINT ${name} ${definition}`;
}

export async function manyGifts(
  db: Client,
  scope: Scope & { donor: string; fund: string },
  count: number,
) {
  await role(db, null);
  await db.query("SET LOCAL session_replication_role = replica");
  await db.query(
    `WITH made AS (
       INSERT INTO public.posted_gifts
         (tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount,
          fee_cover_amount_cents, currency, gift_date, receipt_eligibility, posted_by_mode)
       SELECT $1, 'manual:' || gen_random_uuid(), 'manual', $3, $2, 5000, 0, 'usd',
              '2026-03-15', 'eligible', 'human'
         FROM generate_series(1, $5::int)
       RETURNING id, tenant_id, legal_entity_id, currency
     ), lines AS (
       INSERT INTO public.posted_gift_lines
         (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount)
       SELECT m.tenant_id, m.id, m.legal_entity_id, m.currency, n, $4::uuid, 2500
         FROM made AS m CROSS JOIN generate_series(1, 2) AS n
     )
     INSERT INTO public.contribution_dating_facts
       (tenant_id, posted_gift_id, legal_entity_id, currency, delivery_basis, evidence_ref,
        gift_date, tax_year, source_digest, idempotency_key)
     SELECT m.tenant_id, m.id, m.legal_entity_id, m.currency, 'source_recorded', 'fixture',
            '2026-03-15', 2026, sha256('fixture'), m.id::text
       FROM made AS m`,
    [scope.tenant, scope.entity, scope.donor, scope.fund, count],
  );
  await db.query("SET LOCAL session_replication_role = origin");
}

export async function quickestOfThree(run: () => Promise<void>) {
  const took: number[] = [];

  for (let turn = 0; turn < 3; turn += 1) {
    const from = performance.now();
    await run();
    took.push(performance.now() - from);
  }

  return Math.min(...took);
}

export async function dueMilliseconds(db: Client) {
  await role(db, "service_role");

  const { rows } = await db.query(
    "EXPLAIN (ANALYZE) SELECT * FROM public.posted_gifts_contract_due(500)",
  );

  await role(db, null);

  const plan = readRows(rows).map((row) => readText(row["QUERY PLAN"]));

  return Number(/^Execution Time: ([0-9.]+) ms$/mu.exec(plan.join("\n"))?.[1]);
}

export async function allowedEntryKinds(db: Client) {
  const definition = await definitionOf(
    db,
    `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conname = 'posted_gift_entries_kind_check'`,
    [],
  );

  return Array.from(definition.matchAll(/'([^']+)'/gu), ([, kind]) => kind);
}

export const countOf = async (db: Client, scope: Scope) =>
  readInteger(
    readRow(
      (
        await tableRows(
          db,
          `SELECT count(*)::int AS n FROM ${TRAIL} WHERE legal_entity_id = $1`,
          [scope.entity],
        )
      )[0],
    ).n,
  );
