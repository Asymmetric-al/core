import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  endClean,
  pidOf,
  twoSessions,
  claimEvent,
  inTx,
  pay,
  paymentIntent,
  recordReference,
  seedTwoTenants,
  staff,
  storeEvent,
} from "./wp8a-rest2a-harness";
import { deferredFixtures } from "./wp8c2-deferred-harness";
import { readRow } from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const db = new Client({ connectionString: ADMIN_URL });

const {
  service,
  defer,
  deferCharge,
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
} = deferredFixtures(db);

describe.skipIf(!ADMIN_URL)("deferred refund accounting", () => {
  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  it("keeps incomplete charges terminal when settlement commits during the reducer's donation lock wait", () =>
    twoSessions(db, ADMIN_URL, async (worker, _other, { A }) => {
      await db.query("begin");

      const gift = await intake(A);
      const pi = paymentIntent();

      await recordReference(db, gift.donationId, pi);

      const event = await deferCharge(
        A,
        pi,
        [{ id: `re_${randomUUID().replaceAll("-", "")}`, status: "succeeded" }],
        { more: true, total: 5000 },
      );

      await age(event, 7);
      await expect(claim(event)).resolves.toMatchObject({
        claimed: true,
        attempt: 8,
      });
      await db.query("commit");
      await db.query("begin");
      await stageLinkedGift(A, pi, gift.donationId);
      await worker.query("begin");
      const pid = await pidOf(worker);
      const result = reduce(event, 8, worker);
      const waiting = await blockedBy(db, pid);
      await db.query("commit");
      await expect(result).resolves.toMatchObject({ outcome: "needs_review" });
      await worker.query("commit");
      expect(waiting).toBe(true);
      await inTx(db, async () => {
        expect(
          (
            await db.query(
              `select f.state, f.amount::int, o.effect_kind, o.amount::int as observed
          from private.gift_refunds f join public.payment_observations o on o.tenant_id=f.tenant_id and o.event_id=f.last_event_id
          where f.donation_id=$1 and o.event_id=$2`,
              [gift.donationId, event.id],
            )
          ).rows,
        ).toEqual([
          {
            state: "confirmed",
            amount: 4000,
            effect_kind: "refund_confirmed",
            observed: 4000,
          },
        ]);
        await expect(due([event.id])).resolves.toEqual([]);
        await expect(claim(event)).resolves.toMatchObject({
          claimed: false,
          terminal: true,
        });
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
              id: `ch_${randomUUID().replaceAll("-", "")}`,
              payment_intent: pi,
              currency: "usd",
              amount_refunded: 5000,
              refunds: {
                has_more: true,
                data: [
                  {
                    object: "refund",
                    id: `re_${randomUUID().replaceAll("-", "")}`,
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
      await expect(amounts(A)).resolves.toMatchObject({
        refunded: 4000,
        posted: null,
        entries: [],
      });
      await expect(due([id])).resolves.toEqual([]);

      const row = (
        await db.query(
          "select summary from public.mission_control_attention_items where tenant_id=$1 and status='open'",
          [A.tenant],
        )
      ).rows;

      const summary: unknown = expect.stringMatching(
        /automatic checks ended.*confirmed refund/i,
      );

      expect(row).toEqual([
        {
          summary,
        },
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
              id: `ch_${randomUUID().replaceAll("-", "")}`,
              currency: "usd",
              payment_intent: pi,
              amount_refunded: 4000,
              refunds: {
                data: [
                  { ...refund, id: first.objectId, status: "failed" },
                  {
                    ...refund,
                    id: `re_${randomUUID().replaceAll("-", "")}`,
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

  it.each(["success", "failure"] as const)(
    "nets only the confirmed 7000 cents when the late %s recovers first",
    (first) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const gift = await intake(A);
        const pi = paymentIntent();

        const success = await defer(A, pi, "refund", {
          status: "succeeded",
          amount: 7000,
        });

        await age(success, 7);
        await drain(success);
        await expect(cases(A)).resolves.toMatchObject([
          { task: success.task, status: "open" },
        ]);
        await recordReference(db, gift.donationId, pi);

        const failure = await defer(A, pi, "refund", {
          status: "failed",
          amount: 7000,
        });

        expect(failure.task).not.toBe(success.task);
        await age(failure, 7);
        await drain(failure);
        const ids = [success.id, failure.id].sort();
        await expect(due(ids)).resolves.toEqual([]);
        const stage = await stageLinkedGift(A, pi, gift.donationId);
        await expect(due(ids)).resolves.toEqual(ids);
        await expect(post(stage)).resolves.toMatchObject({
          waiting_on: "deferred_event",
        });

        const [one, two] =
          first === "success"
            ? ([success, failure] as const)
            : ([failure, success] as const);

        await drain(one);
        await expect(post(stage)).resolves.toMatchObject({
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
        await expect(cases(A)).resolves.toMatchObject([
          { task: success.task, status: "completed", resolution: "matched" },
        ]);

        for (const e of [success, failure]) {
          await expect(fields(e)).resolves.toMatchObject({
            status: "processed",
            task: failure.task,
            task_status: "open",
            issue_type: "payment_refund_review",
            attempts: 9,
          });
          await expect(claim(e)).resolves.toMatchObject({
            claimed: false,
            terminal: true,
          });
          await reduce(e, 9);
        }

        await expect(fields(failure)).resolves.toMatchObject({
          outcome: "applied",
        });
        const confirmation: unknown = expect.stringMatching(/confirm.*7000/i);

        await expect(fields(success)).resolves.toMatchObject({
          outcome: first === "success" ? "awaiting_staff_posting" : "applied",
          description: confirmation,
        });
        await expect(openTasks(A)).resolves.toHaveLength(1);
        await expect(due(ids)).resolves.toEqual([]);
        await expect(
          amounts(A),
          "D-18 AL-2681 net initial posting: pre-post partial refund emits one net initial v1 fact and deductible basis with no gross predecessor",
        ).resolves.toEqual({
          refunded: 7000,
          posted: 10_000,
          entries: ["refund_reversal:-7000"],
          facts: [3000],
          deductible: [3000],
        });
        expect(
          (
            await db.query(
              "select facts_version, fact_reason, total_amount_cents::int total, tax_deductible_amount_cents::int deductible from public.gift_receipt_facts where tenant_id=$1 order by facts_version",
              [A.tenant],
            )
          ).rows,
        ).toEqual([
          {
            facts_version: 1,
            fact_reason: "initial",
            total: 3000,
            deductible: 3000,
          },
        ]);
      }),
  );

  it.each(["refund", "dispute"] as const)(
    "releases a clean gift when the recovered first failure and win settle, %s first",
    (first) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const gift = await intake(A);
        const pi = paymentIntent();

        await recordReference(db, gift.donationId, pi);

        const failure = await defer(A, pi, "refund", { status: "failed" });
        const win = await defer(A, pi, "dispute", { status: "won" });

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
        await expect(post(stage)).resolves.toMatchObject({
          waiting_on: "deferred_event",
        });
        expect((await drain(two)).outcome).toBe("applied");
        await expect(disputes(A)).resolves.toMatchObject([
          { status: "won", reserved: 0, loss_posted: false },
        ]);
        await expect(fields(failure)).resolves.toMatchObject({
          status: "processed",
          recovery: "9",
        });
        await expect(fields(win)).resolves.toMatchObject({
          status: "processed",
          task: failure.task,
        });
        expect((await post(stage)).outcome).toBe("posted");
        await expect(amounts(A)).resolves.toEqual({
          refunded: 0,
          posted: 10_000,
          entries: [],
          facts: [10_000],
          deductible: [10_000],
        });
      }),
  );

  it.each(["pending", "requires_action"])(
    "keeps %s refund evidence after a recovered failure and a win settle",
    (status) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const gift = await intake(A);
        const pi = paymentIntent();

        await recordReference(db, gift.donationId, pi);
        const failure = await defer(A, pi, "refund", { status: "failed" });
        await age(failure, 7);
        await drain(failure);
        const stage = await stageLinkedGift(A, pi, gift.donationId);
        const pending = await defer(A, pi, "refund", { status });
        const win = await defer(A, pi, "dispute", { status: "won" });

        for (const e of [pending, failure, win]) {
          await drain(e);
        }

        expect(
          (
            await db.query(
              "select amount::int cents from private.gift_refunds where donation_id=$1 and state='pending'",
              [gift.donationId],
            )
          ).rows,
        ).toEqual([{ cents: 4000 }]);
        await expect(fields(win)).resolves.toMatchObject({
          issue_type: "payment_event_deferred",
        });
        await expect(post(stage)).resolves.toMatchObject({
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

        const pi = paymentIntent();
        const gift = await intake(A);

        const success = await defer(A, pi, "refund", {
          status: "succeeded",
          amount: 7000,
        });

        await age(success, 7);
        await drain(success);
        await recordReference(db, gift.donationId, pi);
        const pending = await defer(A, pi, "refund", { status });
        await age(pending, 7);
        await drain(pending);
        const stage = await stageLinkedGift(A, pi, gift.donationId);
        expect((await drain(success)).outcome).toBe("needs_review");
        await expect(due([success.id, pending.id])).resolves.toEqual([
          pending.id,
        ]);
        await expect(amounts(A)).resolves.toMatchObject({
          refunded: 0,
          posted: null,
          entries: [],
        });
        await expect(post(stage)).resolves.toMatchObject({
          waiting_on: "deferred_event",
        });
      }),
  );

  it.each(["invalid", "pending", "succeeded"])(
    "keeps %s evidence ahead of a competing recovered refund",
    (status) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const pi = paymentIntent();
        const gift = await intake(A);

        const late = await defer(A, pi, "refund", {
          status: "succeeded",
          amount: 7000,
        });

        await age(late, 7);
        await drain(late);
        await pay(db, gift, pi);
        const other = await defer(A, pi, "refund", { status });
        await drain(other);
        expect((await drain(late)).outcome).toBe("needs_review");
        await expect(fields(late)).resolves.toMatchObject({
          status: "deferred",
          task_status: "open",
        });
        await expect(due([late.id])).resolves.toEqual([]);
        await expect(amounts(A)).resolves.toMatchObject({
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

      const gift = await intake(A);
      const pi = paymentIntent();

      await recordReference(db, gift.donationId, pi);
      const failure = await defer(A, pi, "refund", { status: "failed" });
      await age(failure, 7);
      await drain(failure);
      const stage = await stageLinkedGift(A, pi, gift.donationId);

      const success = await defer(A, pi, "refund", {
        status: "succeeded",
        objectId: failure.objectId,
      });

      await drain(success);
      expect((await amounts(A)).refunded).toBe(4000);
      await drain(failure);
      await expect(amounts(A)).resolves.toMatchObject({
        refunded: 0,
        posted: null,
        entries: [],
      });
      const reinstatement: unknown = expect.stringMatching(/reinstat.*4000/i);

      await expect(fields(failure)).resolves.toMatchObject({
        issue_type: "payment_event_deferred",
        description: reinstatement,
      });
      await expect(post(stage)).resolves.toMatchObject({
        waiting_on: "deferred_event",
      });
    }));

  it("updates a posted refund's task and keeps the manual posting description true after staff post", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const gift = await intake(A, false);
      const { pi } = await pay(db, gift);

      const e = await defer(A, pi, "refund");
      expect((await drain(e)).outcome).toBe("awaiting_staff_posting");
      expect((await fields(e)).description).toMatch(/confirm.*4000/i);

      const stage = readRow(
        (
          await db.query(
            "select id,updated_at::text revision from public.staged_gifts where donation_id=$1",
            [gift.donationId],
          )
        ).rows[0],
      );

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
      await drain(
        await defer(A, pi, "refund", {
          status: "failed",
          objectId: e.objectId,
        }),
      );
      expect((await fields(e)).description).toMatch(/reinstat.*4000/i);
      expect((await amounts(A)).entries).toEqual([
        "refund_reinstatement:4000",
        "refund_reversal:-4000",
      ]);
    }));
});
