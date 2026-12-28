import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  asHumanInTx,
  endSessions,
  humanContext,
  laneOperatorCaller,
} from "./eve-human-commands-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  laneAdmin,
  laneAttempts,
  laneOrg,
  laneRecord,
  laneRow,
  pauseLaneOrgs,
  removeLaneOrgs,
  serviceClient,
  untilLockWait,
} from "./notification-lane-harness";
import type { LaneOrg } from "./notification-lane-harness";
import {
  claimDueEveNotificationRecords,
  claimEveNotificationRecord,
  completeEveNotificationAttempt,
  deferEveNotificationAttempt,
  expireEveNotificationRecords,
} from "../../../../packages/api/src/eve/notifications/store";

import type { EveNotificationRecord } from "../../../../packages/api/src/eve/notifications/types";
import { readInteger, readRow, readRowId, readText } from "./postgres-result";

const ENDED = {
  createdIn: -3 * 86_400,
  deliveryIn: -2 * 86_400,
  retentionIn: -86_400,
};

const transportFailures: unknown[] = [];

afterEach(() => {
  if (transportFailures.length > 0) {
    throw new AggregateError(
      transportFailures.splice(0),
      "Unexpected Supabase requests",
    );
  }
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: the notification worker end to end on the guarded lane (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const orgs: LaneOrg[] = [];

    const supabaseAdmin = (
      ids?: string[],
      list = "due_eve_notification_records",
    ) => {
      const client = serviceClient(ADMIN_URL);

      return createFakeSupabaseClient(async (input, init) => {
        try {
          const { origin, pathname, searchParams } = postgrestRequestUrl(input);

          if (origin !== FAKE_SUPABASE_URL) {
            throw new Error("Unexpected Supabase origin");
          }

          if (
            init?.method === "GET" &&
            pathname === "/rest/v1/eve_notification_records" &&
            searchParams.size === 2 &&
            searchParams.get("select") === "tenant_id"
          ) {
            const id = searchParams.get("id");

            if (!id?.startsWith("eq.")) {
              throw new Error("Expected notification id");
            }

            const { data, error } = await client
              .from("eve_notification_records")
              .select("tenant_id")
              .eq("id", id.slice(3));

            return error === null
              ? Response.json(data)
              : Response.json(error, { status: 400 });
          }

          const name = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];

          if (
            init?.method !== "POST" ||
            searchParams.size !== 0 ||
            !name ||
            ![
              "due_eve_notification_records",
              "expired_eve_notification_records",
              "claim_eve_notification_record",
              "expire_eve_notification_record",
              "complete_eve_notification_attempt",
              "defer_eve_notification_attempt",
            ].includes(name)
          ) {
            throw new Error(`Unexpected RPC request ${pathname}`);
          }

          const params = readRow(await new Response(init.body).json());
          const { data, error } = await client.rpc(name, params);

          if (error) {
            return Response.json(error, { status: 400 });
          }

          return Response.json(
            ids && name === list && Array.isArray(data)
              ? data.filter((anchor: unknown) => {
                  const { id } = readRow(anchor);

                  return ids.some((candidate) => candidate === id);
                })
              : data,
          );
        } catch (error) {
          transportFailures.push(error);
          throw error;
        }
      });
    };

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

        if (record) {
          claimed.push(record);
        }
      }

      return claimed;
    };

    function requireClaim(record: EveNotificationRecord | undefined) {
      if (!record) {
        throw new TypeError("Expected a claimed notification");
      }

      return record;
    }

    function notificationIds(value: unknown) {
      if (!Array.isArray(value)) {
        throw new TypeError("Expected notification records");
      }

      return value.map((record: unknown) => readRowId(record));
    }

    const listedDue = async (mine: string[]) => {
      const { data, error } = await supabaseAdmin().rpc(
        "due_eve_notification_records",
        { p_limit: 100 },
      );

      expect(error).toBeNull();
      const ids = notificationIds(data);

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
      try {
        await removeLaneOrgs(db, orgs);
      } finally {
        await db.end();
      }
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

        const notYet = await laneRecord(db, w.tenant, { nextIn: 3600 });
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

        await expect(claimDue(mine)).resolves.toEqual([]);

        const delivered = requireClaim(first.find((r) => r.id === pending));
        await completeEveNotificationAttempt({
          providerMessageId: "msg-1",
          providerResponseClass: "accepted",
          record: delivered,
          status: "delivered",
          supabaseAdmin: supabaseAdmin(),
        });
        await expect(laneRow(db, pending)).resolves.toMatchObject({
          status: "delivered",
          attempt_count: 1,
          lease_token: null,
          provider_message_id: "msg-1",
        });
        await expect(laneAttempts(db, pending)).resolves.toEqual([
          { tenant_id: w.tenant, attempt_number: 1, status: "delivered" },
        ]);

        const crashed = requireClaim(first.find((r) => r.id === retrying));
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
          record: requireClaim(retried),
          status: "delivered",
          supabaseAdmin: supabaseAdmin(),
        });
        await expect(laneAttempts(db, retrying)).resolves.toEqual([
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
          delaySeconds: 3600,
          providerResponseClass: "provider_call_in_window",
          record: requireClaim(claimed),
          supabaseAdmin: supabaseAdmin(),
        });
        await expect(laneRow(db, id)).resolves.toMatchObject({
          status: "pending",
          attempt_count: 0,
          lease_token: null,
        });
        await expect(claimDue([id])).resolves.toEqual([]);

        await move(id, "next_attempt_at", -1);
        const [again] = await claimDue([id]);
        expect(again?.id).toBe(id);
        await expect(laneAttempts(db, id)).resolves.toEqual([]);
      } finally {
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("item 5: with the worker's clock an hour ahead or behind, the claim answers the seconds left to the deadline on the database's clock, and a retry or a deferral is a delay the database applies on its own clock", async () => {
      const w = await org("One clock");

      try {
        for (const offset of [3_600_000, -3_600_000]) {
          const retried = await laneRecord(db, w.tenant, { deliveryIn: 120 });
          const deferred = await laneRecord(db, w.tenant, { deliveryIn: 120 });
          vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + offset });

          try {
            const [first] = await claimDue([retried]);
            const [second] = await claimDue([deferred]);

            for (const record of [first, second]) {
              expect(record?.deliveryWindow?.secondsLeft).toBeGreaterThan(100);
              expect(record?.deliveryWindow?.secondsLeft).toBeLessThanOrEqual(
                120,
              );
            }

            await completeEveNotificationAttempt({
              providerResponseClass: "transient_provider_error",
              record: requireClaim(first),
              retryDelaySeconds: 60,
              status: "retryable_failed",
              supabaseAdmin: supabaseAdmin(),
            });
            await deferEveNotificationAttempt({
              delaySeconds: 900,
              providerResponseClass: "rate_limited",
              record: requireClaim(second),
              supabaseAdmin: supabaseAdmin(),
            });
          } finally {
            vi.useRealTimers();
          }

          const lag = async (id: string) =>
            Number(
              readRow(
                (
                  await db.query(
                    "SELECT extract(epoch FROM next_attempt_at - clock_timestamp()) AS s FROM public.eve_notification_records WHERE id = $1",
                    [id],
                  )
                ).rows[0],
              ).s,
            );

          const retriedLag = await lag(retried);
          expect(retriedLag).toBeGreaterThan(50);
          expect(retriedLag).toBeLessThanOrEqual(60);
          const deferredLag = await lag(deferred);
          expect(deferredLag).toBeGreaterThan(890);
          expect(deferredLag).toBeLessThanOrEqual(900);
        }
      } finally {
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("item 5: a retry or deferral delay outside one second to one day is refused and changes nothing", async () => {
      const w = await org("Bounded delay");

      try {
        const id = await laneRecord(db, w.tenant);
        const [claimed] = await claimDue([id]);
        const before = await laneRow(db, id);

        for (const delay of [0, 86_401]) {
          await expect(
            deferEveNotificationAttempt({
              delaySeconds: delay,
              providerResponseClass: "rate_limited",
              record: requireClaim(claimed),
              supabaseAdmin: supabaseAdmin(),
            }),
          ).rejects.toThrow("invalid_eve_notification_delay");
          await expect(
            completeEveNotificationAttempt({
              providerResponseClass: "transient_provider_error",
              record: requireClaim(claimed),
              retryDelaySeconds: delay,
              status: "retryable_failed",
              supabaseAdmin: supabaseAdmin(),
            }),
          ).rejects.toThrow("invalid_eve_notification_delay");
        }

        await expect(laneRow(db, id)).resolves.toEqual(before);
        await expect(laneAttempts(db, id)).resolves.toEqual([]);
      } finally {
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("late item 5: a due record whose row another transaction holds does not delay the others in the same sweep: its claim answers busy at once, the others are claimed, and a later claim takes it", async () => {
      const w = await org("Held claim");
      const holder = new Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        const held = await laneRecord(db, w.tenant, { nextIn: -60 });
        const free = await laneRecord(db, w.tenant, { nextIn: -30 });
        await holder.query("BEGIN");
        await holder.query(
          "SELECT 1 FROM public.eve_notification_records WHERE id = $1 FOR UPDATE",
          [held],
        );

        const result = await Promise.race([
          claimDueEveNotificationRecords({
            limit: 50,
            supabaseAdmin: supabaseAdmin([held, free]),
          }),
          new Promise<"waited">((resolve) => {
            setTimeout(() => resolve("waited"), 4000);
          }),
        ]);

        expect(result).not.toBe("waited");

        if (result === "waited") {
          throw new Error("Notification claim waited");
        }

        const run = result;
        expect(run.records.map((record) => record.id)).toEqual([free]);
        expect(run.failed).toEqual([]);
        expect(run.skipped).toBe(1);

        await holder.query("ROLLBACK");
        const [later] = await claimDue([held]);
        expect(later?.id).toBe(held);
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("late item 8: a direct expiry of a record that is absent or of another organization is refused with 42501 even when the mutex wait runs out, and a record of the entered organization still answers busy", async () => {
      const w = await org("Mutex held");
      const other = await org("Mutex other");
      const mutex = new Client({ connectionString: ADMIN_URL });
      await mutex.connect();

      try {
        const own = await laneRecord(db, w.tenant, ENDED);
        const foreign = await laneRecord(db, other.tenant, ENDED);
        await mutex.query("BEGIN");
        await mutex.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('eve_retention:record_hold_expiry', 0))",
        );

        const expire = (id: string) =>
          asRole(
            db,
            "service_role",
            "SELECT tenant_guard.expire_eve_notification_record($1, $2) AS res",
            [w.tenant, id],
          );

        for (const id of [randomUUID(), foreign]) {
          const answer = await expire(id);
          expect({ id, code: answer.error?.code }).toEqual({
            id,
            code: "42501",
          });
        }

        expect((await expire(own)).rows[0]?.res).toMatchObject({
          tenant_id: w.tenant,
          expired: false,
          busy: true,
        });
        await expect(laneRow(db, own)).resolves.toBeDefined();
        await expect(laneRow(db, foreign)).resolves.toBeDefined();
      } finally {
        await mutex.query("ROLLBACK").catch(() => undefined);
        await mutex.end();
        await pauseLaneOrgs(db, [w, other]);
      }
    });

    it("late item 9: a completion reported as retryable_failed leaves the next attempt later than the database's clock even when the caller sends no delay", async () => {
      const w = await org("Retry floor");

      try {
        const id = await laneRecord(db, w.tenant, { nextIn: -600 });
        const [claimed] = await claimDue([id]);
        await completeEveNotificationAttempt({
          providerResponseClass: "transient_provider_error",
          record: requireClaim(claimed),
          status: "retryable_failed",
          supabaseAdmin: supabaseAdmin(),
        });

        const lag = Number(
          readRow(
            (
              await db.query(
                "SELECT extract(epoch FROM next_attempt_at - clock_timestamp()) AS s FROM public.eve_notification_records WHERE id = $1",
                [id],
              )
            ).rows[0],
          ).s,
        );

        expect(lag).toBeGreaterThan(0);
        await expect(laneRow(db, id)).resolves.toMatchObject({
          status: "retryable_failed",
          attempt_count: 1,
        });
      } finally {
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("late item 7: a completion or deferral refused because the record names another organization leaves the record and its attempts unchanged, and the true record still reports", async () => {
      const w = await org("Report owner");
      const other = await org("Report other");

      try {
        const id = await laneRecord(db, w.tenant);
        const [claimed] = await claimDue([id]);
        const before = await laneRow(db, id);
        const named = { ...requireClaim(claimed), tenantId: other.tenant };

        await expect(
          completeEveNotificationAttempt({
            providerResponseClass: "accepted",
            record: named,
            status: "delivered",
            supabaseAdmin: supabaseAdmin(),
          }),
        ).rejects.toThrow("organization");
        await expect(
          deferEveNotificationAttempt({
            delaySeconds: 600,
            providerResponseClass: "rate_limited",
            record: named,
            supabaseAdmin: supabaseAdmin(),
          }),
        ).rejects.toThrow("organization");
        await expect(laneRow(db, id)).resolves.toEqual(before);
        expect(before).toMatchObject({
          status: "sending",
          attempt_count: 0,
          lease_token: requireClaim(claimed).leaseToken,
        });
        await expect(laneAttempts(db, id)).resolves.toEqual([]);

        await completeEveNotificationAttempt({
          providerResponseClass: "accepted",
          record: requireClaim(claimed),
          status: "delivered",
          supabaseAdmin: supabaseAdmin(),
        });
        await expect(laneAttempts(db, id)).resolves.toEqual([
          { tenant_id: w.tenant, attempt_number: 1, status: "delivered" },
        ]);
      } finally {
        await pauseLaneOrgs(db, [w, other]);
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
        await expect(laneRow(db, id)).resolves.toBeUndefined();
        await expect(claimDue([id])).resolves.toEqual([]);
        await expect(
          claimEveNotificationRecord({
            notificationId: id,
            supabaseAdmin: supabaseAdmin(),
          }),
        ).resolves.toBeNull();
      } finally {
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("two workers at once claim disjoint sets", async () => {
      const w = await org("Two workers");

      try {
        const mine: string[] = [];

        for (let i = 0; i < 20; i += 1) {
          mine.push(await laneRecord(db, w.tenant, { nextIn: -60 - i }));
        }

        const [one, two] = await Promise.all([claimDue(mine), claimDue(mine)]);
        const oneIds = one.map((r) => r.id);
        const twoIds = two.map((r) => r.id);
        expect(oneIds.filter((id) => twoIds.includes(id))).toEqual([]);
        expect([...oneIds, ...twoIds].sort()).toEqual([...mine].sort());
      } finally {
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("item 2: two expiry runs over one record: the second, which meets the record locked by the first, ends without an error, and the record leaves one lifecycle row (late item 12: the second run must attempt that record while the first transaction is open)", async () => {
      const w = await org("Two expiries");
      const holder = new Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        const id = await laneRecord(db, w.tenant, ENDED);
        await holder.query("BEGIN");
        await holder.query("SET LOCAL ROLE service_role");
        expect(
          readRow(
            (
              await holder.query(
                "SELECT public.expire_eve_notification_record($1) AS res",
                [id],
              )
            ).rows[0],
          ).res,
        ).toEqual({ tenant_id: w.tenant, notification_id: id, expired: true });
        let settled = false;

        const second = expireEveNotificationRecords({
          limit: 1000,
          supabaseAdmin: supabaseAdmin(
            [id],
            "expired_eve_notification_records",
          ),
        }).finally(() => {
          settled = true;
        });

        await expect(
          untilLockWait(db, "expire_eve_notification_record", () => settled),
        ).resolves.toBe(true);
        expect(settled).toBe(false);
        await holder.query("COMMIT");

        const run = await second;
        expect(run).toMatchObject({
          listed: 1,
          expired: 0,
          failed: 0,
          skipped: 1,
        });
        await expect(laneRow(db, id)).resolves.toBeUndefined();
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.eve_retention_lifecycle_events WHERE target_id = $1",
                  [id],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(1);
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("item 2: an expiry between a worker's list and its claim: the claim of the record being expired answers busy at once without an error, the record claimed before it is returned leased, and the expired record is gone after the expiry commits", async () => {
      const w = await org("Expired between");
      const holder = new Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        const kept = await laneRecord(db, w.tenant, { nextIn: -120 });

        const gone = await laneRecord(db, w.tenant, {
          nextIn: -60,
          createdIn: -3 * 86_400,
          retentionIn: -86_400,
        });

        await holder.query("BEGIN");
        await holder.query("SET LOCAL ROLE service_role");
        await holder.query(
          "SELECT public.expire_eve_notification_record($1) AS res",
          [gone],
        );

        const result = await Promise.race([
          claimDueEveNotificationRecords({
            limit: 50,
            supabaseAdmin: supabaseAdmin([kept, gone]),
          }),
          new Promise<"waited">((resolve) => {
            setTimeout(() => resolve("waited"), 4000);
          }),
        ]);

        expect(result).not.toBe("waited");
        await holder.query("COMMIT");

        if (result === "waited") {
          throw new Error("Notification claim waited");
        }

        const run = result;
        expect(run.records.map((record) => record.id)).toEqual([kept]);
        expect(run.failed).toEqual([]);
        expect(run.skipped).toBe(1);
        await expect(laneRow(db, kept)).resolves.toMatchObject({
          status: "sending",
          lease_token: readRow(run.records[0]).leaseToken,
        });
        await expect(laneRow(db, gone)).resolves.toBeUndefined();
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("item 6: one organization cannot hold up another: the due list takes each organization's oldest record first, then each one's second, so a page one organization's backlog would fill still holds the other's record", async () => {
      const a = await org("Backlog due");
      const b = await org("Waiting due");

      try {
        const backlog: string[] = [];

        for (let i = 0; i < 101; i += 1) {
          backlog.push(
            await laneRecord(db, a.tenant, {
              nextIn: -7200 + i,
              createdIn: -7300 + i,
            }),
          );
        }

        const waiting = await laneRecord(db, b.tenant, { nextIn: -30 });

        const { data, error } = await supabaseAdmin().rpc(
          "due_eve_notification_records",
          { p_limit: 100 },
        );

        expect(error).toBeNull();
        const ids = notificationIds(data);
        expect(ids).toHaveLength(100);
        expect(ids).toContain(waiting);
        expect(ids).toContain(backlog[0]);
        expect(ids).toContain(backlog[1]);
        expect(ids.indexOf(readText(backlog[0]))).toBeLessThan(
          ids.indexOf(readText(backlog[1])),
        );
        expect(ids.indexOf(waiting)).toBeLessThan(
          ids.indexOf(readText(backlog[1])),
        );
      } finally {
        await pauseLaneOrgs(db, [a, b]);
      }
    });

    it("item 6: the expired list takes each organization's oldest record first, then each one's second, so a page one organization's backlog would fill still holds the other's record", async () => {
      const a = await org("Backlog expired");
      const b = await org("Waiting expired");

      try {
        const backlog: string[] = [];

        for (let i = 0; i < 2001; i += 1) {
          backlog.push(
            await laneRecord(db, a.tenant, {
              ...ENDED,
              retentionIn: -2 * 86_400 + i,
            }),
          );
        }

        const waiting = await laneRecord(db, b.tenant, {
          ...ENDED,
          retentionIn: -60,
        });

        const { data, error } = await supabaseAdmin().rpc(
          "expired_eve_notification_records",
          { p_limit: 2000 },
        );

        expect(error).toBeNull();
        const ids = notificationIds(data);
        expect(ids).toHaveLength(2000);
        expect(ids).toContain(waiting);
        expect(ids).toContain(backlog[0]);
        expect(ids).toContain(backlog[1]);
        expect(ids.indexOf(readText(backlog[0]))).toBeLessThan(
          ids.indexOf(readText(backlog[1])),
        );
        expect(ids.indexOf(waiting)).toBeLessThan(
          ids.indexOf(readText(backlog[1])),
        );
      } finally {
        await db.query(
          "DELETE FROM public.eve_notification_records WHERE tenant_id = ANY($1::uuid[])",
          [[a.tenant, b.tenant]],
        );
        await pauseLaneOrgs(db, [a, b]);
      }
    });

    it("item 8: expiry and a new hold cannot cross: a category hold that commits while an expiry waits on the hold's lock protects the record (D-18, AL-2910 under ADR-0241:23: the administrator who sets the hold is a verified operator on an aal2 session)", async () => {
      const w = await org("Hold while expiring");
      const admin = await laneAdmin(db, w, "Hold");
      const who = await laneOperatorCaller(db, w.tenant, admin.profile);
      const ctx = await humanContext(db, who);
      const holder = new Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        const id = await laneRecord(db, w.tenant, ENDED);
        await holder.query("BEGIN");
        await asHumanInTx(
          holder,
          ctx,
          `SELECT public.set_eve_retention_hold('legal', 'category',
             'notification_record', 'Kept while expiring')`,
        );
        let settled = false;

        const expiring = Promise.resolve(
          supabaseAdmin().rpc("expire_eve_notification_record", {
            p_notification_id: id,
          }),
        ).finally(() => {
          settled = true;
        });

        await expect(
          untilLockWait(db, "expire_eve_notification_record", () => settled),
        ).resolves.toBe(true);
        await holder.query("COMMIT");

        const answer = await expiring;
        expect(answer.error).toBeNull();
        expect(answer.data).toMatchObject({
          tenant_id: w.tenant,
          notification_id: id,
          expired: false,
        });
        await expect(laneRow(db, id)).resolves.toBeDefined();
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.eve_retention_lifecycle_events WHERE target_id = $1",
                  [id],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
        await endSessions(db, who);
        await pauseLaneOrgs(db, [w]);
      }
    });

    it("item 11: an expiry never waits on another transaction's row lock: a record another session holds is answered busy at once, left as it was, and listed again", async () => {
      const w = await org("Held row");
      const holder = new Client({ connectionString: ADMIN_URL });
      await holder.connect();

      try {
        const id = await laneRecord(db, w.tenant, ENDED);
        await holder.query("BEGIN");
        await holder.query(
          "SELECT 1 FROM public.eve_notification_records WHERE id = $1 FOR UPDATE",
          [id],
        );

        const answer = await Promise.race([
          Promise.resolve(
            supabaseAdmin().rpc("expire_eve_notification_record", {
              p_notification_id: id,
            }),
          ),
          new Promise<"waited">((resolve) => {
            setTimeout(() => resolve("waited"), 4000);
          }),
        ]);

        expect(answer).not.toBe("waited");
        expect(answer).toMatchObject({
          error: null,
          data: {
            tenant_id: w.tenant,
            notification_id: id,
            expired: false,
            busy: true,
          },
        });
        await holder.query("ROLLBACK");

        await expect(laneRow(db, id)).resolves.toBeDefined();

        const { data } = await supabaseAdmin().rpc(
          "expired_eve_notification_records",
          { p_limit: 2000 },
        );

        expect(notificationIds(data)).toContain(id);
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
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

        await expect(laneRow(db, aHeld)).resolves.toBeDefined();
        await expect(laneAttempts(db, aHeld)).resolves.toHaveLength(1);
        await expect(laneRow(db, aLive)).resolves.toBeDefined();
        await expect(laneRow(db, bEnded)).resolves.toBeUndefined();
        await expect(laneRow(db, bCleared)).resolves.toBeUndefined();
        await expect(laneRow(db, bLive)).resolves.toBeDefined();
        await expect(laneRow(db, cEnded)).resolves.toBeUndefined();
        await expect(laneAttempts(db, cEnded)).resolves.toEqual([]);
        expect(run.expired).toBeGreaterThanOrEqual(3);
        expect(run.remaining).toBe(false);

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

        const timestamp: unknown = expect.any(String);
        expect(lifecycle).toEqual(
          expected.map(({ tenant, id }) => ({
            tenant_id: tenant,
            target_type: "notification_record",
            target_id: id,
            detail: {
              retentionCategory: "notification_record",
              recordCreatedAt: timestamp,
              retentionExpiresAt: timestamp,
            },
          })),
        );
      } finally {
        await pauseLaneOrgs(db, [a, b, c]);
      }
    });

    it("item 7: a run whose page is smaller than what has expired says records remain, and a run that reaches them all says none remain", async () => {
      const w = await org("Remaining");

      try {
        const mine: string[] = [];

        for (let i = 0; i < 3; i += 1) {
          mine.push(
            await laneRecord(db, w.tenant, {
              ...ENDED,
              retentionIn: -86_400 - i,
            }),
          );
        }

        const cut = await expireEveNotificationRecords({
          limit: 2,
          supabaseAdmin: supabaseAdmin(),
        });

        expect(cut).toMatchObject({ listed: 2, remaining: true });

        const all = await expireEveNotificationRecords({
          limit: 500,
          supabaseAdmin: supabaseAdmin(),
        });

        expect(all.remaining).toBe(false);

        for (const id of mine) {
          await expect(laneRow(db, id)).resolves.toBeUndefined();
        }
      } finally {
        await pauseLaneOrgs(db, [w]);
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
          budgetMs: 1000,
          now: () => (ticks++ < 3 ? 0 : 1000),
        });

        expect(run.listed).toBeGreaterThanOrEqual(5);
        expect(run.expired).toBe(2);
        expect(run.remaining).toBe(true);
        const gone = [];
        const expired = [];
        const retained = [];

        for (const id of mine) {
          const row = await laneRow(db, id);
          const attempts = await laneAttempts(db, id);

          if (row) {
            retained.push(attempts);
          } else {
            expired.push(attempts);
            gone.push(id);
          }
        }

        for (const attempts of retained) {
          expect(attempts).toHaveLength(1);
        }

        for (const attempts of expired) {
          expect(attempts).toEqual([]);
        }

        expect(gone).toEqual(mine.slice(0, 2));

        const lifecycle = (
          await db.query(
            "SELECT target_id FROM public.eve_retention_lifecycle_events WHERE action = 'records.expired' AND tenant_id = $1 ORDER BY target_id",
            [w.tenant],
          )
        ).rows.map((row) => readRow(row).target_id);

        expect(lifecycle).toEqual([...gone].sort());
      } finally {
        await pauseLaneOrgs(db, [w]);
      }
    });
  },
);
