import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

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

    const account = (side: Side, type = "v2.core.account.updated") =>
      storeEvent(db, side, {
        type,
        payload: () => ({
          id: `evt_${type}`,
          object: "v2.core.event",
          type,
          livemode: false,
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

    it.each(["customer.subscription.updated", "customer.subscription.deleted"])(
      "requeues a dead-lettered %s for the recurring worker, which applies it once",
      (type) =>
        inTx(db, async () => {
          const { A, B } = await seedTwoTenants(db);
          const who = await staff(db, A, "admin");
          const foreign = await staff(db, B, "admin");
          const e = await subscription(A, type);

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

    it("requeues a dead-lettered invoice.paid whose worker reads the invoice's payments first", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "admin");

        const e = await storeEvent(db, A, {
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

    it("requeues a dead-lettered account closure, which the worker applies without an account read", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "admin");
        const e = await account(A, "v2.core.account.closed");

        await requeue(who, e.id, 8);
        await expect(due("money_due_work", e.id)).resolves.toEqual([
          {
            kind: "account_event",
            detail: `v2.core.account.closed|${A.account}`,
          },
        ]);

        const lease = await leased(e.id, 8);

        await expect(
          applied("select public.apply_account_event($1,$2,null) r", [
            e.id,
            lease,
          ]),
        ).resolves.toMatchObject({ status: "disconnected" });
      }));

    it("keeps a disconnected binding disconnected when a retried account event reads an active account", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const who = await staff(db, A, "admin");
        const e = await account(A);

        await role(db, null);
        await db.query(
          "update public.payment_account_bindings set status='disconnected',disconnected_at=now() where id=$1",
          [A.binding],
        );
        await requeue(who, e.id, 8);

        const lease = await leased(e.id, 8);

        await expect(
          applied("select public.apply_account_event($1,$2,$3::jsonb) r", [
            e.id,
            lease,
            activeAccount(A),
          ]),
        ).resolves.toMatchObject({
          outcome: "unchanged",
          status: "disconnected",
        });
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
