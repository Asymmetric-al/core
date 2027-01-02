import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import type { OpenSupportCycle } from "../../../../packages/api/src/field-accounts/cycles/answer";
import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import {
  append,
  covered,
  onAccount,
  onControl,
  openAccount,
} from "../issue-1140/occurrences-harness";
import {
  setDirectly,
  settingArguments,
  source,
} from "../issue-1144/support-sources-harness";
import type { Kind } from "../issue-1144/support-sources-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { tenantTables } from "../issue-2681/money-proofs-lane-harness";
import { BOOKS_TIME_ZONE, month } from "../issue-3702/native-books-answers";
import { addDonor } from "../issue-3702/native-books-harness";

export const CLOSE_MIGRATION = "20270357366916_al1148_support_cycle_close.sql";

export const ZONE = BOOKS_TIME_ZONE;

export const CLOSE_TABLES = [
  "private.field_account_ingestion",
  "private.field_account_cadences",
  "private.field_account_closes",
  "private.field_account_close_lines",
  "private.field_account_close_items",
  "private.field_account_assessment_determinations",
] as const;

const iso = (year: number, monthIndex: number, day: number) =>
  new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10);

export const daysAfter = (date: string, days: number) => {
  const at = new Date(`${date}T00:00:00Z`);

  return iso(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + days);
};

export const monthStart = (monthsAgo: number, day = 1) =>
  daysAfter(month(-monthsAgo), day - 1);

export interface CycleScope {
  readonly tenant: string;
  readonly entity: string;
  readonly currency?: string;
}

export interface CycleOrg extends CycleScope {
  readonly finance: Staff;
}

export async function flush(db: Client) {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED");
}

export interface Opening {
  readonly from: string;
  readonly zone?: string;
  readonly basis?: string;
  readonly cursor?: number;
  readonly startedAt?: string;
  readonly manifest?: string;
  readonly sha256?: string;
  readonly positions?: Readonly<Record<string, number | null>> | null;
}

const SEAMS = [
  "private.field_accounts_started_at(uuid, uuid, text)",
  "private.field_account_opening(uuid, uuid, text)",
  "private.field_account_opening_positions(uuid, uuid, text)",
] as const;

export async function seamsOf(db: Client) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT pg_get_functiondef(f::regprocedure) AS body FROM unnest($1::text[]) AS f",
    [SEAMS],
  );

  return readRows(rows).map(({ body }) => readText(body));
}

function seam(
  { tenant, entity, currency = "usd" }: CycleScope,
  {
    from,
    zone = ZONE,
    basis = "no_prior_position",
    cursor = 0,
    startedAt = `('${from}'::timestamp AT TIME ZONE '${zone}')`,
    manifest = "11111111-1111-4111-8111-111111111111",
    sha256 = "a".repeat(64),
    positions = null,
  }: Opening,
) {
  const only = `p_tenant_id = '${tenant}' AND p_legal_entity_id = '${entity}' AND p_currency = '${currency}'`;

  return {
    started: `SELECT ${startedAt}, '${zone}'::text WHERE ${only}`,
    opening: `SELECT '${basis}'::text, '${from}'::date, ${cursor}::bigint,
                     '${manifest}'::uuid, '${sha256}'::text WHERE ${only}`,
    positions:
      positions === null
        ? `SELECT a.id, 0::bigint FROM private.field_accounts AS a
             JOIN private.field_support_assignments AS s ON s.id = a.support_assignment_id
            WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id
              AND a.currency = p_currency AND s.created_at < ${startedAt} AND ${only}`
        : Object.entries(positions)
            .map(
              ([id, minor]) =>
                `SELECT '${id}'::uuid, ${minor}::bigint WHERE ${only}`,
            )
            .join(" UNION ALL "),
  };
}

export async function startEntities(
  db: Client,
  starts: readonly (readonly [CycleScope, Opening])[],
) {
  await role(db, null);

  const seams = starts.map(([scope, opening]) => seam(scope, opening));

  const all = (part: keyof (typeof seams)[number]) =>
    seams.map((answer) => answer[part]).join(" UNION ALL ");

  await db.query(`
    CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
      OUT started_at timestamptz, OUT cutover_zone text)
    RETURNS record LANGUAGE sql STABLE SET search_path = '' AS $$ ${all("started")} $$;
    CREATE OR REPLACE FUNCTION private.field_account_opening(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
      OUT basis text, OUT through_date date, OUT captured_cursor bigint,
      OUT manifest_id uuid, OUT manifest_sha256 text)
    RETURNS record LANGUAGE sql STABLE SET search_path = '' AS $$ ${all("opening")} $$;
    CREATE OR REPLACE FUNCTION private.field_account_opening_positions(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text)
    RETURNS TABLE (field_account_id uuid, amount_minor bigint)
    LANGUAGE sql STABLE SET search_path = '' AS $$ ${all("positions")} $$`);
}

