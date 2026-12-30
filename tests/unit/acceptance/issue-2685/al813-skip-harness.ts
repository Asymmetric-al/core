import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import {
  claimArgs,
  reportArgs,
} from "../../../../packages/api/src/donate/recurring-operations/run";
import type { RecurringProviderAnswer } from "../../../../packages/api/src/donate/recurring-contract";
import { invoiceApplyArgs } from "../../../../packages/api/src/stripe/payment-event-types";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  asCaller,
  attempt,
  claimEvent,
  outcomeOf,
  person,
  requiredFixture,
  role,
  seedTwoTenants,
  storeEvent,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";

const sid = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;

export type Caller = { user: string; tenant: string; assignment: string };

export type Gift = {
  side: Side;
  other: Side;
  group: string;
  cohort: string;
  leg: string;
  sub: string;
  customer: string;
  timeZone: string;
  lines: { id: string; item: string; cents: number }[];
  next: string;
  following: string;
  donor: Caller;
  donorId: string;
  missionary: Caller;
};

export type GiftOptions = {
  sides?: { A: Side; B: Side };
  cents?: [number, number];
  anchorDay?: number;
  timeZone?: string;
  status?: string;
  startedDaysAgo?: number;
};

export async function rowsOf(db: Client, sql: string, params: unknown[] = []) {
  await role(db, null);

  return readRows((await db.query(sql, params)).rows);
}

export async function asService(db: Client, sql: string, params: unknown[]) {
  await role(db, null);
  await db.query(
    "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
  );
  await role(db, "service_role");
  const result = await attempt(db, sql, params);
  await role(db, null);

  return result;
}

export async function member(
  db: Client,
  tenant: string,
  user: string,
  kind: "donor" | "missionary",
): Promise<Caller> {
  const [row] = await rowsOf(
    db,
    "INSERT INTO authz.memberships(tenant_id,user_id,role,is_active) VALUES ($1,$2,$3,true) RETURNING id",
    [tenant, user, kind],
  );

  return { user, tenant, assignment: readRowId(row) };
}

export function giftDay(year: number, month: number, day: number) {
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

  return new Date(Date.UTC(year, month, Math.min(day, last)))
    .toISOString()
    .slice(0, 10);
}

export function monthAfter(date: string, day: number) {
  const [year, month] = date.split("-").map(Number);

  return giftDay(requiredFixture(year), requiredFixture(month), day);
}

export function dayFrom(offset: number, timeZone = "UTC") {
  return new Intl.DateTimeFormat("sv-SE", { timeZone }).format(
    Date.now() + offset * 86_400_000,
  );
}

export async function skippableGift(
  db: Client,
  options: GiftOptions = {},
): Promise<Gift> {
  const { A, B } = options.sides ?? (await seedTwoTenants(db));
  const timeZone = options.timeZone ?? "UTC";
  const startedDaysAgo = options.startedDaysAgo ?? 40;

  const anchorDay =
    options.anchorDay ?? Math.min(Number(dayFrom(10).slice(8)), 28);

  const giver = await person(db, A, { link: true, donor: true });

  const recipient = await person(db, A, {
    link: true,
    worker: true,
    partyName: "Ruth Example",
  });

  const donor = await member(db, A.tenant, giver.user, "donor");

  const missionary = await member(db, A.tenant, recipient.user, "missionary");

  const group = randomUUID();
  const cohort = randomUUID();
  const leg = randomUUID();
  const sub = sid("sub");
  const customer = sid("cus");
  await rowsOf(
    db,
    `INSERT INTO public.recurring_groups
      (tenant_id,id,party_id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
     VALUES ($1,$2,$3,$4,$5,$6,$7,false,'usd','monthly',false,'card',false,'website',$2::uuid::text,'digest',false,$8,1)`,
    [
      A.tenant,
      group,
      giver.party,
      giver.donor,
      A.entity,
      A.binding,
      A.account,
      options.status ?? "active",
    ],
  );
  await rowsOf(
    db,
    `INSERT INTO public.recurring_cohorts(tenant_id,id,group_id,binding_id,provider_account_id,livemode,customer_id,ctrl_state,cohort_rev)
     VALUES ($1,$2,$3,$4,$5,false,$6,'managed',1)`,
    [A.tenant, cohort, group, A.binding, A.account, customer],
  );
  await rowsOf(
    db,
    `INSERT INTO public.recurring_schedule_epochs(tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
     VALUES ($1,$2,1,'monthly',$4,(now() at time zone 'UTC')::date-$5::integer,$3,(now() at time zone 'UTC')::date-$5::integer)`,
    [A.tenant, cohort, anchorDay, timeZone, startedDaysAgo],
  );
  await rowsOf(
    db,
    `INSERT INTO public.recurring_execution_legs(tenant_id,id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,sub_id,p_status,is_current)
     VALUES ($1,$2,$3,1,1,$4,false,$5,'active',true)`,
    [A.tenant, leg, cohort, A.account, sub],
  );

  const lines: Gift["lines"] = [];

  for (const [index, cents] of (options.cents ?? [4000, 3500]).entries()) {
    const id = randomUUID();
    const item = sid("si");
    const fund = index === 0 ? A.fund : null;
    const worker = index === 0 ? null : recipient.worker;
    await rowsOf(
      db,
      `INSERT INTO public.recurring_lines(tenant_id,id,group_id,legal_entity_id,line_num,fund_id,missionary_id,is_fee_cover,status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,false,'active')`,
      [A.tenant, id, group, A.entity, index + 1, fund, worker],
    );
    await rowsOf(
      db,
      `INSERT INTO public.recurring_line_terms(tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,by_kind,created_at)
       VALUES ($1,$2,$3,1,1,$4,$5,false,$6,(now() at time zone 'UTC')::date-$7::integer,'intake',now()-pg_catalog.make_interval(days => $7::integer))`,
      [A.tenant, group, id, fund, worker, cents, startedDaysAgo],
    );
    await rowsOf(
      db,
      `INSERT INTO public.recurring_item_bindings(tenant_id,leg_id,line_id,item_id,active_cents,is_current)
       VALUES ($1,$2,$3,$4,$5,true)`,
      [A.tenant, leg, id, item, cents],
    );
    lines.push({ id, item, cents });
  }

  const [schedule] = await rowsOf(
    db,
    "SELECT private.recurring_next_date($1::text,$2::integer,NULL::date)::text AS next",
    [timeZone, anchorDay],
  );

  const next = readText(readRow(schedule).next);

  return {
    side: A,
    other: B,
    group,
    cohort,
    leg,
    sub,
    customer,
    timeZone,
    lines,
    next,
    following: monthAfter(next, anchorDay),
    donor,
    donorId: requiredFixture(giver.donor),
    missionary,
  };
}

