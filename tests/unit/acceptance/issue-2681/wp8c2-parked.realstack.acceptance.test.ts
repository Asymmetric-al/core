import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  apply,
  asCaller,
  blockedBy,
  claim,
  claimEvent,
  enqueue,
  enterAs,
  giftIntake,
  giftOf,
  inTx,
  makeDue,
  paymentIntent,
  pidOf,
  recordReference,
  replica,
  report,
  role,
  rowOf,
  seedTwoTenants,
  staff,
  storeEvent,
  windowEndsIn,
  type Side,
  type Staff,
} from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);
describe.skipIf(!ADMIN_URL)("staff resolution of parked provider work", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());
  afterAll(() => db.end());
  async function operation(side: Side, unknown = false) {
    const gift = await giftIntake(db, side);
    const queued = await enqueue(db, side, gift.donationId);
    expect(queued.ok).toBe(true);
    const id = queued.rows[0].id as string;
    await replica(
      db,
      "update public.donation_saga_outbox set max_attempts=1 where id=$1",
      [id],
    );
    const sent = await claim(db, id, 900);
    expect(sent.outcome).toBe("claimed");
    const result = await report(db, id, Number(sent.attempt), {
      result: unknown ? "unknown" : "not_performed",
      retry_delay_seconds: 30,
    });
    expect(result.outcome).toBe(unknown ? "parked" : "dead_letter");
    return { id, gift };
  }
  const read = (
    c: pg.Client,
    who: Staff,
    limit = 50,
    before: string | null = null,
    id: string | null = null,
  ) =>
    asCaller(c, who, "select public.parked_provider_work($1,$2,$3) r", [
      before,
      id,
      limit,
    ]);
  const resolve = (
    c: pg.Client,
    who: Staff,
    id: string,
    action: string,
    opts: {
      generation?: number;
      kind?: string;
      proof?: string;
      lines?: unknown;
    } = {},
  ) =>
    asCaller(
      c,
      who,
      "select public.resolve_parked_provider_work($1,$2,$3,$4,$5,true,$6,$7::jsonb) r",
      [
        opts.kind ?? "operation",
        id,
        opts.generation ?? 1,
        action,
        "Reviewed payment evidence",
        opts.proof ?? null,
        opts.lines ? JSON.stringify(opts.lines) : null,
      ],
    );
  async function evidence(
    side: Side,
    op: string,
    pi = paymentIntent(),
    type = "payment_intent.succeeded",
    amount = 10300,
    received?: number,
  ) {
    const owner = (
      await db.query(
        "select donation_id from public.donation_saga_outbox where id=$1",
        [op],
      )
    ).rows[0];
    return storeEvent(db, side, {
      pi,
      type,
      amount,
      received,
      metadata: { asym_operation: op, asym_intake: owner?.donation_id },
    });
  }
  it("pages two organizations independently, projects provider references and fences a foreign or unauthorized decision", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db),
        finance = await staff(db, A, "admin"),
        foreign = await staff(db, B, "admin"),
        limited = await staff(db, A, "finance");
      const a = await operation(A),
        a2 = await operation(A, true),
        b = await operation(B);
      const first = await read(db, finance, 1);
      expect(first.ok, first.message).toBe(true);
      const page = first.rows[0].r;
      expect(page.items).toHaveLength(1);
      const second = await read(
        db,
        finance,
        1,
        page.next.createdAt,
        page.next.id,
      );
      expect(second.ok).toBe(true);
      expect(new Set([page.items[0].id, second.rows[0].r.items[0].id])).toEqual(
        new Set([a.id, a2.id]),
      );
      expect(
        (await read(db, foreign)).rows[0].r.items.map(
          (r: { id: string }) => r.id,
        ),
      ).toEqual([b.id]);
      expect((await read(db, limited)).code).toBe("42501");
      expect((await resolve(db, foreign, a.id, "abandon")).code).toBe("P0002");
      expect((await resolve(db, limited, a.id, "retry")).code).toBe("42501");
      expect((await rowOf(db, a.id)).status).toBe("dead_letter");
      await db.query(
        "update public.field_policies set visible=false where surface='mission_control' and record_type='donations' and field_key='provider_account_ref'",
      );
      expect(JSON.stringify((await read(db, finance)).rows)).not.toContain(
        A.account,
      );
      await db.query("set local enable_seqscan=off");
      const source = await db.query(
        "select prosrc from pg_proc where oid='private.parked_work_page(uuid,timestamptz,uuid,integer)'::regprocedure",
      );
      const statement = String(source.rows[0].prosrc)
        .replace(/\bp_tenant\b/g, "$1::uuid")
        .replace(/\bp_before\b/g, "$2::timestamptz")
        .replace(/\bp_id\b/g, "$3::uuid")
        .replace(/\bp_limit\b/g, "$4::integer");
      const explained = await db.query(
        "explain (analyze,format json) " + statement,
        [A.tenant, null, null, 1],
      );
      type Plan = {
        "Node Type": string;
        "Subplan Name"?: string;
        "Index Name"?: string;
        "Actual Rows": number;
        Plans?: Plan[];
      };
      const nodes = (plan: Plan): Plan[] => [
        plan,
        ...(plan.Plans ?? []).flatMap(nodes),
      ];
      const tree = nodes(explained.rows[0]["QUERY PLAN"][0].Plan);
      const candidates = tree.find(
        (node) => node["Subplan Name"] === "CTE candidates",
      );
      expect(candidates).toMatchObject({
        "Node Type": "Limit",
        "Actual Rows": 2,
      });
      const candidateNodes = nodes(candidates!);
      expect(candidateNodes.map((node) => node["Index Name"])).toEqual(
        expect.arrayContaining([
          "parked_provider_operation_page",
          "parked_provider_case_page",
          "parked_provider_event_page",
        ]),
      );
      expect(
        candidateNodes.some(
          (node) =>
            node["Node Type"].includes("Join") ||
            node["Node Type"] === "Nested Loop",
        ),
      ).toBe(false);
      expect(
        tree.find((node) => node["Subplan Name"] === "CTE page"),
      ).toMatchObject({ "Node Type": "Limit", "Actual Rows": 1 });
    }));
  it("raises the allowance on each new dead letter, never resets attempts, and refuses a partly fitting lease", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db),
        f = await staff(db, A, "admin"),
        op = await operation(A);
      expect((await resolve(db, f, op.id, "retry")).rows[0]?.r).toMatchObject({
        outcome: "retried",
      });
      expect((await resolve(db, f, op.id, "retry")).rows[0]?.r).toMatchObject({
        outcome: "retried",
      });
      const before = await rowOf(db, op.id);
      expect(before.attempt_count).toBe(1);
      expect(before.max_attempts).toBe(2);
      await makeDue(db, op.id);
      const next = await claim(db, op.id, 900);
      expect(
        (
          await report(db, op.id, Number(next.attempt), {
            result: "not_performed",
            retry_delay_seconds: 30,
          })
        ).outcome,
      ).toBe("dead_letter");
      await windowEndsIn(db, op.id, 899);
      expect(
        (await resolve(db, f, op.id, "retry", { generation: 2 })).code,
      ).toBe("55000");
      await windowEndsIn(db, op.id, 1800);
      expect((await resolve(db, f, op.id, "retry", { generation: 2 })).ok).toBe(
        true,
      );
      const after = await rowOf(db, op.id);
      expect(after.attempt_count).toBe(2);
      expect(after.max_attempts).toBe(3);
    }));
  it("adopts the signed success once through payment apply and rejects a different tenant's proof", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db),
        f = await staff(db, A, "admin"),
        op = await operation(A, true),
        pi = paymentIntent();
      expect(
        (
          await resolve(db, f, op.id, "adopt", {
            proof: (await evidence(B, op.id)).id,
          })
        ).ok,
      ).toBe(false);
      const paid = await evidence(A, op.id, pi);
      const claim = await claimEvent(db, paid.id);
      expect((await apply(db, paid.id, Number(claim.attempt))).outcome).toBe(
        "case_evidence",
      );
      const result = await resolve(db, f, op.id, "adopt", { proof: paid.id });
      expect(result.ok, result.message).toBe(true);
      expect(result.rows[0].r.outcome).toBe("adopted");
      expect(
        (await resolve(db, f, op.id, "adopt", { proof: paid.id })).ok,
      ).toBe(true);
      expect(await giftOf(db, op.gift.donationId)).toBeDefined();
      expect(
        (
          await db.query(
            "select count(*)::int n from public.payment_observations where event_id=$1",
            [paid.id],
          )
        ).rows[0].n,
      ).toBe(1);
    }));
  it("requires proof to abandon, closes the unpaid intake, and holds repeated later successes on one open contradiction", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db),
        f = await staff(db, A, "admin"),
        op = await operation(A, true),
        pi = paymentIntent();
      expect((await resolve(db, f, op.id, "abandon")).code).toBe("55000");
      const proof = await evidence(A, op.id, pi, "payment_intent.canceled");
      expect(
        (await resolve(db, f, op.id, "abandon", { proof: proof.id })).ok,
      ).toBe(true);
      expect(
        (
          await db.query(
            "select status,abandoned_by from public.donations where id=$1",
            [op.gift.donationId],
          )
        ).rows[0],
      ).toEqual({ status: "abandoned", abandoned_by: "staff" });
      for (let i = 0; i < 2; i++) {
        const e = await evidence(A, op.id, pi),
          c = await claimEvent(db, e.id);
        await apply(db, e.id, Number(c.attempt));
        expect(
          (
            await db.query(
              "select processing_status from public.stripe_connect_events where id=$1",
              [e.id],
            )
          ).rows[0].processing_status,
        ).toBe("dead_letter");
      }
      expect(
        (
          await db.query(
            "select count(*)::int n from public.payment_event_cases where tenant_id=$1 and donation_id=$2 and kind='operation_contradiction' and resolved_at is null",
            [A.tenant, op.gift.donationId],
          )
        ).rows[0].n,
      ).toBe(1);
      expect(await giftOf(db, op.gift.donationId)).toBeUndefined();
    }));
  it("holds an actual partial capture against the original signed evidence and the staff allocation, without a fee or posting", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db),
        f = await staff(db, A, "admin"),
        op = await operation(A, true);
      const paid = await evidence(
          A,
          op.id,
          paymentIntent(),
          "payment_intent.succeeded",
          10300,
          9000,
        ),
        lease = await claimEvent(db, paid.id);
      expect((await apply(db, paid.id, Number(lease.attempt))).outcome).toBe(
        "contradiction",
      );
      expect(
        (
          await resolve(db, f, op.id, "adopt", {
            proof: paid.id,
            lines: [{ fund_id: A.fund, amount: 9001 }],
          })
        ).code,
      ).toBe("22023");
      const ans = await resolve(db, f, op.id, "adopt", {
        proof: paid.id,
        lines: [{ fund_id: A.fund, amount: 9000 }],
      });
      expect(ans.ok, ans.message).toBe(true);
      const held = await db.query(
        "select s.amount::int cents,s.status,s.allocation_status,a.amount::int allocated,a.is_fee_cover from public.staged_gifts s join public.staged_gift_allocations a on a.staged_gift_id=s.id and a.tenant_id=s.tenant_id where s.tenant_id=$1 and s.donation_id=$2",
        [A.tenant, ans.rows[0].r.donationId],
      );
      expect(held.rows).toEqual([
        {
          cents: 9000,
          status: "needs_review",
          allocation_status: "needs_review",
          allocated: 9000,
          is_fee_cover: false,
        },
      ]);
      expect(
        (
          await db.query(
            "select count(*)::int n from public.posted_gifts where tenant_id=$1",
            [A.tenant],
          )
        ).rows[0].n,
      ).toBe(0);
    }));
  it("shows the proved collection separately from the request and closes its linked case", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db),
        f = await staff(db, A, "admin"),
        op = await operation(A, true);
      const pi = paymentIntent(),
        e = await evidence(
          A,
          op.id,
          pi,
          "payment_intent.succeeded",
          10300,
          8200,
        );
      await enterAs(db, "tenant_guard", A.tenant);
      await db.query(
        "insert into public.payment_event_cases(tenant_id,kind,event_id,payment_object_id,donation_id,legal_entity_id) values($1,'paid_while_parked',$2,$3,$4,$5)",
        [A.tenant, e.id, pi, op.gift.donationId, A.entity],
      );
      await role(db, null);
      const item = (await read(db, f)).rows[0].r.items.find(
        (row: { id: string }) => row.id === op.id,
      );
      expect(item).toMatchObject({
        amount: 10300,
        collectedAmount: 8200,
        collectedCurrency: "usd",
        requiresLines: true,
        evidenceEventId: e.id,
      });
      const resolution = await resolve(db, f, op.id, "adopt", {
        proof: e.id,
        lines: [{ fund_id: A.fund, amount: 8200 }],
      });
      expect(resolution.ok, resolution.message).toBe(true);
      expect((await read(db, f)).rows[0].r.items).toEqual([]);
    }));
  it("adopts an unmatched signed collection into staff review on the original binding", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db),
        f = await staff(db, A, "admin"),
        pi = paymentIntent();
      const e = await storeEvent(db, A, {
        pi,
        amount: 4300,
        received: 4300,
        metadata: {},
      });
      await enterAs(db, "tenant_guard", A.tenant);
      const row = await db.query(
        "insert into public.payment_event_cases(tenant_id,kind,event_id,payment_object_id) values($1,'unmatched_payment',$2,$3) returning id",
        [A.tenant, e.id, pi],
      );
      await role(db, null);
      const id = row.rows[0].id;
      expect(
        (
          await resolve(db, f, id, "adopt", {
            kind: "event_case",
            generation: 0,
            lines: [{ fund_id: B.fund, amount: 4300 }],
          })
        ).ok,
      ).toBe(false);
      const saved = await resolve(db, f, id, "adopt", {
        kind: "event_case",
        generation: 0,
        lines: [{ fund_id: A.fund, amount: 4300 }],
      });
      expect(saved.ok, saved.message).toBe(true);
      const facts = await db.query(
        "select s.amount::int cents,s.status,a.is_fee_cover,h.reason from public.staged_gifts s join public.staged_gift_allocations a on a.staged_gift_id=s.id join public.staged_gift_holds h on h.staged_gift_id=s.id where s.tenant_id=$1 and s.donation_id=$2",
        [A.tenant, saved.rows[0].r.donationId],
      );
      expect(facts.rows).toEqual([
        {
          cents: 4300,
          status: "needs_review",
          is_fee_cover: false,
          reason: "provider_adoption_review",
        },
      ]);
      expect((await read(db, f)).rows[0].r.items).toEqual([]);
    }));
  it("requeues a dead-lettered inbound payment by generation without resetting attempts", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db),
        f = await staff(db, A, "admin"),
        foreign = await staff(db, B, "admin");
      const e = await storeEvent(db, A, { type: "payment_intent.processing" });
      const park = async (generation: number) => {
        expect(
          (
            await db.query(
              "update public.stripe_connect_events set processing_status='dead_letter',dead_letter_at=now(),lease_expires_at=null,process_attempts=$2,max_attempts=$2 where id=$1",
              [e.id, generation],
            )
          ).rowCount,
        ).toBe(1);
      };
      for (const generation of [2, 3]) {
        await park(generation);
        expect((await read(db, f)).rows[0].r.items).toContainEqual(
          expect.objectContaining({ id: e.id, kind: "event", generation }),
        );
        const retry = (who: Staff) =>
          resolve(db, who, e.id, "retry", { kind: "event", generation });
        expect((await retry(foreign)).code).toBe("P0002");
        expect((await retry(f)).rows[0]?.r).toMatchObject({
          outcome: "retried",
          replayed: false,
        });
        expect((await retry(f)).rows[0]?.r).toMatchObject({
          outcome: "retried",
          replayed: true,
        });
        expect(
          (
            await db.query(
              "select processing_status,process_attempts,max_attempts,dead_letter_at from public.stripe_connect_events where id=$1",
              [e.id],
            )
          ).rows[0],
        ).toEqual({
          processing_status: "failed",
          process_attempts: generation,
          max_attempts: generation + 1,
          dead_letter_at: null,
        });
        expect(
          (
            await db.query(
              "select id from public.money_due_work(100) where id=$1",
              [e.id],
            )
          ).rowCount,
        ).toBe(1);
      }
    }));
  it("keeps duplicate late evidence linked to the contradiction staff already adopted", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db),
        f = await staff(db, A, "admin"),
        op = await operation(A),
        pi = paymentIntent();
      expect((await resolve(db, f, op.id, "abandon")).ok).toBe(true);
      const deliver = async () => {
        const e = await evidence(A, op.id, pi),
          lease = await claimEvent(db, e.id);
        return apply(db, e.id, Number(lease.attempt));
      };
      const original = await deliver();
      const result = await resolve(db, f, String(original.case_id), "adopt", {
        kind: "event_case",
        generation: 0,
        lines: [{ fund_id: A.fund, amount: 10300 }],
      });
      expect(result.ok, result.message).toBe(true);
      expect((await deliver()).case_id).toBe(original.case_id);
      expect((await read(db, f)).rows[0].r.items).toEqual([]);
    }));
  it("keeps a different recorded payment object in contradiction instead of adopting it through the amount exception", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db),
        f = await staff(db, A, "admin"),
        op = await operation(A, true);
      const recorded = paymentIntent(),
        observed = paymentIntent();
      await recordReference(db, op.gift.donationId, recorded);
      const e = await evidence(A, op.id, observed),
        lease = await claimEvent(db, e.id);
      expect(await apply(db, e.id, Number(lease.attempt))).toMatchObject({
        outcome: "contradiction",
        reason: "intake_names_another_object",
      });
      expect(
        (
          await resolve(db, f, op.id, "adopt", {
            proof: e.id,
            lines: [{ fund_id: A.fund, amount: 10300 }],
          })
        ).code,
      ).toBe("55000");
      expect(await giftOf(db, op.gift.donationId)).toBeUndefined();
      expect(
        (
          await db.query(
            "select count(*)::int n from public.parked_provider_resolutions where tenant_id=$1",
            [A.tenant],
          )
        ).rows[0].n,
      ).toBe(0);
    }));
  it("adopts an existing amount contradiction without replacing the original PaymentIntent or checkout lines", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db),
        f = await staff(db, A, "admin"),
        op = await operation(A, true),
        pi = paymentIntent();
      await recordReference(db, op.gift.donationId, pi);
      const paid = await evidence(
        A,
        op.id,
        pi,
        "payment_intent.succeeded",
        7800,
        7800,
      );
      const lease = await claimEvent(db, paid.id);
      expect(await apply(db, paid.id, Number(lease.attempt))).toMatchObject({
        outcome: "contradiction",
        reason: "amount_mismatch",
      });
      const saved = await resolve(db, f, op.id, "adopt", {
        proof: paid.id,
        lines: [{ fund_id: A.fund, amount: 7800 }],
      });
      expect(saved.ok, saved.message).toBe(true);
      const facts = await db.query(
        `select source.amount::int requested,source.stripe_payment_intent_id original,
        r.evidence_event_id evidence,r.payment_object_id collected,s.amount::int actual,s.status,
        a.amount::int allocated,a.is_fee_cover,h.reason
        from public.parked_provider_resolutions r join public.donations source on source.tenant_id=r.tenant_id and source.id=r.source_donation_id
        join public.staged_gifts s on s.tenant_id=r.tenant_id and s.donation_id=r.donation_id
        join public.staged_gift_allocations a on a.staged_gift_id=s.id join public.staged_gift_holds h on h.staged_gift_id=s.id
        where r.tenant_id=$1 and r.item_id=$2`,
        [A.tenant, op.id],
      );
      expect(facts.rows).toEqual([
        {
          requested: 10300,
          original: pi,
          evidence: paid.id,
          collected: pi,
          actual: 7800,
          status: "needs_review",
          allocated: 7800,
          is_fee_cover: false,
          reason: "provider_adoption_review",
        },
      ]);
    }));
  it.each(["hidden", "closed"])(
    "refuses a %s fund for a held collection without resolving the operation",
    (state) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db),
          f = await staff(db, A, "admin"),
          op = await operation(A, true);
        const paid = await evidence(
          A,
          op.id,
          paymentIntent(),
          "payment_intent.succeeded",
          10300,
          7800,
        );
        expect(
          (
            await db.query(
              state === "hidden"
                ? "update public.funds set public_visibility='hidden' where id=$1"
                : "update public.funds set is_active=false where id=$1",
              [A.fund],
            )
          ).rowCount,
        ).toBe(1);
        expect(
          (
            await resolve(db, f, op.id, "adopt", {
              proof: paid.id,
              lines: [{ fund_id: A.fund, amount: 7800 }],
            })
          ).code,
        ).toBe("22023");
        expect((await rowOf(db, op.id)).status).toBe("parked");
        expect(
          (
            await db.query(
              "select id from public.staged_gifts where tenant_id=$1",
              [A.tenant],
            )
          ).rowCount,
        ).toBe(0);
      }),
  );
  it("serializes opposite resolutions on a real row lock", async () => {
    await db.query("begin");
    let f: Staff, id: string;
    try {
      const { A } = await seedTwoTenants(db);
      f = await staff(db, A, "admin");
      id = (await operation(A)).id;
      await db.query("commit");
    } catch (e) {
      await db.query("rollback");
      throw e;
    }
    const other = new pg.Client({ connectionString: ADMIN_URL });
    await other.connect();
    try {
      await db.query("begin");
      await other.query("begin");
      const right = await pidOf(other);
      expect((await resolve(db, f, id, "retry")).ok).toBe(true);
      const loser = resolve(other, f, id, "abandon");
      try {
        expect(await blockedBy(db, right)).toBe(true);
      } finally {
        await db.query("commit");
      }
      expect((await loser).code).toBe("55000");
      await other.query("commit");
      expect((await rowOf(db, id)).status).toBe("retry_wait");
    } finally {
      await db.query("rollback");
      await other.query("rollback");
      await other.end();
    }
  });
});