export const startEntity = (db: Client, scope: CycleScope, opening: Opening) =>
  startEntities(db, [[scope, opening]]);

export async function link(
  db: Client,
  org: CycleOrg,
  assignment: string,
  kind: Kind,
  id: string,
) {
  const linked = await setDirectly(
    db,
    org.finance,
    settingArguments(org, assignment, [source(kind, id)]),
  );

  if (readRow(linked.data).outcome !== "applied") {
    throw new Error(`The source was not linked: ${JSON.stringify(linked)}`);
  }

  await role(db, null);
}

export async function openedSince(
  db: Client,
  tenant: string,
  day: string,
  assignment: string | null = null,
) {
  await role(db, null);
  await db.query(
    "ALTER TABLE private.field_support_assignments DISABLE TRIGGER field_support_assignments_no_mutate",
  );
  await db.query(
    `UPDATE private.field_support_assignments SET created_at = $2::date
      WHERE tenant_id = $1 AND ($3::uuid IS NULL OR id = $3)`,
    [tenant, day, assignment],
  );
  await db.query(
    "ALTER TABLE private.field_support_assignments ENABLE ALWAYS TRIGGER field_support_assignments_no_mutate",
  );
}

export async function supportAccount(
  db: Client,
  org: CycleOrg,
  label: string,
  { first = true, openedOn }: { first?: boolean; openedOn?: string } = {},
) {
  const account = await openAccount(db, org, label, { first });

  const assignment = readText(
    readRow(
      (
        await db.query(
          "SELECT support_assignment_id AS id FROM private.field_accounts WHERE id = $1",
          [account],
        )
      ).rows[0],
    ).id,
  );

  const fund = await addFund(db, org, `${label} fund`);

  await link(db, org, assignment, "fund", fund);

  if (openedOn) {
    await openedSince(db, org.tenant, openedOn, assignment);
  }

  return { account, assignment, fund };
}

export type Account = Awaited<ReturnType<typeof supportAccount>>;

export async function cycleOrg(db: Client): Promise<CycleOrg> {
  const { tenant, entity, finance } = await oneEntityTenant(db);

  return { tenant, entity, finance };
}

export async function giveLines(
  db: Client,
  org: CycleScope,
  day: string,
  lines: readonly {
    fund: string | null;
    amount: number;
    missionary?: string | null;
  }[],
  postedAt: string | null = null,
) {
  const donor = await addDonor(db, org.tenant);
  const gift = randomUUID();
  await db.query(
    `INSERT INTO public.posted_gifts
       (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
        amount, currency, gift_date, receipt_eligibility, posted_by_mode, posted_at)
     VALUES ($1::uuid, $2, 'manual:' || $1::uuid::text, 'manual', $3, $4, $5, 'usd', $6, 'eligible', 'human',
             coalesce($7::timestamptz, now()))`,
    [
      gift,
      org.tenant,
      donor,
      org.entity,
      lines.reduce((sum, { amount }) => sum + amount, 0),
      day,
      postedAt,
    ],
  );

  const { rows } = await db.query(
    `INSERT INTO public.posted_gift_lines
       (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, missionary_id, amount)
     SELECT $1, $2, $3, 'usd', l.n, l.fund, l.missionary, l.amount
       FROM unnest($4::uuid[], $5::uuid[], $6::int[]) WITH ORDINALITY AS l(fund, missionary, amount, n)
      ORDER BY l.n
     RETURNING id`,
    [
      org.tenant,
      gift,
      org.entity,
      lines.map(({ fund }) => fund),
      lines.map(({ missionary = null }) => missionary),
      lines.map(({ amount }) => amount),
    ],
  );

  return { gift, lines: rows.map(readRowId) };
}

export async function give(
  db: Client,
  org: CycleScope,
  fund: string | null,
  amount: number,
  day: string,
  missionary: string | null = null,
) {
  const { gift, lines } = await giveLines(db, org, day, [
    { fund, amount, missionary },
  ]);

  return { gift, line: readText(lines[0]) };
}

