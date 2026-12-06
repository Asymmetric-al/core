import { randomUUID } from "node:crypto";
import pg from "pg";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  seedTwoTenants,
  giftIntake,
  pay,
  giftOf,
  claimEvent,
  role,
  storeEvent,
  attempt,
  staff,
  asCaller,
  outcomeOf,
  existingDonor,
  type Side,
} from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);
describe.skipIf(!ADMIN_URL)("deferred refund accounting", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());
  afterAll(() => db.end());
  async function rpc(sql: string, args: unknown[]) {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const result = await attempt(db, sql, args);
    await role(db, null);
    if (!result.ok) throw Error(result.code + " " + result.message);
    return result.rows[0]!.r as Record<string, unknown>;
  }
  async function fixture(lines: number[], post: boolean) {
    const { A, B } = await seedTwoTenants(db);
    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=$1",
      [A.entity],
    );
    const admin = await staff(db, A, "admin");
    outcomeOf(
      await asCaller(
        db,
        admin,
        "select public.set_auto_posting_enabled($1,true,$2) r",
        [A.tenant, "Post clean gifts"],
      ),
    );
    const email = randomUUID() + "@example.test";
    const donor = await existingDonor(db, A, { name: "Ada Giver", email });
    const intake = await giftIntake(db, A, {
      lines: lines.map((amount) => ({ amount })),
      contact: { email, first: "Ada", last: "Giver" },
    });
    const { pi } = await pay(db, intake);
    const gift = (await giftOf(db, intake.donationId))!;
    if (post)
      expect(
        await rpc("select public.auto_post_staged_gift($1) r", [gift.id]),
      ).toMatchObject({ outcome: "posted" });
    return { A, B, pi, donor, stage: gift.id, donation: intake.donationId };
  }
  async function event(
    side: Side,
    pi: string,
    amount: number,
    id = "re_" + randomUUID().replaceAll("-", ""),
    status = "succeeded",
  ) {
    const type = status === "failed" ? "refund.failed" : "refund.updated";
    const e = await storeEvent(db, side, {
      type,
      payload: (base) => ({
        ...base,
        data: {
          object: {
            object: "refund",
            id,
            amount,
            currency: "usd",
            status,
            payment_intent: pi,
          },
        },
      }),
    });
    const c = await claimEvent(db, e.id);
    expect(
      await rpc("select public.defer_payment_event($1,$2) r", [
        e.id,
        c.attempt,
      ]),
    ).toMatchObject({ outcome: "deferred" });
    return { event: e.id, refund: id };
  }
  async function drain(id: string) {
    const claim = await rpc("select public.claim_deferred_refund($1) r", [id]);
    expect(claim).toMatchObject({ claimed: true });
    return rpc("select public.reduce_deferred_refund($1,$2) r", [
      id,
      claim.attempt,
    ]);
  }
  async function totals(tenant: string, donor: string) {
    return (
      await db.query(
        "select given_cents::int,gift_count::int from public.donor_portal_login_lifetime($1,$2,null)",
        [tenant, donor],
      )
    ).rows[0];
  }
  it("nets one confirmed refund once, even after suspension, and reinstates only the original allocations after failure", () =>
    inTx(db, async () => {
      const f = await fixture([6000, 4000], true);
      const a = await event(f.A, f.pi, 3000);
      await db.query(
        "update public.tenants set status='suspended' where id=$1",
        [f.A.tenant],
      );
      await db.query(
        "update public.payment_account_bindings set status='restricted' where id=$1",
        [f.A.binding],
      );
      await drain(a.event);
      const entries = await db.query(
        "select e.amount_delta_cents::int cents,e.actor_user_id from public.posted_gift_entries e join public.posted_gift_lines l on l.id=e.posted_gift_line_id where e.tenant_id=$1 order by l.line_number",
        [f.A.tenant],
      );
      expect(entries.rows).toEqual([
        { cents: -1800, actor_user_id: null },
        { cents: -1200, actor_user_id: null },
      ]);
      await drain((await event(f.A, f.pi, 3000, a.refund)).event);
      expect(await totals(f.A.tenant, f.donor)).toEqual({
        given_cents: 7000,
        gift_count: 1,
      });
      await drain((await event(f.A, f.pi, 3000, a.refund, "failed")).event);
      await drain((await event(f.A, f.pi, 3000, a.refund)).event);
      expect(await totals(f.A.tenant, f.donor)).toEqual({
        given_cents: 10000,
        gift_count: 1,
      });
    }));
  it.each([4000, 10000])(
    "applies a pre-post refund of %i at the original posting boundary",
    (amount) =>
      inTx(db, async () => {
        const f = await fixture([10000], false);
        await drain((await event(f.A, f.pi, amount)).event);
        const stage = await giftOf(db, f.donation);
        expect(stage?.status).toBe(amount === 10000 ? "refunded" : "posted");
        expect(await totals(f.A.tenant, f.donor)).toEqual({
          given_cents: 10000 - amount,
          gift_count: amount === 10000 ? 0 : 1,
        });
        const facts = await db.query(
          "select total_amount_cents::int cents from public.gift_receipt_facts where tenant_id=$1 order by facts_version",
          [f.A.tenant],
        );
        expect(facts.rows.at(-1)?.cents).toBe(
          amount === 10000 ? undefined : 6000,
        );
      }),
  );
});
