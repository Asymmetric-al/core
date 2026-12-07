import { randomUUID } from "node:crypto";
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
  giftOf,
  inTx,
  outcomeOf,
  pay,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  type Side,
} from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);
describe.skipIf(!ADMIN_URL)("refund and dispute follow-ups", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());
  afterAll(() => db.end());

  async function machine(sql: string, args: unknown[]) {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const result = await attempt(db, sql, args);
    await role(db, null);
    expect(result.ok, result.message).toBe(true);
    return result.rows[0].r;
  }

  async function gift(autoPost = false) {
    const { A } = await seedTwoTenants(db);
    const finance = await staff(db, A, "admin");
    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=$1",
      [A.entity],
    );
    const email = randomUUID() + "@example.test";
    await existingDonor(db, A, { name: "Refund Donor", email });
    const intake = await giftIntake(db, A, {
      lines: [{ amount: 10000 }],
      contact: { email, first: "Refund", last: "Donor" },
    });
    const { pi } = await pay(db, intake);
    const stage = (await giftOf(db, intake.donationId))!.id;
    if (autoPost)
      outcomeOf(
        await asCaller(
          db,
          finance,
          "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
          [A.tenant],
        ),
      );
    return { A, pi, id: intake.donationId, stage, finance };
  }

  async function deliver(
    f: { A: Side; pi: string },
    type: string,
    object: Record<string, unknown>,
    created?: number,
  ) {
    const e = await storeEvent(db, f.A, {
      type,
      created,
      payload: (base) => ({
        ...base,
        data: {
          object: {
            ...object,
            payment_intent: f.pi,
            livemode: false,
            currency: "usd",
          },
        },
      }),
    });
    const transport = await claimEvent(db, e.id);
    await machine("select public.defer_payment_event($1,$2) r", [
      e.id,
      transport.attempt,
    ]);
    const lane = type.startsWith("charge.dispute.") ? "dispute" : "refund";
    const job = await machine(`select public.claim_deferred_${lane}($1) r`, [
      e.id,
    ]);
    expect(job.claimed).toBe(true);
    const result = await machine(
      `select public.reduce_deferred_${lane}($1,$2) r`,
      [e.id, job.attempt],
    );
    return { ...result, eventId: e.id };
  }

  const dispute = (
    f: Awaited<ReturnType<typeof gift>>,
    id: string,
    status: string,
    amount: number,
    created?: number,
  ) =>
    deliver(
      f,
      "charge.dispute.updated",
      { object: "dispute", id, status, amount },
      created,
    );

  const available = async (f: Awaited<ReturnType<typeof gift>>) =>
    Number(
      (
        await db.query(
          "select private.available_dispute_cents($1,$2,null,null,null) as cents",
          [f.A.tenant, f.id],
        )
      ).rows[0].cents,
    );

  it("holds each verified open dispute in review once, until that dispute is reconciled", () =>
    inTx(db, async () => {
      const f = await gift(),
        other = await gift();
      const key = randomUUID(),
        id = "dp_" + randomUUID().replaceAll("-", "");
      await machine(
        "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,3500,$3) a",
        [f.A.tenant, f.id, key],
      );
      expect(await available(f)).toBe(6500);
      expect((await dispute(f, id, "needs_response", 7000)).outcome).toBe(
        "needs_review",
      );
      expect((await dispute(f, id, "under_review", 7000)).outcome).toBe(
        "needs_review",
      );
      expect(await available(f)).toBe(0);
      expect(await available(other)).toBe(10000);
      expect(
        await machine(
          "select to_jsonb(v) r from public.contribution_refund_attempts a cross join lateral public.finalize_contribution_refund_attempt_locked(a.tenant_id,a.idempotency_key,a.updated_at,$2::jsonb,null) v where a.idempotency_key=$1",
          [key, { status: "failed" }],
        ),
      ).toMatchObject({ applied: true });
      expect(await available(f)).toBe(3000);
      expect((await dispute(f, id, "prevented", 7000)).outcome).toBe("applied");
      expect(await available(f)).toBe(10000);
    }));
});
