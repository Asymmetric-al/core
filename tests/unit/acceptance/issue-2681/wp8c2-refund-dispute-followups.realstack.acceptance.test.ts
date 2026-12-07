import { readFileSync } from "node:fs";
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

  async function queueEvent(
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
    return e.id;
  }

  async function deliver(
    f: { A: Side; pi: string },
    type: string,
    object: Record<string, unknown>,
    created?: number,
  ) {
    const eventId = await queueEvent(f, type, object, created);
    const lane = type.startsWith("charge.dispute.") ? "dispute" : "refund";
    const job = await machine(`select public.claim_deferred_${lane}($1) r`, [
      eventId,
    ]);
    expect(job.claimed).toBe(true);
    const result = await machine(
      `select public.reduce_deferred_${lane}($1,$2) r`,
      [eventId, job.attempt],
    );
    return { ...result, eventId: eventId };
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
  it("restores only the refund worker grants when resuming after a pause", () =>
    inTx(db, async () => {
      const f = await gift();
      const id = "dp_" + randomUUID().replaceAll("-", "");
      expect((await dispute(f, id, "needs_response", 2500)).outcome).toBe(
        "applied",
      );
      const rid = await queueEvent(f, "refund.updated", {
        object: "refund",
        status: "succeeded",
        amount: 1000,
        id: "re_" + randomUUID().replaceAll("-", ""),
      });
      const did = await queueEvent(f, "charge.dispute.updated", {
        object: "dispute",
        status: "under_review",
        amount: 2500,
        id,
      });
      const routines = [
        "public.claim_deferred_refund(uuid)",
        "tenant_guard.claim_deferred_refund(uuid,uuid)",
        "public.reduce_deferred_refund(uuid,integer)",
        "tenant_guard.reduce_deferred_refund(uuid,uuid,integer)",
      ];
      const definitions = async () =>
        (
          await db.query(
            "select pg_get_functiondef(s::regprocedure) body from unnest($1::text[]) s order by s",
            [
              [
                ...routines,
                "public.money_due_work(integer)",
                "private.available_dispute_cents(uuid,uuid,text,text,uuid)",
                "private.apply_signed_refund(uuid,uuid,jsonb,uuid,text)",
                "private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)",
                "tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)",
              ],
            ],
          )
        ).rows;
      const acl = async () =>
        (
          await db.query(
            "select s,proacl::text acl,has_function_privilege('service_role',p.oid,'execute') as enabled from unnest($1::text[]) s join pg_proc p on p.oid=s::regprocedure order by s",
            [routines],
          )
        ).rows;
      const due = () =>
        machine(
          "select coalesce(jsonb_agg(kind order by kind),'[]') r from public.money_due_work(1000) where id in ($1,$2)",
          [rid, did],
        );
      const pause = readFileSync(
        "supabase/migrations/rollback_20261231030000_wp8c2_refund_events.sql",
        "utf8",
      );
      const apply = async (sql: string) => {
        await db.query(sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""));
      };
      const before = await definitions(),
        privileges = await acl();
      expect(await due()).toEqual(["dispute_event", "refund_event"]);
      await apply(pause);
      expect((await acl()).map((row) => row.enabled)).toEqual([
        false,
        false,
        false,
        false,
      ]);
      expect(await due()).toEqual(["dispute_event"]);
      expect(pause).toContain("scripts/sql/resume-refund-reduction.sql");
      await apply(
        readFileSync("scripts/sql/resume-refund-reduction.sql", "utf8"),
      );
      expect(await acl()).toEqual(privileges);
      expect(await definitions()).toEqual(before);
      expect(await due()).toEqual(["dispute_event", "refund_event"]);
      expect(await available(f)).toBe(7500);
    }));
});
