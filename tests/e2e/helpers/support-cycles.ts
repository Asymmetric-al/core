import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";

import type { AuthMailEnv } from "./auth-mail";
import { DEMO, withOwner } from "./request-scope-reads";

const ZONE = "America/New_York";
const DEMO_USD = `p_tenant_id = '${DEMO}' and p_currency = 'usd'`;

const SEAMS = [
  "private.field_accounts_started_at(uuid, uuid, text)",
  "private.field_account_opening(uuid, uuid, text)",
];

export interface SupportCycles {
  readonly startsOn: string;
  readonly through: string;
  readonly postGift: (day: number, minor: number) => Promise<string>;
  readonly countGift: (gift: string) => Promise<void>;
  readonly closes: () => Promise<{ number: string; closing: string }[]>;
  readonly remove: () => Promise<void>;
}

export async function startSupportCycles(
  env: AuthMailEnv | null,
): Promise<SupportCycles> {
  if (!env) {
    throw new Error("The support cycles need the local stack");
  }

  const today = new Date();
  const gifts: string[] = [];

  const dateIn = (monthsAgo: number, day: number) =>
    new Date(
      Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - monthsAgo, day),
    )
      .toISOString()
      .slice(0, 10);

  const startsOn = dateIn(2, 1);

  const seams = await withOwner(env, async (db) => {
    const { rows } = await db.query<{ body: string }>(
      "select pg_get_functiondef(f::regprocedure) as body from unnest($1::text[]) as f",
      [SEAMS],
    );

    await db.query(`
      create or replace function private.field_accounts_started_at(
        p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
        out started_at timestamptz, out cutover_zone text)
      returns record language sql stable set search_path = '' as $$
        select '${startsOn}'::timestamp at time zone '${ZONE}', '${ZONE}'::text where ${DEMO_USD} $$;
      create or replace function private.field_account_opening(
        p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
        out basis text, out through_date date, out captured_cursor bigint,
        out manifest_id uuid, out manifest_sha256 text)
      returns record language sql stable set search_path = '' as $$
        select 'no_prior_position'::text, '${startsOn}'::date, 0::bigint,
               '${randomUUID()}'::uuid, repeat('a', 64) where ${DEMO_USD} $$`);

    return rows.map(({ body }) => body);
  });

  const postGift = (day: number, minor: number) =>
    withOwner(env, async (db) => {
      const gift = randomUUID();
      gifts.push(gift);
      await db.query("begin");
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.posted_gifts
           (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount,
            currency, gift_date, posted_at, receipt_eligibility, posted_by_mode)
         select $1::uuid, $2, $1::uuid::text, 'manual',
                (select id from public.donors where tenant_id = $2 order by id limit 1), id, $3,
                'usd', $4::date, ($4::date + time '12:00') at time zone '${ZONE}', 'eligible', 'human'
           from public.legal_entities where tenant_id = $2`,
        [gift, DEMO, minor, dateIn(2, day)],
      );
      await db.query(
        `insert into public.posted_gift_lines
           (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, missionary_id, amount)
         select tenant_id, $1, legal_entity_id, 'usd', 1, fund_id, missionary_id, $3
           from private.field_support_sources where tenant_id = $2 and version = 1
          order by recorded_at, id limit 1`,
        [gift, DEMO, minor],
      );
      await db.query("commit");

      return gift;
    });

  const countGift = (gift: string) =>
    withOwner(env, async (db) => {
      const { rows } = await db.query<{ result: string }>(
        "select private.process_field_account_gift($1, $2, false) as result",
        [DEMO, gift],
      );

      expect(rows).toEqual([{ result: "settled" }]);
    });

  return {
    startsOn,
    through: dateIn(1, 0),
    postGift,
    countGift,
    closes: () =>
      withOwner(env, async (db) => {
        const { rows } = await db.query<{ number: string; closing: string }>(
          `select number::text, account_closing::text as closing
             from private.field_account_closes where tenant_id = $1 order by number`,
          [DEMO],
        );

        return rows;
      }),
    remove: () =>
      withOwner(env, async (db) => {
        await db.query("begin");

        for (const body of seams) {
          await db.query(body);
        }

        for (const [table, column] of [
          ["posted_gift_lines", "posted_gift_id"],
          ["posted_gifts", "id"],
        ]) {
          await db.query(
            `alter table public.${table} disable trigger ${table}_no_mutate`,
          );
          await db.query(
            `delete from public.${table} where ${column} = any($1::uuid[])`,
            [gifts],
          );
          await db.query(
            `alter table public.${table} enable always trigger ${table}_no_mutate`,
          );
        }

        await db.query("commit");
      }),
  };
}
