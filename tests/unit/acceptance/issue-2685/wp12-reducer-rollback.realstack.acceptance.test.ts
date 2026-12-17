import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { migrationBody } from "../issue-2674/harness";
import { readInteger, readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  claimEvent,
  failEvent,
  inTx,
  seedTwoTenants,
  storeEvent,
  work,
} from "../issue-2681/wp8a-rest1-harness";
import { openMailReplay as openMigrationReplay } from "../issue-2681/wp8b-mail-migration-replay";
import type { Side } from "../issue-2681/wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const providerId = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

describe.skipIf(!ADMIN_URL)(
  "monthly reducer rollback before invoice processing",
  () => {
    let replay: Awaited<ReturnType<typeof openMigrationReplay>>;
    let db: Client;

    const down = migrationBody(
      "supabase/migrations/rollback_20270232010000_wp12_reducers.sql",
    );

    beforeAll(async () => {
      replay = await openMigrationReplay(
        ADMIN_URL,
        "20270233010000_wp12_donor.sql",
      );
      db = new Client({ connectionString: replay.url });
      await db.connect();
    }, 120_000);

    afterAll(async () => {
      try {
        await db?.end();
      } finally {
        await replay?.close();
      }
    });

    function invoice(side: Side, paid: number, subscription: string | null) {
      const object = {
        id: providerId("in"),
        object: "invoice",
        currency: "usd",
        livemode: false,
        amount_due: paid,
        amount_paid: paid,
        billing_reason: subscription ? "subscription_create" : "manual",
        parent: subscription
          ? {
              type: "subscription_details",
              subscription_details: { subscription },
            }
          : null,
      };

      return storeEvent(db, side, {
        type: "invoice.paid",
        payload: (e) => ({ ...e, data: { object } }),
      });
    }

    async function expectRepairForward(side: Side) {
      const rows = await db.query(
        "SELECT id FROM public.recurring_invoices WHERE tenant_id=$1",
        [side.tenant],
      );

      expect(rows.rows).toEqual([]);
      const rollback = db.query(down);

      const message: unknown = expect.stringMatching(
        /stored payment events require monthly reconciliation.*repair forward/i,
      );

      await expect(rollback).rejects.toMatchObject({ code: "55000", message });
    }

    it.each(["received", "failed", "dead_letter", "deferred"])(
      "keeps the reducers for a %s paid subscription event before any invoice row exists",
      (status) =>
        inTx(db, async () => {
          const { B } = await seedTwoTenants(db);
          const event = await invoice(B, 2500, providerId("sub"));

          if (status === "failed" || status === "dead_letter") {
            const claim = await claimEvent(db, event.id);
            await failEvent(
              db,
              event.id,
              readInteger(claim.attempt),
              status === "failed",
            );
          } else if (status === "deferred") {
            await db.query(
              "UPDATE public.stripe_connect_events SET processing_status='deferred' WHERE tenant_id=$1 AND id=$2",
              [B.tenant, event.id],
            );
          }

          const stored = await db.query(
            "SELECT processing_status FROM public.stripe_connect_events WHERE tenant_id=$1 AND id=$2",
            [B.tenant, event.id],
          );

          expect(stored.rows).toEqual([{ processing_status: status }]);
          await expectRepairForward(B);
        }),
    );

    it("keeps the reducers when a successful payment was left to its invoice before that invoice arrived", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const id = providerId("in");

        const event = await storeEvent(db, A, {
          type: "payment_intent.succeeded",
          payload: (e) => {
            const object = readRow(readRow(e.data).object);
            object.payment_details = { order_reference: id };

            return e;
          },
        });

        await expect(work(db, event.id)).resolves.toMatchObject({
          outcome: "handled_by_invoice",
          invoice_id: id,
        });
        await expectRepairForward(A);
      }));

    it("allows rollback with only a zero-due subscription and unrelated payments", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        await invoice(A, 0, providerId("sub"));
        await invoice(A, 2500, null);
        await storeEvent(db, A, { type: "payment_intent.succeeded" });
        await db.query(down);

        const restored = await db.query(
          `SELECT pg_get_functiondef('tenant_guard.apply_invoice(uuid,uuid,integer,jsonb)'::regprocedure)
                LIKE '%not built yet%' AS restored`,
        );

        expect(restored.rows).toEqual([{ restored: true }]);
      }));
  },
);
