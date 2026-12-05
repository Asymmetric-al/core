import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  laneAttempts,
  laneOrg,
  laneRecord,
  laneRow,
  pauseLaneOrgs,
  removeLaneOrgs,
  serviceClient,
  type LaneOrg,
} from "./notification-lane-harness";
import {
  claimEveNotificationRecord,
  completeEveNotificationAttempt,
  deferEveNotificationAttempt,
  expireEveNotificationRecords,
} from "../../../../packages/api/src/eve/notifications/store";

import type { EveNotificationRecord } from "../../../../packages/api/src/eve/notifications/types";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: the notification worker end to end on the guarded lane (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const orgs: LaneOrg[] = [];
    const supabaseAdmin = () =>
      serviceClient(ADMIN_URL) as unknown as AdminSupabaseClient;
    const org = async (
      label: string,
      channel?: Parameters<typeof laneOrg>[2],
    ) => {
      const made = await laneOrg(db, label, channel);
      orgs.push(made);
      return made;
    };
    const claimDue = async (mine: string[]) => {
      const claimed: EveNotificationRecord[] = [];
      for (const id of mine) {
        const record = await claimEveNotificationRecord({
          notificationId: id,
          supabaseAdmin: supabaseAdmin(),
        });
        if (record) claimed.push(record);
      }
      return claimed;
    };
    const listedDue = async (mine: string[]) => {
      const { data, error } = await supabaseAdmin().rpc(
        "due_eve_notification_records",
        { p_limit: 100 },
      );
      expect(error).toBeNull();
      const ids = (data as Array<{ id: string }>).map((anchor) => anchor.id);
      return mine.filter((id) => ids.includes(id));
    };
    const move = (id: string, column: string, seconds: number) =>
      db.query(
        `UPDATE public.eve_notification_records SET ${column} = now() + make_interval(secs => $2::double precision) WHERE id = $1`,
        [id, seconds],
      );

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await removeLaneOrgs(db, orgs).catch(() => undefined);
      await db.end();
    });

    it("due records are claimed once and completed, and a retry after a crash neither loses nor doubles a notification", async () => {
      const w = await org("Claimed once");
      try {
        const pending = await laneRecord(db, w.tenant);
        const retrying = await laneRecord(db, w.tenant, {
          status: "retryable_failed",
          attemptCount: 1,
        });
        const lapsed = await laneRecord(db, w.tenant, {
          status: "sending",
          leaseToken: randomUUID(),
          leaseIn: -1,
        });
        const leased = await laneRecord(db, w.tenant, {
          status: "sending",
          leaseToken: randomUUID(),
          leaseIn: 300,
        });
        const notYet = await laneRecord(db, w.tenant, { nextIn: 3_600 });
        const mine = [pending, retrying, lapsed, leased, notYet];

        expect((await listedDue(mine)).sort()).toEqual(
          [pending, retrying, lapsed].sort(),
        );
        const first = await claimDue(mine);
        expect(first.map((r) => r.id).sort()).toEqual(
          [pending, retrying, lapsed].sort(),
        );
        for (const record of first) {
          expect(record).toMatchObject({
            tenantId: w.tenant,
            status: "sending",
          });
          expect(record.leaseToken).toBeTruthy();
        }
        expect(await claimDue(mine)).toEqual([]);

        const delivered = first.find((r) => r.id === pending)!;
        await completeEveNotificationAttempt({
          providerMessageId: "msg-1",
          providerResponseClass: "accepted",
          record: delivered,
          status: "delivered",
          supabaseAdmin: supabaseAdmin(),
        });
        expect(await laneRow(db, pending)).toMatchObject({
          status: "delivered",
          attempt_count: 1,
          lease_token: null,
          provider_message_id: "msg-1",
        });
        expect(await laneAttempts(db, pending)).toEqual([
          { tenant_id: w.tenant, attempt_number: 1, status: "delivered" },
        ]);

        const crashed = first.find((r) => r.id === retrying)!;
        await move(retrying, "lease_expires_at", -1);
        const [retried] = await claimDue([retrying]);
        expect(retried?.leaseToken).toBeTruthy();
        expect(retried?.leaseToken).not.toBe(crashed.leaseToken);
        await expect(
          completeEveNotificationAttempt({
            providerResponseClass: "accepted",
            record: crashed,
            status: "delivered",
            supabaseAdmin: supabaseAdmin(),
          }),
        ).rejects.toThrow("stale_eve_notification_lease");
        await completeEveNotificationAttempt({
          providerResponseClass: "accepted",
          record: retried!,
          status: "delivered",
          supabaseAdmin: supabaseAdmin(),
        });
        expect(await laneAttempts(db, retrying)).toEqual([
          { tenant_id: w.tenant, attempt_number: 2, status: "delivered" },
        ]);
      } finally {
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("a deferred attempt comes due again at the time given, without an attempt counted", async () => {
      const w = await org("Deferred");
      try {
        const id = await laneRecord(db, w.tenant);
        const [claimed] = await claimDue([id]);
        await deferEveNotificationAttempt({
          nextAttemptAt: new Date(Date.now() + 3_600_000).toISOString(),
          providerResponseClass: "provider_call_in_window",
          record: claimed!,
          supabaseAdmin: supabaseAdmin(),
        });
        expect(await laneRow(db, id)).toMatchObject({
          status: "pending",
          attempt_count: 0,
          lease_token: null,
        });
        expect(await claimDue([id])).toEqual([]);

        await move(id, "next_attempt_at", -1);
        const [again] = await claimDue([id]);
        expect(again?.id).toBe(id);
        expect(await laneAttempts(db, id)).toEqual([]);
      } finally {
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("an expired record is not claimed", async () => {
      const w = await org("Expired");
      try {
        const id = await laneRecord(db, w.tenant, {
          createdIn: -2 * 86_400,
          retentionIn: -60,
        });
        const run = await expireEveNotificationRecords({
          limit: 500,
          supabaseAdmin: supabaseAdmin(),
        });
        expect(run.expired).toBeGreaterThanOrEqual(1);
        expect(await laneRow(db, id)).toBeUndefined();
        expect(await claimDue([id])).toEqual([]);
        expect(
          await claimEveNotificationRecord({
            notificationId: id,
            supabaseAdmin: supabaseAdmin(),
          }),
        ).toBeNull();
      } finally {
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("two workers at once claim disjoint sets", async () => {
      const w = await org("Two workers");
      try {
        const mine: string[] = [];
        for (let i = 0; i < 20; i += 1)
          mine.push(await laneRecord(db, w.tenant, { nextIn: -60 - i }));

        const [one, two] = await Promise.all([claimDue(mine), claimDue(mine)]);
        const oneIds = one.map((r) => r.id);
        const twoIds = two.map((r) => r.id);
        expect(oneIds.filter((id) => twoIds.includes(id))).toEqual([]);
        expect([...oneIds, ...twoIds].sort()).toEqual([...mine].sort());
      } finally {
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("the retention run removes exactly the records whose retention ended and that no hold covers, in each organization, and writes one lifecycle row per record in its organization", async () => {
      const a = await org("Retention A");
      const b = await org("Retention B");
      const c = await org("Retention C");
      try {
        const ended = {
          createdIn: -3 * 86_400,
          deliveryIn: -2 * 86_400,
          retentionIn: -86_400,
        };
        const aHeld = await laneRecord(db, a.tenant, ended);
        const aLive = await laneRecord(db, a.tenant);
        const bEnded = await laneRecord(db, b.tenant, ended);
        const bCleared = await laneRecord(db, b.tenant, ended);
        const bLive = await laneRecord(db, b.tenant);
        const cEnded = await laneRecord(db, c.tenant, ended);
        await db.query(
          `INSERT INTO public.eve_notification_attempts
             (tenant_id, notification_id, attempt_number, status, provider_response_class)
           VALUES ($1, $2, 1, 'delivered', 'accepted'), ($3, $4, 1, 'delivered', 'accepted')`,
          [c.tenant, cEnded, a.tenant, aHeld],
        );
        await db.query(
          `INSERT INTO public.eve_retention_holds
             (tenant_id, hold_type, scope_type, target_id, reason, status, set_by_profile_id)
           VALUES ($1, 'legal', 'category', 'notification_record', 'Kept for review', 'active', $2)`,
          [a.tenant, a.profile],
        );
        await db.query(
          `INSERT INTO public.eve_retention_holds
             (tenant_id, hold_type, scope_type, target_id, reason, status, set_by_profile_id,
              cleared_by_profile_id, cleared_reason, cleared_at)
           VALUES ($1, 'legal', 'category', 'notification_record', 'Was kept', 'cleared', $2, $2,
              'Review ended', now())`,
          [b.tenant, b.profile],
        );

        const run = await expireEveNotificationRecords({
          limit: 500,
          supabaseAdmin: supabaseAdmin(),
        });

        expect(await laneRow(db, aHeld)).toBeDefined();
        expect(await laneAttempts(db, aHeld)).toHaveLength(1);
        expect(await laneRow(db, aLive)).toBeDefined();
        expect(await laneRow(db, bEnded)).toBeUndefined();
        expect(await laneRow(db, bCleared)).toBeUndefined();
        expect(await laneRow(db, bLive)).toBeDefined();
        expect(await laneRow(db, cEnded)).toBeUndefined();
        expect(await laneAttempts(db, cEnded)).toEqual([]);
        expect(run.expired).toBeGreaterThanOrEqual(3);
        expect(run.remaining).toBe(0);

        const lifecycle = (
          await db.query(
            `SELECT tenant_id, target_type, target_id, detail
               FROM public.eve_retention_lifecycle_events
              WHERE action = 'records.expired' AND tenant_id = ANY($1::uuid[])
              ORDER BY target_id`,
            [[a.tenant, b.tenant, c.tenant]],
          )
        ).rows;
        const expected = [
          { tenant: b.tenant, id: bEnded },
          { tenant: b.tenant, id: bCleared },
          { tenant: c.tenant, id: cEnded },
        ].sort((x, y) => x.id.localeCompare(y.id));
        expect(lifecycle).toEqual(
          expected.map(({ tenant, id }) => ({
            tenant_id: tenant,
            target_type: "notification_record",
            target_id: id,
            detail: {
              retentionCategory: "notification_record",
              recordCreatedAt: expect.any(String),
              retentionExpiresAt: expect.any(String),
            },
          })),
        );
      } finally {
        await pauseLaneOrgs(db, [a, b, c]);
      }
    });

    it("the retention run stops at its time budget, reports listed, expired and remaining, and a cut run leaves nothing half done", async () => {
      const w = await org("Budget");
      try {
        const ended = {
          createdIn: -3 * 86_400,
          deliveryIn: -2 * 86_400,
          retentionIn: -86_400,
        };
        const mine: string[] = [];
        for (let i = 0; i < 5; i += 1) {
          const id = await laneRecord(db, w.tenant, {
            ...ended,
            retentionIn: -86_400 - 600 + i,
          });
          await db.query(
            `INSERT INTO public.eve_notification_attempts
               (tenant_id, notification_id, attempt_number, status, provider_response_class)
             VALUES ($1, $2, 1, 'delivered', 'accepted')`,
            [w.tenant, id],
          );
          mine.push(id);
        }
        let ticks = 0;
        const run = await expireEveNotificationRecords({
          limit: 500,
          supabaseAdmin: supabaseAdmin(),
          budgetMs: 1_000,
          now: () => (ticks++ < 3 ? 0 : 1_000),
        });

        expect(run.listed).toBeGreaterThanOrEqual(5);
        expect(run.expired).toBe(2);
        expect(run.remaining).toBe(run.listed - 2);
        const gone = [];
        for (const id of mine) {
          const row = await laneRow(db, id);
          const attempts = await laneAttempts(db, id);
          if (row) {
            expect(attempts).toHaveLength(1);
          } else {
            expect(attempts).toEqual([]);
            gone.push(id);
          }
        }
        expect(gone).toEqual(mine.slice(0, 2));
        const lifecycle = (
          await db.query(
            "SELECT target_id FROM public.eve_retention_lifecycle_events WHERE action = 'records.expired' AND tenant_id = $1 ORDER BY target_id",
            [w.tenant],
          )
        ).rows.map((row) => row.target_id);
        expect(lifecycle).toEqual([...gone].sort());
      } finally {
        await pauseLaneOrgs(db, [w]);
      }
    });
  },
);