export type Given = Awaited<ReturnType<typeof give>>;

export async function change(
  db: Client,
  org: CycleScope,
  { gift, line }: Given,
  amount: number,
  day: string,
  kind = "correction_delta",
  recordedAt: string | null = null,
) {
  await db.query(
    `INSERT INTO public.posted_gift_entries
       (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
        entry_kind, amount_delta_cents, source_key, effective_at, created_at)
     VALUES ($1, $2, $3, $4, 'usd', $5, $6, gen_random_uuid()::text,
             ($7::date + time '12:00') AT TIME ZONE '${ZONE}', coalesce($8::timestamptz, clock_timestamp()))`,
    [org.tenant, gift, line, org.entity, kind, amount, day, recordedAt],
  );
}

export async function balances(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT a.id, b.amount_minor::text AS minor
       FROM private.field_accounts AS a
      CROSS JOIN LATERAL private.field_account_live_balance(a.tenant_id, a.id) AS b
      WHERE a.tenant_id = $1`,
    [tenant],
  );

  return Object.fromEntries(
    readRows(rows).map(({ id, minor }) => [readText(id), readText(minor)]),
  );
}

export async function closedRows(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT number::int, cycle_start::text, cycle_end::text,
            previous_cursor::int, captured_cursor::int,
            account_opening::text, account_increase::text, account_decrease::text, account_closing::text,
            control_closing::text
       FROM private.field_account_closes WHERE tenant_id = $1 ORDER BY legal_entity_id, currency, number`,
    [tenant],
  );

  return readRows(rows);
}

export async function lineRows(db: Client, tenant: string, number: number) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT field_account_id AS account, opening_minor::text AS opening, increase_minor::text AS increase,
            decrease_minor::text AS decrease, closing_minor::text AS closing,
            item_count::int AS items, late_count::int AS late, late_minor::text AS late_minor
       FROM private.field_account_close_lines
      WHERE tenant_id = $1 AND number = $2 ORDER BY closing_minor DESC, field_account_id`,
    [tenant, number],
  );

  return readRows(rows);
}

export async function itemRows(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT c.number::int, c.position::int, c.timing, o.kind, o.occurred_on::text AS day
       FROM private.field_account_close_items AS c
       JOIN private.field_account_ingestion AS i
         ON i.tenant_id = c.tenant_id AND i.legal_entity_id = c.legal_entity_id
        AND i.currency = c.currency AND i.position = c.position
       JOIN private.field_account_occurrences AS o ON o.id = i.occurrence_id
      WHERE c.tenant_id = $1 ORDER BY c.position`,
    [tenant],
  );

  return readRows(rows);
}

export async function settleAgain(db: Client, tenant: string, gift: string) {
  await role(db, null);
  await db.query("SELECT private.process_field_account_gift($1, $2, false)", [
    tenant,
    gift,
  ]);
  await flush(db);
}

export async function settlementOf(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT c.number::int, o.kind, o.occurred_on::text AS day, c.settlement, c.component_id,
            c.component_revision::int AS revision
       FROM private.field_account_close_items AS c
       JOIN private.field_account_ingestion AS i
         ON (i.tenant_id, i.legal_entity_id, i.currency, i.position)
          = (c.tenant_id, c.legal_entity_id, c.currency, c.position)
       JOIN private.field_account_occurrences AS o ON o.id = i.occurrence_id
      WHERE c.tenant_id = $1 ORDER BY c.number, o.occurred_on, o.kind`,
    [tenant],
  );

  return readRows(rows);
}

export function cyclesFor(db: Client, org: CycleOrg, who = org.finance) {
  const { service, calls } = fieldAccountsFor(db, who);

  const scope = {
    legalEntityId: org.entity,
    currency: org.currency ?? "usd",
  };

  const read = async () => {
    await flush(db);

    return await service.readSupportCycles(scope);
  };

  const review = async () => {
    const result = await read();

    if (result.outcome !== "found" || !result.answer.cycle) {
      throw new Error(`No open cycle was read: ${JSON.stringify(result)}`);
    }

    return result.answer.cycle;
  };

  const close = async (
    reviewed: OpenSupportCycle,
    commandId: string = randomUUID(),
  ) =>
    await service.closeSupportCycle({
      ...scope,
      number: reviewed.review?.number ?? null,
      reviewedSha256: reviewed.reviewedSha256,
      commandId,
    });

  const closeNext = async () => {
    const reviewed = await review();
    const result = await close(reviewed);

    if (result.outcome !== "applied") {
      throw new Error(
        `The cycle did not close: ${JSON.stringify({ result, reviewed })}`,
      );
    }

    return result;
  };

  return { service, calls, scope, read, review, close, closeNext };
}

export async function startedOrg(db: Client, from: string) {
  const org = await cycleOrg(db);

  const ana = await supportAccount(db, org, "Ana and Bo", { openedOn: from });

  const water = await supportAccount(db, org, "Clean water", {
    first: false,
    openedOn: from,
  });

  await startEntity(db, org, { from });

  return { org, ana, water, cycles: cyclesFor(db, org) };
}

export type Started = Awaited<ReturnType<typeof startedOrg>>;

export async function faultyParts(db: Client, { tenant, entity }: CycleScope) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT p.first::int, p.last::int, f.number::int, f.fault
       FROM private.field_account_closes AS c
      CROSS JOIN LATERAL (VALUES (c.number, c.number), (c.number, NULL)) AS p(first, last)
      CROSS JOIN LATERAL private.field_account_close_faults(
        c.tenant_id, c.legal_entity_id, c.currency, p.first, p.last) AS f
      WHERE c.tenant_id = $1 AND c.legal_entity_id = $2`,
    [tenant, entity],
  );

  return readRows(rows);
}

