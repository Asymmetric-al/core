import { randomUUID } from "node:crypto";

import { role } from "../issue-2681/wp8a-rest1-harness";

import type pg from "pg";
import type { Side } from "../issue-2681/wp8a-rest1-harness";

type Commitment = {
  donor?: string | null;
  worker?: string;
  fund?: string;
  needsProof?: boolean;
  status?: string;
  anonymous?: boolean;
  ctrl?: string;
  invoice?: string | null;
  amount?: number;
  currency?: string;
};

export async function commitment(
  db: pg.Client,
  side: Side,
  c: Commitment = {},
) {
  await role(db, null);
  const group = randomUUID();
  const line = randomUUID();
  const cohort = randomUUID();
  const leg = randomUUID();
  const sub = `sub_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
  await db.query(
    `INSERT INTO public.recurring_groups
      (tenant_id,id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
     VALUES ($1,$2,$3,$4,$5,$6,false,$10,'monthly',false,'card',$7,'website',md5($2::uuid::text)||md5($1::uuid::text),repeat('b',64),$8,$9,3)`,
    [
      side.tenant,
      group,
      c.donor ?? null,
      side.entity,
      side.binding,
      side.account,
      c.anonymous ?? false,
      c.needsProof ?? false,
      c.status ?? "active",
      c.currency ?? "usd",
    ],
  );
  await db.query(
    `INSERT INTO public.recurring_lines (tenant_id,id,group_id,legal_entity_id,line_num,fund_id,missionary_id,is_fee_cover,status)
     VALUES ($1,$2,$3,$4,1,$5,$6,false,'active')`,
    [
      side.tenant,
      line,
      group,
      side.entity,
      c.worker ? null : (c.fund ?? side.fund),
      c.worker ?? null,
    ],
  );

  for (const [rev, cents] of [
    [1, 1000],
    [2, c.amount ?? 2500],
  ]) {
    await db.query(
      `INSERT INTO public.recurring_line_terms (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,by_kind)
       VALUES ($1,$2,$3,$4,$4,$5,$6,false,$7,'2027-01-31','intake')`,
      [
        side.tenant,
        group,
        line,
        rev,
        c.worker ? null : (c.fund ?? side.fund),
        c.worker ?? null,
        cents,
      ],
    );
  }

  await db.query(
    `INSERT INTO public.recurring_cohorts (tenant_id,id,group_id,binding_id,provider_account_id,livemode,ctrl_state,cohort_rev)
     VALUES ($1,$2,$3,$4,$5,false,$6,1)`,
    [
      side.tenant,
      cohort,
      group,
      side.binding,
      side.account,
      c.ctrl ?? "managed",
    ],
  );
  await db.query(
    `INSERT INTO public.recurring_schedule_epochs (tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
     VALUES ($1,$2,1,'monthly','America/Chicago','2027-01-31',31,'2027-01-31')`,
    [side.tenant, cohort],
  );
  await db.query(
    `INSERT INTO public.recurring_execution_legs (tenant_id,id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,sub_id,is_current)
     VALUES ($1,$2,$3,1,1,$4,false,$5,true)`,
    [side.tenant, leg, cohort, side.account, sub],
  );

  let invoiceRow: string | null = null;

  if (c.invoice !== null) {
    invoiceRow = randomUUID();
    await db.query(
      `INSERT INTO public.recurring_invoices (tenant_id,id,group_id,leg_id,provider_account_id,livemode,invoice_id,due_cents,paid_cents,currency,invoice_status)
       VALUES ($1,$2,$3,$4,$5,false,$6,2500,0,'usd',$7)`,
      [
        side.tenant,
        invoiceRow,
        group,
        leg,
        side.account,
        `in_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
        c.invoice ?? "paid",
      ],
    );
  }

  return { group, line, cohort, leg, sub, invoiceRow };
}

export type Monthly = Awaited<ReturnType<typeof commitment>>;

export async function linkInvoice(
  db: pg.Client,
  side: Side,
  c: Monthly,
  gift: { donation: string; pi?: string | null },
) {
  await db.query(
    `INSERT INTO public.recurring_invoices
       (tenant_id,group_id,leg_id,provider_account_id,livemode,invoice_id,pi_id,due_cents,paid_cents,currency,invoice_status,donation_id)
     VALUES ($1,$2,$3,$4,false,$5,$6,2500,2500,'usd','paid',$7)`,
    [
      side.tenant,
      c.group,
      c.leg,
      side.account,
      `in_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
      gift.pi ?? null,
      gift.donation,
    ],
  );
}
