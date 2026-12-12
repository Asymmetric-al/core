import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  existingDonor,
  giftIntake,
  inTx,
  outcomeOf,
  pay,
  paymentIntent,
  recordReference,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  twoSessions,
  work,
  type Side,
  type Staff,
} from "./wp8a-rest2a-harness";
import { listContributionNeedsAttention } from "../../../../packages/api/src/admin/mission-control-tasks/store";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const db = new pg.Client({ connectionString: ADMIN_URL });

async function read(who: Staff) {
  const sessionClient = createClient("http://127.0.0.1", "fixture", {
    accessToken: async () => null,
    global: {
      fetch: async (input) => {
        const url = new URL(String(input));
        expect(url.pathname).toBe("/rest/v1/mission_control_attention_items");
        expect(Object.fromEntries(url.searchParams)).toEqual({
          select:
            "id,task_id,issue_type,urgency,status,summary,dedupe_key,first_seen_at,last_seen_at,details",
          tenant_id: "eq." + who.tenant,
          status: "eq.open",
          issue_type: "not.in.(crm_post_failed)",
          order: "last_seen_at.desc",
          limit: "100",
        });
        const result = await asCaller(
          db,
          who,
          `select id, task_id, issue_type, urgency, status, summary, dedupe_key,
        first_seen_at::text, last_seen_at::text, details
       from public.mission_control_attention_items
      where tenant_id=$1 and status='open' and issue_type not in ('crm_post_failed')
      order by last_seen_at desc limit 100`,
          [who.tenant],
        );
        expect(result.ok, result.message).toBe(true);
        expect(JSON.stringify(result.rows)).not.toMatch(
          /acct_|pi_|dp_|evt_|re_[a-f0-9]|minor units|private payload/,
        );
        return Response.json(result.rows);
      },
    },
  });
  return listContributionNeedsAttention({
    sessionClient,
    tenantId: who.tenant,
  });
}

async function service(sql: string, args: unknown[]) {
  await role(db, null);
  await db.query("select set_config('app.current_tenant_id','',true)");
  await role(db, "service_role");
  const result = await attempt(db, sql, args);
  await role(db, null);
  return outcomeOf(result);
}

async function defer(
  side: Side,
  pi: string,
  kind: "refund" | "dispute",
  status: string,
  objectId = (kind === "refund" ? "re_" : "dp_") +
    randomUUID().replaceAll("-", ""),
) {
  const { id } = await storeEvent(db, side, {
    type:
      kind === "dispute"
        ? "charge.dispute.updated"
        : status === "failed"
          ? "refund.failed"
          : "refund.updated",
    payload: (base) => ({
      ...base,
      data: {
        object: {
          id: objectId,
          object: kind,
          status,
          payment_intent: pi,
          amount: 1300,
          currency: "usd",
          livemode: false,
        },
      },
    }),
  });
  const first = await claimEvent(db, id);
  const answer = await service("select public.defer_payment_event($1,$2) r", [
    id,
    first.attempt,
  ]);
  expect(answer.outcome).toBe("deferred");
  return { id, kind, task: answer.task_id as string, objectId };
}

async function reduce(event: Awaited<ReturnType<typeof defer>>, last = false) {
  if (last)
    await db.query(
      "update public.stripe_connect_events set process_attempts=max_attempts-1 where id=$1",
      [event.id],
    );
  const claim = await service(
    `select public.claim_deferred_${event.kind}($1) r`,
    [event.id],
  );
  expect(claim.claimed).toBe(true);
  return service(`select public.reduce_deferred_${event.kind}($1,$2) r`, [
    event.id,
    claim.attempt,
  ]);
}

async function intake(side: Side) {
  await db.query(
    "update public.legal_entities set tax_id='99-0011223' where id=$1",
    [side.entity],
  );
  const email = randomUUID() + "@example.test";
  await existingDonor(db, side, { name: "Ada Giver", email });
  return giftIntake(db, side, {
    lines: [{ amount: 10000 }],
    contact: { email, first: "Ada", last: "Giver" },
  });
}

