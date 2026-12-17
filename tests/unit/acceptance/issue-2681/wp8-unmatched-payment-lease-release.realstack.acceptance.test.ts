import { Client } from "pg";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  apply,
  claimEvent,
  inTx,
  lineIntake,
  moneyRows,
  paymentIntent,
  recordReference,
  role,
  seedTwoTenants,
  storeEvent,
  syncLease,
} from "./wp8a-p2r2a-harness";
import type { Json } from "@asym/database/types";
import type { Side } from "./wp8a-p2r2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 E2-2: unmatched payment events before max_attempts transition out of processing and release the connected-account sync lease",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function fullEventRow(eventId: string) {
      await role(db, null);

      const [row] = (
        await db.query<{
          processing_status: string;
          process_attempts: number;
          max_attempts: number;
          lease_expires_at: Date | null;
          failed_at: Date | null;
          next_attempt_at: Date;
          next_attempt_after_now: boolean;
          backoff_seconds: number | null;
          last_error_code: string | null;
          last_error_message: string | null;
          processing_outcome: Json;
          updated_at: Date;
        }>(
          `SELECT processing_status,
                  process_attempts,
                  max_attempts,
                  lease_expires_at,
                  failed_at,
                  next_attempt_at,
                  next_attempt_at > pg_catalog.clock_timestamp() AS next_attempt_after_now,
                  CASE
                    WHEN failed_at IS NOT NULL THEN EXTRACT(EPOCH FROM (next_attempt_at - failed_at))::double precision
                    ELSE NULL
                  END AS backoff_seconds,
                  last_error_code,
                  last_error_message,
                  processing_outcome,
                  updated_at
             FROM public.stripe_connect_events
            WHERE id = $1`,
          [eventId],
        )
      ).rows;

      assert.isDefined(row);

      return row;
    }

    async function accountLease(side: Side) {
      await role(db, null);

      const [row] = (
        await db.query<{
          sync_lease_event_id: string | null;
          sync_lease_expires_at: Date | null;
        }>(
          `SELECT sync_lease_event_id, sync_lease_expires_at
             FROM public.payment_provider_accounts
            WHERE tenant_id = $1
              AND provider_account_id = $2
              AND livemode = false`,
          [side.tenant, side.account],
        )
      ).rows;

      assert.isDefined(row);

      return row;
    }

    async function duePaymentEventIds(limit = 100) {
      await role(db, "service_role");

      const rows = (
        await db.query<{ kind: string; id: string }>(
          "SELECT kind, id FROM public.money_due_work($1) WHERE kind = 'payment_event'",
          [limit],
        )
      ).rows;

      await role(db, null);

      return rows.map((r) => r.id);
    }

    async function paymentEventCases(tenantId: string) {
      await role(db, null);

      return (
        await db.query<{
          id: string;
          kind: string;
          event_id: string | null;
          payment_object_id: string;
          task_count: number;
        }>(
          `SELECT c.id,
                  c.kind,
                  c.event_id,
                  c.payment_object_id,
                  (SELECT count(*)::int
                     FROM public.mission_control_task_links AS l
                     JOIN public.mission_control_tasks AS t
                       ON t.id = l.task_id
                      AND t.tenant_id = l.tenant_id
                    WHERE l.tenant_id = c.tenant_id
                      AND l.record_type = 'payment_event_case'
                      AND l.record_id = c.id::text
                      AND l.relationship = 'payment_event_case_opened'
                      AND t.issue_type = 'payment_unmatched'
                      AND t.status = 'open') AS task_count
             FROM public.payment_event_cases AS c
            WHERE c.tenant_id = $1
            ORDER BY c.id`,
          [tenantId],
        )
      ).rows;
    }

    it("releases the account sync lease and moves the event to failed with future next_attempt_at so a second event on the same account claims immediately without affecting another tenant", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);

        const matchedIntake = await lineIntake(db, fx.A);
        const matchedPi = paymentIntent();
        await recordReference(db, matchedIntake.donationId, matchedPi);

        const evtUnmatched = await storeEvent(db, fx.A, {
          pi: paymentIntent(),
          amount: 4200,
          metadata: {},
        });

        await role(db, null);
        await db.query(
          "UPDATE public.stripe_connect_events SET max_attempts = 2 WHERE id = $1",
          [evtUnmatched.id],
        );

        const evtMatched = await storeEvent(db, fx.A, {
          pi: matchedPi,
          amount: matchedIntake.amount,
          metadata: {},
        });

        const evtOtherTenant = await storeEvent(db, fx.B, {
          pi: paymentIntent(),
          amount: 5500,
          metadata: {},
        });

        await expect(claimEvent(db, evtOtherTenant.id)).resolves.toMatchObject({
          claimed: true,
          outcome: "claimed",
          attempt: 1,
        });

        await expect(claimEvent(db, evtUnmatched.id)).resolves.toMatchObject({
          claimed: true,
          outcome: "claimed",
          attempt: 1,
        });

        const outcome = await apply(db, evtUnmatched.id, 1);
        expect(outcome).toMatchObject({
          outcome: "unmatched",
          reason: "no_operation",
          payment_object_id: evtUnmatched.pi,
          attempt: 1,
          replayed: false,
          event_id: evtUnmatched.id,
          tenant_id: fx.A.tenant,
        });

        const row = await fullEventRow(evtUnmatched.id);
        expect(row.processing_status).toBe("failed");
        expect(row.process_attempts).toBe(1);
        expect(row.lease_expires_at).toBeNull();
        expect(row.failed_at).not.toBeNull();
        expect(row.next_attempt_after_now).toBe(true);
        expect(row.backoff_seconds).toBe(60);
        expect(row.processing_outcome).toMatchObject({
          outcome: "unmatched",
          reason: "no_operation",
          payment_object_id: evtUnmatched.pi,
          attempt: 1,
        });

        await expect(accountLease(fx.A)).resolves.toEqual({
          sync_lease_event_id: null,
          sync_lease_expires_at: null,
        });

        await expect(duePaymentEventIds()).resolves.not.toContain(
          evtUnmatched.id,
        );
        await expect(claimEvent(db, evtUnmatched.id)).resolves.toMatchObject({
          claimed: false,
          terminal: false,
          outcome: "not_due",
          attempt: 1,
        });

        const siblingClaim = await claimEvent(db, evtMatched.id);
        expect(siblingClaim).toMatchObject({
          claimed: true,
          terminal: false,
          outcome: "claimed",
          attempt: 1,
        });

        const siblingApplied = await apply(db, evtMatched.id, 1);
        expect(siblingApplied).toMatchObject({
          outcome: "applied",
          status: "completed",
          attempt: 1,
        });
        await expect(syncLease(db, fx.A)).resolves.toBeNull();
        await expect(paymentEventCases(fx.A.tenant)).resolves.toEqual([]);

        const otherRow = await fullEventRow(evtOtherTenant.id);
        expect(otherRow.processing_status).toBe("processing");
        expect(otherRow.lease_expires_at).not.toBeNull();
        expect((await accountLease(fx.B)).sync_lease_event_id).toBe(
          evtOtherTenant.id,
        );
      }));

    it("remains re-claimable through money_due_work after next_attempt_at elapses and parks into payment_event_cases and mission_control_tasks at max_attempts", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);

        const evtUnmatched = await storeEvent(db, fx.A, {
          pi: paymentIntent(),
          amount: 4200,
          metadata: {},
        });

        await role(db, null);
        await db.query(
          "UPDATE public.stripe_connect_events SET max_attempts = 2 WHERE id = $1",
          [evtUnmatched.id],
        );

        await expect(claimEvent(db, evtUnmatched.id)).resolves.toMatchObject({
          claimed: true,
          attempt: 1,
        });
        await expect(apply(db, evtUnmatched.id, 1)).resolves.toMatchObject({
          outcome: "unmatched",
          reason: "no_operation",
          attempt: 1,
        });
        await expect(duePaymentEventIds()).resolves.not.toContain(
          evtUnmatched.id,
        );
        await expect(paymentEventCases(fx.A.tenant)).resolves.toEqual([]);

        await role(db, null);
        await db.query(
          "UPDATE public.stripe_connect_events SET next_attempt_at = pg_catalog.clock_timestamp() - interval '1 second' WHERE id = $1",
          [evtUnmatched.id],
        );

        await expect(duePaymentEventIds()).resolves.toContain(evtUnmatched.id);

        await expect(claimEvent(db, evtUnmatched.id)).resolves.toMatchObject({
          claimed: true,
          outcome: "claimed",
          attempt: 2,
        });
        await expect(apply(db, evtUnmatched.id, 2)).resolves.toMatchObject({
          outcome: "parked",
          reason: "no_operation",
          payment_object_id: evtUnmatched.pi,
          attempt: 2,
          replayed: false,
        });

        const parkedRow = await fullEventRow(evtUnmatched.id);
        expect(parkedRow.processing_status).toBe("processed");
        expect(parkedRow.lease_expires_at).toBeNull();
        expect(parkedRow.processing_outcome).toMatchObject({
          outcome: "parked",
          attempt: 2,
        });
        await expect(accountLease(fx.A)).resolves.toEqual({
          sync_lease_event_id: null,
          sync_lease_expires_at: null,
        });

        await expect(paymentEventCases(fx.A.tenant)).resolves.toEqual([
          expect.objectContaining({
            kind: "unmatched_payment",
            event_id: evtUnmatched.id,
            payment_object_id: evtUnmatched.pi,
            task_count: 1,
          }),
        ]);
        await expect(paymentEventCases(fx.B.tenant)).resolves.toEqual([]);
        await expect(apply(db, evtUnmatched.id, 2)).resolves.toMatchObject({
          outcome: "parked",
          replayed: true,
        });
        await expect(paymentEventCases(fx.A.tenant)).resolves.toHaveLength(1);
      }));

    it("applies cleanly on a later attempt after next_attempt_at elapses once the intake payment reference is recorded", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const intake = await lineIntake(db, fx.A);
        const pi = paymentIntent();

        const evtEarly = await storeEvent(db, fx.A, {
          pi,
          amount: intake.amount,
          metadata: {},
        });

        await expect(claimEvent(db, evtEarly.id)).resolves.toMatchObject({
          claimed: true,
          attempt: 1,
        });
        await expect(apply(db, evtEarly.id, 1)).resolves.toMatchObject({
          outcome: "unmatched",
          reason: "no_operation",
          attempt: 1,
        });
        await expect(syncLease(db, fx.A)).resolves.toBeNull();

        await recordReference(db, intake.donationId, pi);
        await role(db, null);
        await db.query(
          "UPDATE public.stripe_connect_events SET next_attempt_at = pg_catalog.clock_timestamp() - interval '1 second' WHERE id = $1",
          [evtEarly.id],
        );

        await expect(duePaymentEventIds()).resolves.toContain(evtEarly.id);
        await expect(claimEvent(db, evtEarly.id)).resolves.toMatchObject({
          claimed: true,
          attempt: 2,
        });
        await expect(apply(db, evtEarly.id, 2)).resolves.toMatchObject({
          outcome: "applied",
          status: "completed",
          attempt: 2,
        });
        expect((await fullEventRow(evtEarly.id)).processing_status).toBe(
          "processed",
        );
        await expect(syncLease(db, fx.A)).resolves.toBeNull();
        expect((await moneyRows(db, fx.A.tenant)).gifts).toHaveLength(1);
        await expect(paymentEventCases(fx.A.tenant)).resolves.toEqual([]);
      }));
  },
);
