import { randomUUID } from "node:crypto";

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
  asCaller,
  attempt,
  blockedBy,
  claimEvent,
  endClean,
  giftOf,
  inTx,
  outcomeOf,
  pay,
  paymentIntent,
  pidOf,
  seedTwoTenants,
  staff,
  storeEvent,
  twoSessions,
} from "./wp8a-rest2a-harness";
import { deferredFixtures } from "./wp8c2-deferred-harness";
import {
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const db = new Client({ connectionString: ADMIN_URL });

const {
  service,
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
  post,
  disputes,
} = deferredFixtures(db);

describe.skipIf(!ADMIN_URL)("deferred payment task ownership", () => {
  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  it("refuses deferral if the event lease expires while waiting on the payment lock", () =>
    twoSessions(db, ADMIN_URL, async (worker, locker, { A }) => {
      await db.query("begin");
      const pi = paymentIntent();

      const { id } = await storeEvent(db, A, {
        type: "refund.updated",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "refund",
              id: `re_${randomUUID().replaceAll("-", "")}`,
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
      await locker.query("begin");
      await locker.query(
        `select pg_advisory_xact_lock(hashtextextended(
        tenant_id::text||':'||provider_account_id||':'||livemode::text||':'||$2,2681))
        from public.stripe_connect_events where id=$1`,
        [id, pi],
      );
      await worker.query("begin");
      const pid = await pidOf(worker);
      await db.query(
        "update public.stripe_connect_events set lease_expires_at=clock_timestamp()+interval '2 seconds' where id=$1",
        [id],
      );

      const pending = Promise.allSettled([
        service(worker, "select public.defer_payment_event($1,$2) r", [
          id,
          next.attempt,
        ]),
      ]);

      const waiting = await blockedBy(db, pid);
      await db.query(
        "select pg_sleep(greatest(0,extract(epoch from lease_expires_at-clock_timestamp()))) from public.stripe_connect_events where id=$1",
        [id],
      );
      await locker.query("commit");
      const [settled] = await pending;

      const result: unknown =
        settled.status === "rejected" ? settled.reason : settled.value;

      await worker.query("commit");
      expect(waiting).toBe(true);
      expect(result).toBeInstanceOf(Error);
      expect(String(result)).toMatch(/55000 lease_lost/);
      await expect(openTasks(A)).resolves.toEqual([]);
      expect(
        (
          await db.query(
            `select e.processing_status,a.sync_lease_event_id from public.stripe_connect_events e
         join public.payment_provider_accounts a on a.tenant_id=e.tenant_id and a.provider_account_id=e.provider_account_id and a.livemode=e.livemode
         where e.id=$1`,
            [id],
          )
        ).rows,
      ).toEqual([{ processing_status: "processing", sync_lease_event_id: id }]);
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
      await expect(fields(e)).resolves.toMatchObject({
        attempts: 2,
        task_status: "open",
      });
      await expect(openTasks(A)).resolves.toHaveLength(1);
      await expect(cases(A)).resolves.toMatchObject([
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
        const { A } = await seedTwoTenants(db);
        const pi = paymentIntent();
        const first = await defer(A, pi, "refund", { status: "failed" });

        await age(first, 7);
        await drain(first);
        const [parked] = await cases(A);
        assert.isDefined(parked);
        await db.query(
          "update public.mission_control_attention_items set status='dismissed',dismissed_at=now() where task_id=$1",
          [first.task],
        );
        await db.query(
          "update public.mission_control_tasks set status='completed',completed_at=now(),description='Checked by staff' where id=$1",
          [first.task],
        );
        const second = await defer(A, pi, "dispute", { status: "won" });
        expect(second.task).not.toBe(first.task);

        if (exhaust) {
          await age(second, 7);
          await drain(second);
        }

        await expect(openTasks(A)).resolves.toMatchObject([
          { id: second.task },
        ]);

        const third = await defer(A, pi, "dispute", {
          status: "won",
          objectId: second.objectId,
        });

        expect(third.task).toBe(second.task);

        if (exhaust) {
          await age(third, 7);
          await drain(third);
        }

        for (const e of [second, third]) {
          await expect(fields(e)).resolves.toMatchObject({
            task: second.task,
            ...(exhaust && { case_id: parked.id }),
            task_status: "open",
          });
        }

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
          readRows(
            (
              await db.query(
                "select task_id,status from public.mission_control_attention_items where tenant_id=$1 and status='open'",
                [A.tenant],
              )
            ).rows,
          );

        await expect(attention()).resolves.toEqual([
          { task_id: second.task, status: "open" },
        ]);
        const gift = await intake(A);
        await pay(db, gift, pi);

        const [one, two] =
          order === "old"
            ? ([first, second] as const)
            : ([second, first] as const);

        await drain(one);
        await expect(openTasks(A)).resolves.toHaveLength(1);
        await expect(cases(A)).resolves.toEqual(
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
        await expect(
          post(readStagedGift(await giftOf(db, gift.donationId)).id),
        ).resolves.toMatchObject({ waiting_on: "deferred_event" });
        await drain(two);
        await drain(third);
        const current = (await fields(first)).task;
        expect(current).not.toBe(second.task);
        await expect(openTasks(A)).resolves.toMatchObject([{ id: current }]);
        await expect(attention()).resolves.toEqual([
          { task_id: current, status: "open" },
        ]);
        const dismissedAt: unknown = expect.any(Date);

        expect(
          (
            await db.query(
              "select status,dismissed_at from public.mission_control_attention_items where task_id=$1",
              [first.task],
            )
          ).rows,
        ).toEqual([{ status: "dismissed", dismissed_at: dismissedAt }]);
      }),
  );

  it("attaches a refund to the gift paid after the claim and before reduction", () =>
    twoSessions(db, ADMIN_URL, async (worker, _writer, { A }) => {
      await db.query("begin");

      const gift = await intake(A);
      const pi = paymentIntent();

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
        const [activeTask] = active;
        assert.isDefined(activeTask);
        expect(activeTask.id).not.toBe(event.task);
        expect((await fields(event)).task).toBe(activeTask.id);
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

  it("matches a gift to its own organization's task even when an older link names a task elsewhere", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const older = await defer(B, paymentIntent(), "refund");
      const gift = await intake(A);
      const { pi } = await pay(db, gift);
      const local = await defer(A, pi, "refund");
      await db.query(
        "update public.mission_control_tasks set created_at=now()-interval '1 day' where tenant_id=$1 and id=$2",
        [B.tenant, older.task],
      );
      await db.query(
        `insert into public.mission_control_task_links
           (tenant_id,task_id,record_type,record_id,relationship)
         values ($1,$2,'donation',$3,'payment_event_deferred')`,
        [A.tenant, older.task, gift.donationId],
      );

      const chosen = await db.query(
        "select private.deferred_payment_task($1,$2,$3,$4) as task",
        [A.tenant, local.id, gift.donationId, pi],
      );

      expect(chosen.rows).toEqual([{ task: local.task }]);
      expect(
        (
          await db.query(
            `select tenant_id,task_id from public.mission_control_task_links
           where record_type='stripe_connect_event' and record_id=$1`,
            [local.id],
          )
        ).rows,
      ).toEqual([{ tenant_id: A.tenant, task_id: local.task }]);
    }));

  it("keeps identical payment ids separate across organizations, then recovers only the staged dispute", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const pi = paymentIntent();
      const a = await defer(A, pi, "dispute", { status: "lost" });
      const b = await defer(B, pi, "refund");

      for (const e of [a, b]) {
        await age(e, 41);
        await claim(e);
      }

      const [one] = await cases(A);
      const [two] = await cases(B);
      assert.isDefined(one);
      assert.isDefined(two);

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

      expect(page.items).toHaveLength(2);
      expect(page.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: two.id, kind: "event_case" }),
          expect.objectContaining({ id: b.id, kind: "event" }),
        ]),
      );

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
      await expect(due([a.id, b.id])).resolves.toEqual([a.id]);
      expect((await drain(a)).outcome).toBe("applied");
      expect(
        (
          await db.query(
            "select status,amount_cents::int cents from public.gift_disputes where tenant_id=any($1::uuid[])",
            [[A.tenant, B.tenant]],
          )
        ).rows,
      ).toEqual([{ status: "lost", cents: 1327 }]);
      const resolvedAt: unknown = expect.any(Date);

      await expect(cases(A)).resolves.toMatchObject([
        { status: "completed", resolved_at: resolvedAt },
      ]);
      await expect(cases(B)).resolves.toEqual([two]);
      await expect(due([a.id, b.id])).resolves.toEqual([]);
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

        const won = await defer(A, pi, "dispute", {
          status: "won",
          amount: 2456,
        });

        const repeat = await defer(A, pi, "dispute", {
          status: "under_review",
          objectId: open.objectId,
        });

        expect([won.task, repeat.task]).toEqual([open.task, open.task]);
        await expect(openTasks(A)).resolves.toHaveLength(1);

        const order =
          first === "open" ? [open, won, repeat] : [won, repeat, open];

        if (park) {
          for (const e of order) {
            await age(e, 7);
            await drain(e);
          }
        }

        await expect(cases(A)).resolves.toHaveLength(park ? 1 : 0);
        const gift = await intake(A);
        await pay(db, gift, pi);

        for (const e of order) {
          expect((await drain(e)).outcome).toBe("applied");
        }

        await expect(disputes(A)).resolves.toMatchObject([
          {
            dispute_id: open.objectId,
            status: "open",
            cents: 1327,
            reserved: 1327,
          },
          { dispute_id: won.objectId, status: "won", cents: 2456, reserved: 0 },
        ]);

        const a = await fields(open);
        const b = await fields(won);

        expect(a.task).not.toBe(b.task);
        expect((await fields(repeat)).task).toBe(a.task);
        expect(a.description).toMatch(/dispute open.*1,327.*reserved 1,327/i);
        expect(b.description).toMatch(/dispute won.*2,456.*reserved 0/i);
        expect((await openTasks(A)).map(readRowId).sort()).toEqual(
          [readText(a.task), readText(b.task)].sort(),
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

        const resolved = park ? await cases(A) : [];
        expect(resolved).toMatchObject(
          park
            ? [{ task: open.task, resolution: "matched", status: "completed" }]
            : [],
        );

        await expect(
          post(readStagedGift(await giftOf(db, gift.donationId)).id),
        ).resolves.toMatchObject({ waiting_on: "dispute_reserved" });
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

        const gift = await intake(A);
        const pi = paymentIntent();
        const first = await defer(A, pi, "dispute", { status: initial });

        await db.query("commit");
        await worker.query("begin");
        const got = await claim(first, worker);
        await worker.query("commit");
        await db.query("begin");
        await pay(db, gift, pi);
        await db.query("commit");
        await inTx(db, async () => {
          expect((await reduce(first, got.attempt)).outcome).toBe("applied");

          const second = await defer(A, pi, "dispute", {
            status: next,
            objectId: first.objectId,
          });

          await drain(second);

          const repeat = await defer(A, pi, "dispute", {
            status: next,
            objectId: first.objectId,
          });

          await drain(repeat);
          await expect(openTasks(A)).resolves.toMatchObject([
            { id: second.task },
          ]);
          expect((await fields(first)).task).toBe(second.task);
          expect(repeat.task).toBe(second.task);
          await expect(disputes(A)).resolves.toMatchObject([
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
      const loss = await defer(A, pi, "dispute", { status: "lost" });
      await age(loss, 7);
      expect((await drain(loss)).outcome).toBe("needs_review");
      const gift = await intake(A);
      await pay(db, gift, pi);

      const win = await defer(A, pi, "dispute", {
        status: "won",
        objectId: loss.objectId,
      });

      expect((await drain(win)).outcome).toBe("applied");
      await expect(due([loss.id])).resolves.toEqual([loss.id]);
      await drain(loss);
      await expect(fields(loss)).resolves.toMatchObject({
        status: "processed",
        outcome: "applied",
      });
      await expect(due([loss.id, win.id])).resolves.toEqual([]);
      const resolvedAt: unknown = expect.any(Date);

      await expect(cases(A)).resolves.toMatchObject([
        {
          status: "completed",
          resolved_at: resolvedAt,
          resolution: "matched",
        },
      ]);
      await expect(disputes(A)).resolves.toEqual([
        {
          dispute_id: loss.objectId,
          status: "won",
          cents: 1327,
          reserved: 0,
          loss_posted: false,
        },
      ]);
      const stage = readStagedGift(await giftOf(db, gift.donationId)).id;
      await expect(due([stage])).resolves.toEqual([stage]);
      expect((await post(stage)).outcome).toBe("posted");
      await expect(amounts(A)).resolves.toEqual({
        refunded: 0,
        posted: 10_000,
        entries: [],
        facts: [10_000],
        deductible: [10_000],
      });
    }));

  it("folds pre-existing duplicate tasks into one case and recovers both stored refunds", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const pi = paymentIntent();
      const first = await defer(A, pi, "refund");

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
        await expect(claim(e)).resolves.toMatchObject({
          claimed: false,
          terminal: true,
        });
      }

      await expect(cases(A)).resolves.toHaveLength(1);
      await expect(openTasks(A)).resolves.toHaveLength(1);
      await pay(db, await intake(A), pi);
      await expect(due([first.id, second.id])).resolves.toEqual(
        [first.id, second.id].sort(),
      );
      await drain(second);
      expect((await amounts(A)).posted).toBeNull();
      await drain(first);
      await expect(amounts(A)).resolves.toMatchObject({
        refunded: 8000,
        posted: 10_000,
        entries: ["refund_reversal:-4000", "refund_reversal:-4000"],
      });
      const resolvedAt: unknown = expect.any(Date);

      await expect(cases(A)).resolves.toMatchObject([
        { status: "completed", resolved_at: resolvedAt },
      ]);
      await expect(due([first.id, second.id])).resolves.toEqual([]);
    }));

  it.each(["arrival", "case lock"])(
    "orders replacement after staff completion against a concurrent %s",
    (mode) =>
      twoSessions(db, ADMIN_URL, async (left, right, { A }) => {
        await db.query("begin");

        const pi = paymentIntent();
        const first = await defer(A, pi, "refund");
        const second = await defer(A, pi, "dispute");

        await age(first, 7);
        await drain(first);
        await age(second, 7);
        const got = await claim(second);
        const [parked] = await cases(A);
        assert.isDefined(parked);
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
                id: `re_${randomUUID().replaceAll("-", "")}`,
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

        let waiting: boolean;
        let lockAcquired: boolean | undefined;
        let arrivedTask: unknown;

        if (mode === "case lock") {
          await right.query(
            `select pg_advisory_xact_lock(hashtextextended(
          tenant_id::text||':'||provider_account_id||':'||livemode::text||':'||$2,2681))
          from public.stripe_connect_events where id=$1`,
            [second.id, pi],
          );
          const pid = await pidOf(left);
          const result = reduce(second, got.attempt, left);
          waiting = await blockedBy(db, pid);

          const lock = await attempt(
            right,
            "select id from public.payment_event_cases where id=$1 for no key update nowait",
            [parked.id],
          );

          await right.query("commit");
          await result;
          await left.query("commit");
          lockAcquired = lock.ok;
        } else {
          await reduce(second, got.attempt, left);
          const pid = await pidOf(right);

          const result = service(
            right,
            "select public.defer_payment_event($1,$2) r",
            [id, next.attempt],
          );

          waiting = await blockedBy(db, pid);
          await left.query("commit");
          const arrived = await result;
          await right.query("commit");
          arrivedTask = arrived.task_id;
        }

        expect(waiting).toBe(true);
        expect(lockAcquired).toBe(mode === "case lock" ? true : undefined);
        expect(arrivedTask).toBe(
          mode === "case lock" ? undefined : (await fields(second)).task,
        );

        await expect(openTasks(A)).resolves.toHaveLength(1);
        await expect(cases(A)).resolves.toHaveLength(2);
      }),
  );

  it("coalesces competing final reducers on distinct event rows", () =>
    twoSessions(db, ADMIN_URL, async (left, right, { A }) => {
      await db.query("begin");

      const pi = paymentIntent();
      const refund = await defer(A, pi, "refund");
      const dispute = await defer(A, pi, "dispute");

      await age(refund, 7);
      await age(dispute, 7);

      const one = await claim(refund);
      const two = await claim(dispute);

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
      await expect(cases(A)).resolves.toHaveLength(1);
      await expect(openTasks(A)).resolves.toHaveLength(1);
      expect((await fields(refund)).case_id).toBe(
        (await fields(dispute)).case_id,
      );
    }));
});