export async function giftBilledDaysAgo(db: Client, days: number) {
  const current = dayFrom(-days);

  const gift = await skippableGift(db, {
    anchorDay: Number(current.slice(8)),
  });

  return { gift, current };
}

export const SKIP_SQL =
  "SELECT public.skip_recurring_gift($1,$2,$3,$4,$5) AS r";

export type SkipInput = {
  date?: string | null;
  revision?: number;
  key?: string;
  who?: Caller;
};

export async function skip(db: Client, gift: Gift, input: SkipInput = {}) {
  const who = input.who ?? gift.donor;

  return await asCaller(db, who, SKIP_SQL, [
    who.tenant,
    gift.group,
    input.date === undefined ? gift.next : input.date,
    input.revision ?? 1,
    input.key ?? randomUUID(),
  ]);
}

export async function skipOp(db: Client, gift: Gift, input: SkipInput = {}) {
  return readText(outcomeOf(await skip(db, gift, input)).op_id);
}

export async function donorPage(db: Client, gift: Gift, who = gift.donor) {
  const answer = await asCaller(
    db,
    who,
    "SELECT public.donor_recurring_commitments($1,50) AS r",
    [who.tenant],
  );

  return requiredFixture(answer.rows[0]).r;
}

export async function claim(db: Client, op: string) {
  const args = claimArgs(op);

  return outcomeOf(
    await asService(db, "SELECT public.claim_recurring_op($1,$2) AS r", [
      args.p_op,
      args.p_lease,
    ]),
  );
}

export async function report(
  db: Client,
  op: string,
  attemptNumber: number,
  answer: RecurringProviderAnswer,
) {
  const args = reportArgs(op, attemptNumber, answer);

  return outcomeOf(
    await asService(
      db,
      "SELECT public.record_recurring_op_result($1,$2,$3) AS r",
      [args.p_op, args.p_attempt, args.p_res],
    ),
  );
}

export async function answerSkip(
  db: Client,
  gift: Gift,
  op: string,
  answer?: RecurringProviderAnswer,
) {
  const claimed = await claim(db, op);

  return await report(
    db,
    op,
    readInteger(claimed.attempt),
    answer ?? {
      result: "succeeded",
      providerObjectId: gift.sub,
      status: "active",
    },
  );
}

export function invoiceFor(
  gift: Pick<Gift, "customer" | "sub" | "lines">,
  date: string,
  id = sid("in"),
  lines = gift.lines,
) {
  const start = Date.parse(`${date}T12:00:00Z`) / 1000;
  const due = lines.reduce((sum, line) => sum + line.cents, 0);

  return {
    id,
    object: "invoice",
    amount_due: due,
    amount_paid: 0,
    currency: "usd",
    livemode: false,
    customer: gift.customer,
    created: start,
    billing_reason: "subscription_cycle",
    parent: {
      type: "subscription_details",
      subscription_details: { subscription: gift.sub },
    },
    lines: {
      object: "list",
      has_more: false,
      data: lines.map((line) => ({
        id: sid("il"),
        object: "line_item",
        amount: line.cents,
        currency: "usd",
        period: { start, end: start + 30 * 86_400 },
        parent: {
          type: "subscription_item_details",
          subscription_item_details: { subscription_item: line.item },
        },
      })),
    },
  } satisfies JsonObject;
}

