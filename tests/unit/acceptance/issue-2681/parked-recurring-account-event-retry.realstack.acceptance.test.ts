import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { runMoneySchedule } from "../../../../packages/api/src/donate/money-schedule";
import type { MoneyScheduleRpc } from "../../../../packages/api/src/donate/money-schedule";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  inTx,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import { readCommand, readRows } from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "staff retry of dead-lettered recurring and account events",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const activeAccount = (side: Side) =>
      JSON.stringify({
        id: side.account,
        livemode: false,
        card_payments_status: "active",
      });

    const subscription = (side: Side, type: string) =>
      storeEvent(db, side, {
        type,
        payload: (event) => ({
          ...event,
          data: {
            object: {
              id: "sub_ism02retry",
              object: "subscription",
              status: "active",
              customer: "cus_ism02retry",
              livemode: false,
            },
          },
        }),
      });

    const card = (side: Side, type: string) =>
      storeEvent(db, side, {
        type,
        payload: (event) => ({
          ...event,
          data: {
            object: {
              id: "pm_ism02retry",
              object: "payment_method",
              card: {
                brand: "visa",
                last4: "4242",
                exp_month: 12,
                exp_year: 2030,
              },
            },
          },
        }),
      });

    const invoice = (side: Side, type: string) =>
      storeEvent(db, side, {
        type,
        payload: (event) => ({
          ...event,
          data: {
            object: {
              id: "in_ism02retry",
              object: "invoice",
              amount_due: 2500,
              amount_paid: 0,
              currency: "usd",
              livemode: false,
              billing_reason: "manual",
            },
          },
        }),
      });

    const account = (
      side: Side,
      type = "v2.core.account.updated",
      livemode = false,
    ) =>
      storeEvent(db, side, {
        type,
        livemode,
        payload: (event) => ({
          id: event.id,
          object: "v2.core.event",
          type,
          livemode,
          created: "2026-12-01T00:00:00.000Z",
          related_object: { id: side.account, type: "v2.core.account" },
        }),
      });

    async function deadLetter(id: string, generation: number) {
      await role(db, null);

      const moved = await db.query(
        "update public.stripe_connect_events set processing_status='dead_letter',dead_letter_at=now(),lease_expires_at=null,process_attempts=$2,max_attempts=$2 where id=$1",
        [id, generation],
      );

      expect(moved.rowCount).toBe(1);
    }

    async function listed(who: Staff) {
      const page = await asCaller(
        db,
        who,
        "select public.parked_provider_work(null,null,50) r",
      );

      const { items } = readCommand(page.rows[0]);

      if (!Array.isArray(items)) {
        throw new TypeError("Expected parked provider items");
      }

      return readRows(items);
    }

    const retry = (who: Staff, id: string, generation: number) =>
      asCaller(
        db,
        who,
        "select public.resolve_parked_provider_work('event',$1,$2,'retry',$3,true,null,null) r",
        [id, generation, "Provider read recovered"],
      );

    async function retried(who: Staff, id: string, generation: number) {
      const result = await retry(who, id, generation);

      expect(result.ok, result.ok ? "" : result.message).toBe(true);

      return result.rows[0]?.r;
    }

    async function refusal(who: Staff, id: string, generation: number) {
      const result = await retry(who, id, generation);

      return result.ok ? null : result.code;
    }

    async function status(id: string) {
      const row = await db.query(
        "select processing_status,process_attempts,max_attempts from public.stripe_connect_events where id=$1",
        [id],
      );

      return readRows(row.rows)[0];
    }

    async function due(source: string, id: string) {
      await role(db, "service_role");

      const rows = await db.query(
        `select kind,detail from public.${source}(100) where id=$1`,
        [id],
      );

      await role(db, null);

      return readRows(rows.rows);
    }

    async function asService(sql: string, params: unknown[]) {
      await role(db, "service_role");

      const result = await attempt(db, sql, params);

      await role(db, null);

      return result;
    }

    async function applied(sql: string, params: unknown[]) {
      const result = await asService(sql, params);

      expect(result.ok, result.ok ? "" : result.message).toBe(true);

      return result.rows[0]?.r;
    }

    async function refused(sql: string, params: unknown[]) {
      const result = await asService(sql, params);

      return result.ok ? null : result.code;
    }

    async function disconnect(side: Side) {
      await role(db, null);
      await db.query(
        "update public.payment_account_bindings set status='disconnected',disconnected_at=now() where id=$1",
        [side.binding],
      );
    }

    async function tick(id: string, reconcileAccount?: string) {
      await role(db, "service_role");

      const legacy = readRows(
        (
          await db.query(
            "select kind,id,detail from public.money_due_work(100) where id=$1 or (kind='account' and detail=$2)",
            [id, reconcileAccount],
          )
        ).rows,
      );

      await role(db, null);

      const recurring = (await due("recurring_due_work", id)).map((row) => ({
        ...row,
        id,
      }));

      const rpc: MoneyScheduleRpc = async (fn, args) => {
        if (fn === "purge_intake_attempts") {
          return { data: null, error: null };
        }

        if (fn === "money_due_work" || fn === "recurring_due_work") {
          return {
            data: fn === "money_due_work" ? legacy : recurring,
            error: null,
          };
        }

        const names = Object.keys(args).map(
          (name, index) => `${name} => $${index + 1}`,
        );

        const result = await asService(
          `select public.${fn}(${names.join(",")}) r`,
          Object.values(args),
        );

        return result.ok
          ? { data: result.rows[0]?.r, error: null }
          : {
              data: null,
              error: {
                code: result.code,
                message: result.message ?? "RPC failed",
              },
            };
      };

      const denied = vi.fn(async (): Promise<never> => {
        throw new Error("Provider access lost");
      });

      const { parts } = await runMoneySchedule({
        rpc,
        accountReader: () => ({ retrieve: denied }),
        paymentAdapter: vi.fn(),
        recurringAdapter: () => ({
          createSubscription: denied,
          updateItemAmount: denied,
          setPaymentMethod: denied,
          cancelSubscription: denied,
          disableInvoiceAutoAdvance: denied,
          skipOccurrence: denied,
          pauseCollection: denied,
          resumeCollection: denied,
          checkCollection: denied,
          changeNextDate: denied,
          endLines: denied,
          retrieveInvoiceWithPayments: denied,
          retrieveInvoiceClientSecret: denied,
        }),
      });

      return {
        legacy,
        denied,
        events: parts.find((part) => part.part === "events"),
      };
    }

    async function eventResult(id: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `select e.processing_status, e.processing_outcome, e.lease_expires_at, e.account_snapshot,
                a.sync_lease_event_id, a.state_synced_at, b.status
           from public.stripe_connect_events e
           join public.payment_provider_accounts a on (a.tenant_id,a.provider_account_id,a.livemode)=(e.tenant_id,e.provider_account_id,e.livemode)
           join public.payment_account_bindings b on (b.tenant_id,b.provider_account_ref,b.livemode)=(a.tenant_id,a.provider_account_id,a.livemode)
           where e.id=$1`,
            [id],
          )
        ).rows,
      )[0];
    }

    async function requeue(who: Staff, id: string, generation: number) {
      await deadLetter(id, generation);
      await expect(listed(who)).resolves.toContainEqual(
        expect.objectContaining({ id, kind: "event", generation }),
      );
      await expect(retried(who, id, generation)).resolves.toMatchObject({
        outcome: "retried",
        replayed: false,
      });
      await expect(retried(who, id, generation)).resolves.toMatchObject({
        outcome: "retried",
        replayed: true,
      });
      await expect(status(id)).resolves.toEqual({
        processing_status: "failed",
        process_attempts: generation,
        max_attempts: generation + 1,
      });
      await expect(listed(who)).resolves.not.toContainEqual(
        expect.objectContaining({ id }),
      );
    }

    async function leased(id: string, generation: number) {
      await expect(claimEvent(db, id)).resolves.toMatchObject({
        claimed: true,
        attempt: generation + 1,
      });

      return generation + 1;
    }

    it.each([
      "customer.subscription.updated",
      "customer.subscription.deleted",
      "payment_method.updated",
      "payment_method.automatically_updated",
    ])(
      "requeues a dead-lettered %s for the recurring worker, which applies it once",
      (type) =>
        inTx(db, async () => {
          const { A, B } = await seedTwoTenants(db);
          const who = await staff(db, A, "admin");
          const foreign = await staff(db, B, "admin");

          const store = type.startsWith("payment_method.")
            ? card
            : subscription;

          const e = await store(A, type);

          await deadLetter(e.id, 3);
          await expect(refusal(foreign, e.id, 3)).resolves.toBe("P0002");
          await requeue(who, e.id, 3);
          await expect(due("recurring_due_work", e.id)).resolves.toEqual([
            expect.objectContaining({ kind: "subscription_event" }),
          ]);
          await expect(due("money_due_work", e.id)).resolves.toEqual([]);

          const lease = await leased(e.id, 3);
          const apply = "select public.apply_subscription_state($1,$2) r";

          await expect(refused(apply, [e.id, lease - 1])).resolves.toBe(
            "55000",
          );
          await expect(applied(apply, [e.id, lease])).resolves.toMatchObject({
            outcome: "not_recurring",
            replayed: false,
          });
          await expect(status(e.id)).resolves.toMatchObject({
            processing_status: "processed",
          });
          await expect(due("recurring_due_work", e.id)).resolves.toEqual([]);
          await expect(retried(who, e.id, 3)).resolves.toMatchObject({
            outcome: "retried",
            replayed: true,
          });
          await expect(refusal(who, e.id, 4)).resolves.toBe("55000");
        }),
    );

    it.each([
      "invoice.created",
      "invoice.finalized",
      "invoice.payment_failed",
      "invoice.voided",
    ])(
      "requeues a dead-lettered %s for the recurring worker, which applies it once",
      (type) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const who = await staff(db, A, "admin");
          const e = await invoice(A, type);

          await requeue(who, e.id, 8);
          await expect(due("recurring_due_work", e.id)).resolves.toEqual([
            expect.objectContaining({ kind: "invoice_event" }),
          ]);

          const lease = await leased(e.id, 8);

          await expect(
            applied("select public.apply_invoice($1,$2,null) r", [e.id, lease]),
          ).resolves.toMatchObject({
            outcome: "not_recurring",
            invoice_id: "in_ism02retry",
          });
          await expect(status(e.id)).resolves.toMatchObject({
            processing_status: "processed",
          });
        }),
    );

    const paidInvoice = (A: Side) =>
      storeEvent(db, A, {
        type: "invoice.paid",
        payload: (event) => ({
          ...event,
          data: {
            object: {
              id: "in_ism02paid",
              object: "invoice",
              amount_due: 2500,
              amount_paid: 2500,
              currency: "usd",
              livemode: false,
              billing_reason: "subscription_cycle",
              parent: {
                subscription_details: { subscription: "sub_ism02paid" },
              },
            },
          },
        }),
      });

    it("requeues a dead-lettered invoice.paid whose worker reads the invoice's payments first", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "admin");

        const e = await paidInvoice(A);
        await requeue(who, e.id, 8);

        const [row, ...extra] = await due("recurring_due_work", e.id);

        expect(extra).toEqual([]);
        expect(row).toMatchObject({ kind: "invoice_event" });
        expect(row?.detail).toMatchObject({
          event_type: "invoice.paid",
          has_subscription: true,
          zero_due: false,
          invoice_id: "in_ism02paid",
          provider_account_id: A.account,
        });
        const { denied, events } = await tick(e.id);
        expect(denied).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            account: A.account,
            invoiceId: "in_ism02paid",
          }),
        );
        expect(events).toMatchObject({ failures: 1, handled: 0 });
        await expect(status(e.id)).resolves.toMatchObject({
          processing_status: "dead_letter",
          process_attempts: 9,
        });
      }));

    it("does not offer or authorize a paid subscription retry without access to payments", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "admin");
        const e = await paidInvoice(A);
        await deadLetter(e.id, 8);
        await disconnect(A);
        await expect(listed(who)).resolves.not.toContainEqual(
          expect.objectContaining({ id: e.id }),
        );
        await expect(refusal(who, e.id, 8)).resolves.toBe("P0002");
        await expect(status(e.id)).resolves.toMatchObject({
          processing_status: "dead_letter",
          process_attempts: 8,
        });
      }));

    it("preserves the paid invoice when access is lost between retry and claim", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "admin");
        const e = await paidInvoice(A);
        await requeue(who, e.id, 8);
        await disconnect(A);
        const { denied, events } = await tick(e.id);
        expect(denied).not.toHaveBeenCalled();
        expect(events).toMatchObject({ failures: 1, handled: 0 });
        await expect(eventResult(e.id)).resolves.toMatchObject({
          processing_status: "dead_letter",
          processing_outcome: { attempt: 9 },
          sync_lease_event_id: null,
          lease_expires_at: null,
          account_snapshot: null,
        });
        await expect(retried(who, e.id, 8)).resolves.toMatchObject({
          replayed: true,
        });
        await expect(refusal(who, e.id, 9)).resolves.toBe("P0002");
      }));

    it("keeps no-read invoice work recoverable on disconnect", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "admin");
        const e = await invoice(A, "invoice.payment_failed");
        await disconnect(A);
        await requeue(who, e.id, 8);
        const { denied, events } = await tick(e.id);
        expect(denied).not.toHaveBeenCalled();
        expect(events).toMatchObject({ failures: 0, handled: 1 });
        await expect(status(e.id)).resolves.toMatchObject({
          processing_status: "processed",
        });
      }));

    it("identifies events even when provider fields are hidden, without exposing raw data", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const who = await staff(db, A, "admin");
        const closed = await account(A, "v2.core.account.closed");
        const paid = await paidInvoice(A);
        const updated = await subscription(A, "customer.subscription.updated");
        const cardUpdate = await card(A, "payment_method.updated");

        const cardRefresh = await card(
          A,
          "payment_method.automatically_updated",
        );

        const foreign = await account(B);

        for (const e of [
          closed,
          paid,
          updated,
          cardUpdate,
          cardRefresh,
          foreign,
        ]) {
          await deadLetter(e.id, 8);
        }

        await db.query(
          "update public.field_policies set visible=false where surface='mission_control' and record_type='donations' and field_key in ('provider_account_ref','amount','currency','stripe_payment_intent_id')",
        );
        const items = await listed(who);
        const createdAt: unknown = expect.any(String);
        expect(items).toHaveLength(5);

        for (const [id, eventType] of [
          [closed.id, "v2.core.account.closed"],
          [paid.id, "invoice.paid"],
          [updated.id, "customer.subscription.updated"],
          [cardUpdate.id, "payment_method.updated"],
          [cardRefresh.id, "payment_method.automatically_updated"],
        ]) {
          expect(items).toContainEqual({
            id,
            eventType,
            kind: "event",
            state: "dead_letter",
            generation: 8,
            createdAt,
          });
        }
      }));

    it("refuses staff without provider actions on both the page and command", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "member_care");
        const e = await account(A);
        await deadLetter(e.id, 8);
        await expect(
          asCaller(
            db,
            who,
            "select public.parked_provider_work(null,null,50) r",
          ),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await expect(refusal(who, e.id, 8)).resolves.toBe("42501");
        await expect(status(e.id)).resolves.toMatchObject({
          processing_status: "dead_letter",
        });
      }));

    it("cannot use the test reader for a live mapping, including the same account ID in both modes", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "admin");
        await db.query(
          `with intent as (
             insert into public.payment_onboarding_intents(tenant_id,legal_entity_id,livemode,version,status,reason,created_by,assignment_id,provider_account_id,confirmed_at,confirmed_by_event)
             values ($1,$2,true,1,'confirmed', 'Live fixture',gen_random_uuid(),gen_random_uuid(),$3,now(),'evt_live') returning id)
           insert into public.payment_provider_accounts(tenant_id,legal_entity_id,provider_account_id,livemode,onboarding_intent_id,confirmed_at)
           select $1,$2,$3,true,id,now() from intent`,
          [A.tenant, A.entity, A.account],
        );
        await db.query(
          `insert into public.payment_account_bindings(tenant_id,legal_entity_id,version,status,provider_account_ref,livemode,activated_at)
           values ($1,$2,1,'active',$3,true,now())`,
          [A.tenant, A.entity, A.account],
        );
        const update = await account(A, "v2.core.account.updated", true);

        const recurring = await storeEvent(db, A, {
          type: "invoice.created",
          livemode: true,
        });

        for (const e of [update, recurring]) {
          await deadLetter(e.id, 8);
          await expect(listed(who)).resolves.not.toContainEqual(
            expect.objectContaining({ id: e.id }),
          );
          await expect(refusal(who, e.id, 8)).resolves.toBe("P0002");
        }

        const closed = await account(A, "v2.core.account.closed", true);
        await requeue(who, closed.id, 8);
        const { denied, events } = await tick(closed.id);
        expect(denied).not.toHaveBeenCalled();
        expect(events).toMatchObject({ failures: 0, handled: 1 });
        await expect(eventResult(closed.id)).resolves.toMatchObject({
          status: "disconnected",
        });
        const other = await account(A);
        await expect(eventResult(other.id)).resolves.toMatchObject({
          status: "active",
        });
      }));

    it.each([
      "v2.core.account.updated",
      "v2.core.account[requirements].updated",
      "v2.core.account[configuration.merchant].capability_status_updated",
    ])(
      "requeues a dead-lettered %s for the account worker, which reads the account first",
      (type) =>
        inTx(db, async () => {
          const { A, B } = await seedTwoTenants(db);
          const who = await staff(db, A, "admin");
          const foreign = await staff(db, B, "admin");
          const e = await account(A, type);

          await deadLetter(e.id, 8);
          await expect(refusal(foreign, e.id, 8)).resolves.toBe("P0002");
          await requeue(who, e.id, 8);
          await expect(due("money_due_work", e.id)).resolves.toEqual([
            {
              kind: "account_event",
              detail: `${type}|${A.account}`,
            },
          ]);

          const lease = await leased(e.id, 8);
          const apply = "select public.apply_account_event($1,$2,$3::jsonb) r";

          await expect(refused(apply, [e.id, lease, null])).resolves.toBe(
            "22023",
          );
          await expect(
            applied(apply, [e.id, lease, activeAccount(A)]),
          ).resolves.toMatchObject({ status: "active" });
          await expect(status(e.id)).resolves.toMatchObject({
            processing_status: "processed",
          });
        }),
    );

    it("applies a closure without reading the account even if it was due for reconciliation in the same scan", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "admin");
        const e = await account(A, "v2.core.account.closed");
        await requeue(who, e.id, 8);
        const { legacy, denied, events } = await tick(e.id, A.account);

        expect(legacy).toContainEqual(
          expect.objectContaining({ kind: "account", detail: A.account }),
        );
        expect(denied).not.toHaveBeenCalled();
        expect(events).toMatchObject({ handled: 1, failures: 0 });
        await expect(eventResult(e.id)).resolves.toMatchObject({
          processing_status: "processed",
          processing_outcome: {
            attempt: 9,
            outcome: "applied",
            status: "disconnected",
          },
          lease_expires_at: null,
          sync_lease_event_id: null,
          account_snapshot: null,
          status: "disconnected",
        });
      }));

    it("settles an obsolete update under lease without a snapshot, a provider call or a sync timestamp", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "admin");
        const e = await account(A);
        await disconnect(A);
        await requeue(who, e.id, 8);

        const { denied, events } = await tick(e.id);
        expect(denied).not.toHaveBeenCalled();
        expect(events).toMatchObject({ handled: 1, failures: 0 });
        await expect(eventResult(e.id)).resolves.toMatchObject({
          processing_status: "processed",
          processing_outcome: {
            attempt: 9,
            outcome: "unchanged",
            status: "disconnected",
          },
          lease_expires_at: null,
          sync_lease_event_id: null,
          account_snapshot: null,
          state_synced_at: null,
          status: "disconnected",
        });
        await expect(
          refused("select public.apply_account_event($1,8,null) r", [e.id]),
        ).resolves.toBe("55000");
      }));

    it.each([
      "customer.updated",
      "invoice.upcoming",
      "charge.succeeded",
      "v2.core.account_person.updated",
    ])(
      "keeps a dead-lettered %s, which no worker applies, out of staff retry",
      (type) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const who = await staff(db, A, "admin");
          const e = await storeEvent(db, A, { type });

          await deadLetter(e.id, 8);
          await expect(listed(who)).resolves.not.toContainEqual(
            expect.objectContaining({ id: e.id }),
          );
          await expect(refusal(who, e.id, 8)).resolves.toBe("P0002");
          await expect(status(e.id)).resolves.toMatchObject({
            processing_status: "dead_letter",
          });
        }),
    );
  },
);
