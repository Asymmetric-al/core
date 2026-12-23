import type { JsonObject } from "@asym/database/types";
import { z } from "zod";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  endClean,
  enqueue,
  enterAs,
  expireLease,
  giftIntake,
  giftOf,
  inTx,
  moneyRows,
  pay,
  paymentIntent,
  recordReference,
  replica,
  role,
  seedTwoTenants,
  storeEvent,
  tryClaim,
  work,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("ended connected accounts", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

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

    if (!result.ok) {
      throw new Error(`${result.code} ${result.message}`);
    }

    return result.rows[0]?.r;
  }

  const tail = (side: Side, reply: unknown = null) =>
    rpc("select public.ended_payment_comparison($1,$2::jsonb) r", [
      side.binding,
      reply === null ? null : JSON.stringify(reply),
    ]);

  async function due(side: Side) {
    return await rpc(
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

  const plan = z.looseObject({
    ticket: z.guid(),
    account: z.string(),
    created_gte: z.number(),
    expires_at: z.string().refine((v) => Number.isFinite(Date.parse(v))),
  });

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
      await expect(due(A)).resolves.toBe(true);
      const page = await readPlan(A);
      expect(page).toMatchObject({
        outcome: "read",
        kind: "page",
        account: A.account,
        cursor: null,
      });
      await expect(tail(A)).resolves.toMatchObject({ outcome: "busy" });
      const recent = payment(paymentIntent(), page.created_gte + 3600);
      await expect(tail(A, reply(page, [recent], true))).resolves.toMatchObject(
        {
          outcome: "recorded",
        },
      );
      const target = await readPlan(A);
      expect(target).toMatchObject({
        kind: "intent",
        payment_intent: pi,
        account: A.account,
      });
      await expect(tail(A, reply(page, [recent], true))).resolves.toMatchObject(
        {
          outcome: "stale",
        },
      );
      await expect(
        tail(
          A,
          reply(target, [payment(paymentIntent(), page.created_gte - 100)]),
        ),
      ).rejects.toThrow("22023 comparison_target_changed");
      await expect(
        tail(A, reply(target, [payment(pi, page.created_gte - 3600)])),
      ).resolves.toMatchObject({ outcome: "recorded" });
      await expect(tail(A)).resolves.toMatchObject({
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
      await expect(moneyRows(db, B.tenant)).resolves.toEqual(foreign);
    }));

  it.each([true, false])(
    "reads an older signed case on its frozen account with an attached intake=%s",
    (attached) =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);

        const intake = attached
          ? await giftIntake(db, A, { lines: [{ amount: 1200 }] })
          : null;

        const pi = paymentIntent();
        const foreignPi = paymentIntent();

        const addCase = async (
          side: Side,
          reference: string,
          donation: string | null,
        ) => {
          const event = await storeEvent(db, side, {
            pi: reference,
            amount: 1200,
            created: Math.floor(Date.now() / 1000) - 60 * 86_400,
          });

          await enterAs(db, "tenant_guard", side.tenant);

          const caseId = readRow(
            (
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
            ).rows[0],
          ).id;

          await role(db, null);

          return caseId;
        };

        const caseId = await addCase(A, pi, intake?.donationId ?? null);
        await addCase(B, foreignPi, null);
        const foreign = await moneyRows(db, B.tenant);
        await end(A, "1 day");
        const first = await readPlan(A);
        expect(first.kind).toBe("page");
        await expect(tail(A, reply(first, []))).resolves.toMatchObject({
          outcome: "recorded",
        });
        const target = await readPlan(A);
        expect(target).toMatchObject({
          kind: "intent",
          account: A.account,
          payment_intent: pi,
        });

        const recorded = attached
          ? undefined
          : await tail(
              A,
              reply(target, [payment(pi, first.created_gte - 3600)]),
            );

        expect(attached ? recorded : readRow(recorded).outcome).toBe(
          attached ? undefined : "recorded",
        );

        const unresolved = attached
          ? undefined
          : (
              await db.query(
                "select id from public.payment_event_cases where tenant_id=$1 and payment_object_id=$2 and resolved_at is null",
                [A.tenant, pi],
              )
            ).rows;

        expect(unresolved).toEqual(attached ? undefined : [{ id: caseId }]);

        await end(A, "31 days");
        await expect(tail(A)).resolves.toMatchObject({ outcome: "expired" });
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
        await expect(moneyRows(db, B.tenant)).resolves.toEqual(foreign);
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

      await expect(tail(A, lost)).resolves.toMatchObject({
        outcome: "access_lost",
      });
      await expect(tail(A, lost)).resolves.toMatchObject({
        outcome: "access_lost",
      });
      await expect(tail(A)).resolves.toMatchObject({ outcome: "access_lost" });
      await expect(due(A)).resolves.toBe(false);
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

      const one = await known(A);
      const two = await known(A);

      const original = await moneyRows(db, A.tenant);
      await end(A, "30 days");
      await expect(tail(A)).resolves.toMatchObject({ outcome: "expired" });
      await expect(due(A)).resolves.toBe(false);
      await expect(tail(A)).resolves.toMatchObject({ outcome: "expired" });
      const after = await moneyRows(db, A.tenant);
      expect({ ...after, tasks: original.tasks }).toEqual(original);

      const tasks = await db.query(
        "select l.record_id from public.mission_control_task_links l join public.mission_control_tasks t on t.id=l.task_id and t.tenant_id=l.tenant_id where t.issue_type='ended_payment_unresolved' and t.status='open' and l.tenant_id=$1 order by 1",
        [A.tenant],
      );

      expect(tasks.rows.map((r) => readRow(r).record_id)).toEqual(
        [one.intake.donationId, two.intake.donationId].sort(),
      );
      await pay(db, one.intake, one.pi);
      await expect(giftOf(db, one.intake.donationId)).resolves.toBeTruthy();
    }));

  it("refuses a rebound provider identity and an account-mismatched reply without any foreign writes", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      await end(A, "2 days");
      await end(B, "2 days");

      const a = await readPlan(A);
      const b = await readPlan(B);

      const foreign = await moneyRows(db, B.tenant);
      await expect(
        tail(A, { ...reply(a, []), account: B.account }),
      ).rejects.toThrow("22023 comparison_account_changed");
      await expect(tail(A, reply(b, []))).resolves.toMatchObject({
        outcome: "stale",
      });

      const rebound = await attempt(
        db,
        "update public.payment_provider_accounts set provider_account_id=$1 where tenant_id=$2",
        [A.account, B.tenant],
      );

      expect(rebound.ok).toBe(false);
      await expect(moneyRows(db, B.tenant)).resolves.toEqual(foreign);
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

      const anchor = readRowId(
        (
          await db.query(
            "select id from public.payment_provider_accounts where tenant_id=$1",
            [A.tenant],
          )
        ).rows[0],
      );

      const snapshot = {
        id: A.account,
        livemode: false,
        card_payments_status: "active",
      };

      await expect(
        rpc("select public.reconcile_payment_account($1,$2) r", [
          anchor,
          JSON.stringify(snapshot),
        ]),
      ).resolves.toMatchObject({ compare_payments: false });
      const example = payment(paymentIntent(), old.created_gte + 300);
      await expect(tail(A, reply(old, [example]))).resolves.toMatchObject({
        outcome: "access_lost",
      });
      await expect(
        rpc("select public.compare_provider_payments($1,$2) r", [
          anchor,
          JSON.stringify({
            binding_id: A.binding,
            payments: [example],
            next_cursor: null,
            complete: true,
            listed_at: Date.now() / 1000,
          }),
        ]),
      ).resolves.toMatchObject({ outcome: "no_binding" });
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

        const anchor = readRowId(
          (
            await db.query(
              "select id from public.payment_provider_accounts where tenant_id=$1",
              [A.tenant],
            )
          ).rows[0],
        );

        const reconcile = (reading: JsonObject) =>
          rpc("select public.reconcile_payment_account($1,$2) r", [
            anchor,
            JSON.stringify({ id: A.account, livemode: false, ...reading }),
          ]);

        const drift = readRow(
          await reconcile({ card_payments_status: "inactive" }),
        );

        expect(drift).toMatchObject({ outcome: "drift_flagged" });
        await expect(reconcile(loss)).resolves.toMatchObject({
          outcome: "already_flagged",
          task_id: drift.task_id,
        });
        await end(A, "1 day");
        await expect(tail(A)).resolves.toMatchObject({
          outcome: "access_lost",
        });
        await expect(due(A)).resolves.toBe(false);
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

      const anchor = readRowId(
        (
          await db.query(
            "select id from public.payment_provider_accounts where tenant_id=$1",
            [A.tenant],
          )
        ).rows[0],
      );

      await end(A, "1 hour");
      const snapshot = { id: A.account, livemode: false, access_lost: true };
      await expect(
        rpc("select public.reconcile_payment_account($1,$2) r", [
          anchor,
          JSON.stringify(snapshot),
        ]),
      ).resolves.toMatchObject({ outcome: "no_binding" });
      await expect(tail(A)).resolves.toMatchObject({ outcome: "access_lost" });
      await expect(due(A)).resolves.toBe(false);
    }));

  it("drops an in-flight result at the cutoff and hands off more than one batch of unresolved intents exactly once", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);

      for (let i = 0; i < 27; i++) {
        await known(A);
      }

      await end(A, "29 days");
      const page = await readPlan(A);
      await end(A, "30 days 1 second");
      await expect(
        tail(A, reply(page, [payment(paymentIntent(), page.created_gte + 60)])),
      ).resolves.toMatchObject({ outcome: "expired", reviewed: 25 });
      await expect(due(A)).resolves.toBe(true);
      await expect(tail(A)).resolves.toMatchObject({
        outcome: "expired",
        reviewed: 2,
      });
      await expect(due(A)).resolves.toBe(false);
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

  it("T14: keeps active accounts in money_due_work when 25+ disconnected bindings have null cursors", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);

      const activeAnchor = readRowId(
        (
          await db.query(
            "update public.payment_provider_accounts set reconciled_at=clock_timestamp() where tenant_id=$1 returning id",
            [A.tenant],
          )
        ).rows[0],
      );

      await db.query(
        "update public.payment_provider_accounts set reconciled_at=clock_timestamp()+interval '1 day' where id<>$1",
        [activeAnchor],
      );
      await db.query(
        "insert into private.ended_payment_cursors(tenant_id,binding_id,checked_at,finished) select b.tenant_id,b.id,clock_timestamp()+interval '1 day',true from public.payment_account_bindings b where b.status='disconnected' and b.tenant_id<>$1 on conflict (binding_id) do update set finished=true,checked_at=clock_timestamp()+interval '1 day'",
        [A.tenant],
      );

      for (let i = 0; i < 26; i++) {
        await db.query(
          "insert into public.payment_account_bindings(tenant_id,legal_entity_id,version,status,provider_account_ref,livemode,disconnected_at) values($1,$2,$3,'disconnected',$4,false,clock_timestamp()-interval '1 day')",
          [A.tenant, A.entity, i + 2, A.account],
        );
      }

      const dueActive = await rpc(
        "select exists(select from public.money_due_work(25) where kind='account' and id=$1) r",
        [activeAnchor],
      );

      const dueEnded = await rpc(
        "select count(*)::int r from public.money_due_work(25) where kind='ended_account' and tenant_id=$1",
        [A.tenant],
      );

      expect(dueActive).toBe(true);
      expect(dueEnded).toBe(25);
    }));

  it("T1: orders account and ended_account work by shared last-check time so active accounts cannot starve ended bindings", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const { A: ended } = await seedTwoTenants(db);
      await end(ended, "1 day");

      const activeA = readRowId(
        (
          await db.query(
            "update public.payment_provider_accounts set reconciled_at=clock_timestamp() where tenant_id=$1 returning id",
            [A.tenant],
          )
        ).rows[0],
      );

      const activeB = readRowId(
        (
          await db.query(
            "update public.payment_provider_accounts set reconciled_at=clock_timestamp() where tenant_id=$1 returning id",
            [B.tenant],
          )
        ).rows[0],
      );

      await db.query(
        "update public.payment_provider_accounts set reconciled_at=clock_timestamp()+interval '1 day' where id<>all($1::uuid[])",
        [[activeA, activeB]],
      );
      await db.query(
        "insert into private.ended_payment_cursors(tenant_id,binding_id,checked_at,finished) select b.tenant_id,b.id,clock_timestamp()+interval '1 day',true from public.payment_account_bindings b where b.status='disconnected' and b.id<>$1 on conflict (binding_id) do update set finished=true,checked_at=clock_timestamp()+interval '1 day'",
        [ended.binding],
      );

      const orderOf = async () =>
        z
          .array(z.looseObject({ kind: z.string(), id: z.string() }))
          .parse(
            await rpc(
              "select jsonb_agg(jsonb_build_object('kind',w.kind,'id',w.id) order by w.ord) r from public.money_due_work(25) with ordinality as w(kind,id,tenant_id,detail,ord) where w.id=any($1::uuid[])",
              [[activeA, activeB, ended.binding]],
            ),
          );

      const withNullCursor = await orderOf();
      expect(withNullCursor).toHaveLength(3);
      expect(withNullCursor[0]).toEqual({
        kind: "ended_account",
        id: ended.binding,
      });
      expect(withNullCursor.slice(1).map((row) => row.kind)).toEqual([
        "account",
        "account",
      ]);

      await db.query(
        "insert into private.ended_payment_cursors(tenant_id,binding_id,checked_at) values($1,$2,clock_timestamp()-interval '1 hour')",
        [ended.tenant, ended.binding],
      );
      const withOlderCursor = await orderOf();
      expect(withOlderCursor).toHaveLength(3);
      expect(withOlderCursor[0]).toEqual({
        kind: "ended_account",
        id: ended.binding,
      });
      expect(withOlderCursor.slice(1).map((row) => row.kind)).toEqual([
        "account",
        "account",
      ]);

      await db.query(
        "update private.ended_payment_cursors set checked_at=clock_timestamp()+interval '1 minute' where binding_id=$1",
        [ended.binding],
      );
      const withNewerCursor = await orderOf();
      expect(withNewerCursor).toHaveLength(3);
      expect(withNewerCursor.slice(0, 2).map((row) => row.kind)).toEqual([
        "account",
        "account",
      ]);
      expect(withNewerCursor[2]).toEqual({
        kind: "ended_account",
        id: ended.binding,
      });

      await db.query(
        "update public.payment_provider_accounts set reconciled_at=clock_timestamp()-interval '2 minutes' where id=any($1::uuid[])",
        [[activeA, activeB]],
      );
      await db.query(
        "update private.ended_payment_cursors set checked_at=clock_timestamp()-interval '1 minute' where binding_id=$1",
        [ended.binding],
      );
      const tick1 = await orderOf();
      expect(tick1.slice(0, 2).map((row) => row.kind)).toEqual([
        "account",
        "account",
      ]);
      expect(tick1[2]).toEqual({
        kind: "ended_account",
        id: ended.binding,
      });

      for (const [anchor, acct] of [
        [activeA, A.account],
        [activeB, B.account],
      ] as const) {
        await expect(
          rpc("select public.reconcile_payment_account($1,$2) r", [
            anchor,
            JSON.stringify({
              id: acct,
              livemode: false,
              card_payments_status: "active",
            }),
          ]),
        ).resolves.toMatchObject({ outcome: "in_line" });
      }

      const tick2 = await orderOf();
      expect(tick2[0]).toEqual({
        kind: "ended_account",
        id: ended.binding,
      });
      expect(tick2.slice(1).map((row) => row.kind)).toEqual([
        "account",
        "account",
      ]);
    }));

  it("T13: runs scheduled reads on a disconnected binding with a disconnected_binding task and still opens access_lost on provider loss", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      await end(A, "1 day");

      const discTask = readRowId(
        (
          await db.query(
            "insert into public.mission_control_tasks(tenant_id,title,description,status,urgency,source_module,issue_type,created_by_kind) values($1,'Account disconnected','Disconnected','open','high','payments','payment_account_disconnected','system') returning id",
            [A.tenant],
          )
        ).rows[0],
      );

      await db.query(
        "insert into public.mission_control_task_links(tenant_id,task_id,record_type,record_id,relationship,metadata) values($1,$2,'payment_account_binding',$3,'disconnected_binding','{}'::jsonb)",
        [A.tenant, discTask, A.binding],
      );
      const page = await readPlan(A);
      expect(page).toMatchObject({ outcome: "read", kind: "page" });
      await expect(
        tail(A, {
          ticket: page.ticket,
          account: page.account,
          access_lost: true,
        }),
      ).resolves.toMatchObject({ outcome: "access_lost" });
      expect(
        (
          await db.query(
            "select l.relationship from public.mission_control_task_links l join public.mission_control_tasks t on t.tenant_id=l.tenant_id and t.id=l.task_id where l.tenant_id=$1 and l.record_type='payment_account_binding' and l.record_id=$2 and l.relationship='ended_payment_access_lost' and t.status='open'",
            [A.tenant, A.binding],
          )
        ).rowCount,
      ).toBe(1);
    }));

  it("T12: supersedes an older disconnected binding while keeping scheduled reads on the latest disconnected binding", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      await db.query(
        "update public.payment_account_bindings set created_at=clock_timestamp()-interval '10 days',status='disconnected',disconnected_at=clock_timestamp()-interval '5 days' where id=$1",
        [A.binding],
      );

      const newer = readRowId(
        (
          await db.query(
            "insert into public.payment_account_bindings(tenant_id,legal_entity_id,version,status,provider_account_ref,livemode,created_at,disconnected_at) values($1,$2,2,'disconnected',$3,false,clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day') returning id",
            [A.tenant, A.entity, A.account],
          )
        ).rows[0],
      );

      await expect(tail(A)).resolves.toMatchObject({ outcome: "access_lost" });
      const newerSide = { ...A, binding: newer };
      const page = await readPlan(newerSide);
      expect(page).toMatchObject({
        outcome: "read",
        kind: "page",
        account: A.account,
      });
    }));

  it("T11: honors a late access_lost reply after the expiry cutoff with zero unresolved payments", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      await end(A, "29 days 23 hours");
      const page = await readPlan(A);
      await end(A, "30 days 1 hour");
      await expect(
        tail(A, {
          ticket: page.ticket,
          account: page.account,
          access_lost: true,
        }),
      ).resolves.toMatchObject({ outcome: "expired", reviewed: 0 });
      expect(
        (
          await db.query(
            "select access_lost,finished from private.ended_payment_cursors where tenant_id=$1 and binding_id=$2",
            [A.tenant, A.binding],
          )
        ).rows,
      ).toEqual([{ access_lost: true, finished: true }]);
      expect(
        (
          await db.query(
            "select l.id from public.mission_control_task_links l join public.mission_control_tasks t on t.tenant_id=l.tenant_id and t.id=l.task_id where l.tenant_id=$1 and l.record_type='payment_account_binding' and l.record_id=$2 and l.relationship='ended_payment_access_lost' and t.status='open'",
            [A.tenant, A.binding],
          )
        ).rowCount,
      ).toBe(1);
    }));

  it("T10: does not skip an unattached case during batched expiry handoff if it attaches to a donation between batches", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);

      for (let i = 1; i <= 25; i++) {
        const intake = await giftIntake(db, A, { lines: [{ amount: 1200 }] });
        const pi = `pi_batch${String(i).padStart(3, "0")}`;
        await recordReference(db, intake.donationId, pi);
      }

      const earlyPi = "pi_000early";
      const latePi = "pi_zzzlate";

      for (const pi of [earlyPi, latePi]) {
        const ev = await storeEvent(db, A, {
          pi,
          amount: 1200,
          created: Math.floor(Date.now() / 1000) - 60 * 86_400,
        });

        await enterAs(db, "tenant_guard", A.tenant);
        await db.query(
          "insert into public.payment_event_cases(tenant_id,kind,event_id,payment_object_id,donation_id,legal_entity_id) values($1,'unmatched_payment',$2,$3,null,null)",
          [A.tenant, ev.id, pi],
        );
        await role(db, null);
      }

      await end(A, "31 days");
      await expect(tail(A)).resolves.toMatchObject({
        outcome: "expired",
        reviewed: 25,
      });

      for (const pi of [earlyPi, latePi]) {
        const bound = await giftIntake(db, A, { lines: [{ amount: 1200 }] });
        await recordReference(db, bound.donationId, pi);
      }

      await expect(tail(A)).resolves.toMatchObject({
        outcome: "expired",
        reviewed: 2,
      });
      await expect(due(A)).resolves.toBe(false);

      const handedOff = readRows(
        (
          await db.query(
            "select l.metadata->>'payment_intent' pi from public.mission_control_task_links l where l.tenant_id=$1 and l.relationship='ended_payment_unresolved' order by 1",
            [A.tenant],
          )
        ).rows,
      ).map((r) => readText(r.pi));

      expect(handedOff).toHaveLength(27);
      expect(new Set(handedOff).size).toBe(27);
      expect(handedOff).toContain(earlyPi);
      expect(handedOff).toContain(latePi);
    }));

  it("T9: targets and hands off a PI recorded only via signed case_evidence on a parked repair case", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const intake = await giftIntake(db, A, { lines: [{ amount: 1200 }] });
      const enqueued = await enqueue(db, A, intake.donationId);
      expect(enqueued.ok, enqueued.message).toBe(true);
      const opId = readRowId(enqueued.rows[0]);
      await replica(
        db,
        "update public.donation_saga_outbox set max_attempts=1 where id=$1 returning id",
        [opId],
      );
      const claimed = await tryClaim(db, opId);
      expect(claimed.ok, claimed.message).toBe(true);
      await expireLease(db, opId);
      const parked = await tryClaim(db, opId);
      expect(parked.ok, parked.message).toBe(true);
      expect(readRow(parked.rows[0]).r).toMatchObject({ outcome: "parked" });
      const caseId = readText(readCommand(parked.rows[0]).case_id);

      const metadata = readRow(
        (
          await db.query(
            "select request_params->'metadata' m from public.donation_saga_outbox where id=$1",
            [opId],
          )
        ).rows[0],
      ).m;

      const pi = paymentIntent();

      const event = await storeEvent(db, A, {
        type: "payment_intent.payment_failed",
        pi,
        amount: 1200,
        received: 0,
        metadata,
        created: Math.floor(Date.now() / 1000) - 60 * 86_400,
      });

      await expect(work(db, event.id)).resolves.toMatchObject({
        outcome: "case_evidence",
        payment_object_id: pi,
        donation_id: intake.donationId,
        case_id: caseId,
      });
      expect(
        (
          await db.query(
            "select d.stripe_payment_intent_id dpi,o.provider_object_id opi from public.donations d join public.donation_saga_outbox o on o.donation_id=d.id where o.id=$1",
            [opId],
          )
        ).rows,
      ).toEqual([{ dpi: null, opi: null }]);
      await end(A, "1 day");
      const first = await readPlan(A);
      expect(first.kind).toBe("page");
      await expect(tail(A, reply(first, []))).resolves.toMatchObject({
        outcome: "recorded",
      });
      const target = await readPlan(A);
      expect(target).toMatchObject({
        kind: "intent",
        account: A.account,
        payment_intent: pi,
      });
      await end(A, "31 days");
      await expect(tail(A)).resolves.toMatchObject({
        outcome: "expired",
        reviewed: 1,
      });
      expect(
        (
          await db.query(
            "select l.record_type,l.record_id from public.mission_control_task_links l where l.tenant_id=$1 and l.relationship='ended_payment_unresolved' and l.metadata->>'payment_intent'=$2",
            [A.tenant, pi],
          )
        ).rows,
      ).toEqual([{ record_type: "donation", record_id: intake.donationId }]);
    }));
});
