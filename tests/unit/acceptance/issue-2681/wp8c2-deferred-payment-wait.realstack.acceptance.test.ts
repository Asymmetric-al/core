import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  claimEvent,
  existingDonor,
  giftIntake,
  giftOf,
  inTx,
  outcomeOf,
  pay,
  paymentIntent,
  pidOf,
  recordReference,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  twoSessions,
  work,
  type Side,
} from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

type Kind = "refund" | "dispute";
type Delivery = { id: string; kind: Kind; objectId: string; task: string };
const db = new pg.Client({ connectionString: ADMIN_URL });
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
  status = kind === "refund" ? "succeeded" : "needs_response",
  objectId = (kind === "refund" ? "re_" : "dp_") +
    randomUUID().replaceAll("-", ""),
  amount = kind === "refund" ? 4000 : 1327,
): Promise<Delivery> {
  const { id } = await storeEvent(db, side, {
    type:
      kind === "refund"
        ? status === "failed"
          ? "refund.failed"
          : "refund.updated"
        : "charge.dispute.updated",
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
  return { id, kind, objectId, task: result.task_id as string };
}
const claim = (e: Delivery, c = db) =>
  service(c, `select public.claim_deferred_${e.kind}($1) r`, [e.id]);
const reduce = (e: Delivery, n: unknown, c = db) =>
  service(c, `select public.reduce_deferred_${e.kind}($1,$2) r`, [e.id, n]);
async function drain(e: Delivery) {
  const got = await claim(e);
  expect(got.claimed).toBe(true);
  return reduce(e, got.attempt);
}
async function due(ids: string[]) {
  await role(db, "service_role");
  const rows = (
    await db.query(
      "select id from public.money_due_work(25) where id=any($1::uuid[]) order by id",
      [ids],
    )
  ).rows;
  await role(db, null);
  return rows.map((r) => r.id);
}
async function age(e: Delivery, attempts?: number) {
  await db.query(
    "update public.stripe_connect_events set next_attempt_at=clock_timestamp()-interval '1 day', process_attempts=coalesce($2,process_attempts) where id=$1",
    [e.id, attempts],
  );
}
async function cases(side: Side) {
  return (
    await db.query(
      `select c.id,c.kind,c.payment_object_id pi,c.resolution,c.resolved_at,c.resolved_by,
 t.id task,t.status,t.description from public.payment_event_cases c
 left join public.mission_control_task_links l on l.tenant_id=c.tenant_id and l.record_type='payment_event_case' and l.record_id=c.id::text
 left join public.mission_control_tasks t on t.tenant_id=l.tenant_id and t.id=l.task_id where c.tenant_id=$1`,
      [side.tenant],
    )
  ).rows;
}
const openTasks = async (side: Side) =>
  (
    await db.query(
      "select id,description from public.mission_control_tasks where tenant_id=$1 and source_module='payments' and status in ('open','in_progress')",
      [side.tenant],
    )
  ).rows;
const fields = async (e: Delivery) =>
  (
    await db.query(
      `select s.process_attempts attempts,s.max_attempts budget,s.processing_status status,s.processing_outcome->>'outcome' outcome,
s.processing_outcome->>'case_id' case_id,s.raw_payload#>>'{data,object,id}' evidence,t.description,t.status task_status,
t.id task,t.issue_type,s.processing_outcome->>'recovery_attempt' recovery
from public.stripe_connect_events s left join public.mission_control_tasks t on t.tenant_id=s.tenant_id and t.id=(s.processing_outcome->>'task_id')::uuid where s.id=$1`,
      [e.id],
    )
  ).rows[0];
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
  const email = randomUUID() + "@example.test";
  await existingDonor(db, side, { name: "Ada Giver", email });
  return giftIntake(db, side, {
    lines: [{ amount: 10000 }],
    contact: { email, first: "Ada", last: "Giver" },
  });
}
async function amounts(side: Side) {
  return (
    await db.query(
      `select (select refund_amount::int from public.donations where tenant_id=$1) refunded,
 (select amount::int from public.posted_gifts where tenant_id=$1) posted,
 array(select entry_kind||':'||amount_delta_cents from public.posted_gift_entries where tenant_id=$1 order by entry_kind) entries,
 array(select total_amount_cents::int from public.gift_receipt_facts where tenant_id=$1 order by facts_version) facts,
 array(select tax_deductible_amount_cents::int from public.gift_receipt_facts where tenant_id=$1 order by facts_version) deductible`,
      [side.tenant],
    )
  ).rows[0];
}
async function stageLinkedGift(side: Side, pi: string, donation: string) {
  const success = await storeEvent(db, side, { pi, amount: 10000 });
  expect((await work(db, success.id)).outcome).toBe("applied");
  return (await giftOf(db, donation))!.id;
}
const post = (stage: string) =>
  service(db, "select public.auto_post_staged_gift($1) r", [stage]);
const disputes = async (side: Side) =>
  (
    await db.query(
      `select dispute_id, status, amount_cents::int cents, reserved_cents::int reserved, loss_posted
       from public.gift_disputes where tenant_id=$1 order by amount_cents`,
      [side.tenant],
    )
  ).rows;
describe.skipIf(!ADMIN_URL)("bounded deferred payment evidence", () => {
  beforeAll(() => db.connect());
  afterAll(() => db.end());
  it.each(["refund", "dispute"] as const)(
    "waits through the last permitted %s attempt, then retains all evidence on one case and one task",
    (kind) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db),
          pi = paymentIntent(),
          first = await defer(A, pi, kind);
        for (let n = 2; n <= 7; n++) {
          expect((await drain(first)).outcome).toBe("waiting_for_evidence");
          expect(await fields(first)).toMatchObject({ attempts: n, budget: 8 });
          expect(await cases(A)).toEqual([]);
          expect(await claim(first)).toMatchObject({
            claimed: false,
            terminal: false,
          });
          await age(first);
        }
        expect((await drain(first)).outcome).toBe("needs_review");
        const [parked] = await cases(A);
        expect(parked).toMatchObject({
          kind: "unmatched_payment",
          pi,
          resolved_at: null,
          status: "open",
        });
        expect(parked.description).toMatch(/outside Core/i);
        const second = await defer(
            A,
            pi,
            kind === "refund" ? "dispute" : "refund",
          ),
          third = await defer(A, pi, kind);
        expect(await openTasks(A)).toHaveLength(1);
        for (const extra of [second, third]) {
          await age(extra, 7);
          await drain(extra);
        }
        for (const e of [first, second, third]) {
          await age(e);
          expect(await claim(e)).toMatchObject({
            claimed: false,
            terminal: true,
          });
          expect(await fields(e)).toMatchObject({
            attempts: 8,
            outcome: "needs_review",
            case_id: parked.id,
            evidence: e.objectId,
          });
        }
        expect(await cases(A)).toHaveLength(1);
        expect(await openTasks(A)).toEqual([
          { id: parked.task, description: parked.description },
        ]);
        expect(await due([first.id, second.id, third.id])).toEqual([]);
      }),
  );
  it("retires overdue attempt 41 rows on their next pass without consuming the next pass's refund slots", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const ids: string[] = [];
      for (let i = 0; i < 30; i++) {
        const e = await defer(A, paymentIntent(), "refund");
        await age(e, 41);
        expect(await claim(e)).toMatchObject({
          claimed: false,
          terminal: true,
        });
        expect(await fields(e)).toMatchObject({
          attempts: 41,
          outcome: "needs_review",
          evidence: e.objectId,
        });
        ids.push(e.id);
      }
      expect(await cases(A)).toHaveLength(30);
      const { pi } = await pay(db, await intake(A));
      const real = await defer(A, pi, "refund");
      expect(await due([...ids, real.id])).toEqual([real.id]);
      expect((await drain(real)).outcome).toBe("applied");
    }));
  it("keeps a two-attempt limit visible even if the original task was completed", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const e = await defer(A, paymentIntent(), "refund");
      await db.query(
        "update public.stripe_connect_events set max_attempts=2 where id=$1",
        [e.id],
      );
      await db.query(
        "update public.mission_control_tasks set status='completed',completed_at=now() where id=$1",
        [e.task],
      );
      expect((await drain(e)).outcome).toBe("needs_review");
      expect(await fields(e)).toMatchObject({
        attempts: 2,
        task_status: "open",
      });
      expect(await openTasks(A)).toHaveLength(1);
      expect(await cases(A)).toMatchObject([
        { status: "open", resolved_at: null },
      ]);
    }));
  it.each([
    { order: "old", exhaust: true },
    { order: "new", exhaust: true },
    { order: "old", exhaust: false },
    { order: "new", exhaust: false },
  ])(
    "keeps a live case owner after completion and closes it on the $order event (exhaust=$exhaust)",
    ({ order, exhaust }) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db),
          pi = paymentIntent(),
          first = await defer(A, pi, "refund", "failed");
        await age(first, 7);
        await drain(first);
        const [parked] = await cases(A);
        await db.query(
          "update public.mission_control_attention_items set status='dismissed',dismissed_at=now() where task_id=$1",
          [first.task],
        );
        await db.query(
          "update public.mission_control_tasks set status='completed',completed_at=now(),description='Checked by staff' where id=$1",
          [first.task],
        );
        const second = await defer(A, pi, "dispute", "won");
        expect(second.task).not.toBe(first.task);
        if (exhaust) {
          await age(second, 7);
          await drain(second);
        }
        expect(await openTasks(A)).toMatchObject([{ id: second.task }]);
        const third = await defer(A, pi, "dispute", "won", second.objectId);
        expect(third.task).toBe(second.task);
        if (exhaust) {
          await age(third, 7);
          await drain(third);
        }
        for (const e of [second, third])
          expect(await fields(e)).toMatchObject({
            task: second.task,
            ...(exhaust && { case_id: parked.id }),
            task_status: "open",
          });
        const links = await cases(A);
        expect(links).toHaveLength(2);
        expect(links).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: parked.id,
              task: first.task,
              status: "completed",
              description: "Checked by staff",
            }),
            expect.objectContaining({
              id: parked.id,
              task: second.task,
              status: "open",
              resolved_at: null,
            }),
          ]),
        );
        const attention = async () =>
          (
            await db.query(
              "select task_id,status from public.mission_control_attention_items where tenant_id=$1 and status='open'",
              [A.tenant],
            )
          ).rows;
        expect(await attention()).toEqual([
          { task_id: second.task, status: "open" },
        ]);
        const gift = await intake(A);
        await pay(db, gift, pi);
        const [one, two] =
          order === "old"
            ? ([first, second] as const)
            : ([second, first] as const);
        await drain(one);
        expect(await openTasks(A)).toHaveLength(1);
        expect(await cases(A)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: parked.id,
              task: first.task,
              resolution: "matched",
              description: "Checked by staff",
            }),
            expect.objectContaining({
              id: parked.id,
              task: second.task,
              resolution: "matched",
              status: "completed",
            }),
          ]),
        );
        expect(
          await post((await giftOf(db, gift.donationId))!.id),
        ).toMatchObject({ waiting_on: "deferred_event" });
        await drain(two);
        await drain(third);
        const current = (await fields(first)).task;
        expect(current).not.toBe(second.task);
        expect(await openTasks(A)).toMatchObject([{ id: current }]);
        expect(await attention()).toEqual([
          { task_id: current, status: "open" },
        ]);
        expect(
          (
            await db.query(
              "select status,dismissed_at from public.mission_control_attention_items where task_id=$1",
              [first.task],
            )
          ).rows,
        ).toEqual([{ status: "dismissed", dismissed_at: expect.any(Date) }]);
      }),
  );
  it("attaches a refund to the gift paid after the claim and before reduction", () =>
    twoSessions(db, ADMIN_URL, async (worker, _writer, { A }) => {
      await db.query("begin");
      const gift = await intake(A),
        pi = paymentIntent();
      const event = await defer(A, pi, "refund");
      await db.query("commit");
      await worker.query("begin");
      const got = await claim(event, worker);
      await worker.query("commit");
      await db.query("begin");
      await pay(db, gift, pi);
      await db.query("commit");
      await inTx(db, async () => {
        expect((await reduce(event, got.attempt)).outcome).toBe("applied");
        const active = await openTasks(A);
        expect(active).toHaveLength(1);
        expect(active[0].id).not.toBe(event.task);
        expect((await fields(event)).task).toBe(active[0].id);
        expect(
          (
            await db.query(
              "select details from public.mission_control_attention_items where tenant_id=$1 and status='open'",
              [A.tenant],
            )
          ).rows,
        ).toEqual([{ details: { contributionId: gift.donationId } }]);
        expect((await amounts(A)).entries).toEqual(["refund_reversal:-4000"]);
      });
    }));
  it("keeps the terminal instruction when an incomplete charge applies one refund", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const { pi } = await pay(db, await intake(A));
      const { id } = await storeEvent(db, A, {
        type: "charge.refunded",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "charge",
              id: "ch_" + randomUUID().replaceAll("-", ""),
              payment_intent: pi,
              currency: "usd",
              amount_refunded: 5000,
              refunds: {
                has_more: true,
                data: [
                  {
                    object: "refund",
                    id: "re_" + randomUUID().replaceAll("-", ""),
                    payment_intent: pi,
                    currency: "usd",
                    amount: 4000,
                    status: "succeeded",
                  },
                ],
              },
            },
          },
        }),
      });
      const initial = await claimEvent(db, id);
      await service(db, "select public.defer_payment_event($1,$2) r", [
        id,
        initial.attempt,
      ]);
      await db.query(
        "update public.stripe_connect_events set process_attempts=max_attempts-1 where id=$1",
        [id],
      );
      const got = await service(
        db,
        "select public.claim_deferred_refund($1) r",
        [id],
      );
      expect(
        (
          await service(db, "select public.reduce_deferred_refund($1,$2) r", [
            id,
            got.attempt,
          ])
        ).outcome,
      ).toBe("needs_review");
      expect(await amounts(A)).toMatchObject({
        refunded: 4000,
        posted: null,
        entries: [],
      });
      expect(await due([id])).toEqual([]);
      const row = (
        await db.query(
          "select summary from public.mission_control_attention_items where tenant_id=$1 and status='open'",
          [A.tenant],
        )
      ).rows;
      expect(row).toEqual([
        {
          summary: expect.stringMatching(
            /automatic checks ended.*confirmed refund/i,
          ),
        },
      ]);
    }));
  it.each(["dispute", "refund"] as const)(
    "checks the stage after a blocked final %s claim acquires the intake",
    (kind) =>
      twoSessions(db, ADMIN_URL, async (worker, _writer, { A }) => {
        await db.query("begin");
        const gift = await intake(A),
          pi = paymentIntent();
        await recordReference(db, gift.donationId, pi);
        const event = await defer(A, pi, kind);
        await age(event, 7);
        await db.query("commit");
        await db.query("begin");
        await stageLinkedGift(A, pi, gift.donationId);
        await worker.query("begin");
        const pid = await pidOf(worker);
        const pending = claim(event, worker);
        const waited = await blockedBy(db, pid);
        await db.query("commit");
        const got = await pending;
        await worker.query("commit");
        expect(waited).toBe(true);
        expect(got).toMatchObject({ claimed: true, attempt: 8 });
        await inTx(db, async () => {
          await age(event);
          expect(await claim(event)).toMatchObject({
            claimed: false,
            terminal: true,
          });
          expect(await due([event.id])).toEqual([]);
        });
      }),
  );
  it("reports both changes when a charge reinstates and confirms equal refunds", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const { pi } = await pay(db, await intake(A));
      const first = await defer(A, pi, "refund");
      await drain(first);
      const refund = {
        object: "refund",
        payment_intent: pi,
        currency: "usd",
        amount: 4000,
      };
      const { id } = await storeEvent(db, A, {
        type: "charge.refunded",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "charge",
              id: "ch_" + randomUUID().replaceAll("-", ""),
              currency: "usd",
              payment_intent: pi,
              amount_refunded: 4000,
              refunds: {
                data: [
                  { ...refund, id: first.objectId, status: "failed" },
                  {
                    ...refund,
                    id: "re_" + randomUUID().replaceAll("-", ""),
                    status: "succeeded",
                  },
                ],
              },
            },
          },
        }),
      });
      const initial = await claimEvent(db, id);
      await service(db, "select public.defer_payment_event($1,$2) r", [
        id,
        initial.attempt,
      ]);
      expect((await drain({ ...first, id })).outcome).toBe("applied");
      expect((await amounts(A)).entries).toEqual([
        "refund_reinstatement:4000",
        "refund_reversal:-4000",
        "refund_reversal:-4000",
      ]);
      const { description } = await fields(first);
      expect(description).toBe(
        "Confirmed refunds of 4000 minor units and reinstated 4000 minor units after refund failure. Review the gift balance and posting status.",
      );
    }));
  it("respects a live final lease, then parks it on expiry and refuses the stale reducer", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db),
        e = await defer(A, paymentIntent(), "dispute");
      await age(e, 7);
      const got = await claim(e);
      expect(got.attempt).toBe(8);
      expect(await claim(e)).toMatchObject({ claimed: false, terminal: false });
      await age(e);
      expect(await due([e.id])).toEqual([e.id]);
      expect(await claim(e)).toMatchObject({ claimed: false, terminal: true });
      expect(await cases(A)).toHaveLength(1);
      await expect(reduce(e, 8)).rejects.toThrow(/55000/);
      expect(await due([e.id])).toEqual([]);
    }));
  it("keeps verified live evidence outside the test tenant and every work queue", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const event = "evt_" + randomUUID().replaceAll("-", "");
      await role(db, "service_role");
      const id = (
        await db.query(
          `insert into public.stripe_connect_events
        (tenant_id,stripe_event_id,event_type,livemode,provider_account_id,event_created_at,payload_sha256,raw_payload,processing_status,processing_outcome)
        values(null,$1,'refund.updated',true,$2,now(),repeat('a',64),$3,'ignored','{"outcome":"mode_mismatch"}') returning id`,
          [
            event,
            A.account,
            {
              id: event,
              account: A.account,
              type: "refund.updated",
              livemode: true,
            },
          ],
        )
      ).rows[0].id;
      await role(db, null);
      expect(await claimEvent(db, id)).toMatchObject({
        claimed: false,
        terminal: true,
      });
      expect(await due([id])).toEqual([]);
      expect(await openTasks(A)).toEqual([]);
      expect(await cases(A)).toEqual([]);
    }));
  it("recovers a payment staged between an old exhausted wait and its first upgrade pass", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const gift = await intake(A),
        pi = paymentIntent();
      await recordReference(db, gift.donationId, pi);
      const e = await defer(A, pi, "refund");
      expect((await drain(e)).outcome).toBe("waiting_for_evidence");
      await age(e, 41);
      const success = await storeEvent(db, A, { pi, amount: 10000 });
      expect((await work(db, success.id)).outcome).toBe("applied");
      expect(await claim(e)).toMatchObject({ claimed: false, terminal: true });
      expect(await fields(e)).toMatchObject({
        attempts: 41,
        outcome: "awaiting_stage",
        task_status: "open",
      });
      expect(await due([e.id])).toEqual([e.id]);
      expect((await drain(e)).outcome).toBe("applied");
      expect((await amounts(A)).facts).toEqual([10000, 6000]);
      expect(await cases(A)).toEqual([]);
    }));
  it.each(["refund", "dispute"] as const)(
    "recovers a linked %s staged during a lost final ordinary lease just once",
    (kind) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const gift = await intake(A),
          pi = paymentIntent();
        await recordReference(db, gift.donationId, pi);
        const e = await defer(
          A,
          pi,
          kind,
          kind === "refund" ? "succeeded" : "lost",
        );
        await age(e, 7);
        expect(await claim(e)).toMatchObject({ claimed: true, attempt: 8 });
        const stage = await stageLinkedGift(A, pi, gift.donationId);
        expect(await claim(e)).toMatchObject({
          claimed: false,
          terminal: false,
        });
        expect(await post(stage)).toMatchObject({
          waiting_on: "deferred_event",
        });
        await age(e);
        expect(await claim(e)).toMatchObject({
          claimed: false,
          terminal: true,
        });
        expect(await fields(e)).toMatchObject({
          attempts: 8,
          task: e.task,
          task_status: "open",
        });
        expect(await due([e.id])).toEqual([e.id]);
        expect(await claim(e)).toMatchObject({ claimed: true, attempt: 9 });
        await expect(reduce(e, 8)).rejects.toThrow(/55000/);
        expect((await reduce(e, 9)).outcome).toBe("applied");
        expect(await fields(e)).toMatchObject({
          status: "processed",
          attempts: 9,
          budget: 9,
          recovery: "9",
        });
        expect(await cases(A)).toEqual([]);
        expect(await due([e.id])).toEqual([]);
        expect(await claim(e)).toMatchObject({
          claimed: false,
          terminal: true,
        });
        if (kind === "refund") {
          expect(await amounts(A)).toMatchObject({
            posted: 10000,
            refunded: 4000,
            entries: ["refund_reversal:-4000"],
            facts: [10000, 6000],
          });
        } else {
          expect(await disputes(A)).toMatchObject([
            {
              dispute_id: e.objectId,
              status: "lost",
              cents: 1327,
              loss_posted: false,
            },
          ]);
          expect((await amounts(A)).posted).toBeNull();
          expect(
            (
              await db.query(
                "select reason from public.staged_gift_holds where staged_gift_id=$1 and resolved_at is null",
                [stage],
              )
            ).rows,
          ).toEqual([{ reason: "dispute_review" }]);
        }
      }),
  );
  it.each(["refund", "dispute"] as const)(
    "does not invent new evidence after losing a final %s claim with a stage already present",
    (kind) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const { pi } = await pay(db, await intake(A));
        const e = await defer(A, pi, kind);
        await age(e, 7);
        expect((await claim(e)).attempt).toBe(8);
        await age(e);
        expect(await claim(e)).toMatchObject({
          claimed: false,
          terminal: true,
        });
        expect(await due([e.id])).toEqual([]);
        expect(await fields(e)).toMatchObject({
          attempts: 8,
          outcome: "needs_review",
          task_status: "open",
        });
      }),
  );
  it.each([
    { kind: "refund", earlyStart: false },
    { kind: "dispute", earlyStart: false },
    { kind: "refund", earlyStart: true },
    { kind: "dispute", earlyStart: true },
  ] as const)(
    "proves the stage arrived during a pre-upgrade final $kind lease (early transaction start $earlyStart)",
    ({ kind, earlyStart }) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db),
          gift = await intake(A),
          pi = paymentIntent();
        await recordReference(db, gift.donationId, pi);
        const e = await defer(
          A,
          pi,
          kind,
          kind === "refund" ? "succeeded" : "won",
        );
        await age(e, 7);
        expect((await claim(e)).attempt).toBe(8);
        await db.query(
          "update public.stripe_connect_events set processing_outcome=processing_outcome-'stage_missing_at_claim' where id=$1",
          [e.id],
        );
        const stage = await stageLinkedGift(A, pi, gift.donationId);
        expect(await claim(e)).toMatchObject({
          claimed: false,
          terminal: false,
        });
        // The historical lease ended one minute ago. Its start was three
        // minutes ago. Only the stage creator's processing time is reliable
        // when its transaction was already open at the claim.
        await db.query(
          `update public.staged_gifts set created_at=now()-interval '3 minutes' + $2::interval where id=$1`,
          [stage, earlyStart ? "-1 second" : "500 milliseconds"],
        );
        await db.query(
          `update public.stripe_connect_events set processed_at=now()-interval '3 minutes' + interval '500 milliseconds'
           where tenant_id=$1 and processing_outcome->>'staged_gift_id'=$2`,
          [A.tenant, stage],
        );
        await db.query(
          "update public.stripe_connect_events set next_attempt_at=now()-interval '1 minute' where id=$1",
          [e.id],
        );
        expect(await claim(e)).toMatchObject({
          claimed: false,
          terminal: true,
        });
        expect(await post(stage)).toMatchObject({
          waiting_on: "deferred_event",
        });
        expect(await due([e.id])).toEqual([e.id]);
        expect(await claim(e)).toMatchObject({ claimed: true, attempt: 9 });
        await expect(reduce(e, 8)).rejects.toThrow(/55000/);
        expect((await reduce(e, 9)).outcome).toBe("applied");
        expect(await fields(e)).toMatchObject({
          status: "processed",
          recovery: "9",
        });
        expect(await due([e.id])).toEqual([]);
        expect(await claim(e)).toMatchObject({
          claimed: false,
          terminal: true,
        });
      }),
  );
  it.each(["before", "equal", "wrong generation", "unlinked before"] as const)(
    "keeps an old final claim terminal with insufficient evidence (%s)",
    (timing) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db),
          gift = await intake(A),
          pi = paymentIntent();
        const early =
          timing === "unlinked before" ? await defer(A, pi, "refund") : null;
        await pay(db, gift, pi);
        const e = early ?? (await defer(A, pi, "refund"));
        await db.query(
          `update public.staged_gifts set created_at=now()-interval '3 minutes' + $2::interval
            where donation_id=$1`,
          [
            gift.donationId,
            timing === "equal"
              ? "0 seconds"
              : timing === "wrong generation"
                ? "1 second"
                : "-1 second",
          ],
        );
        // Keep the payment evidence aligned with the synthetic stage clock.
        await db.query(
          `update public.stripe_connect_events e set processed_at=s.created_at
           from public.staged_gifts s where e.tenant_id=s.tenant_id and s.donation_id=$1
           and e.processing_outcome->>'staged_gift_id'=s.id::text`,
          [gift.donationId],
        );
        await db.query(
          `update public.stripe_connect_events set process_attempts=8,next_attempt_at=now()-interval '1 minute',
             processing_outcome=processing_outcome||jsonb_build_object('outcome','refund_claimed','refund_attempt',$2::int)
            where id=$1`,
          [e.id, timing === "wrong generation" ? 7 : 8],
        );
        expect(await claim(e)).toMatchObject({
          claimed: false,
          terminal: true,
        });
        expect(await due([e.id])).toEqual([]);
        expect(await claim(e)).toMatchObject({
          claimed: false,
          terminal: true,
        });
        expect(await fields(e)).toMatchObject({
          attempts: 8,
          outcome: "needs_review",
          task_status: "open",
        });
      }),
  );
  it("fences the old attempt and never renews a lost recovery lease indefinitely", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db),
        pi = paymentIntent(),
        e = await defer(A, pi, "refund");
      await age(e, 7);
      await drain(e);
      await pay(db, await intake(A), pi);
      const got = await claim(e);
      expect(got).toMatchObject({ claimed: true, attempt: 9 });
      await expect(reduce(e, 8)).rejects.toThrow(/55000/);
      await age(e);
      expect(await claim(e)).toMatchObject({ claimed: false, terminal: true });
      expect(await due([e.id])).toEqual([]);
      expect(await fields(e)).toMatchObject({
        attempts: 9,
        outcome: "needs_review",
        task_status: "open",
      });
      expect((await amounts(A)).entries).toEqual([]);
    }));
  it.each(["inside", "after", "bound before success"] as const)(
    "books a refund once with payment timing %s, blocks early posting and preserves the receipt history",
    (when) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db),
          gift = await intake(A),
          pi = paymentIntent();
        if (when === "bound before success")
          await recordReference(db, gift.donationId, pi);
        const e = await defer(A, pi, "refund");
        expect((await drain(e)).outcome).toBe("waiting_for_evidence");
        if (when !== "inside") {
          await age(e, 7);
          await drain(e);
          expect(await due([e.id])).toEqual([]);
          expect(await cases(A)).toHaveLength(when === "after" ? 1 : 0);
        }
        if (when === "bound before success") {
          const success = await storeEvent(db, A, { pi, amount: 10000 });
          expect((await work(db, success.id)).outcome).toBe("applied");
        } else
          expect((await pay(db, gift, pi)).outcome.outcome).toBe("applied");
        const stage = (await giftOf(db, gift.donationId))!;
        expect(
          await service(db, "select public.auto_post_staged_gift($1) r", [
            stage.id,
          ]),
        ).toMatchObject({ outcome: "waiting", waiting_on: "deferred_event" });
        if (when === "inside") await age(e);
        expect(await due([e.id])).toEqual([e.id]);
        expect((await drain(e)).outcome).toBe("applied");
        expect(await amounts(A)).toEqual({
          refunded: 4000,
          posted: 10000,
          entries: ["refund_reversal:-4000"],
          facts: [10000, 6000],
          deductible: [10000, 6000],
        });
        expect((await fields(e)).description).toMatch(/confirm.*4000/i);
        expect((await fields(e)).description).not.toMatch(
          /changed no money|review and post/i,
        );
        if (when === "after")
          expect(await cases(A)).toMatchObject([
            {
              status: "completed",
              resolved_at: expect.any(Date),
              resolved_by: null,
            },
          ]);
        expect(await claim(e)).toMatchObject({
          claimed: false,
          terminal: true,
        });
        const failure = await defer(A, pi, "refund", "failed", e.objectId);
        await drain(failure);
        expect((await fields(failure)).description).toMatch(/reinstat.*4000/i);
        await drain(await defer(A, pi, "refund", "succeeded", e.objectId));
        expect(await amounts(A)).toEqual({
          refunded: 0,
          posted: 10000,
          entries: ["refund_reinstatement:4000", "refund_reversal:-4000"],
          facts: [10000, 6000, 10000],
          deductible: [10000, 6000, 10000],
        });
      }),
  );
  it.each(["success", "failure"] as const)(
    "nets only the confirmed 7000 cents when the late %s recovers first",
    (first) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const gift = await intake(A),
          pi = paymentIntent();
        const success = await defer(
          A,
          pi,
          "refund",
          "succeeded",
          undefined,
          7000,
        );
        await age(success, 7);
        await drain(success);
        expect(await cases(A)).toMatchObject([
          { task: success.task, status: "open" },
        ]);
        await recordReference(db, gift.donationId, pi);
        const failure = await defer(A, pi, "refund", "failed", undefined, 7000);
        expect(failure.task).not.toBe(success.task);
        await age(failure, 7);
        await drain(failure);
        const ids = [success.id, failure.id].sort();
        expect(await due(ids)).toEqual([]);
        const stage = await stageLinkedGift(A, pi, gift.donationId);
        expect(await due(ids)).toEqual(ids);
        expect(await post(stage)).toMatchObject({
          waiting_on: "deferred_event",
        });
        const [one, two] =
          first === "success"
            ? ([success, failure] as const)
            : ([failure, success] as const);
        await drain(one);
        expect(await post(stage)).toMatchObject({
          waiting_on: "deferred_event",
        });
        expect((await amounts(A)).posted).toBeNull();
        await drain(two);
        expect(
          (
            await db.query(
              "select refund_id, state, amount::int cents from private.gift_refunds where donation_id=$1 order by state",
              [gift.donationId],
            )
          ).rows,
        ).toEqual([
          { refund_id: success.objectId, state: "confirmed", cents: 7000 },
          { refund_id: failure.objectId, state: "failed", cents: 7000 },
        ]);
        expect(await cases(A)).toMatchObject([
          { task: success.task, status: "completed", resolution: "matched" },
        ]);
        for (const e of [success, failure]) {
          expect(await fields(e)).toMatchObject({
            status: "processed",
            task: failure.task,
            task_status: "open",
            issue_type: "payment_refund_review",
            attempts: 9,
          });
          expect(await claim(e)).toMatchObject({
            claimed: false,
            terminal: true,
          });
          await reduce(e, 9);
        }
        expect(await fields(failure)).toMatchObject({ outcome: "applied" });
        expect(await fields(success)).toMatchObject({
          outcome: first === "success" ? "awaiting_staff_posting" : "applied",
          description: expect.stringMatching(/confirm.*7000/i),
        });
        expect(await openTasks(A)).toHaveLength(1);
        expect(await due(ids)).toEqual([]);
        expect(await amounts(A)).toEqual({
          refunded: 7000,
          posted: 10000,
          entries: ["refund_reversal:-7000"],
          facts: [10000, 3000],
          deductible: [10000, 3000],
        });
      }),
  );
  it.each(["refund", "dispute"] as const)(
    "releases a clean gift when the recovered first failure and win settle, %s first",
    (first) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db),
          gift = await intake(A),
          pi = paymentIntent();
        await recordReference(db, gift.donationId, pi);
        const failure = await defer(A, pi, "refund", "failed"),
          win = await defer(A, pi, "dispute", "won");
        expect(win.task).toBe(failure.task);
        await age(failure, 7);
        expect((await drain(failure)).outcome).toBe("awaiting_stage");
        expect((await drain(win)).outcome).toBe("waiting_for_evidence");
        const stage = await stageLinkedGift(A, pi, gift.donationId);
        await age(win);
        const [one, two] =
          first === "refund"
            ? ([failure, win] as const)
            : ([win, failure] as const);
        expect((await drain(one)).outcome).toBe("applied");
        expect(await post(stage)).toMatchObject({
          waiting_on: "deferred_event",
        });
        expect((await drain(two)).outcome).toBe("applied");
        expect(await disputes(A)).toMatchObject([
          { status: "won", reserved: 0, loss_posted: false },
        ]);
        expect(await fields(failure)).toMatchObject({
          status: "processed",
          recovery: "9",
        });
        expect(await fields(win)).toMatchObject({
          status: "processed",
          task: failure.task,
        });
        expect((await post(stage)).outcome).toBe("posted");
        expect(await amounts(A)).toEqual({
          refunded: 0,
          posted: 10000,
          entries: [],
          facts: [10000],
          deductible: [10000],
        });
      }),
  );
  it.each(["pending", "requires_action"])(
    "keeps %s refund evidence after a recovered failure and a win settle",
    (status) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db),
          gift = await intake(A),
          pi = paymentIntent();
        await recordReference(db, gift.donationId, pi);
        const failure = await defer(A, pi, "refund", "failed");
        await age(failure, 7);
        await drain(failure);
        const stage = await stageLinkedGift(A, pi, gift.donationId);
        const pending = await defer(A, pi, "refund", status);
        const win = await defer(A, pi, "dispute", "won");
        for (const e of [pending, failure, win]) await drain(e);
        expect(
          (
            await db.query(
              "select amount::int cents from private.gift_refunds where donation_id=$1 and state='pending'",
              [gift.donationId],
            )
          ).rows,
        ).toEqual([{ cents: 4000 }]);
        expect(await fields(win)).toMatchObject({
          issue_type: "payment_event_deferred",
        });
        expect(await post(stage)).toMatchObject({
          waiting_on: "deferred_event",
        });
        expect((await amounts(A)).posted).toBeNull();
      }),
  );
  it.each(["pending", "requires_action"])(
    "retains a signed %s reservation while its recovery is still due",
    (status) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const pi = paymentIntent(),
          gift = await intake(A);
        const success = await defer(
          A,
          pi,
          "refund",
          "succeeded",
          undefined,
          7000,
        );
        await age(success, 7);
        await drain(success);
        await recordReference(db, gift.donationId, pi);
        const pending = await defer(A, pi, "refund", status);
        await age(pending, 7);
        await drain(pending);
        const stage = await stageLinkedGift(A, pi, gift.donationId);
        expect((await drain(success)).outcome).toBe("needs_review");
        expect(await due([success.id, pending.id])).toEqual([pending.id]);
        expect(await amounts(A)).toMatchObject({
          refunded: 0,
          posted: null,
          entries: [],
        });
        expect(await post(stage)).toMatchObject({
          waiting_on: "deferred_event",
        });
      }),
  );
  it.each(["invalid", "pending", "succeeded"])(
    "keeps %s evidence ahead of a competing recovered refund",
    (status) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const pi = paymentIntent(),
          gift = await intake(A);
        const late = await defer(A, pi, "refund", "succeeded", undefined, 7000);
        await age(late, 7);
        await drain(late);
        await pay(db, gift, pi);
        const other = await defer(A, pi, "refund", status);
        await drain(other);
        expect((await drain(late)).outcome).toBe("needs_review");
        expect(await fields(late)).toMatchObject({
          status: "deferred",
          task_status: "open",
        });
        expect(await due([late.id])).toEqual([]);
        expect(await amounts(A)).toMatchObject({
          refunded: status === "succeeded" ? 4000 : 0,
          posted: null,
          entries: [],
          facts: [],
        });
      }),
  );
  it("keeps a failure after an actual pre-post confirmation in review", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const gift = await intake(A),
        pi = paymentIntent();
      await recordReference(db, gift.donationId, pi);
      const failure = await defer(A, pi, "refund", "failed");
      await age(failure, 7);
      await drain(failure);
      const stage = await stageLinkedGift(A, pi, gift.donationId);
      const success = await defer(
        A,
        pi,
        "refund",
        "succeeded",
        failure.objectId,
      );
      await drain(success);
      expect((await amounts(A)).refunded).toBe(4000);
      await drain(failure);
      expect(await amounts(A)).toMatchObject({
        refunded: 0,
        posted: null,
        entries: [],
      });
      expect(await fields(failure)).toMatchObject({
        issue_type: "payment_event_deferred",
        description: expect.stringMatching(/reinstat.*4000/i),
      });
      expect(await post(stage)).toMatchObject({ waiting_on: "deferred_event" });
    }));
  it("updates a posted refund's task and keeps the manual posting description true after staff post", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db),
        gift = await intake(A, false),
        { pi } = await pay(db, gift);
      const e = await defer(A, pi, "refund");
      expect((await drain(e)).outcome).toBe("awaiting_staff_posting");
      expect((await fields(e)).description).toMatch(/confirm.*4000/i);
      const stage = (
        await db.query(
          "select id,updated_at::text revision from public.staged_gifts where donation_id=$1",
          [gift.donationId],
        )
      ).rows[0];
      const posted = await asCaller(
        db,
        await staff(db, A, "finance"),
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [
          A.tenant,
          stage.id,
          stage.revision,
          randomUUID(),
          "Post reviewed gift",
        ],
      );
      expect(posted.ok, posted.message).toBe(true);
      expect((await fields(e)).description).not.toMatch(
        /review and post|changed no money/i,
      );
      await drain(await defer(A, pi, "refund", "failed", e.objectId));
      expect((await fields(e)).description).toMatch(/reinstat.*4000/i);
      expect((await amounts(A)).entries).toEqual([
        "refund_reinstatement:4000",
        "refund_reversal:-4000",
      ]);
    }));
  it("keeps identical payment ids separate across organizations, then recovers only the staged dispute", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db),
        pi = paymentIntent(),
        a = await defer(A, pi, "dispute", "lost"),
        b = await defer(B, pi, "refund");
      for (const e of [a, b]) {
        await age(e, 41);
        await claim(e);
      }
      const [one] = await cases(A),
        [two] = await cases(B);
      expect(one).toMatchObject({ pi, status: "open" });
      expect(two).toMatchObject({ pi, status: "open" });
      expect(one.task).not.toBe(two.task);
      const admin = await staff(db, B, "admin");
      const page = outcomeOf(
        await asCaller(
          db,
          admin,
          "select public.parked_provider_work(null,null,25) r",
        ),
      );
      expect(page.items).toMatchObject([{ id: two.id, kind: "event_case" }]);
      const read = await asCaller(
        db,
        admin,
        "select id from public.mission_control_tasks where id=$1",
        [one.task],
      );
      expect(read.code).toBe("42501");
      const decision = await asCaller(
        db,
        admin,
        "select public.resolve_parked_provider_work('event_case',$1,0,'adopt','Review signed evidence',true,$2,null) r",
        [one.id, a.id],
      );
      expect(decision.code).toBe("P0002");
      await pay(db, await intake(A), pi);
      expect(await due([a.id, b.id])).toEqual([a.id]);
      expect((await drain(a)).outcome).toBe("applied");
      expect(
        (
          await db.query(
            "select status,amount_cents::int cents from public.gift_disputes where tenant_id=any($1::uuid[])",
            [[A.tenant, B.tenant]],
          )
        ).rows,
      ).toEqual([{ status: "lost", cents: 1327 }]);
      expect(await cases(A)).toMatchObject([
        { status: "completed", resolved_at: expect.any(Date) },
      ]);
      expect(await cases(B)).toEqual([two]);
      expect(await due([a.id, b.id])).toEqual([]);
    }));
  it.each([
    { first: "open", park: false },
    { first: "won", park: false },
    { first: "open", park: true },
    { first: "won", park: true },
  ])(
    "splits distinct disputes on attachment, $first first, parked=$park",
    ({ first, park }) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const pi = paymentIntent();
        const open = await defer(A, pi, "dispute");
        const won = await defer(A, pi, "dispute", "won", undefined, 2456);
        const repeat = await defer(
          A,
          pi,
          "dispute",
          "under_review",
          open.objectId,
        );
        expect([won.task, repeat.task]).toEqual([open.task, open.task]);
        expect(await openTasks(A)).toHaveLength(1);
        const order =
          first === "open" ? [open, won, repeat] : [won, repeat, open];
        if (park)
          for (const e of order) {
            await age(e, 7);
            await drain(e);
          }
        expect(await cases(A)).toHaveLength(park ? 1 : 0);
        const gift = await intake(A);
        await pay(db, gift, pi);
        for (const e of order) expect((await drain(e)).outcome).toBe("applied");
        expect(await disputes(A)).toMatchObject([
          {
            dispute_id: open.objectId,
            status: "open",
            cents: 1327,
            reserved: 1327,
          },
          { dispute_id: won.objectId, status: "won", cents: 2456, reserved: 0 },
        ]);
        const a = await fields(open),
          b = await fields(won);
        expect(a.task).not.toBe(b.task);
        expect((await fields(repeat)).task).toBe(a.task);
        expect(a.description).toMatch(/dispute open.*1,327.*reserved 1,327/i);
        expect(b.description).toMatch(/dispute won.*2,456.*reserved 0/i);
        expect((await openTasks(A)).map((t) => t.id).sort()).toEqual(
          [a.task, b.task].sort(),
        );
        const links = (
          await db.query(
            `select t.id, t.status, t.issue_type,
           array_agg(l.record_id order by l.record_id) filter (where l.record_type='stripe_connect_event') events,
           array_agg(l.record_id) filter (where l.record_type='donation') gifts
         from public.mission_control_tasks t left join public.mission_control_task_links l
           on l.tenant_id=t.tenant_id and l.task_id=t.id
         where t.tenant_id=$1 and t.source_module='payments' group by t.id`,
            [A.tenant],
          )
        ).rows;
        expect(links).toContainEqual({
          id: a.task,
          status: "open",
          issue_type: "payment_dispute",
          events: [open.id, repeat.id].sort(),
          gifts: [gift.donationId],
        });
        expect(links).toContainEqual({
          id: b.task,
          status: "open",
          issue_type: "payment_dispute",
          events: [won.id],
          gifts: [gift.donationId],
        });
        expect(links).toHaveLength(3);
        expect(links).toContainEqual(
          expect.objectContaining({
            id: open.task,
            status: "completed",
            events: order.map((e) => e.id).sort(),
          }),
        );
        if (park)
          expect(await cases(A)).toMatchObject([
            { task: open.task, resolution: "matched", status: "completed" },
          ]);
        expect(
          await post((await giftOf(db, gift.donationId))!.id),
        ).toMatchObject({ waiting_on: "dispute_reserved" });
      }),
  );
  it.each([
    { initial: "needs_response", next: "won", final: "won" },
    { initial: "won", next: "under_review", final: "won" },
    {
      initial: "warning_needs_response",
      next: "warning_closed",
      final: "closed",
    },
    {
      initial: "warning_closed",
      next: "warning_under_review",
      final: "closed",
    },
    { initial: "needs_response", next: "under_review", final: "open" },
  ])(
    "attaches once across a payment commit between claim and reduce ($initial then $next)",
    ({ initial, next, final }) =>
      twoSessions(db, ADMIN_URL, async (worker, _writer, { A }) => {
        await db.query("begin");
        const gift = await intake(A),
          pi = paymentIntent(),
          first = await defer(A, pi, "dispute", initial);
        await db.query("commit");
        await worker.query("begin");
        const got = await claim(first, worker);
        await worker.query("commit");
        await db.query("begin");
        await pay(db, gift, pi);
        await db.query("commit");
        await inTx(db, async () => {
          expect((await reduce(first, got.attempt)).outcome).toBe("applied");
          const second = await defer(A, pi, "dispute", next, first.objectId);
          await drain(second);
          const repeat = await defer(A, pi, "dispute", next, first.objectId);
          await drain(repeat);
          expect(await openTasks(A)).toMatchObject([{ id: second.task }]);
          expect((await fields(first)).task).toBe(second.task);
          expect(repeat.task).toBe(second.task);
          expect(await disputes(A)).toMatchObject([
            { status: final, reserved: final === "open" ? 1327 : 0 },
          ]);
          expect(
            (
              await db.query(
                `select record_type,record_id from public.mission_control_task_links
              where task_id=$1 order by record_type,record_id`,
                [second.task],
              )
            ).rows,
          ).toEqual([
            { record_type: "donation", record_id: gift.donationId },
            ...[first.id, second.id, repeat.id].sort().map((record_id) => ({
              record_type: "stripe_connect_event",
              record_id,
            })),
          ]);
        });
      }),
  );
  it("closes the unmatched task when a newer signed win is reduced before the parked loss", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const pi = paymentIntent();
      const loss = await defer(A, pi, "dispute", "lost");
      await age(loss, 7);
      expect((await drain(loss)).outcome).toBe("needs_review");
      const gift = await intake(A);
      await pay(db, gift, pi);
      const win = await defer(A, pi, "dispute", "won", loss.objectId);
      expect((await drain(win)).outcome).toBe("applied");
      expect(await due([loss.id])).toEqual([loss.id]);
      await drain(loss);
      expect(await fields(loss)).toMatchObject({
        status: "processed",
        outcome: "applied",
      });
      expect(await due([loss.id, win.id])).toEqual([]);
      expect(await cases(A)).toMatchObject([
        {
          status: "completed",
          resolved_at: expect.any(Date),
          resolution: "matched",
        },
      ]);
      expect(await disputes(A)).toEqual([
        {
          dispute_id: loss.objectId,
          status: "won",
          cents: 1327,
          reserved: 0,
          loss_posted: false,
        },
      ]);
      const stage = (await giftOf(db, gift.donationId))!.id;
      expect(await due([stage])).toEqual([stage]);
      expect((await post(stage)).outcome).toBe("posted");
      expect(await amounts(A)).toEqual({
        refunded: 0,
        posted: 10000,
        entries: [],
        facts: [10000],
        deductible: [10000],
      });
    }));
  it("folds pre-existing duplicate tasks into one case and recovers both stored refunds", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db),
        pi = paymentIntent(),
        first = await defer(A, pi, "refund");
      await db.query(
        "update public.mission_control_tasks set status='completed' where id=$1",
        [first.task],
      );
      const second = await defer(A, pi, "refund");
      expect(second.task).not.toBe(first.task);
      await db.query(
        "update public.mission_control_tasks set status='open' where id=$1",
        [first.task],
      );
      for (const e of [first, second]) {
        await age(e, 41);
        expect(await claim(e)).toMatchObject({
          claimed: false,
          terminal: true,
        });
      }
      expect(await cases(A)).toHaveLength(1);
      expect(await openTasks(A)).toHaveLength(1);
      await pay(db, await intake(A), pi);
      expect(await due([first.id, second.id])).toEqual(
        [first.id, second.id].sort(),
      );
      await drain(second);
      expect((await amounts(A)).posted).toBeNull();
      await drain(first);
      expect(await amounts(A)).toMatchObject({
        refunded: 8000,
        posted: 10000,
        entries: ["refund_reversal:-4000", "refund_reversal:-4000"],
      });
      expect(await cases(A)).toMatchObject([
        { status: "completed", resolved_at: expect.any(Date) },
      ]);
      expect(await due([first.id, second.id])).toEqual([]);
    }));
  it.each(["arrival", "case lock"])(
    "orders replacement after staff completion against a concurrent %s",
    (mode) =>
      twoSessions(db, ADMIN_URL, async (left, right, { A }) => {
        await db.query("begin");
        const pi = paymentIntent(),
          first = await defer(A, pi, "refund"),
          second = await defer(A, pi, "dispute");
        await age(first, 7);
        await drain(first);
        await age(second, 7);
        const got = await claim(second);
        const [parked] = await cases(A);
        await db.query(
          "update public.mission_control_tasks set status='completed',completed_at=clock_timestamp() where id=$1",
          [first.task],
        );
        const { id } = await storeEvent(db, A, {
          type: "refund.updated",
          payload: (base) => ({
            ...base,
            data: {
              object: {
                object: "refund",
                id: "re_" + randomUUID().replaceAll("-", ""),
                status: "succeeded",
                amount: 4000,
                currency: "usd",
                payment_intent: pi,
                livemode: false,
              },
            },
          }),
        });
        const next = await claimEvent(db, id);
        await db.query("commit");
        await left.query("begin");
        await right.query("begin");
        if (mode === "case lock") {
          await right.query(
            `select pg_advisory_xact_lock(hashtextextended(
          tenant_id::text||':'||provider_account_id||':'||livemode::text||':'||$2,2681))
          from public.stripe_connect_events where id=$1`,
            [second.id, pi],
          );
          const pid = await pidOf(left);
          const result = reduce(second, got.attempt, left);
          const waiting = await blockedBy(db, pid);
          const lock = await attempt(
            right,
            "select id from public.payment_event_cases where id=$1 for no key update nowait",
            [parked.id],
          );
          await right.query("commit");
          await result;
          await left.query("commit");
          expect(waiting).toBe(true);
          expect(lock.ok).toBe(true);
        } else {
          await reduce(second, got.attempt, left);
          const pid = await pidOf(right);
          const result = service(
            right,
            "select public.defer_payment_event($1,$2) r",
            [id, next.attempt],
          );
          const waiting = await blockedBy(db, pid);
          await left.query("commit");
          const arrived = await result;
          await right.query("commit");
          expect(waiting).toBe(true);
          expect(arrived.task_id).toBe((await fields(second)).task);
        }
        expect(await openTasks(A)).toHaveLength(1);
        expect(await cases(A)).toHaveLength(2);
      }),
  );
  it("coalesces competing final reducers on distinct event rows", () =>
    twoSessions(db, ADMIN_URL, async (left, right, { A }) => {
      await db.query("begin");
      const pi = paymentIntent(),
        refund = await defer(A, pi, "refund"),
        dispute = await defer(A, pi, "dispute");
      await age(refund, 7);
      await age(dispute, 7);
      const one = await claim(refund),
        two = await claim(dispute);
      await db.query("commit");
      await left.query("begin");
      await right.query("begin");
      const pid = await pidOf(right);
      await reduce(refund, one.attempt, left);
      const other = reduce(dispute, two.attempt, right);
      const blocked = await blockedBy(db, pid);
      await left.query("commit");
      await other;
      await right.query("commit");
      expect(blocked).toBe(true);
      expect(await cases(A)).toHaveLength(1);
      expect(await openTasks(A)).toHaveLength(1);
      expect((await fields(refund)).case_id).toBe(
        (await fields(dispute)).case_id,
      );
    }));
});
