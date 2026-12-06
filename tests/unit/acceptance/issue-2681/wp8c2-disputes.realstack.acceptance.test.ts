import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  attempt,
  asCaller,
  role,
  staff,
  giftIntake,
  giftOf,
  existingDonor,
  feeFund,
  seedTwoTenants,
  pay,
  storeEvent,
  claimEvent,
  outcomeOf,
  type Side,
} from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);
describe.skipIf(!ADMIN_URL)("connected dispute accounting", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());
  afterAll(() => db.end());
  async function command(c: pg.Client, sql: string, args: unknown[]) {
    await role(c, null);
    await c.query("select set_config('app.current_tenant_id','',true)");
    await role(c, "service_role");
    const r = await attempt(c, sql, args);
    await role(c, null);
    if (!r.ok) throw Error(r.code + " " + r.message);
    return r.rows[0]?.r as Record<string, unknown>;
  }
  async function gift(post = true, enabled = true) {
    const { A, B } = await seedTwoTenants(db);
    const admin = await staff(db, A, "admin"),
      finance = await staff(db, A, "finance");
    const foreign = await staff(db, B, "finance");
    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=$1",
      [A.entity],
    );
    if (enabled)
      outcomeOf(
        await asCaller(
          db,
          admin,
          "select public.set_auto_posting_enabled($1,true,$2) r",
          [A.tenant, "Post clean gifts"],
        ),
      );
    const email = randomUUID() + "@example.test";
    const donor = await existingDonor(db, A, { name: "Dispute Donor", email });
    const fee = await feeFund(db, A);
    const intake = await giftIntake(db, A, {
      lines: [
        { amount: 6000 },
        { amount: 3900 },
        { amount: 100, fund: fee, fee: true },
      ],
      contact: { email, first: "Dispute", last: "Donor" },
    });
    const { pi } = await pay(db, intake);
    const stage = (await giftOf(db, intake.donationId))!.id as string;
    if (post)
      expect(
        await command(db, "select public.auto_post_staged_gift($1) r", [stage]),
      ).toMatchObject({ outcome: "posted" });
    return {
      A,
      B,
      admin,
      finance,
      foreign,
      donor,
      stage,
      pi,
      donation: intake.donationId,
    };
  }
  const disputeId = () => "dp_" + randomUUID().replaceAll("-", "");
  async function defer(
    side: Side,
    pi: string,
    id: string,
    status: string,
    amount: number,
    type = "charge.dispute.updated",
  ) {
    const e = await storeEvent(db, side, {
      type,
      payload: (base) => ({
        ...base,
        data: {
          object: {
            id,
            object: type.startsWith("refund.") ? "refund" : "dispute",
            status,
            amount,
            currency: "usd",
            payment_intent: pi,
            livemode: false,
          },
        },
      }),
    });
    const claim = await claimEvent(db, e.id);
    const result = await command(
      db,
      "select public.defer_payment_event($1,$2) r",
      [e.id, claim.attempt],
    );
    expect(result.outcome).toBe("deferred");
    return { id: e.id, task: result.task_id };
  }
  async function drain(
    c: pg.Client,
    id: string,
    kind: "refund" | "dispute" = "dispute",
  ) {
    const claim = await command(
      c,
      `select public.claim_deferred_${kind}($1) r`,
      [id],
    );
    expect(claim.claimed).toBe(true);
    return command(c, `select public.reduce_deferred_${kind}($1,$2) r`, [
      id,
      claim.attempt,
    ]);
  }
  const read =
    "select status,amount_cents::int, reserved_cents::int from public.gift_disputes where donation_id=$1";
  it("keeps inquiry evidence finance-only, reserves on upgrade, and reuses only active tasks", () =>
    inTx(db, async () => {
      const f = await gift();
      const id = disputeId();
      const e = await defer(f.A, f.pi, id, "warning_under_review", 6500);
      expect(
        (
          await db.query(
            "select id from public.money_due_work(100) where kind='dispute_event' and id=$1",
            [e.id],
          )
        ).rowCount,
      ).toBe(1);
      expect(await drain(db, e.id)).toMatchObject({ outcome: "applied" });
      expect((await asCaller(db, f.finance, read, [f.donation])).rows).toEqual([
        { status: "warning", amount_cents: 6500, reserved_cents: 0 },
      ]);
      expect((await asCaller(db, f.foreign, read, [f.donation])).rows).toEqual(
        [],
      );
      await db.query(
        "update public.mission_control_tasks set status='in_progress' where id=$1",
        [e.task],
      );
      const next = await defer(f.A, f.pi, id, "needs_response", 6500);
      expect(next.task).toBe(e.task);
      await expect(
        command(db, "select tenant_guard.claim_deferred_dispute($1,$2) r", [
          f.B.tenant,
          next.id,
        ]),
      ).rejects.toThrow("42501");
      await db.query(
        "update public.tenants set status='suspended' where id=$1",
        [f.A.tenant],
      );
      await db.query(
        "update public.payment_account_bindings set status='restricted' where id=$1",
        [f.A.binding],
      );
      await drain(db, next.id);
      expect((await db.query(read, [f.donation])).rows).toEqual([
        { status: "open", amount_cents: 6500, reserved_cents: 6500 },
      ]);
      await db.query(
        "update public.mission_control_tasks set status='completed',completed_at=now() where id=$1",
        [e.task],
      );
      const updated = await defer(f.A, f.pi, id, "under_review", 6500);
      expect(updated.task).not.toBe(e.task);
      await drain(db, updated.id);
      expect(
        (
          await db.query(
            "select count(*)::int n from public.posted_gift_entries where tenant_id=any($1::uuid[])",
            [[f.A.tenant, f.B.tenant]],
          )
        ).rows[0].n,
      ).toBe(0);
    }));
  it("reverses lost lines including the fee, reinstates once, and ignores later open or lost replays", () =>
    inTx(db, async () => {
      const f = await gift();
      const id = disputeId();
      const change = async (status: string) =>
        drain(db, (await defer(f.A, f.pi, id, status, 10000)).id);
      await change("lost");
      await change("lost");
      const ledger = async () =>
        (
          await db.query(
            "select entry_kind,sum(amount_delta_cents)::int cents,count(*)::int n from public.posted_gift_entries where tenant_id=$1 group by entry_kind order by entry_kind",
            [f.A.tenant],
          )
        ).rows;
      expect(await ledger()).toEqual([
        { entry_kind: "dispute_reversal", cents: -10000, n: 3 },
      ]);
      await change("won");
      await change("needs_response");
      await change("lost");
      await change("won");
      expect(await ledger()).toEqual([
        { entry_kind: "dispute_reinstatement", cents: 10000, n: 3 },
        { entry_kind: "dispute_reversal", cents: -10000, n: 3 },
      ]);
      expect(
        (
          await db.query(
            "select fact_reason,total_amount_cents::int cents from public.gift_receipt_facts where tenant_id=$1 order by facts_version",
            [f.A.tenant],
          )
        ).rows,
      ).toEqual([
        { fact_reason: "initial", cents: 10000 },
        { fact_reason: "void", cents: 0 },
        { fact_reason: "dispute", cents: 10000 },
      ]);
      expect((await db.query(read, [f.donation])).rows[0]).toMatchObject({
        status: "won",
        reserved_cents: 0,
      });
    }));
});