export async function prepareInvoiceEvent(
  db: Client,
  gift: Gift,
  type: "created" | "finalized" | "voided" | "paid" | "payment_failed",
  invoice: ReturnType<typeof invoiceFor>,
) {
  const paid = type === "paid" && invoice.amount_due > 0;

  const object = paid
    ? { ...invoice, amount_paid: invoice.amount_due }
    : invoice;

  const stored = await storeEvent(db, gift.side, {
    type: `invoice.${type}`,
    created: invoice.created + 60,
    payload: (event) => ({ ...event, data: { object } }),
  });

  const claimed = await claimEvent(db, stored.id);

  const args = invoiceApplyArgs(
    stored.id,
    readInteger(claimed.attempt),
    paid
      ? {
          id: invoice.id,
          object: "invoice",
          payments: {
            object: "list",
            data: [
              {
                id: sid("inpay"),
                object: "invoice_payment",
                status: "paid",
                payment: { type: "payment_intent", payment_intent: sid("pi") },
              },
            ],
          },
        }
      : null,
  );

  return async (client: Client) =>
    outcomeOf(
      await asService(
        client,
        "SELECT public.apply_invoice(p_event => $1::uuid, p_attempt => $2::integer, p_payments => $3::jsonb) AS r",
        [
          args.p_event,
          args.p_attempt,
          args.p_payments === null ? null : JSON.stringify(args.p_payments),
        ],
      ),
    );
}

export async function invoiceEvent(
  db: Client,
  gift: Gift,
  type: Parameters<typeof prepareInvoiceEvent>[2],
  invoice: ReturnType<typeof invoiceFor>,
) {
  return await (
    await prepareInvoiceEvent(db, gift, type, invoice)
  )(db);
}

export async function dates(db: Client, gift: Gift) {
  return await rowsOf(
    db,
    `SELECT scheduled_date::text AS date, status, expected_cents::integer AS cents
       FROM public.recurring_occurrences
      WHERE tenant_id=$1 AND cohort_id=$2 ORDER BY scheduled_date`,
    [gift.side.tenant, gift.cohort],
  );
}

export async function operation(db: Client, op: string) {
  const [row] = await rowsOf(
    db,
    "SELECT request_kind, status, unknown_out, last_error, attempts FROM public.recurring_provider_ops WHERE id=$1",
    [op],
  );

  return row;
}

export async function makeDue(db: Client, op: string) {
  await rowsOf(
    db,
    "UPDATE public.recurring_provider_ops SET next_at=now()-interval '1 second' WHERE id=$1",
    [op],
  );
}

export async function parkUnknown(db: Client, op: string) {
  await rowsOf(
    db,
    `UPDATE public.recurring_provider_ops
        SET status='parked', park_reason='outcome_unknown', parked_at=now(), unknown_out=true
      WHERE id=$1`,
    [op],
  );
}

export async function lastAttempt(
  db: Client,
  op: string,
  earlierUnknown: boolean,
) {
  await rowsOf(
    db,
    `UPDATE public.recurring_provider_ops
        SET attempts=max_attempts-1, unknown_out=$2,
            sent_at=CASE WHEN $2 THEN now() END,
            send_deadline=CASE WHEN $2 THEN now()+interval '1 hour' END
      WHERE id=$1`,
    [op, earlierUnknown],
  );
}

export async function endLease(db: Client, op: string) {
  await rowsOf(
    db,
    "UPDATE public.recurring_provider_ops SET lease_at=now()-interval '1 second' WHERE id=$1",
    [op],
  );
}

export async function dateSkip(
  db: Client,
  gift: Gift,
  op: string,
  daysAgo: number,
) {
  await rowsOf(
    db,
    `UPDATE public.recurring_provider_ops
        SET req_params=jsonb_set(req_params,'{change,date}',to_jsonb(((now() at time zone 'UTC')::date-$2::integer)::text))
      WHERE id=$1`,
    [op, daysAgo],
  );
  await rowsOf(
    db,
    `UPDATE public.recurring_occurrences SET scheduled_date=(now() at time zone 'UTC')::date-$3::integer
      WHERE tenant_id=$1 AND id=(SELECT (req_params->>'occurrence_id')::uuid FROM public.recurring_provider_ops WHERE id=$2)`,
    [gift.side.tenant, op, daysAgo],
  );
}

export async function reviewTasks(db: Client, gift: Gift) {
  return await rowsOf(
    db,
    `SELECT issue_type, description FROM public.mission_control_tasks
      WHERE tenant_id=$1 AND issue_type LIKE 'recurring%' ORDER BY created_at, id`,
    [gift.side.tenant],
  );
}

export async function giftCount(db: Client, gift: Gift) {
  const [row] = await rowsOf(
    db,
    "SELECT count(*)::integer AS gifts FROM public.donations WHERE tenant_id=$1",
    [gift.side.tenant],
  );

  return readInteger(readRow(row).gifts);
}

export const movePast = (db: Client, gift: Gift, op: string) =>
  dateSkip(db, gift, op, 0);
