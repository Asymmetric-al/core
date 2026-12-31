import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { expect } from "vitest";
import { z } from "zod";
import type pg from "pg";

import { deferredFixtures } from "../issue-2681/wp8c2-deferred-harness";
import {
  asCaller,
  claimEvent,
  enqueue,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  outcomeOf,
  pay,
  paymentIntent,
  replica,
  seedTwoTenants,
  staff,
  storeEvent,
  work,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "../issue-2681/postgres-result";

export type Staff = Awaited<ReturnType<typeof staff>>;

export type MessageGift = { A: Side; pi: string; id: string };

const knownRefunds = z.array(
  z.looseObject({
    amount: z.number().optional(),
    on: z.string().optional(),
    state: z.string(),
  }),
);

const item = z.object({
  id: z.string(),
  kind: z.string(),
  generation: z.number(),
  message: z.looseObject({
    cause: z.string(),
    seen: z.string(),
    settle: z.string().optional(),
    countedRefunds: knownRefunds.optional(),
    otherRefunds: knownRefunds.optional(),
    returnedBy: z
      .looseObject({
        amount: z.number().optional(),
        failedAt: z.string().optional(),
      })
      .optional(),
  }),
});

export type StoppedItem = z.infer<typeof item>;

export const reference = (prefix: "re" | "dp" | "ch") =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

export const answerOf = (answer: {
  ok: boolean;
  message?: string;
  rows: unknown[];
}) => {
  expect(answer.ok, answer.message).toBe(true);

  return readCommand(answer.rows[0]);
};

const giftFund = async (db: pg.Client, side: Side) =>
  readRowId(
    (
      await db.query(
        "select id from public.funds where tenant_id=$1 and is_active and not is_reserved_fee_cover order by id limit 1",
        [side.tenant],
      )
    ).rows[0],
  );

export function settleKit(db: pg.Client) {
  const deferred = deferredFixtures(db);

  async function organization() {
    const { A, B } = await seedTwoTenants(db);
    const finance = await staff(db, A, "admin");
    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=$1",
      [A.entity],
    );

    return { A, B, finance };
  }

  async function gift(
    options: {
      post?: boolean;
      lines?: number[];
      feeCover?: number;
      paid?: boolean;
    } = {},
  ) {
    const { A, B, finance } = await organization();
    const admin = await staff(db, A, "admin");
    const email = `${randomUUID()}@example.test`;
    const donor = await existingDonor(db, A, { name: "Refund Donor", email });

    const feeCover =
      options.feeCover === undefined
        ? []
        : [
            {
              amount: options.feeCover,
              fund: await feeFund(db, A),
              fee: true,
            },
          ];

    const intake = await giftIntake(db, A, {
      lines: [
        ...(options.lines ?? [10_000]).map((amount) => ({ amount })),
        ...feeCover,
      ],
      contact: { email, first: "Refund", last: "Donor" },
    });

    const id = intake.donationId;

    if (options.paid === false) {
      const pi = paymentIntent();
      await db.query(
        "update public.donations set stripe_payment_intent_id=$2 where id=$1",
        [id, pi],
      );

      return { A, B, finance, admin, donor, id, pi, intake };
    }

    const { pi } = await pay(db, intake);

    if (options.post) {
      outcomeOf(
        await asCaller(
          db,
          admin,
          "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
          [A.tenant],
        ),
      );
      const stage = readStagedGift(await giftOf(db, id)).id;

      expect((await deferred.post(stage)).outcome).toBe("posted");
    }

    return { A, B, finance, admin, donor, id, pi, intake };
  }

  async function read(id: string) {
    const transport = await claimEvent(db, id);

    const answer = await deferred.service(
      db,
      "select public.defer_payment_event($1,$2) r",
      [id, transport.attempt],
    );

    expect(answer.outcome).toBe("deferred");
  }

  async function send(
    f: { A: Side; pi: string },
    type: string,
    object: JsonObject,
    options: { created?: number; livemode?: boolean } = {},
  ) {
    const event = await storeEvent(db, f.A, {
      type,
      created: options.created,
      livemode: options.livemode,
      payload: (base) => ({
        ...base,
        data: {
          object: {
            payment_intent: f.pi,
            livemode: options.livemode ?? false,
            currency: "usd",
            ...object,
          },
        },
      }),
    });

    await read(event.id);

    return event.id;
  }

  const lane = async (id: string) =>
    readText(
      readRow(
        (
          await db.query(
            "select case when event_type like 'charge.dispute.%' then 'dispute' else 'refund' end lane from public.stripe_connect_events where id=$1",
            [id],
          )
        ).rows[0],
      ).lane,
    );

  async function run(id: string) {
    const kind = await lane(id);

    const job = await deferred.service(
      db,
      `select public.claim_deferred_${kind}($1) r`,
      [id],
    );

    if (job.claimed !== true) {
      return { ...job, outcome: "not_claimed" };
    }

    return await deferred.service(
      db,
      `select public.reduce_deferred_${kind}($1,$2) r`,
      [id, job.attempt],
    );
  }

  async function deliver(
    f: { A: Side; pi: string },
    type: string,
    object: JsonObject,
    options: { created?: number; livemode?: boolean } = {},
  ) {
    const id = await send(f, type, object, options);
    const { outcome } = await run(id);

    return { id, outcome };
  }

  const refund = (
    f: { A: Side; pi: string },
    object: JsonObject = {},
    created?: number,
  ) =>
    deliver(
      f,
      "refund.updated",
      {
        object: "refund",
        id: reference("re"),
        status: "succeeded",
        amount: 4000,
        ...object,
      },
      { created },
    );

  const dispute = (
    f: { A: Side; pi: string },
    object: JsonObject = {},
    created?: number,
  ) =>
    deliver(
      f,
      "charge.dispute.updated",
      {
        object: "dispute",
        id: reference("dp"),
        status: "needs_response",
        amount: 2500,
        ...object,
      },
      { created },
    );

  async function lastAttempt(id: string) {
    await db.query(
      "update public.stripe_connect_events set next_attempt_at=clock_timestamp()-interval '1 day', process_attempts=7 where id=$1",
      [id],
    );
  }

  async function exhaust(
    sent: Awaited<ReturnType<typeof deliver>>,
    outcome: string,
  ) {
    expect(sent.outcome).toBe("waiting_for_evidence");
    await lastAttempt(sent.id);
    expect((await run(sent.id)).outcome).toBe(outcome);
  }

  async function unmatched(
    f: { A: Side; pi: string },
    kind: "refund" | "dispute" = "refund",
    object: JsonObject = {},
  ) {
    const first =
      kind === "refund" ? await refund(f, object) : await dispute(f, object);

    await exhaust(first, "needs_review");

    return first.id;
  }

  async function items(who: Staff, c: pg.Client = db) {
    const page = await asCaller(
      c,
      who,
      "select public.parked_provider_work(null,null,50) r",
      [],
    );

    expect(page.ok, page.message).toBe(true);

    return z
      .array(z.looseObject({ id: z.string(), kind: z.string() }))
      .parse(readCommand(page.rows[0]).items);
  }

  async function row(who: Staff, id: string, c: pg.Client = db) {
    const found = (await items(who, c)).find(
      (candidate) => candidate.id === id && candidate.kind === "event",
    );

    return found === undefined ? undefined : item.parse(found);
  }

  async function stopped(who: Staff, id: string, c: pg.Client = db) {
    const found = await row(who, id, c);

    if (!found) {
      throw new Error("The message is missing from the list");
    }

    return found;
  }

  const command = (
    who: Staff,
    id: string,
    generation: number,
    action: string,
    choice: JsonObject | null,
    { reason = "Checked with the provider", c = db } = {},
  ) =>
    asCaller(
      c,
      who,
      "select public.resolve_parked_provider_work('event',$1,$2,$3,$4,true,null,$5::jsonb) r",
      [id, generation, action, reason, choice ? JSON.stringify(choice) : null],
    );

  const retry = (who: Staff, seen: StoppedItem, c: pg.Client = db) =>
    command(
      who,
      seen.id,
      seen.generation,
      "retry",
      { seen: seen.message.seen },
      { c },
    );

  const identify = (who: Staff, seen: StoppedItem, c: pg.Client = db) =>
    command(
      who,
      seen.id,
      seen.generation,
      "retry",
      { seen: seen.message.seen, identify: true },
      { c },
    );

  const settle = (
    who: Staff,
    seen: StoppedItem,
    as = seen.message.settle ?? "already_recorded",
    c: pg.Client = db,
  ) =>
    command(
      who,
      seen.id,
      seen.generation,
      "abandon",
      { seen: seen.message.seen, as },
      { c },
    );

  const event = async (id: string) =>
    readRow(
      (
        await db.query(
          "select processing_status status, processing_outcome outcome, process_attempts attempts, max_attempts budget, dead_letter_at, processed_at, next_attempt_at<=clock_timestamp() due from public.stripe_connect_events where id=$1",
          [id],
        )
      ).rows[0],
    );

  const tasks = async (id: string) =>
    readRows(
      (
        await db.query(
          "select t.id, t.issue_type, t.status, t.description from public.mission_control_tasks t join public.mission_control_task_links l on l.tenant_id=t.tenant_id and l.task_id=t.id where l.record_type='stripe_connect_event' and l.record_id=$1 order by t.created_at, t.id",
          [id],
        )
      ).rows,
    );

  const refunds = async (f: MessageGift) =>
    readRows(
      (
        await db.query(
          "select refund_id, state, amount::int from private.gift_refunds where tenant_id=$1 and donation_id=$2 order by amount",
          [f.A.tenant, f.id],
        )
      ).rows,
    );

  const money = async (f: MessageGift) =>
    readRow(
      (
        await db.query(
          `select d.amount::int, d.refund_amount::int refunded, d.stripe_refund_ids ids, d.status,
             (select g.amount::int from public.posted_gifts g where g.tenant_id=d.tenant_id and g.donation_id=d.id) posted,
             (select count(*)::int from public.posted_gift_entries n join public.posted_gifts g on g.tenant_id=n.tenant_id and g.id=n.posted_gift_id where g.tenant_id=d.tenant_id and g.donation_id=d.id) entries
           from public.donations d where d.id=$1`,
          [f.id],
        )
      ).rows[0],
    );

  async function olderGift(
    side: Side,
    options: {
      amount?: number;
      refunded?: number;
      refundId?: string;
    } = {},
  ) {
    const donor = await existingDonor(db, side, { name: "Earlier Giver" });
    const pi = paymentIntent();

    const id = readRowId(
      (
        await db.query(
          "insert into public.donations(tenant_id,donor_id,amount,refund_amount,status,currency,stripe_payment_intent_id,stripe_refund_ids) values($1,$2,$3,$4,'completed','usd',$5,$6) returning id",
          [
            side.tenant,
            donor,
            options.amount ?? 10_000,
            options.refunded ?? 0,
            pi,
            options.refundId ? [options.refundId] : [],
          ],
        )
      ).rows[0],
    );

    return { A: side, id, pi };
  }

  async function deadLetter(id: string) {
    await replica(
      db,
      "update public.stripe_connect_events set processing_status='dead_letter',dead_letter_at=clock_timestamp(),process_attempts=8,processing_outcome='{\"outcome\":\"dead_letter\"}' where id=$1 returning id",
      [id],
    );
  }

  async function takePayment(id: string) {
    await db.query(
      "update public.stripe_connect_events set max_attempts=1 where id=$1",
      [id],
    );

    return await work(db, id);
  }

  async function adopt(
    who: Staff,
    side: Side,
    payment: string,
    amount: number,
    c: pg.Client = db,
  ) {
    const found = readRowId(
      (
        await c.query(
          "select id from public.payment_event_cases where tenant_id=$1 and event_id=$2 and resolved_at is null",
          [side.tenant, payment],
        )
      ).rows[0],
    );

    const lines = JSON.stringify([
      { fund_id: await giftFund(db, side), amount },
    ]);

    return answerOf(
      await asCaller(
        c,
        who,
        "select public.resolve_parked_provider_work('event_case',$1,0,'adopt','It is a gift',true,$2,$3::jsonb) r",
        [found, payment, lines],
      ),
    );
  }

  const caseRows = async (side: Side) =>
    readRows(
      (
        await db.query(
          "select kind, resolution, resolution_reason, resolved_by from public.payment_event_cases where tenant_id=$1 order by created_at",
          [side.tenant],
        )
      ).rows,
    );

  const decisions = async (id: string) =>
    readRows(
      (
        await db.query(
          "select outcome, reason, attempt_generation::int generation, actor_user_id, assignment_id from public.parked_provider_resolutions where item_id=$1 order by attempt_generation",
          [id],
        )
      ).rows,
    );

  const audit = async (id: string) =>
    readRows(
      (
        await db.query(
          "select user_id, details from public.audit_logs where resource_id=$1 and action='parked_provider_work_resolved'",
          [id],
        )
      ).rows,
    );

  return {
    ...deferred,
    organization,
    gift,
    olderGift,
    send,
    run,
    deliver,
    refund,
    dispute,
    unmatched,
    exhaust,
    lastAttempt,
    deadLetter,
    read,
    takePayment,
    adopt,
    items,
    row,
    stopped,
    command,
    retry,
    identify,
    settle,
    event,
    tasks,
    refundRows: refunds,
    money,
    caseRows,
    decisions,
    audit,
    enqueue,
    readInteger,
  };
}
