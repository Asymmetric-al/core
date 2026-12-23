import { randomUUID } from "node:crypto";

import { expect } from "vitest";

import {
  asCaller,
  attempt,
  claimEvent,
  existingDonor,
  giftIntake,
  giftOf,
  outcomeOf,
  role,
  staff,
  storeEvent,
  work,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";

import type pg from "pg";
import { readRow, readRows, readStagedGift, readText } from "./postgres-result";

type Kind = "refund" | "dispute";

type Delivery = { id: string; kind: Kind; objectId: string; task: string };

function isTaskId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function deferredFixtures(db: pg.Client) {
  async function service(c: pg.Client, sql: string, args: unknown[]) {
    await role(c, null);
    await c.query("select set_config('app.current_tenant_id','',true)");
    await role(c, "service_role");
    const answer = await attempt(c, sql, args);
    await role(c, null);

    return outcomeOf(answer);
  }

  async function defer(
    side: Side,
    pi: string,
    kind: Kind,
    {
      status = kind === "refund" ? "succeeded" : "needs_response",
      objectId = (kind === "refund" ? "re_" : "dp_") +
        randomUUID().replaceAll("-", ""),
      amount = kind === "refund" ? 4000 : 1327,
    }: { status?: string; objectId?: string; amount?: number } = {},
  ): Promise<Delivery> {
    const refundType = status === "failed" ? "refund.failed" : "refund.updated";

    const { id } = await storeEvent(db, side, {
      type: kind === "refund" ? refundType : "charge.dispute.updated",
      payload: (base) => ({
        ...base,
        data: {
          object: {
            id: objectId,
            object: kind,
            amount,
            currency: "usd",
            status,
            payment_intent: pi,
            livemode: false,
          },
        },
      }),
    });

    const first = await claimEvent(db, id);

    const result = await service(
      db,
      "select public.defer_payment_event($1,$2) r",
      [id, first.attempt],
    );

    expect(result.outcome).toBe("deferred");

    if (!isTaskId(result.task_id)) {
      throw new Error("Missing task ID after payment deferral");
    }

    return { id, kind, objectId, task: result.task_id };
  }

  async function deferCharge(
    side: Side,
    pi: string,
    members: { id: string; status: "succeeded" | "failed" }[],
    options: {
      chargeId?: string;
      created?: number;
      more?: boolean;
      total?: number;
    } = {},
  ): Promise<Delivery> {
    const [primary] = members;

    if (!primary) {
      throw new Error("A charge fixture requires a refund");
    }

    const { id } = await storeEvent(db, side, {
      type: "charge.refunded",
      created: options.created,
      payload: (base) => ({
        ...base,
        data: {
          object: {
            object: "charge",
            id: options.chargeId ?? `ch_${randomUUID().replaceAll("-", "")}`,
            payment_intent: pi,
            currency: "usd",
            amount_refunded: options.total ?? 4000,
            refunds: {
              has_more: options.more ?? false,
              data: members.map((member) => ({
                ...member,
                object: "refund",
                payment_intent: pi,
                currency: "usd",
                amount: 4000,
              })),
            },
          },
        },
      }),
    });

    const first = await claimEvent(db, id);

    const result = await service(
      db,
      "select public.defer_payment_event($1,$2) r",
      [id, first.attempt],
    );

    expect(result.outcome).toBe("deferred");

    if (!isTaskId(result.task_id)) {
      throw new Error("Missing task ID after charge deferral");
    }

    return {
      id,
      kind: "refund",
      objectId: primary.id,
      task: result.task_id,
    };
  }

  const claim = (e: Delivery, c = db) =>
    service(c, `select public.claim_deferred_${e.kind}($1) r`, [e.id]);

  const reduce = (e: Delivery, n: unknown, c = db) =>
    service(c, `select public.reduce_deferred_${e.kind}($1,$2) r`, [e.id, n]);

  async function drain(e: Delivery) {
    const got = await claim(e);
    expect(got.claimed).toBe(true);

    return await reduce(e, got.attempt);
  }

  async function due(ids: string[]) {
    await role(db, "service_role");

    const rows = readRows(
      (
        await db.query(
          "select id from public.money_due_work(null) where id=any($1::uuid[]) order by id",
          [ids],
        )
      ).rows,
    );

    await role(db, null);

    return rows.map((r) => readText(r.id));
  }

  async function age(e: Delivery, attempts?: number) {
    await db.query(
      "update public.stripe_connect_events set next_attempt_at=clock_timestamp()-interval '1 day', process_attempts=coalesce($2,process_attempts) where id=$1",
      [e.id, attempts],
    );
  }

  async function cases(side: Side) {
    return readRows(
      (
        await db.query(
          `select c.id,c.kind,c.payment_object_id pi,c.resolution,c.resolved_at,c.resolved_by,
 t.id task,t.status,t.description from public.payment_event_cases c
 left join public.mission_control_task_links l on l.tenant_id=c.tenant_id and l.record_type='payment_event_case' and l.record_id=c.id::text
 left join public.mission_control_tasks t on t.tenant_id=l.tenant_id and t.id=l.task_id where c.tenant_id=$1`,
          [side.tenant],
        )
      ).rows,
    );
  }

  const openTasks = async (side: Side) =>
    readRows(
      (
        await db.query(
          "select id,description from public.mission_control_tasks where tenant_id=$1 and source_module='payments' and status in ('open','in_progress')",
          [side.tenant],
        )
      ).rows,
    );

  const fields = async (e: Delivery) =>
    readRow(
      (
        await db.query(
          `select s.process_attempts attempts,s.max_attempts budget,s.processing_status status,s.processing_outcome->>'outcome' outcome,
s.processing_outcome->>'case_id' case_id,s.raw_payload#>>'{data,object,id}' evidence,t.description,t.status task_status,
t.id task,t.issue_type,s.processing_outcome->>'recovery_attempt' recovery
from public.stripe_connect_events s left join public.mission_control_tasks t on t.tenant_id=s.tenant_id and t.id=(s.processing_outcome->>'task_id')::uuid where s.id=$1`,
          [e.id],
        )
      ).rows[0],
    );

  async function intake(side: Side, auto = true) {
    const admin = await staff(db, side, "admin");
    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=$1",
      [side.entity],
    );
    outcomeOf(
      await asCaller(
        db,
        admin,
        "select public.set_auto_posting_enabled($1,$2,$3) r",
        [side.tenant, auto, "Review test gifts"],
      ),
    );
    const email = `${randomUUID()}@example.test`;
    await existingDonor(db, side, { name: "Ada Giver", email });

    return await giftIntake(db, side, {
      lines: [{ amount: 10_000 }],
      contact: { email, first: "Ada", last: "Giver" },
    });
  }

  async function amounts(side: Side) {
    return readRow(
      (
        await db.query(
          `select (select refund_amount::int from public.donations where tenant_id=$1) refunded,
 (select amount::int from public.posted_gifts where tenant_id=$1) posted,
 array(select entry_kind||':'||amount_delta_cents from public.posted_gift_entries where tenant_id=$1 order by entry_kind) entries,
 array(select total_amount_cents::int from public.gift_receipt_facts where tenant_id=$1 order by facts_version) facts,
 array(select tax_deductible_amount_cents::int from public.gift_receipt_facts where tenant_id=$1 order by facts_version) deductible`,
          [side.tenant],
        )
      ).rows[0],
    );
  }

  async function stageLinkedGift(side: Side, pi: string, donation: string) {
    const success = await storeEvent(db, side, { pi, amount: 10_000 });
    expect((await work(db, success.id)).outcome).toBe("applied");

    return readStagedGift(await giftOf(db, donation)).id;
  }

  const post = (stage: string) =>
    service(db, "select public.auto_post_staged_gift($1) r", [stage]);

  const disputes = async (side: Side) =>
    readRows(
      (
        await db.query(
          `select dispute_id, status, amount_cents::int cents, reserved_cents::int reserved, loss_posted
       from public.gift_disputes where tenant_id=$1 order by amount_cents`,
          [side.tenant],
        )
      ).rows,
    );

  return {
    service,
    deferCharge,
    defer,
    claim,
    reduce,
    drain,
    due,
    age,
    cases,
    openTasks,
    fields,
    intake,
    amounts,
    stageLinkedGift,
    post,
    disputes,
  };
}