describe.skipIf(!ADMIN_URL)(
  "staff follow-up for deferred payment events",
  () => {
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    it("keeps the surviving task visible when older open work is grouped after a reopening", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "finance"),
          pi = paymentIntent();
        const first = await defer(A, pi, "refund", "succeeded");
        const original = (await read(who)).items[0]!;
        await db.query(
          "update public.mission_control_tasks set status='completed' where id=$1",
          [first.task],
        );
        expect((await read(who)).items).toEqual([]);
        const duplicate = await defer(A, pi, "refund", "succeeded");
        expect(duplicate.task).not.toBe(first.task);
        await db.query(
          "update public.mission_control_tasks set status='open' where id=$1",
          [first.task],
        );
        await reduce(first, true);
        await reduce(duplicate, true);
        expect((await read(who)).items).toMatchObject([
          {
            id: original.id,
            taskId: first.task,
            firstSeenAt: original.firstSeenAt,
            issueLabel: "Unmatched payment",
          },
        ]);
      }));

    it("removes projected items with committed multi-session fixtures", async () => {
      const tenant = await twoSessions(
        db,
        ADMIN_URL,
        async (reader, _writer, { A }) => {
          await db.query("begin");
          const event = await defer(A, paymentIntent(), "refund", "succeeded");
          await db.query("commit");
          expect(
            (
              await reader.query(
                "select id from public.mission_control_attention_items where task_id=$1",
                [event.task],
              )
            ).rowCount,
          ).toBe(1);
          return A.tenant;
        },
      );
      expect(
        (
          await db.query(
            "select id from public.mission_control_attention_items where tenant_id=$1",
            [tenant],
          )
        ).rows,
      ).toEqual([]);
    });

    it("reconciles previous keys by task, leaving suppression and unrelated work intact", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const first = await defer(A, paymentIntent(), "refund", "succeeded");
        const second = await defer(A, paymentIntent(), "refund", "succeeded");
        await db.query(
          `insert into public.mission_control_attention_items
           (tenant_id,task_id,dedupe_key,issue_type,status,summary,first_seen_at)
         values ($1,$2,'first','provider_failed','open','old',now()-interval '1 day'),
                ($1,$2,'duplicate','provider_failed','open','old',now()),
                ($1,$3,'hidden','provider_failed','suppressed','keep this',now())`,
          [A.tenant, first.task, second.task],
        );
        await reduce(first, true);
        await reduce(second, true);
        const { items } = await read(finance);
        expect(items).toMatchObject([
          { taskId: first.task, issueLabel: "Unmatched payment" },
        ]);
        expect(
          (
            await db.query(
              "select summary,status from public.mission_control_attention_items where task_id=$1 and dedupe_key='hidden'",
              [second.task],
            )
          ).rows,
        ).toEqual([{ summary: "keep this", status: "suppressed" }]);
        await db.query(
          "update public.mission_control_tasks set status='dismissed' where id=$1",
          [first.task],
        );
        expect((await read(finance)).items).toEqual([]);
      }));

    it("shows a single safe finance follow-up through parking, arrival, refund and reinstatement", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance"),
          admin = await staff(db, A, "admin");
        const pi = paymentIntent(),
          refund = await defer(A, pi, "refund", "succeeded");
        const initial = await read(finance);
        expect(initial.items).toMatchObject([
          {
            taskId: refund.task,
            urgency: "high",
            contributionId: null,
            summary: expect.stringMatching(/checking/i),
          },
        ]);
        expect((await reduce(refund, true)).outcome).toBe("needs_review");
        const other = await defer(A, pi, "dispute", "needs_response");
        expect(other.task).toBe(refund.task);
        await reduce(other, true);
        const parked = await read(admin);
        expect(parked.items).toMatchObject([
          {
            id: initial.items[0]!.id,
            taskId: refund.task,
            issueLabel: "Unmatched payment",
            urgency: "high",
            contributionId: null,
            summary: expect.stringMatching(
              /outside Core.*no correction.*missing/i,
            ),
          },
        ]);
        expect(parked.groups).toMatchObject([{ count: 1, urgency: "high" }]);
        expect((await read(finance)).items).toEqual(parked.items);
        expect((await read(await staff(db, B, "admin"))).items).toEqual([]);
        const development = await staff(db, A, "development");
        expect((await read(development)).items).toEqual([]);
        const direct = await asCaller(
          db,
          development,
          "select * from public.mission_control_attention_items",
        );
        expect(direct.ok, direct.message).toBe(true);
        expect(direct.rows).toEqual([]);
        expect(
          (
            await asCaller(
              db,
              admin,
              "select * from public.mission_control_tasks",
            )
          ).code,
        ).toBe("42501");

        const gift = await intake(A);
        await pay(db, gift, pi);
        await reduce(refund);
        const matched = await read(finance);
        expect(matched.items).toHaveLength(1);
        const [review] = matched.items;
        expect(review).toMatchObject({
          contributionId: gift.donationId,
          summary: expect.stringMatching(/confirmed.*refund/i),
        });
        expect(review!.taskId).not.toBe(refund.task);
        const failure = await defer(A, pi, "refund", "failed", refund.objectId);
        await reduce(failure);
        expect((await read(finance)).items).toMatchObject([
          {
            id: review!.id,
            summary: expect.stringMatching(/reinstated.*balance/i),
          },
        ]);
        await db.query(
          "update public.mission_control_tasks set status='completed',completed_at=now() where id=$1",
          [review!.taskId],
        );
        expect((await read(finance)).items).toEqual([]);
      }));

    it("shows a known intake timeout without linking to a missing contribution and refreshes on recovery", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db),
          who = await staff(db, A, "finance");
        const gift = await intake(A),
          pi = paymentIntent();
        await recordReference(db, gift.donationId, pi);
        const event = await defer(A, pi, "refund", "succeeded");
        await reduce(event, true);
        expect((await read(who)).items).toMatchObject([
          {
            taskId: event.task,
            contributionId: null,
            summary: expect.stringMatching(
              /automatic checks ended.*before posting/i,
            ),
          },
        ]);
        await work(db, (await storeEvent(db, A, { pi, amount: 10000 })).id);
        await reduce(event);
        expect((await read(who)).items).toMatchObject([
          {
            taskId: event.task,
            contributionId: gift.donationId,
            summary: expect.stringMatching(/confirmed.*refund/i),
          },
        ]);
      }));

    it("follows both new dispute tasks when a shared parked task splits on attachment", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db),
          who = await staff(db, A, "finance");
        const pi = paymentIntent();
        const a = await defer(A, pi, "dispute", "needs_response");
        const b = await defer(A, pi, "dispute", "needs_response");
        expect(a.task).toBe(b.task);
        await reduce(a, true);
        await reduce(b, true);
        expect((await read(who)).items).toMatchObject([
          { taskId: a.task, issueLabel: "Unmatched payment" },
        ]);
        const gift = await intake(A);
        await pay(db, gift, pi);
        await reduce(a);
        await reduce(b);
        const { items } = await read(who);
        expect(items).toHaveLength(2);
        expect(new Set(items.map((item) => item.taskId)).size).toBe(2);
        for (const item of items) {
          expect(item.taskId).not.toBe(a.task);
          expect(item).toMatchObject({
            contributionId: gift.donationId,
            issueLabel: "Payment dispute",
            summary: expect.stringMatching(/open/i),
          });
        }
      }));

    it("keeps distinct dispute tasks for one gift, updates in place and retires grouped work", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db),
          who = await staff(db, A, "finance");
        const gift = await intake(A),
          { pi } = await pay(db, gift);
        const a = await defer(A, pi, "dispute", "needs_response");
        await reduce(a);
        const b = await defer(A, pi, "dispute", "needs_response");
        await reduce(b);
        expect(a.task).not.toBe(b.task);
        const group = await read(who);
        expect(group.groups).toMatchObject([
          { title: "Payment dispute", count: 2 },
        ]);
        expect(group.items.map((i) => i.taskId).sort()).toEqual(
          [a.task, b.task].sort(),
        );
        expect(
          group.items.every(
            (i) =>
              i.contributionId === gift.donationId && /open/i.test(i.summary),
          ),
        ).toBe(true);
        const won = await defer(A, pi, "dispute", "won", a.objectId);
        await reduce(won);
        await db.query(
          "update public.mission_control_tasks set status='completed',description='Evidence grouped with another case.' where id=$1",
          [b.task],
        );
        const result = await read(who);
        expect(result.items).toMatchObject([
          {
            id: group.items.find((i) => i.taskId === a.task)!.id,
            taskId: a.task,
            summary: expect.stringMatching(/won/i),
          },
        ]);
        await db.query(
          "update public.mission_control_tasks set description=description where id=$1",
          [a.task],
        );
        expect(await read(who)).toEqual(result);
      }));

    it("preserves staff dismissals, urgency and unrelated staff work across repeated changes", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db),
          who = await staff(db, A, "finance");
        const event = await defer(A, paymentIntent(), "refund", "succeeded");
        await db.query(
          "update public.mission_control_tasks set status='in_progress',urgency='critical',description='private payload' where id=$1",
          [event.task],
        );
        const open = await read(who);
        expect(open.items).toMatchObject([
          { taskId: event.task, urgency: "critical" },
        ]);
        await db.query(
          "update public.mission_control_attention_items set status='dismissed',dismissed_at=now() where task_id=$1",
          [event.task],
        );
        await reduce(event, true);
        await db.query(
          "insert into public.mission_control_attention_items(tenant_id,dedupe_key,issue_type,summary) values($1,'receipt','receipt_failed','Send receipt')",
          [A.tenant],
        );
        for (const viewer of [who, await staff(db, A, "development")]) {
          expect((await read(viewer)).items).toMatchObject([
            { summary: "Send receipt" },
          ]);
        }
        expect(
          (
            await db.query(
              "select id,status,dismissed_at from public.mission_control_attention_items where task_id=$1",
              [event.task],
            )
          ).rows,
        ).toEqual([
          {
            id: open.items[0]!.id,
            status: "dismissed",
            dismissed_at: expect.any(Date),
          },
        ]);
      }));
  },
);
