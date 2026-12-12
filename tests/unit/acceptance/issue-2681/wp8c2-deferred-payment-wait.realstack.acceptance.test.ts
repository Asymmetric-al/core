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
          amount: kind === "refund" ? 4000 : 1327,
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
s.processing_outcome->>'case_id' case_id,s.raw_payload#>>'{data,object,id}' evidence,t.description,t.status task_status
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
      expect(description).toMatch(/confirm.*4000/i);
      expect(description).toMatch(/reinstat.*4000/i);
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
        outcome: "needs_review",
      });
      expect(await due([e.id])).toEqual([e.id]);
      expect((await drain(e)).outcome).toBe("applied");
      expect((await amounts(A)).facts).toEqual([10000, 6000]);
      expect(await cases(A)).toEqual([]);
    }));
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
  it("closes the unmatched task when a newer signed win is reduced before the parked loss", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const pi = paymentIntent();
      const loss = await defer(A, pi, "dispute", "lost");
      await age(loss, 7);
      expect((await drain(loss)).outcome).toBe("needs_review");
      await pay(db, await intake(A), pi);
      const win = await defer(A, pi, "dispute", "won", loss.objectId);
      expect((await drain(win)).outcome).toBe("applied");
      if ((await due([loss.id])).length) await drain(loss);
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
      expect((await amounts(A)).entries).toEqual([]);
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