export async function frozen(db: Client, tenant: string) {
  await role(db, null);

  const stored = CLOSE_TABLES.map(
    (table) =>
      `SELECT '${table}' AS stored, to_jsonb(t)::text AS content FROM ${table} AS t WHERE tenant_id = $1`,
  ).join(" UNION ALL ");

  const { rows } = await db.query(`${stored} ORDER BY 1, 2`, [tenant]);

  return readRows(rows).map(
    ({ stored: table, content }) => `${readText(table)} ${readText(content)}`,
  );
}

export async function uncovered(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT o.occurred_on::text AS day, i.position::int AS position
       FROM private.field_account_occurrences AS o
       LEFT JOIN private.field_account_ingestion AS i ON i.occurrence_id = o.id
       LEFT JOIN private.field_account_close_items AS c
         ON c.tenant_id = i.tenant_id AND c.legal_entity_id = i.legal_entity_id
        AND c.currency = i.currency AND c.position = i.position
      WHERE o.tenant_id = $1 AND c.position IS NULL ORDER BY o.occurred_on, o.id`,
    [tenant],
  );

  return readRows(rows);
}

export async function chosenOn(
  db: Client,
  org: CycleOrg,
  version: number,
  cadence: string,
  day: string,
  shift = "0 seconds",
) {
  await role(db, null);
  await db.query(
    `INSERT INTO private.field_account_cadences
       (tenant_id, version, cadence, recorded_at, recorded_by, recorded_by_assignment_id, command_id)
     VALUES ($1, $2, $3, ($4::date::timestamp AT TIME ZONE '${ZONE}') + $7::interval, $5, $6, gen_random_uuid())`,
    [
      org.tenant,
      version,
      cadence,
      day,
      org.finance.user,
      org.finance.assignment,
      shift,
    ],
  );
}

export async function determinationRows(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT number::int, field_account_id AS account, period_start::text AS month,
            covers_from::text AS covers_from, method, assessed_minor::int AS assessed
       FROM private.field_account_assessment_determinations
      WHERE tenant_id = $1 ORDER BY period_start, number, field_account_id`,
    [tenant],
  );

  return readRows(rows);
}

export async function capture(db: Client, { tenant, entity }: CycleScope) {
  await flush(db);

  const { rows } = await db.query(
    "SELECT private.capture_field_account_ingestion($1, $2, 'usd')::int AS cursor",
    [tenant, entity],
  );

  return Number(readRow(rows[0]).cursor);
}

export async function brought(
  db: Client,
  org: CycleScope,
  { account, fund }: Pick<Account, "account" | "fund">,
  amount: number,
  day: string,
) {
  const given = await give(db, org, fund, amount, day);

  await append(db, org, {
    gift: given.gift,
    entries: [
      onAccount(account, given.line, amount),
      onControl(given.line, -amount),
    ],
    coverage: [covered(given.line)],
    on: day,
  });
  await flush(db);

  return given;
}

export async function checkedAgainFrom(db: Client, tenant: string) {
  const { rows } = await db.query(
    `SELECT jsonb_agg(content::jsonb #> '{review,earlier_closes_from}' ORDER BY number) AS numbers
       FROM private.field_account_closes WHERE tenant_id = $1`,
    [tenant],
  );

  return readRow(rows[0]).numbers;
}

