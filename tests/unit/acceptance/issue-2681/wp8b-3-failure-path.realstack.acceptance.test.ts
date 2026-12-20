import { z } from "zod";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { createProviderSession } from "../shared/provider-session";
import {
  ADMIN_URL,
  GUARD_TEST_REVOKES,
  IN_MIGRATE_JOB,
  asCaller,
  giftIntake,
  giftOf,
  holdsOf,
  launch,
  outcomeOf,
  pay,
  pidOf,
  removeTwoTenants,
  replica,
  role,
  said,
  seedTwoTenants,
  staff,
} from "./wp8a-rest2a-harness";
import type { Fixture, Staff } from "./wp8a-rest2a-harness";
import {
  readBoolean,
  readCommand,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const TAX_ID = "99-0011223";
const AUTO_POST = "SELECT public.auto_post_staged_gift($1::uuid) AS r";
const PAUSE_KEY = 2_681_031;
const DEADLINE_MS = 500;
const LOCK_BOUND_MS = 3000;
const STALL_MS = 8000;
const WAIT_MS = 10_000;
const STATEMENT_MS = 15_000;

const SESSION = {
  connectionString: ADMIN_URL,
  statement_timeout: STATEMENT_MS,
};

const FAULT = [
  "DROP SCHEMA IF EXISTS p1_pause CASCADE",
  "CREATE SCHEMA p1_pause",
  `CREATE FUNCTION p1_pause.fail_receipt_fact()
   RETURNS trigger
   LANGUAGE plpgsql
   SECURITY DEFINER
   SET search_path = ''
   AS $$
   BEGIN
     IF EXISTS (
       SELECT 1
         FROM public.posted_gifts AS p
        WHERE p.id = NEW.posted_gift_id
          AND p.staged_gift_id::TEXT = pg_catalog.current_setting('p1_pause.gift', true)
     ) THEN
       IF pg_catalog.current_setting('p1_pause.wait', true) = 'on' THEN
         PERFORM pg_catalog.pg_advisory_xact_lock_shared(${PAUSE_KEY});
       END IF;
       RAISE EXCEPTION 'injected posting failure'
         USING ERRCODE = pg_catalog.current_setting('p1_pause.sqlstate', true);
     END IF;
     RETURN NEW;
   END;
   $$`,
  `CREATE TRIGGER p1_pause_fail_receipt_fact
     BEFORE INSERT ON public.gift_receipt_facts
     FOR EACH ROW EXECUTE FUNCTION p1_pause.fail_receipt_fact()`,
  `CREATE FUNCTION p1_pause.waiting(
     p_pid INTEGER,
     p_holder INTEGER,
     p_advisory BIGINT,
     p_relation TEXT,
     p_ms INTEGER
   )
   RETURNS BOOLEAN
   LANGUAGE plpgsql
   SET search_path = ''
   AS $$
   DECLARE
     v_until TIMESTAMPTZ := pg_catalog.clock_timestamp() + p_ms * INTERVAL '1 millisecond';
   BEGIN
     LOOP
       IF p_holder = ANY (pg_catalog.pg_blocking_pids(p_pid)) AND EXISTS (
         SELECT 1
           FROM pg_catalog.pg_locks AS l
          WHERE l.pid = p_pid
            AND NOT l.granted
            AND CASE
                  WHEN p_advisory IS NOT NULL
                    THEN l.locktype = 'advisory' AND l.objid = p_advisory::OID
                  WHEN p_relation IS NOT NULL
                    THEN l.locktype = 'relation' AND l.relation = pg_catalog.to_regclass(p_relation)
                  ELSE l.locktype IN ('transactionid', 'tuple')
                END
       ) THEN
         RETURN true;
       END IF;
       IF pg_catalog.clock_timestamp() >= v_until THEN
         RETURN false;
       END IF;
       PERFORM pg_catalog.pg_sleep(0.005);
     END LOOP;
   END;
   $$`,
  `CREATE FUNCTION p1_pause.wait_started(p_pid INTEGER, p_after DOUBLE PRECISION, p_ms INTEGER)
   RETURNS DOUBLE PRECISION
   LANGUAGE plpgsql
   SET search_path = ''
   AS $$
   DECLARE
     v_until TIMESTAMPTZ := pg_catalog.clock_timestamp() + p_ms * INTERVAL '1 millisecond';
     v_started DOUBLE PRECISION;
   BEGIN
     LOOP
       SELECT (EXTRACT(EPOCH FROM l.waitstart) * 1000)::DOUBLE PRECISION
         INTO v_started
         FROM pg_catalog.pg_locks AS l
        WHERE l.pid = p_pid
          AND NOT l.granted
          AND l.waitstart IS NOT NULL
        ORDER BY l.waitstart DESC
        LIMIT 1;
       IF v_started > p_after THEN
         RETURN v_started;
       END IF;
       IF pg_catalog.clock_timestamp() >= v_until THEN
         RETURN NULL;
       END IF;
       PERFORM pg_catalog.pg_sleep(0.005);
     END LOOP;
   END;
   $$`,
  `CREATE FUNCTION p1_pause.ask_nowait(p_sql TEXT, p_id UUID)
   RETURNS TEXT
   LANGUAGE plpgsql
   SET search_path = ''
   AS $$
   BEGIN
     EXECUTE p_sql USING p_id;
     RETURN 'granted';
   EXCEPTION
     WHEN lock_not_available THEN
       RETURN SQLSTATE || ' ' || SQLERRM;
   END;
   $$`,
  `CREATE FUNCTION p1_pause.take(p_relation TEXT, p_sql TEXT, p_id UUID)
   RETURNS VOID
   LANGUAGE plpgsql
   AS $$
   BEGIN
     EXECUTE pg_catalog.format('LOCK TABLE %s IN EXCLUSIVE MODE', p_relation);
     EXECUTE p_sql USING p_id;
   END;
   $$`,
];

type World = {
  fx: Fixture;
  financeA: Staff;
  id: string;
  donation: string;
  w: Client;
  s: Client;
};

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 3, P1 fixes F2 and F3: after a failed automatic post the worker takes approval's locks before it counts when the failure leads to a hold, respects an organization suspended meanwhile, bounds its own lock waits after a caught cancel, and never writes an auto_post_failed hold a second time (real stack, committed sessions)",
  () => {
    const db = new Client(SESSION);
    let dbPid = 0;

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in the failure path test");
      });
      await db.connect();
      dbPid = await pidOf(db);
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function committedGift(
      amount: number,
      onBeforeGiftLookup?: (donationId: string) => Promise<void>,
    ) {
      await db.query("BEGIN");
      const fx = await seedTwoTenants(db);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = $2 WHERE id = $1",
        [fx.A.entity, TAX_ID],
      );
      const adminA = await staff(db, fx.A, "admin");
      const financeA = await staff(db, fx.A, "finance");
      outcomeOf(
        await asCaller(
          db,
          adminA,
          "SELECT public.set_auto_posting_enabled($1, true, $2) AS r",
          [adminA.tenant, "Clean online gifts post themselves"],
        ),
      );
      const intake = await giftIntake(db, fx.A, { lines: [{ amount }] });
      await pay(db, intake);
      await role(db, null);

      for (const statement of GUARD_TEST_REVOKES) {
        await db.query(statement);
      }

      await onBeforeGiftLookup?.(intake.donationId);

      const parsedId = z
        .string()
        .safeParse((await giftOf(db, intake.donationId))?.id);

      if (!parsedId.success) {
        throw new Error("Fixture did not stage a gift");
      }

      await db.query("COMMIT");

      return {
        fx,
        financeA,
        id: parsedId.data,
        donation: readText(intake.donationId),
      };
    }

    type Lock = { advisory: number } | { table: string } | { row: true };

    async function waitUntilWaiting(
      wait: string,
      pid: number,
      holder: number,
      lock: Lock,
      ms = WAIT_MS,
    ) {
      const waiting = readBoolean(
        readRow(
          (
            await db.query(
              "SELECT p1_pause.waiting($1, $2, $3, $4, $5) AS waiting",
              [
                pid,
                holder,
                "advisory" in lock ? lock.advisory : null,
                "table" in lock ? lock.table : null,
                ms,
              ],
            )
          ).rows[0],
        ).waiting,
      );

      if (!waiting) {
        throw new Error(
          `${wait}: pid ${pid} was not waiting on pid ${holder} within ${ms} ms`,
        );
      }
    }

    async function settlesWithin(work: Promise<unknown>, ms: number) {
      let timer: ReturnType<typeof setTimeout> | undefined;

      const settled = await Promise.race([
        Promise.allSettled([work]).then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), ms);
        }),
      ]);

      clearTimeout(timer);

      return settled;
    }

    function isOperation<T>(
      work: Promise<T> | (() => Promise<T>),
    ): work is () => Promise<T> {
      return typeof work === "function";
    }

    async function within<T>(
      wait: string,
      work: Promise<T> | (() => Promise<T>),
      ms = WAIT_MS,
    ): Promise<T> {
      const pending = isOperation(work) ? work() : work;

      if (!(await settlesWithin(pending, ms))) {
        await pending.catch(() => undefined);
        throw new Error(`${wait}: no answer within ${ms} ms`);
      }

      return await pending;
    }

    async function holdPause() {
      const held = readBoolean(
        readRow(
          (
            await db.query("SELECT pg_try_advisory_lock($1) AS held", [
              PAUSE_KEY,
            ])
          ).rows[0],
        ).held,
      );

      if (!held) {
        throw new Error(
          `the pause key ${PAUSE_KEY} is held by another session`,
        );
      }
    }

    async function releasePause() {
      const released = readBoolean(
        readRow(
          (
            await db.query("SELECT pg_advisory_unlock($1) AS released", [
              PAUSE_KEY,
            ])
          ).rows[0],
        ).released,
      );

      if (!released) {
        throw new Error(
          "the pause was released by a session that does not hold it",
        );
      }
    }

    async function closeWorkers(workers: Client[], pids: number[]) {
      const closing = Promise.allSettled(workers.map((c) => c.end()));

      if (await settlesWithin(closing, 2000)) {
        return;
      }

      if (pids.length > 0) {
        await db
          .query(
            "SELECT pg_terminate_backend(pid) FROM unnest($1::int[]) AS pid",
            [pids],
          )
          .catch(() => undefined);
      }

      if (!(await settlesWithin(closing, 2000))) {
        throw new Error(
          `the case's sessions ${pids.join(", ")} were still open 2000 ms after their termination`,
        );
      }
    }

    async function scenario(
      amount: number,
      fn: (world: World) => Promise<void>,
      onBeforeGiftLookup?: (donationId: string) => Promise<void>,
    ) {
      const w = new Client(SESSION);
      const s = new Client(SESSION);
      const pids: number[] = [];
      let fx: Fixture | undefined;

      try {
        const made = await committedGift(amount, onBeforeGiftLookup);
        fx = made.fx;
        await Promise.all([w.connect(), s.connect()]);
        pids.push(...(await Promise.all([pidOf(w), pidOf(s)])));

        for (const statement of FAULT) {
          await db.query(statement);
        }

        await fn({ ...made, w, s });
      } finally {
        await db.query("ROLLBACK").catch(() => undefined);
        await db
          .query("SELECT pg_advisory_unlock_all()")
          .catch(() => undefined);
        await closeWorkers([w, s], pids);
        await role(db, null);
        await db.query("DROP SCHEMA IF EXISTS p1_pause CASCADE");

        if (fx) {
          const tenants = [fx.A.tenant, fx.B.tenant];
          await db.query(
            "UPDATE public.tenants SET status = 'active' WHERE id = ANY($1::uuid[]) AND status <> 'active'",
            [tenants],
          );
          await db.query(
            "UPDATE public.contribution_approval_policies SET auto_posting_enabled = false WHERE tenant_id = ANY($1::uuid[])",
            [tenants],
          );
          await db.query(
            "DELETE FROM private.staged_gift_auto_post_failures WHERE tenant_id = ANY($1::uuid[])",
            [tenants],
          );
          await removeTwoTenants(db, fx);
        }
      }
    }

    async function prepare(
      client: Client,
      giftId: string,
      sqlstate: string,
      wait: boolean,
    ) {
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('p1_pause.gift', $1, true), set_config('p1_pause.sqlstate', $2, true), set_config('p1_pause.wait', $3, true)",
        [giftId, sqlstate, wait ? "on" : "off"],
      );
      await client.query(
        "SELECT set_config('app.current_tenant_id', '', true)",
      );
      await client.query("SET LOCAL ROLE service_role");
    }

    async function finish(client: Client, run: ReturnType<typeof launch>) {
      const answer = await run;
      await client.query(answer.ok ? "COMMIT" : "ROLLBACK");

      return answer.ok ? readCommand(answer.rows[0]) : said(answer);
    }

    async function failuresOf(giftId: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            "SELECT failed_runs, last_sqlstate FROM private.staged_gift_auto_post_failures WHERE staged_gift_id = $1",
            [giftId],
          )
        ).rows,
      );
    }

    async function heldAuditOf(giftId: string) {
      await role(db, null);

      return (
        await db.query(
          "SELECT details FROM public.audit_logs WHERE action = 'staged_gift_held' AND resource_id = $1",
          [giftId],
        )
      ).rows.map((r) => readRow(readRow(r).details));
    }

    async function cancelBlockedPost(
      w: Client,
      id: string,
      recoveryTimeoutMs = WAIT_MS,
    ) {
      const pid = await pidOf(w);
      await prepare(w, id, "40001", false);
      const run = launch(w, AUTO_POST, [id]);

      const waitStarted = async (after: number, ms: number) => {
        const started = readRow(
          (
            await db.query(
              "SELECT p1_pause.wait_started($1, $2, $3) AS started",
              [pid, after, ms],
            )
          ).rows[0],
        ).started;

        return started === null ? null : z.number().parse(started);
      };

      const blockedAt = await waitStarted(0, WAIT_MS);

      if (blockedAt === null) {
        throw new Error(
          `the post: pid ${pid} was not waiting on a lock within ${WAIT_MS} ms`,
        );
      }

      expect(
        readRow(
          (await db.query("SELECT pg_cancel_backend($1) AS cancelled", [pid]))
            .rows[0],
        ).cancelled,
      ).toBe(true);
      const recoveredAt = await waitStarted(blockedAt, recoveryTimeoutMs);

      if (recoveredAt === null) {
        throw new Error("No recovery lock wait observed after cancellation");
      }

      return { run, pid, recoveredAt };
    }

    async function pausedRun(w: Client, giftId: string) {
      const worker = await pidOf(w);
      await holdPause();
      await prepare(w, giftId, "P0001", true);
      const run = launch(w, AUTO_POST, [giftId]);
      await waitUntilWaiting(
        "the worker reaching the pause in its failed post",
        worker,
        dbPid,
        { advisory: PAUSE_KEY },
      );

      return { worker, run };
    }

    async function pauseTheCount() {
      await db.query(`CREATE FUNCTION p1_pause.pause_count() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            PERFORM pg_catalog.pg_advisory_xact_lock_shared(${PAUSE_KEY});
            RETURN NEW;
          END $$`);
      await db.query(`CREATE TRIGGER "A_pause_count_before_foreign_key_check" AFTER INSERT ON private.staged_gift_auto_post_failures
          FOR EACH ROW EXECUTE FUNCTION p1_pause.pause_count()`);
    }

    type Take = {
      table: "tenants" | "donations";
      sql: string;
      id: string;
    };

    async function takeWhilePaused(
      s: Client,
      paused: Awaited<ReturnType<typeof pausedRun>>,
      { table, sql, id }: Take,
      {
        workerAhead = false,
        boundMs = WAIT_MS,
        beforeGate,
      }: {
        workerAhead?: boolean;
        boundMs?: number;
        beforeGate?: () => Promise<void>;
      } = {},
    ) {
      const other = await pidOf(s);
      const relation = `public.${table}`;
      const taking = `s taking ${relation} as the failed post rolls back`;
      await within("s beginning", s.query("BEGIN"));
      await s.query(`SET LOCAL lock_timeout = '${boundMs}ms'`);

      if (beforeGate) {
        await within("s's work before the hand-off", beforeGate);
      }

      if (workerAhead) {
        await releasePause();
        await within("the worker's run with nothing in its way", paused.run);
      }

      const gate = launch(s, "SELECT p1_pause.take($1, $2, $3)", [
        relation,
        sql,
        id,
      ]);

      await waitUntilWaiting(`s asking for ${relation}`, other, paused.worker, {
        table: relation,
      });

      if (!workerAhead) {
        await releasePause();
      }

      const taken = await within(taking, gate);

      if (!taken.ok && taken.code === "55P03") {
        throw new Error(`${taking}: not granted within ${boundMs} ms`);
      }

      expect(said(taken)).toBe("committed");
      await waitUntilWaiting(
        `the worker's recovery waiting on s for ${relation}`,
        paused.worker,
        other,
        { table: relation },
      );
    }

    const organizationRow = (fx: Fixture): Take => ({
      table: "tenants",
      sql: "SELECT 1 FROM public.tenants WHERE id = $1 FOR NO KEY UPDATE",
      id: fx.A.tenant,
    });

    it("refuses to report a recovery wait when only the donation is locked", () =>
      scenario(4400, async ({ id, donation, w, s }) => {
        await s.query("BEGIN");
        await s.query(
          "SELECT id FROM public.donations WHERE id=$1 FOR UPDATE",
          [donation],
        );
        await expect(cancelBlockedPost(w, id, 1000)).rejects.toThrow(
          "No recovery lock wait observed after cancellation",
        );
      }));

    it("keeps the staged gift private until its fixture lookup succeeds", async () => {
      const observer = new Client({ connectionString: ADMIN_URL });
      await observer.connect();
      let visible: number | null = null;

      try {
        await scenario(
          4400,
          async () => expect(visible).toBe(0),
          async (donation) => {
            visible = (
              await observer.query(
                "SELECT id FROM public.staged_gifts WHERE donation_id = $1",
                [donation],
              )
            ).rowCount;
          },
        );
      } finally {
        await observer.end();
      }
    });

    it.each([
      "refunded",
      "voided",
      "failed",
      "partial",
      "claimed",
      "pending",
      "requires_action",
      "succeeded",
    ])(
      "rechecks the committed %s state before recording a posting failure",
      (state) =>
        scenario(4801, async ({ fx, id, donation, w, s }) => {
          if (["voided", "pending", "succeeded"].includes(state)) {
            for (let i = 0; i < 2; i++) {
              await prepare(w, id, "40001", false);
              await finish(w, launch(w, AUTO_POST, [id]));
            }
          }

          const before = await failuresOf(id);
          await s.query("BEGIN");
          await s.query(
            "SELECT id FROM public.donations WHERE id=$1 FOR NO KEY UPDATE",
            [donation],
          );
          await s.query(
            "SELECT id FROM public.staged_gifts WHERE id=$1 FOR UPDATE",
            [id],
          );

          if (["refunded", "voided", "failed"].includes(state)) {
            await replica(
              s,
              "UPDATE public.staged_gifts SET status=$2 WHERE id=$1",
              [id, state],
            );
          } else if (state === "partial") {
            await replica(
              s,
              "UPDATE public.donations SET refund_amount=1 WHERE id=$1",
              [donation],
            );
          } else {
            await replica(
              s,
              "INSERT INTO public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state,provider_outcome,finalized_at) VALUES($1,$2,$3,1,CASE WHEN $3='claimed' THEN 'claimed' ELSE 'finalized' END,CASE WHEN $3='claimed' THEN NULL ELSE jsonb_build_object('status',$3::text) END,CASE WHEN $3='claimed' THEN NULL ELSE now() END)",
              [fx.A.tenant, donation, state],
            );
          }

          const { run } = await cancelBlockedPost(w, id);
          await s.query("COMMIT");

          const expected = ["claimed", "pending", "requires_action"].includes(
            state,
          )
            ? { outcome: "waiting", waiting_on: "refund_reserved" }
            : { outcome: "refused", refusal: "staged_gift_refunded_or_closed" };

          await expect(finish(w, run)).resolves.toMatchObject(expected);
          await expect(failuresOf(id)).resolves.toEqual(before);
          await expect(holdsOf(db, id)).resolves.toEqual([]);
          await expect(heldAuditOf(id)).resolves.toEqual([]);
          expect(
            readRow((await db.query(AUTO_POST, [id])).rows[0]).r,
          ).toMatchObject(expected);
        }),
    );

    it("keeps a completed hold when its final write crosses the wait budget", () =>
      scenario(4810, async ({ id, w }) => {
        await db.query(`CREATE FUNCTION p1_pause.delay_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action='staged_gift_held' AND NEW.resource_id=current_setting('p1_pause.gift',true) THEN PERFORM pg_sleep(0.18); END IF; RETURN NEW; END $$`);
        await db.query(
          "CREATE TRIGGER round_delay_audit AFTER INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION p1_pause.delay_audit()",
        );
        await w.query("SET lock_timeout='100ms'");
        await prepare(w, id, "P0001", false);
        await expect(
          finish(w, launch(w, AUTO_POST, [id])),
        ).resolves.toMatchObject({
          outcome: "held",
          failed_runs: 1,
        });
        await expect(failuresOf(id)).resolves.toHaveLength(1);
        await expect(holdsOf(db, id)).resolves.toHaveLength(1);
        await expect(heldAuditOf(id)).resolves.toHaveLength(1);
        expect(
          readRow((await w.query("SHOW lock_timeout")).rows[0]).lock_timeout,
        ).toBe("100ms");
      }));

    it("(a) a first failure that is not transient takes approval's locks before it counts: a session that holds the donation and then asks for the gift, in approval's order, meets no deadlock, and the gift is held", () =>
      scenario(4200, async ({ id, donation, w, s }) => {
        const paused = await pausedRun(w, id);
        await takeWhilePaused(s, paused, {
          table: "donations",
          sql: "SELECT 1 FROM public.donations WHERE id = $1 FOR NO KEY UPDATE",
          id: donation,
        });

        const giftLock = await within(
          "s asking for the gift in approval's order",
          launch(
            s,
            "SELECT 1 FROM public.staged_gifts WHERE id = $1 FOR UPDATE",
            [id],
          ),
        );

        await within(
          "s ending its transaction",
          s.query(giftLock.ok ? "COMMIT" : "ROLLBACK"),
        );

        const answer = await within(
          "the worker's answer once s ended",
          finish(w, paused.run),
        );

        const held: unknown = expect.objectContaining({
          outcome: "held",
          recorded: ["auto_post_failed"],
          failed_sqlstate: "P0001",
          failed_runs: 1,
        });

        expect({ giftLock: said(giftLock), answer }).toEqual({
          giftLock: "committed",
          answer: held,
        });
        await expect(failuresOf(id)).resolves.toEqual([
          { failed_runs: 1, last_sqlstate: "P0001" },
        ]);
      }));

    it("(b) a real deadline: with another session holding the donation, a run cancelled by its statement deadline ends within that deadline plus the handler's lock bound; the first and second are counted and answer failed, the third (which would hold) is ended by the bound, rolls back and is not counted", () =>
      scenario(4300, async ({ id, donation, w, s }) => {
        await s.query("BEGIN");
        await s.query(
          "SELECT 1 FROM public.donations WHERE id = $1 FOR NO KEY UPDATE",
          [donation],
        );
        let released = false;

        async function timedRun() {
          await w.query("BEGIN");
          await w.query(`SET LOCAL statement_timeout = '${DEADLINE_MS}ms'`);
          await w.query("SELECT set_config('app.current_tenant_id', '', true)");
          await w.query("SET LOCAL ROLE service_role");
          const started = Date.now();
          const run = launch(w, AUTO_POST, [id]);

          const settled = await Promise.race([
            run,
            new Promise<null>((resolve) => {
              setTimeout(() => resolve(null), STALL_MS);
            }),
          ]);

          const elapsed = Date.now() - started;

          if (!settled) {
            released = true;
            await s.query("COMMIT");
          }

          return { elapsed, answer: await finish(w, run) };
        }

        for (const runs of [1, 2]) {
          const { elapsed, answer } = await timedRun();

          const failure: unknown = expect.objectContaining({
            outcome: "failed",
            failed_sqlstate: "57014",
            failed_runs: runs,
          });

          expect({ runs, answer }).toEqual({
            runs,
            answer: failure,
          });
          expect(elapsed).toBeLessThan(DEADLINE_MS + LOCK_BOUND_MS);
        }

        const third = await timedRun();
        const timeout: unknown = expect.stringMatching(/^55P03 /);

        expect({
          answer: third.answer,
          endedByTheBound:
            third.elapsed >= LOCK_BOUND_MS &&
            third.elapsed < DEADLINE_MS + LOCK_BOUND_MS + 1500,
          released,
        }).toEqual({
          answer: timeout,
          endedByTheBound: true,
          released: false,
        });
        await s.query("ROLLBACK");
        await expect(failuresOf(id)).resolves.toEqual([
          { failed_runs: 2, last_sqlstate: "57014" },
        ]);
        await expect(holdsOf(db, id)).resolves.toEqual([]);
      }));

    it("(c) an organization suspended after the post fails and before the hold is written: the handler reads the status under its lock and answers refused, organization_inactive, with no count, no hold and no audit row", () =>
      scenario(4400, async ({ fx, id, w, s }) => {
        const paused = await pausedRun(w, id);
        await takeWhilePaused(s, paused, {
          table: "tenants",
          sql: "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          id: fx.A.tenant,
        });
        await within("s committing the suspension", s.query("COMMIT"));

        await expect(
          within("the worker's answer once s committed", finish(w, paused.run)),
        ).resolves.toEqual({
          outcome: "refused",
          refusal: "organization_inactive",
          tenant_id: fx.A.tenant,
          staged_gift_id: id,
        });
        await expect(holdsOf(db, id)).resolves.toEqual([]);
        await expect(heldAuditOf(id)).resolves.toEqual([]);
        await expect(failuresOf(id)).resolves.toEqual([]);
      }));

    it("(d) with no table lock in the way, a first failure that is not transient holds the organization row for share and the donation for no-key update while it counts: another session asking for either row with NOWAIT meets the row conflict, and the gift is held", () =>
      scenario(4200, async ({ fx, id, donation, w, s }) => {
        await pauseTheCount();
        const worker = await pidOf(w);
        await holdPause();
        await prepare(w, id, "P0001", false);
        const run = launch(w, AUTO_POST, [id]);
        await waitUntilWaiting(
          "the recovery reaching its count with its locks taken",
          worker,
          dbPid,
          { advisory: PAUSE_KEY },
        );

        const asked = readRow(
          (
            await within(
              "s asking for the organization row and the donation with NOWAIT",
              s.query(
                `SELECT p1_pause.ask_nowait('SELECT 1 FROM public.tenants WHERE id = $1 FOR NO KEY UPDATE NOWAIT', $1) AS organization,
                      p1_pause.ask_nowait('SELECT 1 FROM public.donations WHERE id = $1 FOR NO KEY UPDATE NOWAIT', $2) AS donation,
                      p1_pause.ask_nowait('SELECT 1 FROM public.donations WHERE id = $1 FOR SHARE NOWAIT', $2) AS "donationForShare"`,
                [fx.A.tenant, donation],
              ),
            )
          ).rows[0],
        );

        await releasePause();

        const answer = await within(
          "the worker's answer once its count went on",
          finish(w, run),
        );

        const held: unknown = expect.objectContaining({
          outcome: "held",
          recorded: ["auto_post_failed"],
          failed_sqlstate: "P0001",
          failed_runs: 1,
        });

        expect({ asked, answer }).toEqual({
          asked: {
            organization:
              '55P03 could not obtain lock on row in relation "tenants"',
            donation:
              '55P03 could not obtain lock on row in relation "donations"',
            donationForShare:
              '55P03 could not obtain lock on row in relation "donations"',
          },
          answer: held,
        });
        await expect(failuresOf(id)).resolves.toEqual([
          { failed_runs: 1, last_sqlstate: "P0001" },
        ]);
      }));

    it.each([0, 1])(
      "a transient failure after suspension preserves the previous count %i",
      (prior) =>
        scenario(4400, async ({ fx, id, donation, w, s }) => {
          if (prior) {
            await prepare(w, id, "40001", false);
            await finish(w, launch(w, AUTO_POST, [id]));
          }

          const before = await failuresOf(id);
          expect(before).toHaveLength(prior);
          const gift = await giftOf(db, donation);
          await s.query("BEGIN");
          await s.query(
            "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
            [fx.A.tenant],
          );
          const { run } = await cancelBlockedPost(w, id);
          await s.query("COMMIT");
          await expect(finish(w, run)).resolves.toMatchObject({
            outcome: "refused",
            refusal: "organization_inactive",
          });
          await expect(giftOf(db, donation)).resolves.toEqual(gift);
          await expect(holdsOf(db, id)).resolves.toEqual([]);
          await expect(failuresOf(id)).resolves.toEqual(before);
        }),
    );

    it.each([0, 2])(
      "disabled automatic posting preserves count %i and adds no hold",
      (prior) =>
        scenario(4400, async ({ fx, id, donation, w, s }) => {
          for (let i = 0; i < prior; i++) {
            await prepare(w, id, "40001", false);
            await finish(w, launch(w, AUTO_POST, [id]));
          }

          const before = await failuresOf(id);
          expect(before[0]?.failed_runs ?? 0).toBe(prior);
          const gift = await giftOf(db, donation);
          await s.query("BEGIN");
          await s.query(
            "UPDATE public.contribution_approval_policies SET auto_posting_enabled = false WHERE tenant_id = $1",
            [fx.A.tenant],
          );
          const { run } = await cancelBlockedPost(w, id);
          await s.query("COMMIT");
          await expect(finish(w, run)).resolves.toMatchObject({
            outcome: "auto_posting_off",
          });
          await expect(giftOf(db, donation)).resolves.toEqual(gift);
          await expect(holdsOf(db, id)).resolves.toEqual([]);
          await expect(failuresOf(id)).resolves.toEqual(before);
        }),
    );

    it("queues a transient counter and an immediate hold for one gift", () =>
      scenario(4600, async ({ id, donation, w, s }) => {
        const before = await giftOf(db, donation);
        await expect(failuresOf(id)).resolves.toEqual([]);
        await expect(holdsOf(db, id)).resolves.toEqual([]);
        await pauseTheCount();
        await holdPause();
        const transientPid = await pidOf(w);
        const holdPid = await pidOf(s);
        await prepare(w, id, "40001", false);
        await prepare(s, id, "P0001", false);
        const transient = finish(w, launch(w, AUTO_POST, [id]));
        await waitUntilWaiting(
          "the transient failure's count reaching the pause",
          transientPid,
          dbPid,
          { advisory: PAUSE_KEY },
        );
        const hold = finish(s, launch(s, AUTO_POST, [id]));
        await waitUntilWaiting(
          "the second run waiting on the counting run's gift",
          holdPid,
          transientPid,
          { row: true },
        );
        await releasePause();
        await expect(
          within("both runs' answers", Promise.all([transient, hold])),
        ).resolves.toEqual([
          expect.objectContaining({ outcome: "failed", failed_runs: 1 }),
          expect.objectContaining({ outcome: "held", failed_runs: 1 }),
        ]);
        await expect(failuresOf(id)).resolves.toEqual([
          { failed_runs: 1, last_sqlstate: "40001" },
        ]);
        await expect(holdsOf(db, id)).resolves.toEqual([
          expect.objectContaining({ reason: "auto_post_failed" }),
        ]);
        await expect(giftOf(db, donation)).resolves.toMatchObject({
          status: readStagedGift(before).status,
          review_reason: "held",
        });
      }));

    it.each([0, 2])(
      "an open hold of another reason preserves count %i",
      (prior) =>
        scenario(4700, async ({ fx, id, donation, w, s }) => {
          for (let i = 0; i < prior; i++) {
            await prepare(w, id, "40001", false);
            await finish(w, launch(w, AUTO_POST, [id]));
          }

          const before = await failuresOf(id);
          expect(before[0]?.failed_runs ?? 0).toBe(prior);
          const gift = await giftOf(db, donation);
          await s.query("BEGIN");
          await s.query(
            "SELECT id FROM public.staged_gifts WHERE id = $1 FOR UPDATE",
            [id],
          );
          await replica(
            s,
            `INSERT INTO public.staged_gift_holds (tenant_id, staged_gift_id, donation_id, legal_entity_id, reason, details)
          VALUES ($1, $2, $3, $4, 'possible_duplicate', '{}'::jsonb)`,
            [fx.A.tenant, id, donation, fx.A.entity],
          );
          const { run } = await cancelBlockedPost(w, id);
          await s.query("COMMIT");
          await expect(finish(w, run)).resolves.toMatchObject({
            outcome: "held",
            recorded: [],
          });
          await expect(giftOf(db, donation)).resolves.toEqual(gift);
          await expect(holdsOf(db, id)).resolves.toEqual([
            expect.objectContaining({ reason: "possible_duplicate" }),
          ]);
          await expect(failuresOf(id)).resolves.toEqual(before);
          await expect(heldAuditOf(id)).resolves.toEqual([]);
        }),
    );

    it.each([
      { caller: "1200ms", budget: 1200 },
      { caller: "5s", budget: 3000 },
    ])(
      "shares one recovery lock budget with lock_timeout $caller",
      ({ caller, budget }) =>
        scenario(4800, async ({ fx, donation, id, w, s }) => {
          const before = await giftOf(db, donation);
          await w.query("SELECT set_config('lock_timeout', $1, false)", [
            caller,
          ]);
          await s.query("BEGIN");
          await s.query(
            "SELECT id FROM public.tenants WHERE id = $1 FOR UPDATE",
            [fx.A.tenant],
          );
          await db.query("BEGIN");
          await db.query(
            "SELECT tenant_id FROM public.contribution_approval_policies WHERE tenant_id = $1 FOR UPDATE",
            [fx.A.tenant],
          );
          const { run, pid, recoveredAt } = await cancelBlockedPost(w, id);

          const onPolicy = waitUntilWaiting(
            "the recovery waiting on the approval policy after the organization",
            pid,
            dbPid,
            { row: true },
          );

          onPolicy.catch(() => undefined);

          try {
            const perLockDelayMs = Math.floor(budget * 0.65);
            await s.query(
              "SELECT pg_sleep(GREATEST(0, ($1::float8 + $2::float8) / 1000 - extract(epoch FROM clock_timestamp())::float8))",
              [recoveredAt, perLockDelayMs],
            );
            await s.query("COMMIT");
            await onPolicy;

            const answer = await within(
              "the worker's answer once its budget ran out",
              run,
            );

            const ended = readRow(
              (
                await s.query(
                  "SELECT (extract(epoch FROM state_change) * 1000)::float8 AS at, state FROM pg_stat_activity WHERE pid = $1",
                  [pid],
                )
              ).rows[0],
            );

            expect({ ok: answer.ok, state: ended.state }).toEqual({
              ok: false,
              state: "idle in transaction (aborted)",
            });
            await expect(finish(w, run)).resolves.toEqual(
              expect.stringMatching(/^55P03 /),
            );
            const endedAt = z.number().parse(ended.at);
            expect(endedAt - recoveredAt).toBeGreaterThanOrEqual(budget - 100);
            expect(endedAt - recoveredAt).toBeLessThan(budget + 400);
          } finally {
            await onPolicy.catch(() => undefined);
            await db.query("COMMIT");
          }

          await expect(giftOf(db, donation)).resolves.toEqual(before);
          await expect(failuresOf(id)).resolves.toEqual([]);
          await expect(holdsOf(db, id)).resolves.toEqual([]);

          await prepare(w, id, "40001", false);
          expect(
            readRow((await w.query(AUTO_POST, [id])).rows[0]).r,
          ).toMatchObject({
            outcome: "failed",
            failed_runs: 1,
          });
          expect(
            readRow((await w.query("SHOW lock_timeout")).rows[0]).lock_timeout,
          ).toBe(caller);
          await w.query("COMMIT");
        }),
    );

    it.each(["auto_post_failed", "large_gift"])(
      "(F3) a resolved %s hold prevents counting the interrupted post",
      (reason) =>
        scenario(4500, async ({ fx, financeA, id, donation, w, s }) => {
          const sessionId = await createProviderSession(
            db,
            financeA.user,
            financeA.tenant,
          );

          await prepare(w, id, "40001", false);
          await expect(
            within(
              "the first, transient failure",
              finish(w, launch(w, AUTO_POST, [id])),
            ),
          ).resolves.toMatchObject({
            outcome: "failed",
            failed_runs: 1,
          });

          const paused = await pausedRun(w, id);
          let hold = "";
          await takeWhilePaused(s, paused, organizationRow(fx), {
            beforeGate: async () => {
              hold = readRowId(
                (
                  await replica(
                    s,
                    `INSERT INTO public.staged_gift_holds (tenant_id, staged_gift_id, donation_id, legal_entity_id, reason, details)
                 VALUES ($1, $2, $3, $4, $5, '{"sqlstate": "P0001", "failed_runs": 1}'::jsonb)
                 RETURNING id`,
                    [fx.A.tenant, id, donation, fx.A.entity, reason],
                  )
                )[0],
              );
              await s.query(
                `SELECT set_config('request.jwt.claims', $1, true),
                        set_config('request.jwt.claim.sub', '', true),
                        set_config('request.headers', $2, true),
                        set_config('app.current_tenant_id', '', true)`,
                [
                  JSON.stringify({
                    session_id: sessionId,
                    sub: financeA.user,
                    role: "authenticated",
                  }),
                  JSON.stringify({
                    "x-asym-tenant": financeA.tenant,
                    "x-asym-assignment": financeA.assignment,
                  }),
                ],
              );
            },
          });
          await within("s resolving the hold and committing", async () => {
            await role(s, "authenticated");
            await s.query("SELECT public.resolve_gift_hold($1, $2, $3) AS r", [
              fx.A.tenant,
              hold,
              "Checked by a person",
            ]);
            await s.query("COMMIT");
          });

          const answer = await within(
            "the worker's answer once s committed",
            finish(w, paused.run),
          );

          await expect(failuresOf(id)).resolves.toEqual([
            { failed_runs: 1, last_sqlstate: "40001" },
          ]);
          expect(answer).toMatchObject({
            outcome: "held",
            recorded: [],
            failed_sqlstate: "P0001",
            failed_runs: 1,
          });
          await expect(holdsOf(db, id)).resolves.toEqual([
            expect.objectContaining({
              id: hold,
              reason,
              resolution_reason: "Checked by a person",
            }),
          ]);
        }),
    );

    it(
      "a hand-off that finds the worker already past its failed post, holding the organization in an open transaction, ends within its bound and names the wait",
      () =>
        scenario(4500, async ({ fx, id, w, s }) => {
          const paused = await pausedRun(w, id);
          await expect(
            takeWhilePaused(s, paused, organizationRow(fx), {
              workerAhead: true,
              boundMs: 1000,
            }),
          ).rejects.toThrow(
            "s taking public.tenants as the failed post rolls back: not granted within 1000 ms",
          );
        }),
      20_000,
    );
  },
);
