import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createProviderSession } from "../shared/provider-session";
import {
  ADMIN_URL,
  GUARD_TEST_REVOKES,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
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
  type Fixture,
  type Row,
  type Staff,
} from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const TAX_ID = "99-0011223";
const AUTO_POST = "SELECT public.auto_post_staged_gift($1::uuid) AS r";
const PAUSE_KEY = 2681031;
const DEADLINE_MS = 500;
const LOCK_BOUND_MS = 3000;
const STALL_MS = 8000;
const WAIT_MS = 10_000;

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
];

type World = {
  fx: Fixture;
  financeA: Staff;
  id: string;
  donation: string;
  w: pg.Client;
  s: pg.Client;
};

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 3, P1 fixes F2 and F3: after a failed automatic post the worker takes approval's locks before it counts when the failure leads to a hold, respects an organization suspended meanwhile, bounds its own lock waits after a caught cancel, and never writes an auto_post_failed hold a second time (real stack, committed sessions)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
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

    async function committedGift(amount: number) {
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
      for (const statement of GUARD_TEST_REVOKES) await db.query(statement);
      const id = (await giftOf(db, intake.donationId))?.id;
      if (typeof id !== "string")
        throw new Error("Fixture did not stage a gift");
      await db.query("COMMIT");
      return { fx, financeA, id, donation: intake.donationId as string };
    }

    type Lock = { advisory: number } | { table: string } | { row: true };

    async function waitUntilWaiting(
      wait: string,
      pid: number,
      holder: number,
      lock: Lock,
    ) {
      const deadline = Date.now() + WAIT_MS;
      while (Date.now() < deadline) {
        const { waiting } = (
          await db.query(
            `SELECT $2::int = ANY (pg_blocking_pids($1)) AND EXISTS (
               SELECT 1
                 FROM pg_locks AS l
                WHERE l.pid = $1
                  AND NOT l.granted
                  AND CASE
                        WHEN $3::bigint IS NOT NULL
                          THEN l.locktype = 'advisory' AND l.objid = $3::bigint::oid
                        WHEN $4::text IS NOT NULL
                          THEN l.locktype = 'relation' AND l.relation = to_regclass($4)
                        ELSE l.locktype IN ('transactionid', 'tuple')
                      END
             ) AS waiting`,
            [
              pid,
              holder,
              "advisory" in lock ? lock.advisory : null,
              "table" in lock ? lock.table : null,
            ],
          )
        ).rows[0] as { waiting: boolean };
        if (waiting) return;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error(
        `${wait}: pid ${pid} was not waiting on pid ${holder} within ${WAIT_MS} ms`,
      );
    }

    async function within<T>(
      wait: string,
      work: Promise<T> | (() => Promise<T>),
      ms = WAIT_MS,
    ): Promise<T> {
      const pending = typeof work === "function" ? work() : work;
      pending.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          pending,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`${wait}: no answer within ${ms} ms`)),
              ms,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }

    async function holdPause() {
      const { held } = (
        await db.query("SELECT pg_try_advisory_lock($1) AS held", [PAUSE_KEY])
      ).rows[0] as { held: boolean };
      if (!held)
        throw new Error(
          `the pause key ${PAUSE_KEY} is held by another session`,
        );
    }

    async function releasePause() {
      const { released } = (
        await db.query("SELECT pg_advisory_unlock($1) AS released", [PAUSE_KEY])
      ).rows[0] as { released: boolean };
      if (!released)
        throw new Error(
          "the pause was released by a session that does not hold it",
        );
    }

    async function closeWorkers(workers: pg.Client[], pids: number[]) {
      const closing = Promise.allSettled(workers.map((c) => c.end()));
      if (pids.length === 0) {
        await closing;
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settled = await Promise.race([
        closing.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 2000);
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (!settled) {
        await db
          .query(
            "SELECT pg_terminate_backend(pid) FROM unnest($1::int[]) AS pid",
            [pids],
          )
          .catch(() => undefined);
        await closing;
      }
    }

    async function scenario(
      amount: number,
      fn: (world: World) => Promise<void>,
    ) {
      const w = new pg.Client({ connectionString: ADMIN_URL });
      const s = new pg.Client({ connectionString: ADMIN_URL });
      const pids: number[] = [];
      let fx: Fixture | undefined;
      try {
        const made = await committedGift(amount);
        fx = made.fx;
        await Promise.all([w.connect(), s.connect()]);
        pids.push(...(await Promise.all([pidOf(w), pidOf(s)])));
        for (const statement of FAULT) await db.query(statement);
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
      client: pg.Client,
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

    async function finish(client: pg.Client, run: ReturnType<typeof launch>) {
      const answer = await run;
      await client.query(answer.ok ? "COMMIT" : "ROLLBACK");
      return answer.ok ? (answer.rows[0]!.r as Row) : said(answer);
    }

    async function failuresOf(giftId: string) {
      await role(db, null);
      return (
        await db.query(
          "SELECT failed_runs, last_sqlstate FROM private.staged_gift_auto_post_failures WHERE staged_gift_id = $1",
          [giftId],
        )
      ).rows as Row[];
    }

    async function heldAuditOf(giftId: string) {
      await role(db, null);
      return (
        await db.query(
          "SELECT details FROM public.audit_logs WHERE action = 'staged_gift_held' AND resource_id = $1",
          [giftId],
        )
      ).rows.map((r) => r.details) as Row[];
    }

    async function cancelBlockedPost(
      w: pg.Client,
      id: string,
      recoveryTimeoutMs = 10_000,
    ) {
      const pid = await pidOf(w);
      await prepare(w, id, "40001", false);
      const run = launch(w, AUTO_POST, [id]);
      const wait = async () =>
        (
          await db.query(
            "SELECT (extract(epoch FROM waitstart)*1000)::float8 AS waitstart FROM pg_locks WHERE pid = $1 AND NOT granted",
            [pid],
          )
        ).rows[0]?.waitstart;
      let first: number | undefined;
      await vi.waitFor(
        async () => {
          first = await wait();
          expect(first).toBeTruthy();
        },
        { timeout: 10_000, interval: 15 },
      );
      expect(
        (await db.query("SELECT pg_cancel_backend($1) AS cancelled", [pid]))
          .rows[0].cancelled,
      ).toBe(true);
      let recoveredAt = 0;
      await vi.waitFor(
        async () => {
          recoveredAt = await wait();
          if (!(recoveredAt > first!))
            throw new Error(
              "No recovery lock wait observed after cancellation",
            );
        },
        { timeout: recoveryTimeoutMs, interval: 15 },
      );
      return { run, pid, observedAt: performance.now() };
    }

    async function pausedRun(w: pg.Client, giftId: string) {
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
      params: unknown[];
    };

    async function takeWhilePaused(
      s: pg.Client,
      paused: Awaited<ReturnType<typeof pausedRun>>,
      { table, sql, params }: Take,
      {
        workerAhead = false,
        boundMs = WAIT_MS,
      }: { workerAhead?: boolean; boundMs?: number } = {},
    ) {
      const other = await pidOf(s);
      const relation = `public.${table}`;
      await within("s beginning", s.query("BEGIN"));
      if (workerAhead) {
        await releasePause();
        await within("the worker's run with nothing in its way", paused.run);
      }
      const gate = launch(s, `LOCK TABLE ${relation} IN EXCLUSIVE MODE`);
      await waitUntilWaiting(`s asking for ${relation}`, other, paused.worker, {
        table: relation,
      });
      if (!workerAhead) await releasePause();
      expect(
        said(
          await within(
            `s taking ${relation} as the failed post rolls back`,
            gate,
            boundMs,
          ),
        ),
      ).toBe("committed");
      await waitUntilWaiting(
        `the worker's recovery waiting on s for ${relation}`,
        paused.worker,
        other,
        { table: relation },
      );
      expect(said(await within(`s: ${sql}`, launch(s, sql, params)))).toBe(
        "committed",
      );
    }

    const organizationRow = (fx: Fixture): Take => ({
      table: "tenants",
      sql: "SELECT 1 FROM public.tenants WHERE id = $1 FOR NO KEY UPDATE",
      params: [fx.A.tenant],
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
      const observer = new pg.Client({ connectionString: ADMIN_URL });
      await observer.connect();
      const harness = await import("./wp8a-rest2a-harness");
      const lookup = harness.giftOf;
      let visible: number | null = null;
      const observed = vi
        .spyOn(harness, "giftOf")
        .mockImplementationOnce(async (client, donation) => {
          visible = (
            await observer.query(
              "SELECT id FROM public.staged_gifts WHERE donation_id = $1",
              [donation],
            )
          ).rowCount;
          return lookup(client, donation);
        });
      try {
        await scenario(4400, async () => expect(visible).toBe(0));
      } finally {
        observed.mockRestore();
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
          if (["voided", "pending", "succeeded"].includes(state))
            for (let i = 0; i < 2; i++) {
              await prepare(w, id, "40001", false);
              await finish(w, launch(w, AUTO_POST, [id]));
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
          if (["refunded", "voided", "failed"].includes(state))
            await replica(
              s,
              "UPDATE public.staged_gifts SET status=$2 WHERE id=$1",
              [id, state],
            );
          else if (state === "partial")
            await replica(
              s,
              "UPDATE public.donations SET refund_amount=1 WHERE id=$1",
              [donation],
            );
          else
            await replica(
              s,
              "INSERT INTO public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state,provider_outcome,finalized_at) VALUES($1,$2,$3,1,CASE WHEN $3='claimed' THEN 'claimed' ELSE 'finalized' END,CASE WHEN $3='claimed' THEN NULL ELSE jsonb_build_object('status',$3::text) END,CASE WHEN $3='claimed' THEN NULL ELSE now() END)",
              [fx.A.tenant, donation, state],
            );
          const { run } = await cancelBlockedPost(w, id);
          await s.query("COMMIT");
          const expected = ["claimed", "pending", "requires_action"].includes(
            state,
          )
            ? { outcome: "waiting", waiting_on: "refund_reserved" }
            : { outcome: "refused", refusal: "staged_gift_refunded_or_closed" };
          expect(await finish(w, run)).toMatchObject(expected);
          expect(await failuresOf(id)).toEqual(before);
          expect(await holdsOf(db, id)).toEqual([]);
          expect(await heldAuditOf(id)).toEqual([]);
          expect((await db.query(AUTO_POST, [id])).rows[0].r).toMatchObject(
            expected,
          );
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
        expect(await finish(w, launch(w, AUTO_POST, [id]))).toMatchObject({
          outcome: "held",
          failed_runs: 1,
        });
        expect(await failuresOf(id)).toHaveLength(1);
        expect(await holdsOf(db, id)).toHaveLength(1);
        expect(await heldAuditOf(id)).toHaveLength(1);
        expect((await w.query("SHOW lock_timeout")).rows[0].lock_timeout).toBe(
          "100ms",
        );
      }));
    it("(a) a first failure that is not transient takes approval's locks before it counts: a session that holds the donation and then asks for the gift, in approval's order, meets no deadlock, and the gift is held", () =>
      scenario(4200, async ({ id, donation, w, s }) => {
        const paused = await pausedRun(w, id);
        await takeWhilePaused(s, paused, {
          table: "donations",
          sql: "SELECT 1 FROM public.donations WHERE id = $1 FOR NO KEY UPDATE",
          params: [donation],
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

        expect({ giftLock: said(giftLock), answer }).toEqual({
          giftLock: "committed",
          answer: expect.objectContaining({
            outcome: "held",
            recorded: ["auto_post_failed"],
            failed_sqlstate: "P0001",
            failed_runs: 1,
          }),
        });
        expect(await failuresOf(id)).toEqual([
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
            new Promise<null>((resolve) =>
              setTimeout(() => resolve(null), STALL_MS),
            ),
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
          expect({ runs, answer }).toEqual({
            runs,
            answer: expect.objectContaining({
              outcome: "failed",
              failed_sqlstate: "57014",
              failed_runs: runs,
            }),
          });
          expect(elapsed).toBeLessThan(DEADLINE_MS + LOCK_BOUND_MS);
        }

        const third = await timedRun();
        expect({
          answer: third.answer,
          endedByTheBound:
            third.elapsed >= LOCK_BOUND_MS &&
            third.elapsed < DEADLINE_MS + LOCK_BOUND_MS + 1500,
          released,
        }).toEqual({
          answer: expect.stringMatching(/^55P03 /),
          endedByTheBound: true,
          released: false,
        });
        await s.query("ROLLBACK");
        expect(await failuresOf(id)).toEqual([
          { failed_runs: 2, last_sqlstate: "57014" },
        ]);
        expect(await holdsOf(db, id)).toEqual([]);
      }));

    it("(c) an organization suspended after the post fails and before the hold is written: the handler reads the status under its lock and answers refused, organization_inactive, with no count, no hold and no audit row", () =>
      scenario(4400, async ({ fx, id, w, s }) => {
        const paused = await pausedRun(w, id);
        await takeWhilePaused(s, paused, {
          table: "tenants",
          sql: "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          params: [fx.A.tenant],
        });
        await within("s committing the suspension", s.query("COMMIT"));

        expect(
          await within(
            "the worker's answer once s committed",
            finish(w, paused.run),
          ),
        ).toEqual({
          outcome: "refused",
          refusal: "organization_inactive",
          tenant_id: fx.A.tenant,
          staged_gift_id: id,
        });
        expect(await holdsOf(db, id)).toEqual([]);
        expect(await heldAuditOf(id)).toEqual([]);
        expect(await failuresOf(id)).toEqual([]);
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
        const asked = (
          await within(
            "s asking for the organization row and the donation with NOWAIT",
            s.query(
              `SELECT p1_pause.ask_nowait('SELECT 1 FROM public.tenants WHERE id = $1 FOR NO KEY UPDATE NOWAIT', $1) AS organization,
                      p1_pause.ask_nowait('SELECT 1 FROM public.donations WHERE id = $1 FOR NO KEY UPDATE NOWAIT', $2) AS donation,
                      p1_pause.ask_nowait('SELECT 1 FROM public.donations WHERE id = $1 FOR SHARE NOWAIT', $2) AS "donationForShare"`,
              [fx.A.tenant, donation],
            ),
          )
        ).rows[0] as Row;
        await releasePause();
        const answer = await within(
          "the worker's answer once its count went on",
          finish(w, run),
        );

        expect({ asked, answer }).toEqual({
          asked: {
            organization:
              '55P03 could not obtain lock on row in relation "tenants"',
            donation:
              '55P03 could not obtain lock on row in relation "donations"',
            donationForShare:
              '55P03 could not obtain lock on row in relation "donations"',
          },
          answer: expect.objectContaining({
            outcome: "held",
            recorded: ["auto_post_failed"],
            failed_sqlstate: "P0001",
            failed_runs: 1,
          }),
        });
        expect(await failuresOf(id)).toEqual([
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
          expect(await finish(w, run)).toMatchObject({
            outcome: "refused",
            refusal: "organization_inactive",
          });
          expect(await giftOf(db, donation)).toEqual(gift);
          expect(await holdsOf(db, id)).toEqual([]);
          expect(await failuresOf(id)).toEqual(before);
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
          expect(await finish(w, run)).toMatchObject({
            outcome: "auto_posting_off",
          });
          expect(await giftOf(db, donation)).toEqual(gift);
          expect(await holdsOf(db, id)).toEqual([]);
          expect(await failuresOf(id)).toEqual(before);
        }),
    );

    it("queues a transient counter and an immediate hold for one gift", () =>
      scenario(4600, async ({ id, donation, w, s }) => {
        const before = await giftOf(db, donation);
        expect(await failuresOf(id)).toEqual([]);
        expect(await holdsOf(db, id)).toEqual([]);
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
        expect(
          await within("both runs' answers", Promise.all([transient, hold])),
        ).toEqual([
          expect.objectContaining({ outcome: "failed", failed_runs: 1 }),
          expect.objectContaining({ outcome: "held", failed_runs: 1 }),
        ]);
        expect(await failuresOf(id)).toEqual([
          { failed_runs: 1, last_sqlstate: "40001" },
        ]);
        expect(await holdsOf(db, id)).toEqual([
          expect.objectContaining({ reason: "auto_post_failed" }),
        ]);
        expect(await giftOf(db, donation)).toMatchObject({
          status: before!.status,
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
          expect(await finish(w, run)).toMatchObject({
            outcome: "held",
            recorded: [],
          });
          expect(await giftOf(db, donation)).toEqual(gift);
          expect(await holdsOf(db, id)).toEqual([
            expect.objectContaining({ reason: "possible_duplicate" }),
          ]);
          expect(await failuresOf(id)).toEqual(before);
          expect(await heldAuditOf(id)).toEqual([]);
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
          const { run, pid, observedAt } = await cancelBlockedPost(w, id);
          let finished:
            { answer: Awaited<typeof run>; finishedAt: number } | undefined;
          void run.then((answer) => {
            finished = { answer, finishedAt: performance.now() };
          });
          const perLockDelayMs = Math.floor(budget * 0.65);
          await s.query("SELECT pg_sleep($1)", [perLockDelayMs / 1000]);
          await s.query("COMMIT");
          try {
            await vi.waitFor(
              async () => {
                expect(
                  (
                    await db.query(
                      "SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting",
                      [pid],
                    )
                  ).rows[0].waiting,
                ).toBe(true);
              },
              { interval: 10 },
            );
            await vi.waitFor(() => expect(finished).toBeDefined(), {
              timeout: budget + 600,
              interval: 10,
            });
            const { answer, finishedAt } = finished!;
            expect(answer.ok).toBe(false);
            expect(await finish(w, run)).toEqual(
              expect.stringMatching(/^55P03 /),
            );
            expect(finishedAt - observedAt).toBeGreaterThanOrEqual(
              budget - 100,
            );
            expect(finishedAt - observedAt).toBeLessThan(budget + 400);
          } finally {
            await db.query("COMMIT");
          }
          expect(await giftOf(db, donation)).toEqual(before);
          expect(await failuresOf(id)).toEqual([]);
          expect(await holdsOf(db, id)).toEqual([]);

          await prepare(w, id, "40001", false);
          expect((await w.query(AUTO_POST, [id])).rows[0]!.r).toMatchObject({
            outcome: "failed",
            failed_runs: 1,
          });
          expect(
            (await w.query("SHOW lock_timeout")).rows[0]!.lock_timeout,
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
          expect(
            await within(
              "the first, transient failure",
              finish(w, launch(w, AUTO_POST, [id])),
            ),
          ).toMatchObject({
            outcome: "failed",
            failed_runs: 1,
          });

          const paused = await pausedRun(w, id);
          await takeWhilePaused(s, paused, organizationRow(fx));

          const hold = await within(
            "s writing and resolving the hold",
            async () => {
              const written = (
                await replica(
                  s,
                  `INSERT INTO public.staged_gift_holds (tenant_id, staged_gift_id, donation_id, legal_entity_id, reason, details)
                 VALUES ($1, $2, $3, $4, $5, '{"sqlstate": "P0001", "failed_runs": 1}'::jsonb)
                 RETURNING id`,
                  [fx.A.tenant, id, donation, fx.A.entity, reason],
                )
              )[0]!.id as string;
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
              await role(s, "authenticated");
              outcomeOf(
                await attempt(
                  s,
                  "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
                  [fx.A.tenant, written, "Checked by a person"],
                ),
              );
              await role(s, null);
              await s.query("COMMIT");
              return written;
            },
          );

          const answer = await within(
            "the worker's answer once s committed",
            finish(w, paused.run),
          );
          expect(await failuresOf(id)).toEqual([
            { failed_runs: 1, last_sqlstate: "40001" },
          ]);
          expect(answer).toMatchObject({
            outcome: "held",
            recorded: [],
            failed_sqlstate: "P0001",
            failed_runs: 1,
          });
          expect(await holdsOf(db, id)).toEqual([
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
            "s taking public.tenants as the failed post rolls back: no answer within 1000 ms",
          );
        }),
      20_000,
    );
  },
);
