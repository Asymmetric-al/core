import { z } from "zod";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  giftIntake,
  giftOf,
  inTx,
  moneyRows,
  pay,
  paymentIntent,
  recordReference,
  role,
  seedTwoTenants,
  storeEvent,
  enterAs,
  type Side,
} from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);
describe.skipIf(!ADMIN_URL)("ended connected accounts", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());
  afterAll(() => db.end());
  async function end(side: Side, age: string) {
    await role(db, null);
    expect(
      (
        await db.query(
          "update public.payment_account_bindings set status='disconnected',disconnected_at=clock_timestamp()-$2::interval where id=$1",
          [side.binding, age],
        )
      ).rowCount,
    ).toBe(1);
  }
  async function rpc(sql: string, args: unknown[]) {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const result = await attempt(db, sql, args);
    await role(db, null);
    if (!result.ok) throw Error(result.code + " " + result.message);
    return result.rows[0]?.r;
  }
  const tail = (side: Side, reply: unknown = null) =>
    rpc("select public.ended_payment_comparison($1,$2::jsonb) r", [
      side.binding,
      reply === null ? null : JSON.stringify(reply),
    ]);
  async function due(side: Side) {
    return rpc(
      "select exists(select from public.money_due_work(1000) where kind='ended_account' and id=$1) r",
      [side.binding],
    );
  }
  async function known(side: Side) {
    const intake = await giftIntake(db, side, { lines: [{ amount: 1200 }] });
    const pi = paymentIntent();
    await recordReference(db, intake.donationId, pi);
    return { pi, intake };
  }
  const payment = (id: string, created: number) => ({
    id,
    object: "payment_intent",
    livemode: false,
    status: "succeeded",
    amount: 1200,
    amount_received: 1200,
    currency: "usd",
    created,
    paid_at: created,
  });
  const plan = z
    .object({ ticket: z.guid(), account: z.string(), created_gte: z.number() })
    .passthrough();
  const readPlan = async (side: Side) => plan.parse(await tail(side));
  const reply = (
    read: { ticket: string; account: string },
    payments: unknown[],
    more = false,
  ) => ({
    ticket: read.ticket,
    account: read.account,
    payments,
    has_more: more,
    listed_at: Date.now() / 1000,
  });
  it("rotates a frozen list page and an older known intent, retaining the page bound and rejecting stale results", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const { pi, intake } = await known(A);
      const foreign = await moneyRows(db, B.tenant);
      await end(A, "29 days 23 hours");
      expect(await due(A)).toBe(true);
      const page = await readPlan(A);
      expect(page).toMatchObject({
        outcome: "read",
        kind: "page",
        account: A.account,
        cursor: null,
      });
      expect(await tail(A)).toMatchObject({ outcome: "busy" });
      const recent = payment(paymentIntent(), page.created_gte + 3600);
      expect(await tail(A, reply(page, [recent], true))).toMatchObject({
        outcome: "recorded",
      });
      const target = await readPlan(A);
      expect(target).toMatchObject({
        kind: "intent",
        payment_intent: pi,
        account: A.account,
      });
      expect(await tail(A, reply(page, [recent], true))).toMatchObject({
        outcome: "stale",
      });
      await expect(
        tail(
          A,
          reply(target, [payment(paymentIntent(), page.created_gte - 100)]),
        ),
      ).rejects.toThrow();
      expect(
        await tail(A, reply(target, [payment(pi, page.created_gte - 3600)])),
      ).toMatchObject({ outcome: "recorded" });
      expect(await tail(A)).toMatchObject({
        kind: "page",
        cursor: recent.id,
        created_gte: page.created_gte,
      });
      expect(
        (
          await db.query(
            "select kind from public.payment_event_cases where tenant_id=$1 and donation_id=$2 and payment_object_id=$3",
            [A.tenant, intake.donationId, pi],
          )
        ).rows,
      ).toEqual([{ kind: "effect_missing_in_core" }]);
      expect(await moneyRows(db, B.tenant)).toEqual(foreign);
    }));
  it.each([true, false])(
    "reads an older signed case on its frozen account with an attached intake=%s",
    (attached) =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const intake = attached
          ? await giftIntake(db, A, { lines: [{ amount: 1200 }] })
          : null;
        const pi = paymentIntent(),
          foreignPi = paymentIntent();
        const addCase = async (
          side: Side,
          reference: string,
          donation: string | null,
        ) => {
          const event = await storeEvent(db, side, {
            pi: reference,
            amount: 1200,
            created: Math.floor(Date.now() / 1000) - 60 * 86400,
          });
          await enterAs(db, "tenant_guard", side.tenant);
          const caseId = (
            await db.query(
              "insert into public.payment_event_cases(tenant_id,kind,event_id,payment_object_id,donation_id,legal_entity_id) values($1,$2,$3,$4,$5,$6) returning id",
              [
                side.tenant,
                donation ? "operation_contradiction" : "unmatched_payment",
                event.id,
                reference,
                donation,
                donation ? side.entity : null,
              ],
            )
          ).rows[0].id;
          await role(db, null);
          return caseId;
        };
        const caseId = await addCase(A, pi, intake?.donationId ?? null);
        await addCase(B, foreignPi, null);
        const foreign = await moneyRows(db, B.tenant);
        await end(A, "1 day");
        const first = await readPlan(A);
        expect(first.kind).toBe("page");
        expect(await tail(A, reply(first, []))).toMatchObject({
          outcome: "recorded",
        });
        const target = await readPlan(A);
        expect(target).toMatchObject({
          kind: "intent",
          account: A.account,
          payment_intent: pi,
        });
        if (!attached) {
          expect(
            await tail(
              A,
              reply(target, [payment(pi, first.created_gte - 3600)]),
            ),
          ).toMatchObject({ outcome: "recorded" });
          expect(
            (
              await db.query(
                "select id from public.payment_event_cases where tenant_id=$1 and payment_object_id=$2 and resolved_at is null",
                [A.tenant, pi],
              )
            ).rows,
          ).toEqual([{ id: caseId }]);
        }
        await end(A, "31 days");
        expect(await tail(A)).toMatchObject({ outcome: "expired" });
        expect(
          (
            await db.query(
              "select l.record_type,l.record_id from public.mission_control_task_links l join public.mission_control_tasks t on t.id=l.task_id and t.tenant_id=l.tenant_id where l.tenant_id=$1 and l.metadata->>'payment_intent'=$2 and t.status='open'",
              [A.tenant, pi],
            )
          ).rows,
        ).toEqual([
          {
            record_type: attached ? "donation" : "payment_event_case",
            record_id: intake?.donationId ?? caseId,
          },
        ]);
        expect(await moneyRows(db, B.tenant)).toEqual(foreign);
      }),
  );
  it("stops provider reads on permanent loss and leaves exactly one finance task on the binding", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      await end(A, "1 day");
      const read = await readPlan(A);
      const lost = {
        ticket: read.ticket,
        account: read.account,
        access_lost: true,
      };
      expect(await tail(A, lost)).toMatchObject({ outcome: "access_lost" });
      expect(await tail(A, lost)).toMatchObject({ outcome: "access_lost" });
      expect(await tail(A)).toMatchObject({ outcome: "access_lost" });
      expect(await due(A)).toBe(false);
      expect(
        (
          await db.query(
            "select t.id from public.mission_control_tasks t join public.mission_control_task_links l on l.task_id=t.id and l.tenant_id=t.tenant_id where l.record_id=$1 and t.status='open'",
            [A.binding],
          )
        ).rowCount,
      ).toBe(1);
    }));
  it("hands each unresolved intent to finance at expiry without declaring its payment final; a signed success still settles", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const one = await known(A),
        two = await known(A);
      const original = await moneyRows(db, A.tenant);
      await end(A, "30 days");
      expect(await tail(A)).toMatchObject({ outcome: "expired" });
      expect(await due(A)).toBe(false);
      expect(await tail(A)).toMatchObject({ outcome: "expired" });
      const after = await moneyRows(db, A.tenant);
      expect({ ...after, tasks: original.tasks }).toEqual(original);
      const tasks = await db.query(
        "select l.record_id from public.mission_control_task_links l join public.mission_control_tasks t on t.id=l.task_id and t.tenant_id=l.tenant_id where t.issue_type='ended_payment_unresolved' and t.status='open' and l.tenant_id=$1 order by 1",
        [A.tenant],
      );
      expect(tasks.rows.map((r) => r.record_id)).toEqual(
        [one.intake.donationId, two.intake.donationId].sort(),
      );
      await pay(db, one.intake, one.pi);
      expect(await giftOf(db, one.intake.donationId)).toBeTruthy();
    }));
  it("refuses a rebound provider identity and an account-mismatched reply without any foreign writes", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      await end(A, "2 days");
      await end(B, "2 days");
      const a = await readPlan(A),
        b = await readPlan(B);
      const foreign = await moneyRows(db, B.tenant);
      await expect(
        tail(A, { ...reply(a, []), account: B.account }),
      ).rejects.toThrow();
      expect(await tail(A, reply(b, []))).toMatchObject({ outcome: "stale" });
      const rebound = await attempt(
        db,
        "update public.payment_provider_accounts set provider_account_id=$1 where tenant_id=$2",
        [A.account, B.tenant],
      );
      expect(rebound.ok).toBe(false);
      expect(await moneyRows(db, B.tenant)).toEqual(foreign);
      expect(
        (
          await db.query(
            "select id from public.payment_event_cases where tenant_id=$1",
            [B.tenant],
          )
        ).rowCount,
      ).toBe(0);
    }));
  it("discards a page if the same provider identity was bound again while the worker was reading", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      await end(A, "1 day");
      const old = await readPlan(A);
      await db.query(
        "insert into public.payment_account_bindings(tenant_id,legal_entity_id,version,status,provider_account_ref,livemode) values($1,$2,2,'active',$3,false)",
        [A.tenant, A.entity, A.account],
      );
      const anchor = (
        await db.query(
          "select id from public.payment_provider_accounts where tenant_id=$1",
          [A.tenant],
        )
      ).rows[0].id;
      const snapshot = {
        id: A.account,
        livemode: false,
        card_payments_status: "active",
      };
      expect(
        await rpc("select public.reconcile_payment_account($1,$2) r", [
          anchor,
          JSON.stringify(snapshot),
        ]),
      ).toMatchObject({ compare_payments: false });
      const example = payment(paymentIntent(), old.created_gte + 300);
      expect(await tail(A, reply(old, [example]))).toMatchObject({
        outcome: "access_lost",
      });
      expect(
        await rpc("select public.compare_provider_payments($1,$2) r", [
          anchor,
          JSON.stringify({
            binding_id: A.binding,
            payments: [example],
            next_cursor: null,
            complete: true,
            listed_at: Date.now() / 1000,
          }),
        ]),
      ).toMatchObject({ outcome: "no_binding" });
      expect(
        (
          await db.query(
            "select id from public.payment_event_cases where tenant_id=$1",
            [A.tenant],
          )
        ).rowCount,
      ).toBe(0);
    }));
  it.each([{ access_lost: true }, { closed: true }])(
    "retains a permanent loss on an existing drift task when the active binding later ends (%j)",
    (loss) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const anchor = (
          await db.query(
            "select id from public.payment_provider_accounts where tenant_id=$1",
            [A.tenant],
          )
        ).rows[0].id;
        const reconcile = (reading: Record<string, unknown>) =>
          rpc("select public.reconcile_payment_account($1,$2) r", [
            anchor,
            JSON.stringify({ id: A.account, livemode: false, ...reading }),
          ]);
        const drift = await reconcile({ card_payments_status: "inactive" });
        expect(drift).toMatchObject({ outcome: "drift_flagged" });
        expect(await reconcile(loss)).toMatchObject({
          outcome: "already_flagged",
          task_id: drift.task_id,
        });
        await end(A, "1 day");
        expect(await tail(A)).toMatchObject({ outcome: "access_lost" });
        expect(await due(A)).toBe(false);
        expect(
          (
            await db.query(
              "select distinct t.id from public.mission_control_tasks t join public.mission_control_task_links l on l.tenant_id=t.tenant_id and l.task_id=t.id where l.tenant_id=$1 and l.record_id=$2 and t.status='open'",
              [A.tenant, A.binding],
            )
          ).rows,
        ).toEqual([{ id: drift.task_id }]);
      }),
  );
  it("retains access loss reported by an active-account read after its binding ends", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const anchor = (
        await db.query(
          "select id from public.payment_provider_accounts where tenant_id=$1",
          [A.tenant],
        )
      ).rows[0].id;
      await end(A, "1 hour");
      const snapshot = { id: A.account, livemode: false, access_lost: true };
      expect(
        await rpc("select public.reconcile_payment_account($1,$2) r", [
          anchor,
          JSON.stringify(snapshot),
        ]),
      ).toMatchObject({ outcome: "no_binding" });
      expect(await tail(A)).toMatchObject({ outcome: "access_lost" });
      expect(await due(A)).toBe(false);
    }));
  it("drops an in-flight result at the cutoff and hands off more than one batch of unresolved intents exactly once", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      for (let i = 0; i < 27; i++) await known(A);
      await end(A, "29 days");
      const page = await readPlan(A);
      await end(A, "30 days 1 second");
      expect(
        await tail(
          A,
          reply(page, [payment(paymentIntent(), page.created_gte + 60)]),
        ),
      ).toMatchObject({ outcome: "expired", reviewed: 25 });
      expect(await due(A)).toBe(true);
      expect(await tail(A)).toMatchObject({ outcome: "expired", reviewed: 2 });
      expect(await due(A)).toBe(false);
      expect(
        (
          await db.query(
            "select count(distinct l.record_id)::int n,count(*)::int total from public.mission_control_task_links l where tenant_id=$1 and relationship='ended_payment_unresolved'",
            [A.tenant],
          )
        ).rows,
      ).toEqual([{ n: 27, total: 27 }]);
      expect(
        (
          await db.query(
            "select id from public.payment_event_cases where tenant_id=$1",
            [A.tenant],
          )
        ).rowCount,
      ).toBe(0);
    }));
});
