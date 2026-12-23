import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { readRowId } from "../issue-2681/postgres-result";
import type { readRow } from "../issue-2681/postgres-result";
import {
  claim,
  enqueue,
  giftIntake,
  guardUpdate,
  paymentIntent,
  recordReference,
  report,
  role,
  storeEvent,
  work,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import { addDonor } from "./native-books-harness";

async function asGuard(
  db: Client,
  side: Side,
  sql: string,
  values: (string | number | null)[],
) {
  const answer = await guardUpdate(db, side.tenant, sql, values);

  if (!answer.ok) {
    throw new Error(`Not stored: ${answer.code} ${answer.message}`);
  }
}

async function expectOutcome(db: Client, event: string, kind: string) {
  const outcome = await work(db, event);

  if (outcome.kind !== kind && outcome.outcome !== kind) {
    throw new Error(`Expected ${kind}, got ${JSON.stringify(outcome)}`);
  }
}

export async function paidAfterAbandon(db: Client, side: Side) {
  const intake = await giftIntake(db, side);
  const pi = paymentIntent();
  await recordReference(db, intake.donationId, pi);
  await asGuard(
    db,
    side,
    "UPDATE public.donations SET status = 'abandoned', abandoned_by = 'staff' WHERE id = $1",
    [intake.donationId],
  );
  const event = await storeEvent(db, side, { pi, amount: intake.amount });
  await expectOutcome(db, event.id, "paid_after_abandon");
}

async function parkedRequest(db: Client, side: Side) {
  const intake = await giftIntake(db, side);

  const operation = readRowId(
    (await enqueue(db, side, intake.donationId)).rows[0],
  );

  await claim(db, operation);
  await report(db, operation, 1, {
    result: "unknown",
    retry_delay_seconds: 30,
    error_code: "stripe_timeout",
  });
  await asGuard(
    db,
    side,
    "UPDATE public.donation_saga_outbox SET status = 'parked' WHERE id = $1",
    [operation],
  );
  const pi = paymentIntent();
  await recordReference(db, intake.donationId, pi);

  return { ...intake, operation, pi };
}

const succeededFor = async (
  db: Client,
  side: Side,
  {
    pi,
    amount,
    operation,
    donationId,
  }: Awaited<ReturnType<typeof parkedRequest>>,
) =>
  await storeEvent(db, side, {
    pi,
    amount,
    metadata: { asym_operation: operation, asym_intake: donationId },
  });

export async function paidWhileParked(db: Client, side: Side) {
  const request = await parkedRequest(db, side);
  const event = await succeededFor(db, side, request);
  await expectOutcome(db, event.id, "paid_while_parked");
}

export async function successHeldAsEvidence(db: Client, side: Side) {
  const request = await parkedRequest(db, side);
  await asGuard(
    db,
    side,
    `INSERT INTO public.payment_repair_cases (tenant_id, kind, operation_id, donation_id)
     VALUES ($1, 'outcome_unknown', $2, $3)`,
    [side.tenant, request.operation, request.donationId],
  );
  const event = await succeededFor(db, side, request);
  await expectOutcome(db, event.id, "case_evidence");
}

export async function eventCase(
  db: Client,
  side: Side,
  kind: string,
  type = "payment_intent.succeeded",
) {
  const pi = paymentIntent();
  const event = await storeEvent(db, side, { pi, type, amount: 5000 });
  const intake = await giftIntake(db, side);
  const unmatched = kind === "unmatched_payment";
  await asGuard(
    db,
    side,
    `INSERT INTO public.payment_event_cases
       (tenant_id, kind, event_id, payment_object_id, donation_id, legal_entity_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      side.tenant,
      kind,
      event.id,
      pi,
      unmatched ? null : intake.donationId,
      unmatched ? null : side.entity,
    ],
  );
}

export async function comparisonCase(
  db: Client,
  side: Side,
  kind: string,
  paidAt: string | null = null,
) {
  const intake = await giftIntake(db, side);
  const unmatched = kind === "unmatched_payment";
  const pi = paymentIntent();
  await asGuard(
    db,
    side,
    `INSERT INTO public.payment_event_cases
       (tenant_id, kind, payment_object_id, donation_id, legal_entity_id,
        provenance, provider_account_ref, livemode, provider_object)
     VALUES ($1, $2, $3, $4, $5, 'reconciliation', $6, false,
             jsonb_build_object('id', $3::text, 'paid_at', extract(epoch FROM $7::timestamptz)::bigint))`,
    [
      side.tenant,
      kind,
      pi,
      unmatched ? null : intake.donationId,
      unmatched ? null : side.entity,
      side.account,
      paidAt,
    ],
  );
}

export async function processedEvent(
  db: Client,
  side: Side,
  type: string,
  effect: string,
) {
  const intake = await giftIntake(db, side);

  const event = await storeEvent(db, side, {
    pi: paymentIntent(),
    type,
    amount: intake.amount,
  });

  await role(db, null);
  await db.query(
    `UPDATE public.stripe_connect_events
        SET processing_status = 'processed',
            processing_outcome = jsonb_build_object('effect', $2::text, 'donation_id', $3::text)
      WHERE id = $1`,
    [event.id, effect, intake.donationId],
  );
}

const paidInvoice =
  (paidAt: string) => (event: ReturnType<typeof readRow>) => ({
    ...event,
    data: {
      object: {
        object: "invoice",
        status_transitions: { paid_at: Date.parse(paidAt) / 1000 },
      },
    },
  });

export async function processedWithoutGift(
  db: Client,
  side: Side,
  donation: string | null,
) {
  await giftIntake(db, side);
  const event = await storeEvent(db, side, { amount: 5000 });
  await role(db, null);
  await db.query(
    `UPDATE public.stripe_connect_events
        SET processing_status = 'processed',
            processing_outcome = jsonb_build_object('effect', 'succeeded', 'donation_id', $2::text)
      WHERE id = $1`,
    [event.id, donation],
  );
}

export async function recurringCase(
  db: Client,
  side: Side,
  paid: number,
  dates?: { paidAt: string; received: string },
) {
  const [group, cohort, leg, invoice] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];

  const event = await storeEvent(db, side, {
    type: "invoice.paid",
    ...(dates && {
      created: Date.parse(dates.received) / 1000,
      payload: paidInvoice(dates.paidAt),
    }),
  });

  await role(db, null);
  await db.query(
    `INSERT INTO public.recurring_groups
       (tenant_id, id, legal_entity_id, binding_id, provider_account_id, livemode, currency, cadence,
        cover_fees, pm_class, is_anonymous, surface, key_digest, req_digest, needs_proof,
        commitment_status, commitment_revision)
     VALUES ($1, $2, $3, $4, $5, false, 'usd', 'monthly', false, 'card', false, 'website', $6,
             repeat('b', 64), false, 'active', 1)`,
    [
      side.tenant,
      group,
      side.entity,
      side.binding,
      side.account,
      group.replaceAll("-", "").repeat(2),
    ],
  );
  await db.query(
    `INSERT INTO public.recurring_cohorts
       (tenant_id, id, group_id, binding_id, provider_account_id, livemode, ctrl_state, cohort_rev)
     VALUES ($1, $2, $3, $4, $5, false, 'managed', 1)`,
    [side.tenant, cohort, group, side.binding, side.account],
  );
  await db.query(
    `INSERT INTO public.recurring_execution_legs
       (tenant_id, id, cohort_id, leg_index, binding_epoch, provider_account_id, livemode,
        is_current, sub_id, p_status)
     VALUES ($1, $2, $3, 1, 1, $4, false, false, $5, 'canceled')`,
    [side.tenant, leg, cohort, side.account, `sub_${leg.replaceAll("-", "")}`],
  );
  await db.query(
    `INSERT INTO public.recurring_invoices
       (tenant_id, id, group_id, leg_id, provider_account_id, livemode, invoice_id, due_cents,
        paid_cents, currency, invoice_status)
     VALUES ($1, $2, $3, $4, $5, false, $6, 500, $7, 'usd', 'reconciliation_needed')`,
    [
      side.tenant,
      invoice,
      group,
      leg,
      side.account,
      `in_${invoice.replaceAll("-", "")}`,
      paid,
    ],
  );
  await db.query(
    `INSERT INTO public.recurring_invoice_cases
       (tenant_id, inv_row_id, event_id, kind, expected_cents, paid_cents, currency)
     VALUES ($1, $2, $3, 'amount_mismatch', 500, $4, 'usd')`,
    [side.tenant, invoice, event.id, paid],
  );
}

const STAGE = `INSERT INTO public.staged_gifts
       (tenant_id, donation_id, legal_entity_id, amount, currency, status, donor_match_status,
        allocation_status, review_reason)
     SELECT tenant_id, id, legal_entity_id, amount, 'usd', 'needs_review', 'needs_review',
            'single_allocation', 'held'
       FROM public.donations WHERE tenant_id = $1 AND id = $2`;

export async function stagedForUnpaid(db: Client, side: Side) {
  const { donationId } = await giftIntake(db, side);
  await asGuard(db, side, STAGE, [side.tenant, donationId]);
}

export async function stagedThenFailed(db: Client, side: Side) {
  await stagedForUnpaid(db, side);
  await asGuard(
    db,
    side,
    "UPDATE public.staged_gifts SET status = 'failed' WHERE tenant_id = $1",
    [side.tenant],
  );
}

export async function stagedWithoutEntity(db: Client, side: Side) {
  const donationId = randomUUID();
  await role(db, null);
  await db.query(
    `INSERT INTO public.donations (id, tenant_id, donor_id, amount, currency, status)
     VALUES ($1, $2, $3, 5000, 'usd', 'pending')`,
    [donationId, side.tenant, await addDonor(db, side.tenant)],
  );
  await db.query(STAGE, [side.tenant, donationId]);
}

export async function paidUnposted(db: Client, side: Side) {
  const { donationId } = await giftIntake(db, side);
  await role(db, null);
  await db.query(
    "UPDATE public.donations SET status = 'completed' WHERE tenant_id = $1 AND id = $2",
    [side.tenant, donationId],
  );
}
