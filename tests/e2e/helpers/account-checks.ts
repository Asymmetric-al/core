import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import type { AuthMailEnv } from "./auth-mail";
import { DEMO, withOwner } from "./request-scope-reads";
import type { Person } from "./request-scope-reads";

const ZONE = "America/New_York";
const IN_SCOPE = `p_tenant_id = '${DEMO}' and p_currency = 'usd'`;

const SEAMS = [
  "private.field_accounts_started_at(uuid, uuid, text)",
  "private.field_account_opening(uuid, uuid, text)",
];

const APPEND_ONLY = [
  "private.field_account_integrity_events",
  "private.field_account_integrity_cases",
  "private.field_account_ingestion",
  "private.field_account_provider_dates",
  "private.field_account_entries",
  "private.field_account_coverage",
  "private.field_account_occurrences",
  "private.field_support_sources",
  "private.field_accounts",
  "private.field_support_assignments",
  "private.field_account_assessment_policies",
];

export interface AccountChecks {
  readonly givenOn: string;
  readonly start: () => Promise<void>;
  readonly missGift: (minor: number) => Promise<void>;
  readonly check: () => Promise<void>;
  readonly books: () => Promise<{
    balance: string;
    items: number;
    steps: string[];
  }>;
  readonly remove: () => Promise<void>;
}

async function removeFrom(
  db: Client,
  table: string,
  condition: string,
  values: readonly unknown[],
) {
  const trigger = `${table.split(".")[1]}_no_mutate`;
  await db.query(`alter table ${table} disable trigger ${trigger}`);
  await db.query(`delete from ${table} where ${condition}`, [...values]);
  await db.query(`alter table ${table} enable always trigger ${trigger}`);
}

