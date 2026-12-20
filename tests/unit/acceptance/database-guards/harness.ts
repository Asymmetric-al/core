import { randomUUID } from "node:crypto";

import { readRowId } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-p2r1a-harness";

import type pg from "pg";

export type Tenant = {
  tenant: string;
  entity: string;
  fund: string;
  donor: string;
};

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

  const donor = readRowId(
    (
      await db.query(
        `INSERT INTO public.donors (tenant_id, party_id, giving_preferences, total_given)
       VALUES ($1, public.donor_party_for_insert($1, NULL, NULL, NULL), '{}'::jsonb, 0)
       RETURNING id`,
        [tenant],
      )
    ).rows[0],
  );

  return { tenant, entity, fund, donor };
}

async function feeCoverFund(db: pg.Client, side: Tenant) {
  await role(db, null);

  const existing: unknown = (
    await db.query(
      `SELECT id FROM public.funds
        WHERE tenant_id = $1 AND legal_entity_id = $2 AND is_reserved_fee_cover`,
      [side.tenant, side.entity],
    )
  ).rows[0];

  if (existing !== undefined) {
    return readRowId(existing);
  }

  return readRowId(
    (
      await db.query(
        `INSERT INTO public.funds (tenant_id, legal_entity_id, name, system_purpose)
       VALUES ($1, $2, 'Fee cover', 'fee_cover') RETURNING id`,
        [side.tenant, side.entity],
      )
    ).rows[0],
  );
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
