import { randomUUID } from "node:crypto";

import type pg from "pg";

export { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";

export const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

export type Row = Record<string, unknown>;

export type Attempt = {
  ok: boolean;
  rows: Row[];
  code?: string;
  message?: string;
};

export type Tenant = {
  tenant: string;
  entity: string;
  fund: string;
  donor: string;
};

export type Caller = { user: string; assignment: string; tenant: string };

export async function inTx<T>(db: pg.Client, fn: () => Promise<T>) {
  await db.query("BEGIN");
  try {
    return await fn();
  } finally {
    await db.query("ROLLBACK");
  }
}

export async function role(db: pg.Client, name: "authenticated" | null) {
  await db.query(name ? `SET LOCAL ROLE ${name}` : "RESET ROLE");
}

export function attempt(
  db: pg.Client,
  sql: string,
  params: unknown[] = [],
): Promise<Attempt> {
  return attemptSteps(db, () => db.query(sql, params));
}

export async function attemptSteps(
  db: pg.Client,
  steps: () => Promise<pg.QueryResult | void>,
): Promise<Attempt> {
  await db.query("SAVEPOINT database_guard_steps");
  try {
    const result = await steps();
    return { ok: true, rows: result?.rows ?? [] };
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT database_guard_steps");
    const e = error as { code?: string; message?: string };
    return { ok: false, rows: [], code: e.code, message: e.message };
  } finally {
    await db.query("RELEASE SAVEPOINT database_guard_steps");
  }
}

export const outcome = (a: Attempt) =>
  a.ok ? "accepted" : `${a.code} ${a.message}`;

export async function seedTenant(
  db: pg.Client,
  label: string,
): Promise<Tenant> {
  await role(db, null);
  const tenant = randomUUID();
  const entity = randomUUID();
  const fund = randomUUID();
  await db.query(
    "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, $2, $1::uuid::text)",
    [tenant, `Database guards ${label}`],
  );
  await db.query(
    `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
     VALUES ($1, $2, 'Guard entity', 'US', 'usd', 'Guard Entity Inc.')`,
    [entity, tenant],
  );
  await db.query(
    `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name)
     VALUES ($1, $2, $3, 'Guard fund')`,
    [fund, tenant, entity],
  );
  const donor = (
    await db.query(
      `INSERT INTO public.donors (tenant_id, party_id, giving_preferences, total_given)
       VALUES ($1, public.donor_party_for_insert($1, NULL, NULL, NULL), '{}'::jsonb, 0)
       RETURNING id`,
      [tenant],
    )
  ).rows[0].id as string;
  return { tenant, entity, fund, donor };
}

async function feeCoverFund(db: pg.Client, side: Tenant) {
  await role(db, null);
  const existing = (
    await db.query(
      `SELECT id FROM public.funds
        WHERE tenant_id = $1 AND legal_entity_id = $2 AND is_reserved_fee_cover`,
      [side.tenant, side.entity],
    )
  ).rows[0] as { id: string } | undefined;
  if (existing) return existing.id;
  return (
    await db.query(
      `INSERT INTO public.funds (tenant_id, legal_entity_id, name, system_purpose)
       VALUES ($1, $2, 'Fee cover', 'fee_cover') RETURNING id`,
      [side.tenant, side.entity],
    )
  ).rows[0].id as string;
}

export type GiftLine = { amount: number; feeCover?: boolean };

export async function insertPostedGift(
  db: pg.Client,
  side: Tenant,
  gift: {
    amount: number;
    feeCoverCents?: number;
    anonymous?: boolean;
    eligibility?: "eligible" | "issuer_tax_id_missing";
    lines: GiftLine[];
  },
) {
  await role(db, null);
  const id = randomUUID();
  const eligibility = gift.eligibility ?? "eligible";
  await db.query(
    `INSERT INTO public.posted_gifts
       (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
        is_anonymous, amount, fee_cover_amount_cents, currency, gift_date,
        receipt_eligibility, receipt_ineligibility_reason, posted_by_mode)
     VALUES ($1, $2, $3, 'manual', $4, $5, $6, $7, $8, 'usd', current_date,
             $9, $10, 'human')`,
    [
      id,
      side.tenant,
      `guard-${id}`,
      side.donor,
      side.entity,
      gift.anonymous ?? false,
      gift.amount,
      gift.feeCoverCents ?? 0,
      eligibility,
      eligibility === "eligible" ? null : eligibility,
    ],
  );
  const feeFund = gift.lines.some((l) => l.feeCover)
    ? await feeCoverFund(db, side)
    : null;
  for (const [index, line] of gift.lines.entries()) {
    await db.query(
      `INSERT INTO public.posted_gift_lines
         (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, is_fee_cover, amount)
       VALUES ($1, $2, $3, 'usd', $4, $5, $6, $7)`,
      [
        side.tenant,
        id,
        side.entity,
        index + 1,
        line.feeCover ? feeFund : side.fund,
        line.feeCover === true,
        line.amount,
      ],
    );
  }
  return id;
}

export async function staffCaller(
  db: pg.Client,
  tenant: string,
  staffRole: "finance" | "development" = "finance",
): Promise<Caller> {
  await role(db, null);
  const user = randomUUID();
  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [user, `guard-${user}@example.test`],
  );
  const assignment = (
    await db.query(
      `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active)
       VALUES ($1, $2, 'staff', $3, true) RETURNING id`,
      [user, tenant, staffRole],
    )
  ).rows[0].id as string;
  return { user, assignment, tenant };
}

export async function asCaller(
  db: pg.Client,
  who: Caller,
  sql: string,
  params: unknown[] = [],
  headerTenant: string = who.tenant,
): Promise<Attempt> {
  await role(db, null);
  await db.query(
    `SELECT set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true),
            set_config('app.current_tenant_id', '', true)`,
    [
      JSON.stringify({ sub: who.user, role: "authenticated" }),
      JSON.stringify({
        "x-asym-tenant": headerTenant,
        "x-asym-assignment": who.assignment,
      }),
    ],
  );
  await role(db, "authenticated");
  const result = await attempt(db, sql, params);
  await role(db, null);
  await db.query(
    "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true), set_config('app.current_tenant_id', '', true)",
  );
  return result;
}