async function contentOf(db: Client, tenant: string) {
  await flush(db);

  const tables = await tenantTables(db);

  const { rows } = await db.query(
    tables
      .map(
        (table) =>
          `SELECT '${table}' AS name, count(*)::int AS rows,
                  md5(string_agg(md5(t::text), ',' ORDER BY md5(t::text))) AS digest
             FROM ${table} AS t WHERE t.tenant_id = $1`,
      )
      .join(" UNION ALL "),
    [tenant],
  );

  return new Map(
    readRows(rows).map(({ name, rows: count, digest }) => [
      readText(name),
      `${String(count)} ${String(digest)}`,
    ]),
  );
}

const rowsRead = async (db: Client, tables: readonly string[]) => {
  const { rows } = await db.query(
    `SELECT relid::regclass::text AS name, coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0) AS rows
       FROM pg_stat_xact_all_tables WHERE relid = ANY ($1::regclass[])`,
    [tables],
  );

  const read = new Map(
    readRows(rows).map((row) => [readText(row.name), Number(row.rows)]),
  );

  return tables.map((table) => read.get(table.replace("public.", "")) ?? 0);
};

export async function readBy<Result>(
  db: Client,
  held: Readonly<Record<string, number>>,
  atMost: number,
  run: () => Promise<Result>,
  besides: Readonly<Record<string, number>> = {},
) {
  const tables = Object.keys(held);
  await flush(db);
  await flush(db);
  await db.query("SET LOCAL max_parallel_workers_per_gather = 0");

  const before = await rowsRead(db, tables);
  const result = await run();
  const after = await rowsRead(db, tables);

  return {
    result,
    readAgain: Object.entries(held).flatMap(([table, rows], index) => {
      const times = ((after[index] ?? 0) - (before[index] ?? 0)) / rows;

      return Math.round(times) > atMost + (besides[table] ?? 0)
        ? [`${table} ${times.toFixed(1)} times`]
        : [];
    }),
  };
}

export async function changedTables(
  db: Client,
  tenant: string,
  run: () => Promise<void>,
) {
  const before = await contentOf(db, tenant);
  await run();
  const after = await contentOf(db, tenant);

  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((table) => before.get(table) !== after.get(table))
    .toSorted();
}

export async function changedReview(db: Client, edit: string) {
  await role(db, null);
  await db.query(`
    DO $once$ BEGIN
      IF to_regprocedure('private.field_account_cycle_review_right(uuid, uuid, text)') IS NULL THEN
        ALTER FUNCTION private.field_account_cycle_review(uuid, uuid, text)
          RENAME TO field_account_cycle_review_right;
      END IF;
    END $once$;
    CREATE OR REPLACE FUNCTION private.field_account_cycle_review(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
      OUT state text, OUT holds jsonb, OUT review jsonb, OUT review_sha256 text, OUT lines jsonb,
      OUT items jsonb, OUT arrivals uuid[], OUT later_count bigint, OUT ends_at timestamptz,
      OUT checked_at timestamptz, OUT compared uuid[], OUT gaps_checked jsonb, OUT misplaced uuid[])
    RETURNS record LANGUAGE plpgsql STABLE AS $$
    DECLARE r record;
    BEGIN
      SELECT * INTO r FROM private.field_account_cycle_review_right(p_tenant_id, p_legal_entity_id, p_currency);
      ${edit};
      state := r.state; holds := r.holds; review := r.review; lines := r.lines; items := r.items;
      arrivals := r.arrivals; later_count := r.later_count; ends_at := r.ends_at; checked_at := r.checked_at;
      compared := r.compared; gaps_checked := r.gaps_checked; misplaced := r.misplaced;
      review_sha256 := private.field_account_digest(review::text);
    END $$`);
}

export async function countChange(
  db: Client,
  org: CycleScope,
  { account }: Pick<Account, "account">,
  { gift, line }: Given,
  amount: number,
  day: string,
) {
  const { rows } = await db.query(
    "SELECT id FROM public.posted_gift_entries WHERE posted_gift_id = $1",
    [gift],
  );

  await append(db, org, {
    gift,
    kind: "gift_correction",
    entries: [onAccount(account, line, amount), onControl(line, -amount)],
    coverage: [
      {
        source_kind: "entry",
        source_id: readRowId(rows[0]),
        posted_gift_line_id: line,
      },
    ],
    on: day,
  });
}
