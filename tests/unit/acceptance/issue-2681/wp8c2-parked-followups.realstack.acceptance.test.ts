import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  apply,
  asCaller,
  attempt,
  claim,
  claimEvent,
  endClean,
  enqueue,
  enterAs,
  feeFund,
  worker,
  giftIntake,
  inTx,
  paymentIntent,
  recordReference,
  replica,
  report,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the parked follow-up database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("parked payment decisions on PostgreSQL", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  async function fixture(unknown = true) {
    const { A, B } = await seedTwoTenants(db);
    const admin = await staff(db, A, "admin");
    const { donationId } = await giftIntake(db, A);
    const queued = await enqueue(db, A, donationId);
    expect(queued.ok, queued.message).toBe(true);
    const id = readRowId(queued.rows[0]);
    await replica(
      db,
      "UPDATE public.donation_saga_outbox SET max_attempts=1 WHERE id=$1",
      [id],
    );
    const sent = await claim(db, id, 900);
    expect(sent.outcome).toBe("claimed");

    const result = await report(db, id, Number(sent.attempt), {
      result: unknown ? "unknown" : "not_performed",
      retry_delay_seconds: 30,
    });

    expect(result.outcome).toBe(unknown ? "parked" : "dead_letter");

    return { A, B, admin, donationId, id };
  }

  type Work = Awaited<ReturnType<typeof fixture>>;

  const decide = (
    f: Work,
    action: "adopt" | "retry" | "abandon",
    event: string | null = null,
    amount?: number,
    kind = "operation",
    id = f.id,
    generation = kind === "operation" ? 1 : 0,
  ) =>
    asCaller(
      db,
      f.admin,
      "select public.resolve_parked_provider_work($1,$2,$3,$4,'Reviewed payment evidence',true,$5,$6) r",
      [
        kind,
        id,
        generation,
        action,
        event,
        amount === undefined
          ? null
          : JSON.stringify([{ fund_id: f.A.fund, amount }]),
      ],
    );

  const success = (f: Work, pi: string, received = 7800) =>
    storeEvent(db, f.A, {
      pi,
      amount: 10_300,
      received,
      metadata: { asym_operation: f.id, asym_intake: f.donationId },
    });

  async function items(who: Staff) {
    const result = await asCaller(
      db,
      who,
      "select public.parked_provider_work(null,null,50) r",
    );

    expect(result.ok, result.message).toBe(true);

    const { items: workItems } = readCommand(result.rows[0]);

    if (!Array.isArray(workItems)) {
      throw new TypeError("Expected parked work items");
    }

    return readRows(workItems);
  }

  async function balance(side: Side) {
    const result = await db.query(
      `select
   (select count(*)::int from public.donations where tenant_id=$1) intakes,
   (select count(*)::int from public.staged_gifts where tenant_id=$1) staged,
   (select count(*)::int from public.parked_provider_resolutions where tenant_id=$1) decisions`,
      [side.tenant],
    );

    return readRow(result.rows[0]);
  }

  async function workerCommand(sql: string, args: unknown[]) {
    await role(db, "service_role");
    const result = await attempt(db, sql, args);
    await role(db, null);
    expect(result.ok, result.message).toBe(true);

    return readRow(result.rows[0]).r;
  }

  it("refuses a transfer that would underfund an open dispute and keeps every source protection", () =>
    inTx(db, async () => {
      const f = await fixture();
      const pi = paymentIntent();

      await recordReference(db, f.donationId, pi);
      const dispute = `du_${randomUUID().replaceAll("-", "")}`;

      const event = await storeEvent(db, f.A, {
        pi,
        type: "charge.dispute.created",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "dispute",
              id: dispute,
              status: "needs_response",
              amount: 8500,
              currency: "usd",
              payment_intent: pi,
              livemode: false,
            },
          },
        }),
      });

      const lease = await claimEvent(db, event.id);
      await workerCommand("select public.defer_payment_event($1,$2) r", [
        event.id,
        lease.attempt,
      ]);

      const disputeClaim = readRow(
        await workerCommand("select public.claim_deferred_dispute($1) r", [
          event.id,
        ]),
      );

      await expect(
        workerCommand("select public.reduce_deferred_dispute($1,$2) r", [
          event.id,
          disputeClaim.attempt,
        ]),
      ).resolves.toMatchObject({ outcome: "applied" });
      const paid = await success(f, pi);
      const before = await balance(f.A);
      await expect(decide(f, "adopt", paid.id, 7800)).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      await expect(balance(f.A)).resolves.toEqual(before);
      expect(
        (
          await db.query(
            `select d.stripe_payment_intent_id, o.status, q.reserved_cents::int
     from public.donations d join public.donation_saga_outbox o on o.tenant_id=d.tenant_id and o.donation_id=d.id
     join public.gift_disputes q on q.tenant_id=d.tenant_id and q.donation_id=d.id
     where d.tenant_id=$1 and d.id=$2 and o.id=$3 and q.dispute_id=$4`,
            [f.A.tenant, f.donationId, f.id, dispute],
          )
        ).rows,
      ).toEqual([
        {
          stripe_payment_intent_id: pi,
          status: "parked",
          reserved_cents: 8500,
        },
      ]);
    }));

  it("selects the newest usable signed proof before limiting the operation candidates", () =>
    inTx(db, async () => {
      const f = await fixture();
      const pi = paymentIntent();

      await recordReference(db, f.donationId, pi);
      const metadata = { asym_operation: f.id, asym_intake: f.donationId };
      await storeEvent(db, f.A, { pi: paymentIntent(), metadata });
      expect(
        (await items(f.admin)).find((row) => row.id === f.id)?.evidenceEventId,
      ).toBeUndefined();
      const good = await success(f, pi);
      await success(f, paymentIntent());
      await storeEvent(db, f.A, { pi, metadata, objectLivemode: true });
      const item = (await items(f.admin)).find((row) => row.id === f.id);
      expect(item?.evidenceEventId).toBe(good.id);
      expect((await decide(f, "adopt", good.id, 7800)).ok).toBe(true);
    }));

  it("retains the parked operation and repair case until the original binding can retry", () =>
    inTx(db, async () => {
      const f = await fixture();

      const state = async () =>
        readRows(
          (
            await db.query(
              `select o.status,c.resolved_at is null as open
    from public.donation_saga_outbox o join public.payment_repair_cases c on c.tenant_id=o.tenant_id and c.operation_id=o.id
    where o.tenant_id=$1 and o.id=$2`,
              [f.A.tenant, f.id],
            )
          ).rows,
        );

      await expect(state()).resolves.toEqual([
        { status: "parked", open: true },
      ]);
      expect(
        (
          await db.query(
            "update public.payment_account_bindings set status='restricted',restricted_at=now() where tenant_id=$1 and id=$2",
            [f.A.tenant, f.A.binding],
          )
        ).rowCount,
      ).toBe(1);
      await expect(decide(f, "retry")).resolves.toMatchObject({
        ok: false,
        code: "55000",
        hint: "PARKED_BINDING_INACTIVE",
      });
      await expect(state()).resolves.toEqual([
        { status: "parked", open: true },
      ]);
      expect(
        (
          await db.query(
            "update public.payment_account_bindings set status='active',restricted_at=null where tenant_id=$1 and id=$2",
            [f.A.tenant, f.A.binding],
          )
        ).rowCount,
      ).toBe(1);
      expect((await decide(f, "retry")).rows[0]?.r).toMatchObject({
        outcome: "retried",
        replayed: false,
      });
      expect((await decide(f, "retry")).rows[0]?.r).toMatchObject({
        outcome: "retried",
        replayed: true,
      });
      await expect(state()).resolves.toEqual([
        { status: "retry_wait", open: false },
      ]);
    }));

  it("identifies the parked create that owns a case decision and leaves an independent case actionable", () =>
    inTx(db, async () => {
      const f = await fixture();
      const pi = paymentIntent();

      await recordReference(db, f.donationId, pi);
      const paid = await success(f, pi);

      const independent = await storeEvent(db, f.A, {
        pi: paymentIntent(),
        metadata: {},
      });

      await enterAs(db, "tenant_guard", f.A.tenant);

      const linked = readRowId(
        (
          await db.query(
            `insert into public.payment_event_cases(tenant_id,kind,provenance,donation_id,legal_entity_id,provider_account_ref,livemode,payment_object_id,provider_object)
        values($1,'amount_mismatch','reconciliation',$2,$3,$4,false,$5,jsonb_build_object('id',$5::text,'status','succeeded','amount_received',7800,'currency','usd')) returning id`,
            [f.A.tenant, f.donationId, f.A.entity, f.A.account, pi],
          )
        ).rows[0],
      );

      const separate = readRowId(
        (
          await db.query(
            `insert into public.payment_event_cases(tenant_id,kind,event_id,payment_object_id)
        select e.tenant_id,'unmatched_payment',e.id,e.raw_payload#>>'{data,object,id}' from public.stripe_connect_events e
        where e.tenant_id=$1 and e.id=$2 returning id`,
            [f.A.tenant, independent.id],
          )
        ).rows[0],
      );

      await role(db, null);
      const rows = await items(f.admin);
      expect(rows.find((row) => row.id === linked)).toMatchObject({
        decisionOperationId: f.id,
        evidenceEventId: paid.id,
      });
      expect(
        rows.find((row) => row.id === separate)?.decisionOperationId,
      ).toBeUndefined();
      expect(
        (await decide(f, "adopt", paid.id, 7800, "event_case", linked)).code,
      ).toBe("55000");
      expect(
        (
          await decide(
            f,
            "adopt",
            independent.id,
            10_300,
            "event_case",
            separate,
          )
        ).ok,
      ).toBe(true);
    }));

  it.each([false, true])(
    "counts signed captures after abandonment until the exact object transfers (second capture: %s)",
    (secondCapture) =>
      inTx(db, async () => {
        const f = await fixture(false);
        expect((await decide(f, "abandon")).ok).toBe(true);

        const deliver = async (pi: string) => {
          const event = await success(f, pi, 10_300);
          const lease = await claimEvent(db, event.id);

          const result = await apply(db, event.id, Number(lease.attempt));
          expect(result.outcome).toBe("operation_contradiction");

          return { event, caseId: String(result.case_id) };
        };

        const reconcile = async () => {
          const r = await asCaller(
            db,
            f.admin,
            "select public.run_local_giving_reconciliation(null) r",
          );

          expect(r.ok, r.message).toBe(true);

          return readRow(r.rows[0]).r;
        };

        const pi = paymentIntent();
        const first = await deliver(pi);

        const finding = { donationId: f.donationId, reason: "paid_not_staged" };
        await expect(reconcile()).resolves.toMatchObject({
          checkedCounts: { paid: 1 },
          findings: [finding],
        });

        const second = secondCapture
          ? await deliver(paymentIntent())
          : undefined;

        expect(second?.caseId).toBe(secondCapture ? first.caseId : undefined);

        expect(
          (
            await decide(
              f,
              "adopt",
              first.event.id,
              10_300,
              "event_case",
              first.caseId,
            )
          ).ok,
        ).toBe(true);
        await expect(reconcile()).resolves.toMatchObject({
          checkedCounts: { paid: secondCapture ? 2 : 1, staged: 1 },
          findings: secondCapture ? [finding] : [],
        });
      }),
  );

  it("offers only allocations eligible for this signed collection and rechecks the destination on adoption", () =>
    inTx(db, async () => {
      const f = await fixture();
      const e = await success(f, paymentIntent());

      const other = await db.query(
        `insert into public.funds(tenant_id,legal_entity_id,name,public_visibility,is_active,currency)
      values ($1,$2,'Closed','direct_link_only',false,'usd'),($1,$2,'Hidden','hidden',true,'usd'),
             ($1,$2,'Euros','direct_link_only',true,'eur'),($1,$3,'Other entity','direct_link_only',true,'usd') returning id`,
        [f.A.tenant, f.A.entity, f.A.otherEntity],
      );

      expect(other.rowCount).toBe(4);

      const eligible = (
        who: Staff,
        target: string,
        candidates: string[],
        event = e.id,
      ) =>
        asCaller(
          db,
          who,
          "select public.parked_allocation_destinations('operation',$1,1,$2,$3,$4::uuid[]) ids",
          [f.id, event, target, candidates],
        );

      const candidates = [
        f.A.fund,
        f.B.fund,
        await feeFund(db, f.A),
        ...readRows(other.rows).map((row) => readText(row.id)),
      ];

      const funds = await eligible(f.admin, "fund", candidates);
      expect(funds.ok, funds.message).toBe(true);
      expect(readRow(funds.rows[0]).ids).toEqual([f.A.fund]);

      const ownWorker = await worker(db, f.A, "standard");

      const otherWorker = await worker(
        db,
        { ...f.A, entity: f.A.otherEntity },
        "standard",
      );

      expect(
        readRow(
          (
            await eligible(f.admin, "missionary", [
              ownWorker,
              otherWorker,
              await worker(db, f.B, "standard"),
            ])
          ).rows[0],
        ).ids,
      ).toEqual([ownWorker]);
      expect(
        (await eligible(await staff(db, f.B, "admin"), "fund", candidates))
          .code,
      ).toBe("P0002");
      expect(
        (await eligible(f.admin, "fund", candidates, randomUUID())).code,
      ).toBe("P0002");
      expect(
        (
          await db.query(
            "update public.funds set is_active=false where tenant_id=$1 and id=$2",
            [f.A.tenant, f.A.fund],
          )
        ).rowCount,
      ).toBe(1);
      expect(
        readRow((await eligible(f.admin, "fund", candidates)).rows[0]).ids,
      ).toEqual([]);
      await expect(decide(f, "adopt", e.id, 7800)).resolves.toMatchObject({
        ok: false,
        code: "22023",
      });
    }));

  it("identifies stale generations separately from unproved decisions", () =>
    inTx(db, async () => {
      const f = await fixture();
      await db.query(`create function pg_temp.parked_refusal(uuid,integer,text) returns text language plpgsql as $$
      declare why text; begin perform public.resolve_parked_provider_work('operation',$1,$2,$3,'Checked evidence',true,null,null);
      return 'accepted'; exception when sqlstate '55000' then get stacked diagnostics why=pg_exception_hint; return why; end $$;
      grant execute on function pg_temp.parked_refusal(uuid,integer,text) to authenticated`);

      const hint = async (generation: number, action: string) => {
        const r = await asCaller(
          db,
          f.admin,
          "select pg_temp.parked_refusal($1,$2,$3) as reason",
          [f.id, generation, action],
        );

        expect(r.ok, r.message).toBe(true);

        return readRow(r.rows[0]).reason;
      };

      await expect(hint(0, "retry")).resolves.toBe("PARKED_GENERATION_CHANGED");
      await expect(hint(1, "abandon")).resolves.not.toBe(
        "PARKED_GENERATION_CHANGED",
      );
    }));
});
