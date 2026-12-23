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
  blockedBy,
  claimEvent,
  endClean,
  giftOf,
  inTx,
  pay,
  paymentIntent,
  pidOf,
  recordReference,
  role,
  seedTwoTenants,
  storeEvent,
  twoSessions,
  work,
} from "./wp8a-rest2a-harness";
import { deferredFixtures } from "./wp8c2-deferred-harness";
import { readRowId, readStagedGift } from "./postgres-result";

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
  stageLinkedGift,
  post,
  disputes,
} = deferredFixtures(db);

describe.skipIf(!ADMIN_URL)("bounded deferred payment evidence", () => {
  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  it.each(["refund", "dispute"] as const)(
    "permits one recovery for an old %s claim when stage processing precedes the claim but commit order is unknown",
    (kind) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const gift = await intake(A);
        const pi = paymentIntent();

        await recordReference(db, gift.donationId, pi);
        const event = await defer(A, pi, kind);
        const stage = await stageLinkedGift(A, pi, gift.donationId);
        await db.query(
          "update public.staged_gifts set created_at=now()-interval '4 minutes' where id=$1",
          [stage],
        );
        await db.query(
          `update public.stripe_connect_events set processed_at=now()-interval '3 minutes 1 second'
         where tenant_id=$1 and processing_outcome->>'staged_gift_id'=$2`,
          [A.tenant, stage],
        );
        await db.query(
          `update public.stripe_connect_events set process_attempts=8,processed_at=now()-interval '5 minutes',
        next_attempt_at=now()-interval '1 minute', processing_outcome=processing_outcome||
          jsonb_build_object('outcome',$2::text||'_claimed',$2::text||'_attempt',8) where id=$1`,
          [event.id, kind],
        );
        await expect(claim(event)).resolves.toMatchObject({
          claimed: false,
          terminal: true,
        });
        await expect(due([event.id])).resolves.toEqual([event.id]);
        await expect(claim(event)).resolves.toMatchObject({
          claimed: true,
          attempt: 9,
        });
        await expect(reduce(event, 8)).rejects.toThrow(/55000/);
        await age(event);
        await expect(claim(event)).resolves.toMatchObject({
          claimed: false,
          terminal: true,
        });
        await expect(due([event.id])).resolves.toEqual([]);
      }),
  );

  it.each(["refund", "dispute"] as const)(
    "waits through the last permitted %s attempt, then retains all evidence on one case and one task",
    (kind) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const pi = paymentIntent();
        const first = await defer(A, pi, kind);

        for (let n = 2; n <= 7; n++) {
          expect((await drain(first)).outcome).toBe("waiting_for_evidence");
          await expect(fields(first)).resolves.toMatchObject({
            attempts: n,
            budget: 8,
          });
          await expect(cases(A)).resolves.toEqual([]);
          await expect(claim(first)).resolves.toMatchObject({
            claimed: false,
            terminal: false,
          });
          await age(first);
        }

        expect((await drain(first)).outcome).toBe("needs_review");
        const [parked] = await cases(A);
        assert.isDefined(parked);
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
        );

        const third = await defer(A, pi, kind);

        await expect(openTasks(A)).resolves.toHaveLength(1);

        for (const extra of [second, third]) {
          await age(extra, 7);
          await drain(extra);
        }

        for (const e of [first, second, third]) {
          await age(e);
          await expect(claim(e)).resolves.toMatchObject({
            claimed: false,
            terminal: true,
          });
          await expect(fields(e)).resolves.toMatchObject({
            attempts: 8,
            outcome: "needs_review",
            case_id: parked.id,
            evidence: e.objectId,
          });
        }

        await expect(cases(A)).resolves.toHaveLength(1);
        await expect(openTasks(A)).resolves.toEqual([
          { id: parked.task, description: parked.description },
        ]);
        await expect(due([first.id, second.id, third.id])).resolves.toEqual([]);
      }),
  );

  it("retires overdue attempt 41 rows on their next pass without consuming the next pass's refund slots", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const ids: string[] = [];

      for (let i = 0; i < 30; i++) {
        const e = await defer(A, paymentIntent(), "refund");
        await age(e, 41);
        await expect(claim(e)).resolves.toMatchObject({
          claimed: false,
          terminal: true,
        });
        await expect(fields(e)).resolves.toMatchObject({
          attempts: 41,
          outcome: "needs_review",
          evidence: e.objectId,
        });
        ids.push(e.id);
      }

      await expect(cases(A)).resolves.toHaveLength(30);
      const { pi } = await pay(db, await intake(A));
      const real = await defer(A, pi, "refund");
      await expect(due([...ids, real.id])).resolves.toEqual([real.id]);
      expect((await drain(real)).outcome).toBe("applied");
    }));

  it.each(["dispute", "refund"] as const)(
    "checks the stage after a blocked final %s claim acquires the intake",
    (kind) =>
      twoSessions(db, ADMIN_URL, async (worker, _writer, { A }) => {
        await db.query("begin");

        const gift = await intake(A);
        const pi = paymentIntent();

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
          await expect(claim(event)).resolves.toMatchObject({
            claimed: false,
            terminal: true,
          });
          await expect(due([event.id])).resolves.toEqual([]);
        });
      }),
  );

  it("respects a live final lease, then parks it on expiry and refuses the stale reducer", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const e = await defer(A, paymentIntent(), "dispute");

      await age(e, 7);
      const got = await claim(e);
      expect(got.attempt).toBe(8);
      await expect(claim(e)).resolves.toMatchObject({
        claimed: false,
        terminal: false,
      });
      await age(e);
      await expect(due([e.id])).resolves.toEqual([e.id]);
      await expect(claim(e)).resolves.toMatchObject({
        claimed: false,
        terminal: true,
      });
      await expect(cases(A)).resolves.toHaveLength(1);
      await expect(reduce(e, 8)).rejects.toThrow(/55000/);
      await expect(due([e.id])).resolves.toEqual([]);
    }));

  it("keeps verified live evidence outside the test tenant and every work queue", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const event = `evt_${randomUUID().replaceAll("-", "")}`;
      await role(db, "service_role");

      const id = readRowId(
        (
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
        ).rows[0],
      );

      await role(db, null);
      await expect(claimEvent(db, id)).resolves.toMatchObject({
        claimed: false,
        terminal: true,
      });
      await expect(due([id])).resolves.toEqual([]);
      await expect(openTasks(A)).resolves.toEqual([]);
      await expect(cases(A)).resolves.toEqual([]);
    }));

  it("recovers a payment staged between an old exhausted wait and its first upgrade pass", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);

      const gift = await intake(A);
      const pi = paymentIntent();

      await recordReference(db, gift.donationId, pi);
      const e = await defer(A, pi, "refund");
      expect((await drain(e)).outcome).toBe("waiting_for_evidence");
      await age(e, 41);
      const success = await storeEvent(db, A, { pi, amount: 10_000 });
      expect((await work(db, success.id)).outcome).toBe("applied");
      await expect(claim(e)).resolves.toMatchObject({
        claimed: false,
        terminal: true,
      });
      await expect(fields(e)).resolves.toMatchObject({
        attempts: 41,
        outcome: "awaiting_stage",
        task_status: "open",
      });
      await expect(due([e.id])).resolves.toEqual([e.id]);
      expect((await drain(e)).outcome).toBe("applied");
      expect(
        (await amounts(A)).facts,
        "D-18 AL-2681 net initial posting: pre-post partial refund emits one net initial v1 fact with no gross predecessor",
      ).toEqual([6000]);
      expect(
        (
          await db.query(
            "select facts_version, fact_reason, total_amount_cents::int total from public.gift_receipt_facts where tenant_id=$1 order by facts_version",
            [A.tenant],
          )
        ).rows,
      ).toEqual([{ facts_version: 1, fact_reason: "initial", total: 6000 }]);
      await expect(cases(A)).resolves.toEqual([]);
    }));

  async function recoverLinked(kind: "refund" | "dispute") {
    const { A } = await seedTwoTenants(db);

    const gift = await intake(A);
    const pi = paymentIntent();

    await recordReference(db, gift.donationId, pi);

    const e = await defer(A, pi, kind, {
      status: kind === "refund" ? "succeeded" : "lost",
    });

    await age(e, 7);
    await expect(claim(e)).resolves.toMatchObject({
      claimed: true,
      attempt: 8,
    });
    const stage = await stageLinkedGift(A, pi, gift.donationId);
    await expect(claim(e)).resolves.toMatchObject({
      claimed: false,
      terminal: false,
    });
    await expect(post(stage)).resolves.toMatchObject({
      waiting_on: "deferred_event",
    });
    await age(e);
    await expect(claim(e)).resolves.toMatchObject({
      claimed: false,
      terminal: true,
    });
    await expect(fields(e)).resolves.toMatchObject({
      attempts: 8,
      task: e.task,
      task_status: "open",
    });
    await expect(due([e.id])).resolves.toEqual([e.id]);
    await expect(claim(e)).resolves.toMatchObject({
      claimed: true,
      attempt: 9,
    });
    await expect(reduce(e, 8)).rejects.toThrow(/55000/);
    expect((await reduce(e, 9)).outcome).toBe("applied");
    await expect(fields(e)).resolves.toMatchObject({
      status: "processed",
      attempts: 9,
      budget: 9,
      recovery: "9",
    });
    await expect(cases(A)).resolves.toEqual([]);
    await expect(due([e.id])).resolves.toEqual([]);
    await expect(claim(e)).resolves.toMatchObject({
      claimed: false,
      terminal: true,
    });

    return { A, e, stage };
  }

  it("recovers a linked refund staged during a lost final ordinary lease just once", () =>
    inTx(db, async () => {
      const { A } = await recoverLinked("refund");
      await expect(
        amounts(A),
        "D-18 AL-2681 net initial posting: recovered pre-post refund emits one net initial v1 fact with no gross predecessor",
      ).resolves.toMatchObject({
        posted: 10_000,
        refunded: 4000,
        entries: ["refund_reversal:-4000"],
        facts: [6000],
      });
      expect(
        (
          await db.query(
            "select facts_version, fact_reason, total_amount_cents::int total from public.gift_receipt_facts where tenant_id=$1 order by facts_version",
            [A.tenant],
          )
        ).rows,
      ).toEqual([{ facts_version: 1, fact_reason: "initial", total: 6000 }]);
    }));

  it("recovers a linked dispute staged during a lost final ordinary lease just once", () =>
    inTx(db, async () => {
      const { A, e, stage } = await recoverLinked("dispute");
      await expect(disputes(A)).resolves.toMatchObject([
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
    }));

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
        await expect(claim(e)).resolves.toMatchObject({
          claimed: false,
          terminal: true,
        });
        await expect(due([e.id])).resolves.toEqual([]);
        await expect(fields(e)).resolves.toMatchObject({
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
        const { A } = await seedTwoTenants(db);
        const gift = await intake(A);
        const pi = paymentIntent();

        await recordReference(db, gift.donationId, pi);

        const e = await defer(A, pi, kind, {
          status: kind === "refund" ? "succeeded" : "won",
        });

        await age(e, 7);
        expect((await claim(e)).attempt).toBe(8);
        await db.query(
          "update public.stripe_connect_events set processing_outcome=processing_outcome-'stage_missing_at_claim' where id=$1",
          [e.id],
        );
        const stage = await stageLinkedGift(A, pi, gift.donationId);
        await expect(claim(e)).resolves.toMatchObject({
          claimed: false,
          terminal: false,
        });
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
        await expect(claim(e)).resolves.toMatchObject({
          claimed: false,
          terminal: true,
        });
        await expect(post(stage)).resolves.toMatchObject({
          waiting_on: "deferred_event",
        });
        await expect(due([e.id])).resolves.toEqual([e.id]);
        await expect(claim(e)).resolves.toMatchObject({
          claimed: true,
          attempt: 9,
        });
        await expect(reduce(e, 8)).rejects.toThrow(/55000/);
        expect((await reduce(e, 9)).outcome).toBe("applied");
        await expect(fields(e)).resolves.toMatchObject({
          status: "processed",
          recovery: "9",
        });
        await expect(due([e.id])).resolves.toEqual([]);
        await expect(claim(e)).resolves.toMatchObject({
          claimed: false,
          terminal: true,
        });
      }),
  );

  it.each([
    "before",
    "equal",
    "wrong generation",
    "unlinked before",
    "duplicate success",
    "missing creator link",
  ] as const)(
    "keeps an old final claim terminal with insufficient evidence (%s)",
    (timing) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const gift = await intake(A);
        const pi = paymentIntent();

        const early =
          timing === "unlinked before" ? await defer(A, pi, "refund") : null;

        await pay(db, gift, pi);
        const e = early ?? (await defer(A, pi, "refund"));
        const offset = timing === "wrong generation" ? "1 second" : "-1 second";
        await db.query(
          `update public.staged_gifts set created_at=now()-interval '3 minutes' + $2::interval
            where donation_id=$1`,
          [gift.donationId, timing === "equal" ? "0 seconds" : offset],
        );
        await db.query(
          `update public.stripe_connect_events e set processed_at=s.created_at
           from public.staged_gifts s where e.tenant_id=s.tenant_id and s.donation_id=$1
           and e.processing_outcome->>'staged_gift_id'=s.id::text`,
          [gift.donationId],
        );

        const duplicate =
          timing === "duplicate success"
            ? await storeEvent(db, A, { pi, amount: 10_000 })
            : undefined;

        const reduction = duplicate ? await work(db, duplicate.id) : undefined;
        expect(reduction?.outcome).toBe(
          timing === "duplicate success" ? "no_change" : undefined,
        );

        const observation = duplicate
          ? (
              await db.query(
                `select p.processing_outcome->>'staged_gift_id' as stage, o.effect_kind
            from public.stripe_connect_events p left join public.payment_observations o
            on p.id=o.event_id and p.tenant_id=o.tenant_id where p.id=$1`,
                [duplicate.id],
              )
            ).rows
          : undefined;

        expect(observation).toEqual(
          timing === "duplicate success"
            ? [{ stage: null, effect_kind: null }]
            : undefined,
        );

        const removed =
          timing === "missing creator link"
            ? (
                await db.query(
                  `update public.stripe_connect_events p set processed_at=clock_timestamp(),
            processing_outcome=processing_outcome-'staged_gift_id' from public.payment_observations o
            where p.id=o.event_id and p.tenant_id=o.tenant_id and o.donation_id=$1 and o.effect_kind='succeeded'`,
                  [gift.donationId],
                )
              ).rowCount
            : undefined;

        expect(removed).toBe(timing === "missing creator link" ? 1 : undefined);

        await db.query(
          `update public.stripe_connect_events set process_attempts=8,next_attempt_at=now()-interval '1 minute',
             processing_outcome=processing_outcome||jsonb_build_object('outcome','refund_claimed','refund_attempt',$2::int)
            where id=$1`,
          [e.id, timing === "wrong generation" ? 7 : 8],
        );
        await expect(claim(e)).resolves.toMatchObject({
          claimed: false,
          terminal: true,
        });
        await expect(due([e.id])).resolves.toEqual([]);
        await expect(claim(e)).resolves.toMatchObject({
          claimed: false,
          terminal: true,
        });
        await expect(fields(e)).resolves.toMatchObject({
          attempts: 8,
          outcome: "needs_review",
          task_status: "open",
        });
      }),
  );

  it("fences the old attempt and never renews a lost recovery lease indefinitely", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const pi = paymentIntent();
      const e = await defer(A, pi, "refund");

      await age(e, 7);
      await drain(e);
      await pay(db, await intake(A), pi);
      const got = await claim(e);
      expect(got).toMatchObject({ claimed: true, attempt: 9 });
      await expect(reduce(e, 8)).rejects.toThrow(/55000/);
      await age(e);
      await expect(claim(e)).resolves.toMatchObject({
        claimed: false,
        terminal: true,
      });
      await expect(due([e.id])).resolves.toEqual([]);
      await expect(fields(e)).resolves.toMatchObject({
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
        const { A } = await seedTwoTenants(db);
        const gift = await intake(A);
        const pi = paymentIntent();

        if (when === "bound before success") {
          await recordReference(db, gift.donationId, pi);
        }

        const e = await defer(A, pi, "refund");
        expect((await drain(e)).outcome).toBe("waiting_for_evidence");

        if (when !== "inside") {
          await age(e, 7);
          await drain(e);
        }

        const pending = when === "inside" ? undefined : await due([e.id]);
        expect(pending).toEqual(when === "inside" ? undefined : []);

        const reviews = when === "inside" ? undefined : await cases(A);
        const reviewCount = when === "after" ? 1 : 0;
        expect(reviews?.length).toBe(
          when === "inside" ? undefined : reviewCount,
        );

        let payment;

        if (when === "bound before success") {
          const success = await storeEvent(db, A, { pi, amount: 10_000 });
          payment = await work(db, success.id);
        } else {
          payment = (await pay(db, gift, pi)).outcome;
        }

        expect(payment.outcome).toBe("applied");

        const stage = readStagedGift(await giftOf(db, gift.donationId));
        await expect(
          service(db, "select public.auto_post_staged_gift($1) r", [stage.id]),
        ).resolves.toMatchObject({
          outcome: "waiting",
          waiting_on: "deferred_event",
        });

        if (when === "inside") {
          await age(e);
        }

        await expect(due([e.id])).resolves.toEqual([e.id]);
        expect((await drain(e)).outcome).toBe("applied");
        await expect(
          amounts(A),
          "D-18 AL-2681 net initial posting: pre-post partial refund emits one net initial v1 fact and deductible basis with no gross predecessor",
        ).resolves.toEqual({
          refunded: 4000,
          posted: 10_000,
          entries: ["refund_reversal:-4000"],
          facts: [6000],
          deductible: [6000],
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
            total: 6000,
            deductible: 6000,
          },
        ]);
        expect((await fields(e)).description).toMatch(/confirm.*4000/i);
        expect((await fields(e)).description).not.toMatch(
          /changed no money|review and post/i,
        );

        const resolutionTime: unknown = expect.any(Date);

        const completed: unknown = expect.objectContaining({
          status: "completed",
          resolved_at: resolutionTime,
          resolved_by: null,
        });

        const resolutions = when === "after" ? await cases(A) : undefined;
        expect(resolutions).toStrictEqual(
          when === "after" ? [completed] : undefined,
        );

        await expect(claim(e)).resolves.toMatchObject({
          claimed: false,
          terminal: true,
        });

        const failure = await defer(A, pi, "refund", {
          status: "failed",
          objectId: e.objectId,
        });

        await drain(failure);
        expect((await fields(failure)).description).toMatch(/reinstat.*4000/i);
        await drain(
          await defer(A, pi, "refund", {
            status: "succeeded",
            objectId: e.objectId,
          }),
        );
        await expect(amounts(A)).resolves.toEqual({
          refunded: 0,
          posted: 10_000,
          entries: ["refund_reinstatement:4000", "refund_reversal:-4000"],
          facts: [6000, 10_000],
          deductible: [6000, 10_000],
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
            total: 6000,
            deductible: 6000,
          },
          {
            facts_version: 2,
            fact_reason: "refund",
            total: 10_000,
            deductible: 10_000,
          },
        ]);
      }),
  );
});
