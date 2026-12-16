import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  claim,
  expireLease,
  GUARD_TEST_REVOKES,
  guardIntake,
  IN_MIGRATE_JOB,
  makeDue,
  paymentIntent,
  removeTwoTenants,
  report,
  role,
  rowOf,
  seedTwoTenants,
  windowEndsIn,
} from "./wp8a-p2r1a-harness";
import type { Fixture } from "./wp8a-p2r1a-harness";
import { readCommand, readInteger, readRow } from "./postgres-result";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const notPerformed = (delay = 30) => ({
  result: "not_performed",
  retry_delay_seconds: delay,
});

const succeeded = (object = paymentIntent()) => ({
  result: "succeeded",
  provider_object_id: object,
});

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8a part 2 R1a: the provider-request machine, two committed sessions (real stack; the races commit and remove their own tenants)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const sessions: Client[] = [];
    beforeAll(() => db.connect());

    afterAll(async () => {
      for (const s of sessions) {
        await s.end().catch(() => {});
      }

      await db.end();
    });

    async function openSession() {
      const s = new Client({ connectionString: ADMIN_URL });
      s.on("error", () => {});
      await s.connect();
      sessions.push(s);

      return s;
    }

    async function releaseSessionsThenRemove(fx: Fixture) {
      const open = sessions.splice(0);
      await Promise.all(open.map((s) => s.end().catch(() => {})));
      await db.query("ROLLBACK").catch(() => {});
      await removeTwoTenants(db, fx);
    }

    async function committed<T>(fn: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        const out = await fn();
        await role(db, null);

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query("COMMIT");

        return out;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function asService(s: Client, sql: string, params: unknown[]) {
      await s.query("SET LOCAL ROLE service_role");

      return readCommand((await s.query(sql, params)).rows[0]);
    }

    async function race<A, B>(
      first: (s: Client) => Promise<A>,
      second: (s: Client) => Promise<B>,
    ) {
      const [s1, s2, watcher] = [
        await openSession(),
        await openSession(),
        await openSession(),
      ];

      const pid2 = readInteger(
        readRow((await s2.query("SELECT pg_backend_pid() AS pid")).rows[0]).pid,
      );

      await s1.query("BEGIN");
      const out1 = await first(s1);
      await s2.query("BEGIN");

      type Settlement = { value: B } | { error: unknown };

      let early: Settlement | undefined;

      async function observe(): Promise<Settlement> {
        try {
          return { value: await second(s2) };
        } catch (error) {
          return { error };
        }
      }

      const pending = observe().then((settled) => {
        early = settled;

        return settled;
      });

      for (let i = 0; i < 200; i += 1) {
        const settledEarly = early;

        if (settledEarly !== undefined) {
          if ("error" in settledEarly) {
            throw settledEarly.error;
          }

          throw new Error(
            "the second session finished before it waited on the row lock",
          );
        }

        const r = await watcher.query<{ wait_event_type: string | null }>(
          "SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1",
          [pid2],
        );

        if (r.rows[0]?.wait_event_type === "Lock") {
          break;
        }

        if (i === 199) {
          throw new Error("the second session never waited on the row lock");
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 50);
        });
      }

      await s1.query("COMMIT");
      const settled = await pending;

      if ("error" in settled) {
        throw settled.error;
      }

      const out2 = settled.value;
      await s2.query("COMMIT");

      return [out1, out2] as const;
    }

    const claimIn =
      (operationId: string, lease = 300) =>
      (s: Client) =>
        asService(s, "SELECT public.claim_provider_operation($1, $2) AS r", [
          operationId,
          lease,
        ]);

    const reportIn =
      (
        operationId: string,
        n: number,
        result: ReturnType<typeof notPerformed>,
      ) =>
      (s: Client) =>
        asService(
          s,
          "SELECT public.record_provider_operation_result($1, $2, $3::jsonb) AS r",
          [operationId, n, JSON.stringify(result)],
        );

    async function committedState(fx: Fixture) {
      await role(db, null);

      const count = async (sql: string) =>
        readInteger(readRow((await db.query(sql, [fx.A.tenant])).rows[0]).n);

      return {
        tasks: await count(
          "SELECT count(*)::int AS n FROM public.mission_control_tasks WHERE tenant_id = $1",
        ),
        links: await count(
          "SELECT count(*)::int AS n FROM public.mission_control_task_links WHERE tenant_id = $1",
        ),
        cases: await count(
          "SELECT count(*)::int AS n FROM public.payment_repair_cases WHERE tenant_id = $1",
        ),
      };
    }

    it("T6 (bot round): race() stops at once when the second session finishes before it waits on the lock: an early rejection fails with its own SQL error, an early success fails explicitly", async () => {
      const quick = async (s: Client) =>
        readInteger(readRow((await s.query("SELECT 1 AS r")).rows[0]).r);

      const started = Date.now();

      try {
        const rejected = await race(quick, async (s) =>
          readInteger(readRow((await s.query("SELECT 1 / 0 AS r")).rows[0]).r),
        )
          .then(() => "no error")
          .catch((error: unknown) => readRow(error).code);

        expect(rejected).toBe("22012");

        const succeededEarly = await race(quick, quick)
          .then(() => "no error")
          .catch((error: unknown) => readRow(error).message);

        expect(succeededEarly).toBe(
          "the second session finished before it waited on the row lock",
        );
        expect(Date.now() - started).toBeLessThan(5000);
      } finally {
        const open = sessions.splice(0);
        await Promise.all(open.map((s) => s.end().catch(() => {})));
      }
    });

    it("D20: money idempotency across two committed sessions: two claims (one held); two claims past the window on a known retry_wait row (one dead_letter, one closed); a report-path dead-letter racing a claim; two claims parking an expired sending row (one case, one task, one link) (D-18, AL-2681 R2a: the committed test grants are revoked by column and by the new lines table, never by a table REVOKE on the outbox, which would strip R2a's column INSERT; the guard keeps its column INSERT of request_params and R2a's EXECUTE on normalize_currency_code)", async () => {
      await db.query("BEGIN");
      const fx = await seedTwoTenants(db);
      await db.query("COMMIT");

      try {
        const [held, deadOnClaim, deadOnReport, parkTwice] = await committed(
          async () => {
            const a = await guardIntake(db, fx.A);
            const b = await guardIntake(db, fx.A);
            const c = await guardIntake(db, fx.A, { maxAttempts: 1 });
            const d = await guardIntake(db, fx.A, { maxAttempts: 1 });

            return [a, b, c, d];
          },
        );

        for (const i of [deadOnClaim, deadOnReport, parkTwice]) {
          await db.query("BEGIN");
          await claim(db, i.operationId);
          await db.query("COMMIT");
        }

        await db.query("BEGIN");
        await report(db, deadOnClaim.operationId, 1, notPerformed());
        await makeDue(db, deadOnClaim.operationId);
        await windowEndsIn(db, deadOnClaim.operationId, 60);
        await expireLease(db, parkTwice.operationId);
        await db.query("COMMIT");

        const [c1, c2] = await race(
          claimIn(held.operationId),
          claimIn(held.operationId),
        );

        expect([c1.outcome, c2.outcome, c2.attempt]).toEqual([
          "claimed",
          "held",
          1,
        ]);

        const before = await committedState(fx);

        const [d1, d2] = await race(
          claimIn(deadOnClaim.operationId),
          claimIn(deadOnClaim.operationId),
        );

        expect([d1.outcome, d2.outcome, d2.status]).toEqual([
          "dead_letter",
          "closed",
          "dead_letter",
        ]);
        const afterDead = await committedState(fx);
        expect(afterDead).toEqual({
          ...before,
          tasks: before.tasks + 1,
          links: before.links + 1,
        });

        const [e1, e2] = await race(
          reportIn(deadOnReport.operationId, 1, notPerformed()),
          claimIn(deadOnReport.operationId),
        );

        expect([e1.outcome, e2.outcome, e2.status]).toEqual([
          "dead_letter",
          "closed",
          "dead_letter",
        ]);
        const afterReport = await committedState(fx);
        expect(afterReport).toEqual({
          ...afterDead,
          tasks: afterDead.tasks + 1,
          links: afterDead.links + 1,
        });

        const [p1, p2] = await race(
          claimIn(parkTwice.operationId),
          claimIn(parkTwice.operationId),
        );

        expect([p1.outcome, p2.outcome, p2.case_id]).toEqual([
          "parked",
          "parked",
          p1.case_id,
        ]);
        await expect(committedState(fx)).resolves.toEqual({
          tasks: afterReport.tasks + 1,
          links: afterReport.links + 1,
          cases: afterReport.cases + 1,
        });
        await role(db, null);

        const grants = readRow(
          (
            await db.query(
              `SELECT has_table_privilege('tenant_guard', 'public.donations', 'INSERT') AS donations,
                    has_table_privilege('tenant_guard', 'public.donation_intake_lines', 'INSERT') AS lines,
                    has_table_privilege('tenant_guard', 'public.donation_saga_outbox', 'INSERT') AS outbox,
                    has_column_privilege('tenant_guard', 'public.donation_saga_outbox', 'max_attempts', 'INSERT') AS max_attempts,
                    has_column_privilege('tenant_guard', 'public.donation_saga_outbox', 'request_params', 'INSERT') AS request_params,
                    has_function_privilege('tenant_guard', 'public.normalize_currency_code(text)', 'EXECUTE') AS normalize`,
            )
          ).rows[0],
        );

        expect(grants).toEqual({
          donations: false,
          lines: false,
          outbox: false,
          max_attempts: false,
          request_params: true,
          normalize: true,
        });
      } finally {
        await releaseSessionsThenRemove(fx);
      }
    });

    const intakeRow = async (donationId: string) => {
      await role(db, null);

      return must(
        (
          await db.query<{
            ctid: string;
            stripe_payment_intent_id: string | null;
            updated_at: Date | null;
          }>(
            "SELECT ctid::text AS ctid, stripe_payment_intent_id, updated_at FROM public.donations WHERE id = $1",
            [donationId],
          )
        ).rows[0],
      );
    };

    it("F2: the report locks the intake row after the request row: while another session holds the intake, the report waits (55P03 under a short lock_timeout); when that session commits another payment reference, the report is 23514 intake_names_another_object", async () => {
      await db.query("BEGIN");
      const fx = await seedTwoTenants(db);
      await db.query("COMMIT");
      let holder: Client | undefined;

      try {
        const intake = await committed(() => guardIntake(db, fx.A));
        await db.query("BEGIN");
        await claim(db, intake.operationId, 900);
        await db.query("COMMIT");

        const [opened, reporter, watcher] = [
          await openSession(),
          await openSession(),
          await openSession(),
        ];

        holder = opened;
        await holder.query("BEGIN");
        await holder.query(
          "SELECT id FROM public.donations WHERE id = $1 FOR NO KEY UPDATE",
          [intake.donationId],
        );
        const object = paymentIntent();

        const call =
          "SELECT public.record_provider_operation_result($1, 1, $2::jsonb) AS r";

        await reporter.query("BEGIN");
        await reporter.query("SET LOCAL lock_timeout = '300ms'");
        await reporter.query("SET LOCAL ROLE service_role");

        const timedOut = await reporter
          .query(call, [intake.operationId, JSON.stringify(succeeded(object))])
          .then(() => "no error")
          .catch((error: unknown) => readRow(error).code);

        await reporter.query("ROLLBACK");
        expect(timedOut).toBe("55P03");

        const pid = readInteger(
          readRow(
            (await reporter.query("SELECT pg_backend_pid() AS pid")).rows[0],
          ).pid,
        );

        await reporter.query("BEGIN");
        await reporter.query("SET LOCAL ROLE service_role");

        const reportWhileLocked = async () => {
          try {
            await reporter.query(call, [
              intake.operationId,
              JSON.stringify(succeeded(object)),
            ]);

            return "no error";
          } catch (error) {
            const { code, message } = readRow(error);

            return `${String(code)} ${String(message)}`;
          }
        };

        const pending = reportWhileLocked();

        for (let i = 0; i < 200; i += 1) {
          const r = await watcher.query<{ wait_event_type: string | null }>(
            "SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1",
            [pid],
          );

          if (r.rows[0]?.wait_event_type === "Lock") {
            break;
          }

          if (i === 199) {
            throw new Error("the report never waited on the intake");
          }

          await new Promise((resolve) => {
            setTimeout(resolve, 50);
          });
        }

        const requestRowLock = await watcher
          .query(
            "SELECT id FROM public.donation_saga_outbox WHERE id = $1 FOR UPDATE NOWAIT",
            [intake.operationId],
          )
          .then(() => "no error")
          .catch((error: unknown) => readRow(error).code);

        expect(requestRowLock).toBe("55P03");
        const other = paymentIntent();
        await holder.query(
          "UPDATE public.donations SET stripe_payment_intent_id = $2 WHERE id = $1",
          [intake.donationId, other],
        );
        await holder.query("COMMIT");
        await expect(pending).resolves.toBe(
          "23514 intake_names_another_object",
        );
        await reporter.query("ROLLBACK");
        await role(db, null);
        expect(
          (await intakeRow(intake.donationId)).stripe_payment_intent_id,
        ).toBe(other);
        expect((await rowOf(db, intake.operationId)).status).toBe("sending");
      } finally {
        await holder?.query("ROLLBACK").catch(() => {});
        await releaseSessionsThenRemove(fx);
      }
    });
  },
);
