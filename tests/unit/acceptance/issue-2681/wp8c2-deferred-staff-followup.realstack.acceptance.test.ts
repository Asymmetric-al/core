import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  MIGRATIONS,
  asCaller,
  attempt,
  claimEvent,
  endClean,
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
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import { deferredFixtures } from "./wp8c2-deferred-harness";
import { listContributionNeedsAttention } from "../../../../packages/api/src/admin/mission-control-tasks/store";
import { readRow, readRows, readText } from "./postgres-result";

function isText(value: unknown): value is string {
  return typeof value === "string";
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const db = new Client({ connectionString: ADMIN_URL });

const { deferCharge } = deferredFixtures(db);

function answerAttention(who: Staff, params: Record<string, string>) {
  const isWaitingReceipts = params.issue_type === "eq.receipt_answer_missing";

  expect(params).toEqual({
    select:
      "id,task_id,issue_type,urgency,status,summary,dedupe_key,first_seen_at,last_seen_at,details",
    tenant_id: `eq.${who.tenant}`,
    status: "eq.open",
    issue_type: isWaitingReceipts
      ? "eq.receipt_answer_missing"
      : "not.in.(crm_post_failed,receipt_answer_missing)",
    order: isWaitingReceipts
      ? "first_seen_at.asc"
      : "urgency.asc,last_seen_at.desc",
    limit: "101",
  });

  return asCaller(
    db,
    who,
    `select id, task_id, issue_type, urgency, status, summary, dedupe_key,
        first_seen_at::text, last_seen_at::text, details
       from public.mission_control_attention_items
      where tenant_id=$1 and status='open' and issue_type<>'crm_post_failed'
        and (issue_type='receipt_answer_missing')=$2
      order by case when $2 then first_seen_at end, urgency, last_seen_at desc limit 101`,
    [who.tenant, isWaitingReceipts],
  );
}

function answerGiftsUnderReview(who: Staff, params: Record<string, string>) {
  expect(params).toEqual({
    select: "id,donation_id,review_reason,created_at,updated_at",
    tenant_id: `eq.${who.tenant}`,
    status: "eq.needs_review",
    fund_id: "is.null",
    missionary_id: "is.null",
    order: "updated_at.desc,id.asc",
    limit: "100",
  });

  return asCaller(
    db,
    who,
    `select id, donation_id, review_reason, created_at::text, updated_at::text
       from public.staged_gifts
      where tenant_id=$1 and status='needs_review'
        and fund_id is null and missionary_id is null
      order by updated_at desc, id limit 100`,
    [who.tenant],
  );
}

function answerLineBasedGifts(who: Staff, params: Record<string, string>) {
  const { id, ...rest } = params;

  expect(rest).toEqual({
    select: "id",
    tenant_id: `eq.${who.tenant}`,
    intake_format: "eq.line_based",
  });

  return asCaller(
    db,
    who,
    `select id from public.donations
      where tenant_id=$1 and intake_format='line_based' and id=any($2::uuid[])`,
    [
      who.tenant,
      must(id)
        .replaceAll(/^in\.\(|\)$/g, "")
        .split(","),
    ],
  );
}

const TASK_READS = new Map([
  ["/rest/v1/mission_control_attention_items", answerAttention],
  ["/rest/v1/staged_gifts", answerGiftsUnderReview],
  ["/rest/v1/donations", answerLineBasedGifts],
]);

async function read(who: Staff) {
  let turn: Promise<unknown> = Promise.resolve();

  const sessionClient = createClient<Database>("http://127.0.0.1", "fixture", {
    accessToken: async () => null,
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const params = Object.fromEntries(url.searchParams);
        const answerTable = must(TASK_READS.get(url.pathname));
        const answer = turn.then(() => answerTable(who, params));

        turn = answer.catch(() => null);
        const result = await answer;

        expect(result.ok, result.message).toBe(true);
        expect(JSON.stringify(result.rows)).not.toMatch(
          /acct_|pi_|dp_|evt_|re_[a-f0-9]|minor units|private payload/,
        );

        return Response.json(result.rows);
      },
    },
  });

  return await listContributionNeedsAttention({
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
  amount = 1300,
) {
  const refundType = status === "failed" ? "refund.failed" : "refund.updated";

  const { id } = await storeEvent(db, side, {
    type: kind === "dispute" ? "charge.dispute.updated" : refundType,
    payload: (base) => ({
      ...base,
      data: {
        object: {
          id: objectId,
          object: kind,
          status,
          payment_intent: pi,
          amount,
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

  if (!isText(answer.task_id) || !answer.task_id) {
    throw new Error("Missing task ID after payment deferral");
  }

  return { id, kind, task: answer.task_id, objectId };
}

async function reduce(event: Awaited<ReturnType<typeof defer>>, last = false) {
  if (last) {
    await db.query(
      "update public.stripe_connect_events set process_attempts=max_attempts-1 where id=$1",
      [event.id],
    );
  }

  const claim = await service(
    `select public.claim_deferred_${event.kind}($1) r`,
    [event.id],
  );

  expect(claim.claimed).toBe(true);

  return await service(`select public.reduce_deferred_${event.kind}($1,$2) r`, [
    event.id,
    claim.attempt,
  ]);
}

async function intake(side: Side) {
  await db.query(
    "update public.legal_entities set tax_id='99-0011223' where id=$1",
    [side.entity],
  );
  const email = `${randomUUID()}@example.test`;
  await existingDonor(db, side, { name: "Ada Giver", email });

  return await giftIntake(db, side, {
    lines: [{ amount: 10_000 }],
    contact: { email, first: "Ada", last: "Giver" },
  });
}

describe.skipIf(!ADMIN_URL)(
  "staff follow-up for deferred payment events",
  () => {
    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    it("keeps the surviving task visible when older open work is grouped after a reopening", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const who = await staff(db, A, "finance");
        const pi = paymentIntent();

        const first = await defer(A, pi, "refund", "succeeded");
        const [original] = (await read(who)).items;
        assert.isDefined(original);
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

    it("reopens the legacy attention row kept during reconciliation", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const event = await defer(A, paymentIntent(), "refund", "succeeded");

        const original = readRow(
          (
            await db.query(
              `insert into public.mission_control_attention_items
           (tenant_id,task_id,dedupe_key,issue_type,status,summary,first_seen_at)
           values ($1,$2,'older','provider_failed','open','earlier',now()-interval '1 day')
           returning id`,
              [A.tenant, event.task],
            )
          ).rows[0],
        );

        await reduce(event, true);
        const kept = (await read(finance)).items;
        expect(kept).toMatchObject([{ id: original.id, taskId: event.task }]);
        const [keptItem] = kept;
        assert.isDefined(keptItem);
        await db.query(
          "update public.mission_control_tasks set status='completed',completed_at=clock_timestamp() where id=$1",
          [event.task],
        );
        expect((await read(finance)).items).toEqual([]);
        await db.query(
          "update public.mission_control_tasks set status='open',completed_at=null where id=$1",
          [event.task],
        );
        expect((await read(finance)).items).toMatchObject([
          {
            id: original.id,
            taskId: event.task,
            firstSeenAt: keptItem.firstSeenAt,
          },
        ]);
      }));

    it("removes a closed dispute deadline from the previous refund task after reopening", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "finance");

        const { pi } = await pay(db, await intake(A));
        const first = await defer(A, pi, "dispute", "warning_needs_response");
        await reduce(first);
        await db.query(
          "update public.mission_control_tasks set status='completed',completed_at=clock_timestamp(),created_at=now()-interval '1 day' where id=$1",
          [first.task],
        );

        const refund = await defer(
          A,
          pi,
          "refund",
          "succeeded",
          undefined,
          1000,
        );

        await reduce(refund);
        expect(refund.task).not.toBe(first.task);

        const opened = await defer(
          A,
          pi,
          "dispute",
          "needs_response",
          first.objectId,
        );

        expect(opened.task).toBe(refund.task);
        await reduce(opened);

        const openDisputeSummary: unknown = expect.stringMatching(
          /dispute open.*deadline.*confirmed refund/i,
        );

        expect((await read(who)).items).toMatchObject([
          {
            taskId: refund.task,
            summary: openDisputeSummary,
          },
        ]);
        await db.query(
          "update public.mission_control_tasks set status='open',completed_at=null where id=$1",
          [first.task],
        );
        const won = await defer(A, pi, "dispute", "won", first.objectId);
        expect(won.task).toBe(first.task);
        await reduce(won);
        const { items } = await read(who);
        expect(items).toHaveLength(2);
        expect(items.find((row) => row.taskId === first.task)?.summary).toMatch(
          /dispute won/i,
        );

        const confirmedSummary: unknown =
          expect.stringMatching(/^confirmed refund/i);

        expect(items.find((row) => row.taskId === refund.task)).toMatchObject({
          issueLabel: "Refund review",
          summary: confirmedSummary,
        });

        for (const row of items) {
          expect(row.summary).not.toMatch(/deadline|reserved/i);
        }
      }));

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

        const finance = await staff(db, A, "finance");
        const admin = await staff(db, A, "admin");

        const pi = paymentIntent();
        const refund = await defer(A, pi, "refund", "succeeded");

        const initial = await read(finance);
        const checkingSummary: unknown = expect.stringMatching(/checking/i);

        expect(initial.items).toMatchObject([
          {
            taskId: refund.task,
            urgency: "high",
            contributionId: null,
            summary: checkingSummary,
          },
        ]);
        const [initialItem] = initial.items;
        assert.isDefined(initialItem);
        expect((await reduce(refund, true)).outcome).toBe("needs_review");
        const other = await defer(A, pi, "dispute", "needs_response");
        expect(other.task).toBe(refund.task);
        await reduce(other, true);
        const parked = await read(admin);

        const missingCorrectionSummary: unknown = expect.stringMatching(
          /outside Core.*no correction.*missing/i,
        );

        expect(parked.items).toMatchObject([
          {
            id: initialItem.id,
            taskId: refund.task,
            issueLabel: "Unmatched payment",
            urgency: "high",
            contributionId: null,
            summary: missingCorrectionSummary,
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
        assert.isDefined(review);

        const confirmedSummary: unknown =
          expect.stringMatching(/confirmed.*refund/i);

        expect(review).toMatchObject({
          contributionId: gift.donationId,
          summary: confirmedSummary,
        });
        expect(review.taskId).not.toBe(refund.task);
        const failure = await defer(A, pi, "refund", "failed", refund.objectId);
        await reduce(failure);

        const reinstatedSummary: unknown =
          expect.stringMatching(/reinstated.*balance/i);

        expect((await read(finance)).items).toMatchObject([
          {
            id: review.id,
            summary: reinstatedSummary,
          },
        ]);
        await db.query(
          "update public.mission_control_tasks set status='completed',completed_at=now() where id=$1",
          [review.taskId],
        );
        expect((await read(finance)).items).toMatchObject([
          {
            issueType: "staged_gift_review",
            taskId: null,
            contributionId: gift.donationId,
          },
        ]);
      }));

    it.each(["refund", "dispute"] as const)(
      "keeps one finance instruction through an open dispute and a win when the %s settles first",
      (first) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const who = await staff(db, A, "finance");

          const gift = await intake(A);
          const { pi } = await pay(db, gift);

          const refund = () =>
            defer(A, pi, "refund", "succeeded", undefined, 1000);

          const dispute = () =>
            defer(A, pi, "dispute", "needs_response", undefined, 2500);

          const a = await (first === "refund" ? refund() : dispute());
          await reduce(a);
          const [initial] = (await read(who)).items;
          assert.isDefined(initial);
          const b = await (first === "refund" ? dispute() : refund());
          expect(b.task).toBe(a.task);
          await reduce(b);

          const identity = {
            id: initial.id,
            taskId: a.task,
            firstSeenAt: initial.firstSeenAt,
            contributionId: gift.donationId,
            urgency: "high",
          };

          expect(
            (
              await db.query(
                "select id,issue_type from public.mission_control_tasks where tenant_id=$1 and status in ('open','in_progress') and source_module='payments'",
                [A.tenant],
              )
            ).rows,
          ).toEqual([{ id: a.task, issue_type: "payment_refund_review" }]);
          const open = await read(who);

          const reservedSummary: unknown = expect.stringMatching(
            /dispute open.*deadline.*reserved.*confirmed refund/i,
          );

          expect.soft(open.items).toMatchObject([
            {
              ...identity,
              issueLabel: "Payment dispute",
              summary: reservedSummary,
            },
          ]);
          expect
            .soft(open.groups)
            .toMatchObject([{ title: "Payment dispute", count: 1 }]);
          await db.query(
            "update public.mission_control_tasks set description='private payload' where id=$1",
            [a.task],
          );
          expect.soft(await read(who)).toEqual(open);
          const id = a.kind === "dispute" ? a.objectId : b.objectId;
          const won = await defer(A, pi, "dispute", "won", id, 2500);
          expect(won.task).toBe(a.task);
          await reduce(won);
          const closed = await read(who);

          const wonSummary: unknown = expect.stringMatching(
            /confirmed refund.*dispute won/i,
          );

          expect.soft(closed.items).toMatchObject([
            {
              ...identity,
              issueLabel: "Refund review",
              summary: wonSummary,
            },
          ]);
          const [closedItem] = closed.items;
          assert.isDefined(closedItem);
          expect
            .soft(closedItem.summary)
            .not.toMatch(/deadline|reserved|1000|2500/i);
          expect
            .soft(closed.groups)
            .toMatchObject([{ title: "Refund review", count: 1 }]);
          await reduce(
            await defer(A, pi, "dispute", "needs_response", id, 2500),
          );
          expect.soft(await read(who)).toEqual(closed);
        }),
    );

    it.each([
      { status: "needs_response", label: "open" },
      { status: "warning_needs_response", label: "warning" },
    ])(
      "keeps the $label dispute deadline when a refund settles between claim and late attachment",
      ({ status, label }) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const who = await staff(db, A, "finance");

          const gift = await intake(A);
          const pi = paymentIntent();

          const dispute = await defer(A, pi, "dispute", status);

          const claim = await service(
            "select public.claim_deferred_dispute($1) r",
            [dispute.id],
          );

          expect(claim.claimed).toBe(true);

          await pay(db, gift, pi);
          const refund = await defer(A, pi, "refund", "succeeded");
          await reduce(refund);
          expect(refund.task).not.toBe(dispute.task);
          const before = await read(who);
          const item = before.items.find((row) => row.taskId === refund.task);
          expect(item?.summary).toMatch(/confirmed refund/i);

          const result = await service(
            "select public.reduce_deferred_dispute($1,$2) r",
            [dispute.id, claim.attempt],
          );

          expect(result.outcome).toBe("applied");

          const closedSummary: unknown = expect.stringMatching(
            new RegExp(`dispute ${label}.*deadline.*confirmed refund`, "i"),
          );

          expect((await read(who)).items).toMatchObject([
            {
              id: must(item).id,
              taskId: refund.task,
              contributionId: gift.donationId,
              issueLabel: "Payment dispute",
              summary: closedSummary,
            },
          ]);
        }),
    );

    it("keeps a dispute warning through refund reinstatement and retires its deadline on closure", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "finance");

        const { pi } = await pay(db, await intake(A));
        const warning = await defer(A, pi, "dispute", "warning_needs_response");
        await reduce(warning);
        const refund = await defer(A, pi, "refund", "succeeded");
        expect(refund.task).toBe(warning.task);
        await reduce(refund);
        await reduce(await defer(A, pi, "refund", "failed", refund.objectId));
        const active = await read(who);

        const warningSummary: unknown = expect.stringMatching(
          /dispute warning.*deadline.*reinstated/i,
        );

        expect.soft(active.items).toMatchObject([
          {
            taskId: warning.task,
            issueLabel: "Payment dispute",
            summary: warningSummary,
          },
        ]);
        const [activeItem] = active.items;
        assert.isDefined(activeItem);
        expect
          .soft(activeItem.summary)
          .not.toMatch(/reserved|confirmed refund/i);
        await reduce(
          await defer(A, pi, "dispute", "warning_closed", warning.objectId),
        );
        const closed = await read(who);

        const reinstatementSummary: unknown = expect.stringMatching(
          /reinstated.*dispute closed/i,
        );

        expect.soft(closed.items).toMatchObject([
          {
            id: activeItem.id,
            summary: reinstatementSummary,
          },
        ]);
        const [closedItem] = closed.items;
        assert.isDefined(closedItem);
        expect.soft(closedItem.summary).not.toMatch(/deadline|reserved/i);
      }));

    it.each([false, true])(
      "does not infer a credit from an older charge snapshot (legacy %s)",
      (legacy) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const who = await staff(db, A, "finance");

          const { pi } = await pay(db, await intake(A));
          const a = await defer(A, pi, "refund", "pending", undefined, 4000);
          await reduce(a);
          const b = `re_${randomUUID().replaceAll("-", "")}`;
          const chargeId = `ch_${randomUUID().replaceAll("-", "")}`;

          const observe = async (truncated: boolean) => {
            const charge = await deferCharge(
              A,
              pi,
              truncated
                ? [{ id: a.objectId, status: "failed" }]
                : [
                    { id: a.objectId, status: "succeeded" },
                    { id: b, status: "succeeded" },
                  ],
              {
                chargeId,
                created: truncated ? 1_800_000_100 : 1_800_000_000,
                more: truncated,
                total: truncated ? 4000 : 8000,
              },
            );

            expect(charge.task).toBe(a.task);
            await reduce(charge);

            return charge.id;
          };

          const failed = await observe(true);

          if (legacy) {
            await db.query(
              "update public.stripe_connect_events set processing_outcome=processing_outcome-'reinstated_refund_ids' where id=$1",
              [failed],
            );
          }

          await observe(false);
          expect(
            (
              await db.query(
                "select refund_id,state from private.gift_refunds where tenant_id=$1",
                [A.tenant],
              )
            ).rows,
          ).toEqual(
            expect.arrayContaining([
              { refund_id: a.objectId, state: "failed" },
              { refund_id: b, state: "confirmed" },
            ]),
          );
          expect(
            (
              await db.query(
                "select effect_kind,amount::int as amount from public.payment_observations where tenant_id=$1 and effect_kind like 'refund_%'",
                [A.tenant],
              )
            ).rows,
          ).toEqual([{ effect_kind: "refund_confirmed", amount: 4000 }]);
          const { items } = await read(who);
          expect(items).toHaveLength(1);
          const [onlyItem] = items;
          assert.isDefined(onlyItem);
          expect(onlyItem.summary).toMatch(/confirmed refund/i);
          expect(onlyItem.summary).not.toMatch(/reinstated/i);

          if (legacy) {
            return;
          }

          expect(
            (
              await db.query(
                "select processing_outcome->'reinstated_refund_ids' as credits from public.stripe_connect_events where id=$1",
                [failed],
              )
            ).rows,
          ).toEqual([{ credits: [] }]);
        }),
    );

    it.each(["refund", "charge", "pending then charge"] as const)(
      "keeps both refund effects when a %s confirmation is reversed in a zero-net charge during a dispute",
      (origin) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const who = await staff(db, A, "finance");

          const { pi } = await pay(db, await intake(A));

          const pending =
            origin === "pending then charge"
              ? await defer(A, pi, "refund", "pending", undefined, 4000)
              : null;

          if (pending) {
            await reduce(pending);
          }

          const first =
            origin === "refund"
              ? await defer(A, pi, "refund", "succeeded", undefined, 4000)
              : await deferCharge(A, pi, [
                  {
                    id:
                      pending?.objectId ??
                      `re_${randomUUID().replaceAll("-", "")}`,
                    status: "succeeded",
                  },
                ]);

          await reduce(first);
          await reduce(await defer(A, pi, "dispute", "needs_response"));

          const replacement = await deferCharge(A, pi, [
            { id: first.objectId, status: "failed" },
            {
              id: `re_${randomUUID().replaceAll("-", "")}`,
              status: "succeeded",
            },
          ]);

          expect(replacement.task).toBe(first.task);
          expect((await reduce(replacement)).outcome).toBe(
            "awaiting_staff_posting",
          );
          expect(
            (
              await db.query(
                "select processing_outcome->'reinstated_refund_ids' as credits from public.stripe_connect_events where id=$1",
                [replacement.id],
              )
            ).rows,
          ).toEqual([{ credits: [first.objectId] }]);

          const combinedSummary: unknown = expect.stringMatching(
            /dispute open.*confirmed refunds.*reinstated/i,
          );

          expect((await read(who)).items).toMatchObject([
            {
              taskId: first.task,
              issueLabel: "Payment dispute",
              summary: combinedSummary,
            },
          ]);
        }),
    );

    it("does not treat a failed first refund as a reinstatement or another dispute as this task's case", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "finance");

        const { pi } = await pay(db, await intake(A));
        const failed = await defer(A, pi, "refund", "failed");
        await reduce(failed);
        const open = await defer(A, pi, "dispute", "needs_response");
        expect(open.task).toBe(failed.task);
        await reduce(open);
        const other = await defer(A, pi, "dispute", "lost");
        expect(other.task).not.toBe(open.task);
        await reduce(other);
        const { items } = await read(who);
        expect(items).toHaveLength(2);
        const shared = items.find((item) => item.taskId === open.task);
        assert.isDefined(shared);
        expect(shared.summary).toMatch(/dispute open.*deadline.*reserved/i);
        expect(shared.summary).not.toMatch(/lost|reinstated|confirmed refund/i);
        const lost = items.find((item) => item.taskId === other.task);
        assert.isDefined(lost);
        expect(lost.summary).toMatch(/dispute lost/i);
        expect(lost.summary).not.toMatch(/deadline|reserved|refund/i);
      }));

    it("links a pending dispute on payment success without another task or event edit", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "finance");

        const gift = await intake(A);
        const pi = paymentIntent();

        await recordReference(db, gift.donationId, pi);
        const event = await defer(A, pi, "dispute", "needs_response");
        expect((await reduce(event)).outcome).toBe("applied");
        const before = await read(who);
        const openSummary: unknown = expect.stringMatching(/dispute open/i);

        expect(before.items).toMatchObject([
          {
            taskId: event.task,
            contributionId: null,
            summary: openSummary,
          },
        ]);
        const [beforeItem] = before.items;
        assert.isDefined(beforeItem);

        const versions = async () =>
          readRows(
            (
              await db.query(
                `select t.ctid::text as task, e.ctid::text as event
                 from public.mission_control_tasks t
                 join public.stripe_connect_events e on e.tenant_id=t.tenant_id
                where t.id=$1 and e.id=$2 and e.processing_status='processed'`,
                [event.task, event.id],
              )
            ).rows,
          );

        const prior = await versions();
        expect(prior).toHaveLength(1);
        await work(db, (await storeEvent(db, A, { pi, amount: 10_000 })).id);
        await expect(versions()).resolves.toEqual(prior);
        expect((await read(who)).items).toMatchObject([
          {
            id: beforeItem.id,
            taskId: event.task,
            summary: beforeItem.summary,
            contributionId: gift.donationId,
          },
        ]);
      }));

    it("leaves dismissed, suppressed and completed work untouched when the gift becomes readable", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "finance");

        const gift = await intake(A);
        const pi = paymentIntent();

        await recordReference(db, gift.donationId, pi);

        for (const status of ["dismissed", "suppressed", "completed"]) {
          const event = await defer(A, pi, "dispute", "needs_response");
          await reduce(event);

          await (status === "completed"
            ? db.query(
                "update public.mission_control_tasks set status='completed',completed_at=now() where id=$1",
                [event.task],
              )
            : db.query(
                "update public.mission_control_attention_items set status=$2 where task_id=$1",
                [event.task, status],
              ));
        }

        const history = async () =>
          readRows(
            (
              await db.query(
                "select * from public.mission_control_attention_items where tenant_id=$1 order by id",
                [A.tenant],
              )
            ).rows,
          );

        const before = await history();
        expect(before).toHaveLength(3);
        await work(db, (await storeEvent(db, A, { pi, amount: 10_000 })).id);
        await expect(history()).resolves.toEqual(before);
        expect((await read(who)).items).toMatchObject([
          {
            issueType: "staged_gift_review",
            taskId: null,
            contributionId: gift.donationId,
          },
        ]);
      }));

    it("shows a known intake timeout without linking to a missing contribution and refreshes on recovery", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "finance");

        const gift = await intake(A);
        const pi = paymentIntent();

        await recordReference(db, gift.donationId, pi);
        const event = await defer(A, pi, "refund", "succeeded");
        await reduce(event, true);

        const checksEndedSummary: unknown = expect.stringMatching(
          /automatic checks ended.*before posting/i,
        );

        expect((await read(who)).items).toMatchObject([
          {
            taskId: event.task,
            contributionId: null,
            summary: checksEndedSummary,
          },
        ]);
        await work(db, (await storeEvent(db, A, { pi, amount: 10_000 })).id);
        await reduce(event);

        const confirmedSummary: unknown =
          expect.stringMatching(/confirmed.*refund/i);

        expect((await read(who)).items).toMatchObject([
          {
            taskId: event.task,
            contributionId: gift.donationId,
            summary: confirmedSummary,
          },
        ]);
      }));

    it("follows both new dispute tasks when a shared parked task splits on attachment", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "finance");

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
          const openSummary: unknown = expect.stringMatching(/open/i);

          expect(item).toMatchObject({
            contributionId: gift.donationId,
            issueLabel: "Payment dispute",
            summary: openSummary,
          });
        }
      }));

    it("keeps distinct dispute tasks for one gift, updates in place and retires grouped work", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "finance");

        const gift = await intake(A);
        const { pi } = await pay(db, gift);

        const a = await defer(A, pi, "dispute", "needs_response");
        await reduce(a);
        const b = await defer(A, pi, "dispute", "needs_response");
        await reduce(b);
        expect(a.task).not.toBe(b.task);
        const group = await read(who);
        expect(group.groups).toMatchObject([
          { title: "Payment dispute", count: 2 },
        ]);
        expect(
          group.items
            .map((i) => i.taskId)
            .sort(
              (left, right) =>
                Number(String(left) > String(right)) -
                Number(String(left) < String(right)),
            ),
        ).toEqual([a.task, b.task].sort());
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
        const groupItem = group.items.find((i) => i.taskId === a.task);
        assert.isDefined(groupItem);
        const wonSummary: unknown = expect.stringMatching(/won/i);

        expect(result.items).toMatchObject([
          {
            id: groupItem.id,
            taskId: a.task,
            summary: wonSummary,
          },
        ]);
        await db.query(
          "update public.mission_control_tasks set description=description where id=$1",
          [a.task],
        );
        await expect(read(who)).resolves.toEqual(result);
      }));

    it("preserves staff dismissals, urgency and unrelated staff work across repeated changes", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "finance");

        const event = await defer(A, paymentIntent(), "refund", "succeeded");
        await db.query(
          "update public.mission_control_tasks set status='in_progress',urgency='critical',description='private payload' where id=$1",
          [event.task],
        );
        const open = await read(who);
        expect(open.items).toMatchObject([
          { taskId: event.task, urgency: "critical" },
        ]);
        const [openItem] = open.items;
        assert.isDefined(openItem);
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

        const dismissedAt: unknown = expect.any(Date);

        expect(
          (
            await db.query(
              "select id,status,dismissed_at from public.mission_control_attention_items where task_id=$1",
              [event.task],
            )
          ).rows,
        ).toEqual([
          {
            id: openItem.id,
            status: "dismissed",
            dismissed_at: dismissedAt,
          },
        ]);
      }));

    it("reconciles more than 200 deferred payment tasks idempotently inside a single transaction", () =>
      twoSessions(db, ADMIN_URL, async (runner, _unused, { A }) => {
        const count = 205;

        const sql = readFileSync(
          path.join(
            MIGRATIONS,
            "20270170020000_wp8c2_reconcile_deferred_followups.sql",
          ),
          "utf-8",
        );

        await db.query("begin");

        const seeded = (
          await db.query(
            `with created as (
               insert into public.mission_control_tasks
                 (tenant_id, title, status, urgency, source_module, issue_type, created_by_kind)
               select $1, 'Deferred payment task ' || n, 'open', 'high',
                      'payments', 'payment_event_deferred', 'system'
                 from generate_series(1, $2::int) as n
               returning id
             ),
             linked as (
               insert into public.mission_control_task_links
                 (tenant_id, task_id, record_type, record_id, relationship)
               select $1, id, 'stripe_connect_event', gen_random_uuid()::text, 'payment_event_deferred'
                 from created
               returning task_id
             )
             select task_id from linked order by task_id`,
            [A.tenant, count],
          )
        ).rows.map((row) => readText(readRow(row).task_id));

        expect(seeded).toHaveLength(count);
        await db.query(
          "delete from public.mission_control_attention_items where tenant_id=$1",
          [A.tenant],
        );
        await db.query("commit");

        const snapshot = async () =>
          readRows(
            (
              await db.query(
                `select id, task_id, dedupe_key, issue_type, urgency, status, summary, details,
                      first_seen_at::text, last_seen_at::text, updated_at::text, ctid::text as tuple
                 from public.mission_control_attention_items
                where tenant_id=$1
                order by task_id`,
                [A.tenant],
              )
            ).rows,
          );

        await expect(snapshot()).resolves.toEqual([]);

        const runInTransaction = async () => {
          await runner.query("begin");

          const beforeXid = readText(
            readRow(
              (
                await runner.query(
                  "select pg_catalog.pg_current_xact_id()::text as xid",
                )
              ).rows[0],
            ).xid,
          );

          await runner.query(sql).catch((error: unknown) => {
            const failure = readRow(error);

            throw new Error(
              `${readText(failure.code ?? "error")}: ${readText(failure.message)}`,
              {
                cause: error,
              },
            );
          });

          const after = readRow(
            (
              await runner.query(
                `select pg_catalog.pg_current_xact_id()::text as xid,
                      pg_catalog.current_setting('lock_timeout') as lock_timeout,
                      pg_catalog.current_setting('search_path') as search_path`,
              )
            ).rows[0],
          );

          await runner.query("commit");
          expect(after).toEqual({
            xid: beforeXid,
            lock_timeout: "5s",
            search_path: "",
          });
        };

        await runInTransaction();
        const reconciled = await snapshot();
        expect(reconciled).toHaveLength(count);
        expect(reconciled.map((row) => row.task_id)).toEqual(seeded);

        for (const row of reconciled) {
          const checkingSummary: unknown = expect.stringMatching(/checking/i);

          expect(row).toMatchObject({
            dedupe_key: `deferred-payment:${String(row.task_id)}`,
            issue_type: "payment_event_deferred",
            urgency: "high",
            status: "open",
            details: {},
            summary: checkingSummary,
          });
        }

        await runInTransaction();
        await expect(snapshot()).resolves.toEqual(reconciled);
      }));
  },
);