export async function prepareAccountChecks(
  env: AuthMailEnv,
  { userId, rows: assignments }: Person,
  label: string,
): Promise<AccountChecks> {
  const today = new Date();
  const assignment = randomUUID();
  const account = randomUUID();
  const fund = randomUUID();
  const gifts: string[] = [];

  const twoMonthsAgoOn = (day: number) =>
    new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 2, day))
      .toISOString()
      .slice(0, 10);

  const startsOn = twoMonthsAgoOn(1);
  const givenOn = twoMonthsAgoOn(10);
  const finance = assignments[`${DEMO}:staff:finance`];

  const { entity, seams } = await withOwner(env, async (db) => {
    const { rows: entities } = await db.query<{ id: string }>(
      "select id from public.legal_entities where tenant_id = $1",
      [DEMO],
    );

    const { rows: functions } = await db.query<{ body: string }>(
      "select pg_get_functiondef(f::regprocedure) as body from unnest($1::text[]) as f",
      [SEAMS],
    );

    return {
      entity: entities[0]?.id,
      seams: functions.map(({ body }) => body),
    };
  });

  await withOwner(env, async (db) => {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.funds (id, tenant_id, legal_entity_id, name, fund_code, fund_kind, public_visibility)
       values ($1, $2, $3, $4, $5, 'project', 'hidden')`,
      [fund, DEMO, entity, `${label} fund`, `al1150-${fund.slice(0, 8)}`],
    );
    await db.query(
      `insert into private.field_support_assignments
         (id, tenant_id, legal_entity_id, label, created_at, created_by, created_by_assignment_id, command_id)
       values ($1, $2, $3, $4, now(), $5, $6, gen_random_uuid())`,
      [assignment, DEMO, entity, label, userId, finance],
    );
    await db.query(
      `insert into private.field_accounts
         (id, tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
       values ($1, $2, $3, $4, 'usd', 1)`,
      [account, DEMO, entity, assignment],
    );
    await db.query(
      `insert into private.field_support_sources
         (tenant_id, legal_entity_id, target_kind, fund_id, version, support_assignment_id,
          effective_from, recorded_at, recorded_by, recorded_by_assignment_id, command_id, command_line)
       values ($1, $2, 'fund', $3, 1, $4, '-infinity', now(), $5, $6, gen_random_uuid(), 1)`,
      [DEMO, entity, fund, assignment, userId, finance],
    );
    await db.query(
      `insert into private.field_account_assessment_policies
         (tenant_id, legal_entity_id, version, method, effective_from, command_id)
       values ($1, $2, 1, 'no_assessment', now(), gen_random_uuid())`,
      [DEMO, entity],
    );
    await db.query("commit");
  });

  return {
    givenOn,
    start: () =>
      withOwner(env, async (db) => {
        await db.query(`
          create or replace function private.field_accounts_started_at(
            p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
            out started_at timestamptz, out cutover_zone text)
          returns record language sql stable set search_path = '' as $$
            select '${startsOn}'::timestamp at time zone '${ZONE}', '${ZONE}'::text where ${IN_SCOPE} $$;
          create or replace function private.field_account_opening(
            p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
            out basis text, out through_date date, out captured_cursor bigint,
            out manifest_id uuid, out manifest_sha256 text)
          returns record language sql stable set search_path = '' as $$
            select 'no_prior_position'::text, '${startsOn}'::date, 0::bigint,
                   '${randomUUID()}'::uuid, repeat('a', 64) where ${IN_SCOPE} $$`);
      }),
    missGift: (minor) =>
      withOwner(env, async (db) => {
        const gift = randomUUID();
        gifts.push(gift);
        await db.query("begin");
        await db.query("set local session_replication_role = replica");
        await db.query(
          `insert into public.posted_gifts
             (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount,
              fee_cover_amount_cents, currency, gift_date, posted_at, recorded_outside_asym,
              receipt_eligibility, posted_by_mode, staged_gift_id, donation_id, payment_account_binding_id)
           values ($1::uuid, $2, $1::uuid::text, 'online_intake', gen_random_uuid(), $3, $4,
                   0, 'usd', $5::date, ($5::date + time '12:00') at time zone '${ZONE}', false,
                   'eligible', 'human', gen_random_uuid(),
                   (select id from public.donations where tenant_id = $2 order by id limit 1),
                   gen_random_uuid())`,
          [gift, DEMO, entity, minor, givenOn],
        );
        await db.query(
          `insert into public.posted_gift_lines
             (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount)
           values ($1, $2, $3, 'usd', 1, $4, $5)`,
          [DEMO, gift, entity, fund, minor],
        );
        await db.query("commit");
      }),
    check: () =>
      withOwner(env, async (db) => {
        await db.query("set role service_role");
        await db.query(
          "select public.check_field_account_integrity(p_legal_entity_id => $1, p_currency => 'usd')",
          [entity],
        );
      }),
    books: () =>
      withOwner(env, async (db) => {
        const { rows } = await db.query<{
          balance: string;
          items: number;
          steps: string[];
        }>(
          `select (select amount_minor::text from private.field_account_live_balance($1, $2)) as balance,
                  (select count(*)::int from private.field_account_occurrences where tenant_id = $1) as items,
                  array(select kind from private.field_account_integrity_events
                         where tenant_id = $1 order by case_id, number) as steps`,
          [DEMO, account],
        );

        return rows[0] ?? { balance: "", items: 0, steps: [] };
      }),
    remove: () =>
      withOwner(env, async (db) => {
        await db.query("begin");

        for (const body of seams) {
          await db.query(body);
        }

        for (const table of APPEND_ONLY) {
          await removeFrom(db, table, "tenant_id = $1", [DEMO]);
        }

        await removeFrom(
          db,
          "public.posted_gift_lines",
          "posted_gift_id = any($1::uuid[])",
          [gifts],
        );
        await removeFrom(db, "public.posted_gifts", "id = any($1::uuid[])", [
          gifts,
        ]);
        await db.query(
          "delete from private.field_account_integrity_checkpoints where tenant_id = $1",
          [DEMO],
        );
        await db.query("delete from public.funds where id = $1", [fund]);
        await db.query("commit");
      }),
  };
}
