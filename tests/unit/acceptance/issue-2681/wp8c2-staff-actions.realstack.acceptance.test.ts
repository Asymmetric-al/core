import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claim,
  report,
  giftIntake,
  giftOf,
  pay,
  role,
  seedTwoTenants,
  staff,
  inTx,
  storeEvent,
  claimEvent,
  type Staff,
} from "./wp8a-rest2a-harness";
it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);
describe.skipIf(!ADMIN_URL)("staff execution of posted changes", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());
  afterAll(() => db.end());
  async function fixture() {
    const { A, B } = await seedTwoTenants(db),
      admin = await staff(db, A, "admin"),
      other = await staff(db, A, "admin"),
      foreign = await staff(db, B, "admin");
    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=$1",
      [A.entity],
    );
    const intake = await giftIntake(db, A, {
      lines: [{ amount: 6000 }, { amount: 4000 }],
    });
    const { pi } = await pay(db, intake),
      stage = (await giftOf(db, intake.donationId))!;
    const rev = (
      await db.query(
        "select updated_at::text rev from public.staged_gifts where id=$1",
        [stage.id],
      )
    ).rows[0].rev;
    const posted = await asCaller(
      db,
      admin,
      "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
      [A.tenant, stage.id, rev, randomUUID(), "Post test gift"],
    );
    expect(posted.ok, posted.message).toBe(true);
    const gift = posted.rows[0].r.posted_gift_id;
    const ids = (
      await db.query(
        "select id from public.posted_gift_lines where posted_gift_id=$1 order by line_number",
        [gift],
      )
    ).rows.map((r) => r.id as string);
    return { A, B, admin, other, foreign, intake, pi, gift, ids };
  }
  const setPolicy = (who: Staff, mode: string) =>
    asCaller(
      db,
      who,
      "select public.set_contribution_approval_policy($1,'{}','{}',$2,true) r",
      [mode, "Finance policy"],
    );
  const refund = (
    who: Staff,
    gift: string,
    cents: number,
    key = randomUUID(),
    lines: object | null = null,
  ) =>
    asCaller(
      db,
      who,
      "select public.request_gift_refund($1,$2,$3,$4,$5,true) r",
      [
        gift,
        cents,
        lines === null ? null : JSON.stringify(lines),
        key,
        "Reviewed refund",
      ],
    );
  async function enable(tenant: string) {
    await db.query(
      "insert into private.staff_refund_activation(tenant_id) values($1)",
      [tenant],
    );
  }
  const correct = (who: Staff, gift: string, key: string, revision = 0) =>
    asCaller(
      db,
      who,
      "select public.correct_posted_gift($1,$2,$3,'anonymity_correction',$4,$5,true) r",
      [gift, revision, key, { anonymous: true }, "Donor requested anonymity"],
    );
  it("serializes two competing refunds and keeps the original command digest", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      expect((await setPolicy(f.admin, "one_approver")).ok).toBe(true);
      const key = randomUUID(),
        r = await refund(f.admin, f.gift, 7000, key);
      expect(r.ok, r.message).toBe(true);
      expect(r.rows[0].r.status).toBe("queued");
      expect((await refund(f.admin, f.gift, 7000, key)).rows[0].r).toEqual(
        r.rows[0].r,
      );
      expect((await refund(f.admin, f.gift, 5000, key)).code).toBe("23505");
      for (const amount of [5000, 7000])
        expect((await refund(f.other, f.gift, amount)).code).toBe("22023");
      expect((await refund(f.foreign, f.gift, 1)).ok).toBe(false);
      expect(
        (
          await db.query(
            "select amount::int,request_params->>'payment_intent' pi,request_params#>>'{metadata,asym_operation}'=id::text bound,livemode,provider_account_ref from public.donation_saga_outbox where request_kind='refund' and donation_id=$1",
            [f.intake.donationId],
          )
        ).rows,
      ).toEqual([
        {
          amount: 7000,
          pi: f.pi,
          bound: true,
          livemode: false,
          provider_account_ref: f.A.account,
        },
      ]);
    }));
  it("refuses disabled enqueue, exhausted named lines, disconnection and an unpaid header", () =>
    inTx(db, async () => {
      const f = await fixture();
      await setPolicy(f.admin, "no_approval_required");
      expect((await refund(f.admin, f.gift, 1000)).code).toBe("55000");
      await enable(f.A.tenant);
      const first = await refund(f.admin, f.gift, 5000, randomUUID(), {
        [f.ids[0]!]: 5000,
      });
      expect(first.ok, first.message).toBe(true);
      expect(
        (
          await refund(f.admin, f.gift, 2000, randomUUID(), {
            [f.ids[0]!]: 2000,
          })
        ).code,
      ).toBe("22023");
      expect(
        (
          await db.query(
            "update public.payment_account_bindings set status='disconnected',disconnected_at=clock_timestamp() where id=$1",
            [f.A.binding],
          )
        ).rowCount,
      ).toBe(1);
      expect((await refund(f.admin, f.gift, 500)).code).toBe("55000");
    }));
  it("applies direct corrections only when policy permits and commits the final approval with its ledger effect", () =>
    inTx(db, async () => {
      const f = await fixture();
      expect(
        (await correct(f.admin, f.gift, randomUUID())).rows[0]?.r.status,
      ).toBe("approval_required");
      const r = await asCaller(
        db,
        f.admin,
        "select public.request_contribution_change($1,'anonymity_correction',$2,$3,true,$4,false) r",
        [f.gift, { anonymous: true }, "Donor privacy", randomUUID()],
      );
      expect(r.ok, r.message).toBe(true);
      const decide = (who: Staff, verdict: string) =>
        asCaller(
          db,
          who,
          "select public.decide_contribution_change_request($1,$2,$3,true) r",
          [r.rows[0].r.id, verdict, "Reviewed decision"],
        );
      expect((await decide(f.admin, "approve")).code).toBe("42501");
      expect((await decide(f.other, "approve")).rows[0]?.r.status).toBe(
        "approved",
      );
      expect((await decide(f.other, "approve")).ok).toBe(true);
      expect((await decide(f.other, "reject")).code).toBe("40001");
      expect(
        (
          await db.query(
            "select action from public.posted_gift_successors where posted_gift_id=$1",
            [f.gift],
          )
        ).rows,
      ).toEqual([{ action: "anonymity_correction" }]);
      await setPolicy(f.admin, "one_approver");
      const key = randomUUID();
      expect((await correct(f.admin, f.gift, key, 1)).rows[0]?.r.status).toBe(
        "applied",
      );
      expect((await correct(f.admin, f.gift, key, 1)).ok).toBe(true);
    }));
  async function machine(sql: string, args: unknown[]) {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const result = await attempt(db, sql, args);
    await role(db, null);
    expect(result.ok, result.message).toBe(true);
    return result.rows[0].r;
  }
  async function signed(
    f: Awaited<ReturnType<typeof fixture>>,
    kind: "refund" | "dispute",
    id: string,
    status: string,
    amount: number,
    operation?: string,
  ) {
    const type =
      kind === "dispute" ? "charge.dispute.updated" : "refund.updated";
    const e = await storeEvent(db, f.A, {
      type,
      payload: (base) => ({
        ...base,
        data: {
          object: {
            object: kind,
            id,
            status,
            amount,
            currency: "usd",
            livemode: false,
            payment_intent: f.pi,
            ...(operation
              ? {
                  metadata: {
                    asym_operation: operation,
                    asym_intake: f.intake.donationId,
                  },
                }
              : {}),
          },
        },
      }),
    });
    const c = await claimEvent(db, e.id);
    await machine("select public.defer_payment_event($1,$2) r", [
      e.id,
      c.attempt,
    ]);
    const job = await machine(`select public.claim_deferred_${kind}($1) r`, [
      e.id,
    ]);
    return machine(`select public.reduce_deferred_${kind}($1,$2) r`, [
      e.id,
      job.attempt,
    ]);
  }
  it("keeps a linked refund reserved until signed settlement even if the webhook beats the worker report", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");
      const r = await refund(f.admin, f.gift, 7000);
      expect(r.ok, r.message).toBe(true);
      const op = r.rows[0].r.id;
      const sent = await claim(db, op, 900);
      expect(sent.outcome).toBe("claimed");
      const id = "re_" + randomUUID().replaceAll("-", "");
      await signed(f, "refund", id, "requires_action", 7000, op);
      expect(
        await report(db, op, Number(sent.attempt), {
          result: "succeeded",
          provider_object_id: id,
        }),
      ).toMatchObject({ outcome: "already_linked" });
      expect((await refund(f.other, f.gift, 5000)).code).toBe("22023");
      expect(
        (
          await db.query(
            "select count(*)::int n from public.posted_gift_entries where posted_gift_id=$1",
            [f.gift],
          )
        ).rows[0].n,
      ).toBe(0);
      await signed(f, "refund", id, "succeeded", 7000, op);
      await signed(f, "refund", id, "succeeded", 7000, op);
      expect(
        (
          await db.query(
            "select sum(amount_delta_cents)::int cents from public.posted_gift_entries where posted_gift_id=$1",
            [f.gift],
          )
        ).rows[0].cents,
      ).toBe(-7000);
      await signed(f, "refund", id, "failed", 7000, op);
      expect((await refund(f.other, f.gift, 10000)).ok).toBe(true);
    }));
  it("keeps corrected effective, receipt and refundable line cents equal after a refund", () =>
    inTx(db, async () => {
      const f = await fixture();
      await setPolicy(f.admin, "one_approver");
      const change = await asCaller(
        db,
        f.admin,
        "select public.correct_posted_gift($1,0,$2,'amount_correction',$3,'Updated amount',true) r",
        [f.gift, randomUUID(), { amountCents: 6000 }],
      );
      expect(change.ok, change.message).toBe(true);
      await signed(
        f,
        "refund",
        "re_" + randomUUID().replaceAll("-", ""),
        "succeeded",
        1001,
      );
      const data = await db.query(
        "select l.effective_amount_cents::int cents, (f.lines_snapshot->(l.line_number-1)->>'amount_cents')::int receipt from private.posted_gift_current_lines l join lateral (select lines_snapshot from public.gift_receipt_facts where posted_gift_id=l.posted_gift_id order by facts_version desc limit 1) f on true where l.posted_gift_id=$1 order by l.line_number",
        [f.gift],
      );
      expect(data.rows).toEqual([
        { cents: 2999, receipt: 2999 },
        { cents: 2000, receipt: 2000 },
      ]);
    }));
  it("attributes the positive residual to the corrected lines after a full original dispute loss", () =>
    inTx(db, async () => {
      const f = await fixture();
      await setPolicy(f.admin, "one_approver");
      const change = await asCaller(
        db,
        f.admin,
        "select public.correct_posted_gift($1,0,$2,'amount_correction',$3,'Updated amount',true) r",
        [f.gift, randomUUID(), { amountCents: 12000 }],
      );
      expect(change.ok, change.message).toBe(true);
      await signed(
        f,
        "dispute",
        "du_" + randomUUID().replaceAll("-", ""),
        "lost",
        10000,
      );
      const rows = await db.query(
        "select effective_amount_cents::int cents from private.posted_gift_current_lines where posted_gift_id=$1 order by line_number",
        [f.gift],
      );
      expect(rows.rows).toEqual([{ cents: 1200 }, { cents: 800 }]);
    }));
});
