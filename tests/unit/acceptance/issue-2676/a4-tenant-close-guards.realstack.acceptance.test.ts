import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { createProviderSession } from "../shared/provider-session";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const CLOSE_SQL =
  "select public.set_tenant_status($1::uuid, 'closed', 'A4 close race') as r";
const SHARE_LOCK_SQL = "select private.share_lock_tenant($1::uuid) as r";

type Settled = { code: string | null; message: string; result?: unknown };

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate job requires TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

function settle(query: Promise<pg.QueryResult>): Promise<Settled> {
  return query.then(
    (res) => ({ code: null, message: "", result: res.rows[0]?.r }),
    (e: { code?: string; message?: string }) => ({
      code: e.code ?? "?",
      message: e.message ?? String(e),
    }),
  );
}

describe.skipIf(!ADMIN_URL)(
  "AL-2671 lane A4 (wp3a #1): a checkout that runs while an organization closes is either seen or blocked (real stack, two committed sessions)",
  () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    const checkout = new pg.Client({ connectionString: ADMIN_URL });
    const closer = new pg.Client({ connectionString: ADMIN_URL });
    const operator = randomUUID();
    const tenants = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    let sessionId = "";
    let closerPid = 0;
    let checkoutPid = 0;

    beforeAll(async () => {
      await Promise.all([
        admin.connect(),
        checkout.connect(),
        closer.connect(),
      ]);
      closerPid = (await closer.query("select pg_backend_pid() as p")).rows[0]
        .p;
      checkoutPid = (await checkout.query("select pg_backend_pid() as p"))
        .rows[0].p;
      await admin.query("begin");
      await admin.query(
        `insert into public.tenants (id, name, slug, status)
         select t, 'A4 close race', 'a4-close-race-' || t::text, 'active'
           from unnest($1::uuid[]) as t`,
        [tenants],
      );
      await admin.query("insert into auth.users (id) values ($1)", [operator]);
      await admin.query("delete from authz.memberships where user_id = $1", [
        operator,
      ]);
      await admin.query(
        "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'a4 close race', 'AL-2671 lane A4 close race operator')",
        [operator],
      );
      await admin.query("commit");
      sessionId = await createProviderSession(admin, operator);
    });

    afterAll(async () => {
      try {
        await checkout.query("rollback");
        await closer.query("rollback");
        await admin.query("begin");
        await admin.query(
          "delete from public.audit_logs where tenant_id = any($1::uuid[])",
          [tenants],
        );
        await admin.query(
          "delete from public.donations where tenant_id = any($1::uuid[])",
          [tenants],
        );
        await admin.query(
          "delete from public.tenants where id = any($1::uuid[])",
          [tenants],
        );
        await admin.query(
          "delete from authz.platform_operators where user_id = $1",
          [operator],
        );
        await admin.query("delete from auth.users where id = $1", [operator]);
        await admin.query("commit");
      } finally {
        await Promise.all([admin.end(), checkout.end(), closer.end()]);
      }
    });

    async function beginAsOperator(isolation: string) {
      await closer.query(`begin isolation level ${isolation}`);
      await closer.query("set local role authenticated");
      await closer.query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', '', true)",
        [
          JSON.stringify({
            sub: operator,
            role: "authenticated",
            aal: "aal2",
            session_id: sessionId,
          }),
        ],
      );
    }

    async function beginCheckout(tenantId: string) {
      await checkout.query("begin isolation level read committed");
      const lock = await checkout.query(SHARE_LOCK_SQL, [tenantId]);
      expect(lock.rows).toEqual([{ r: "active" }]);
      await checkout.query(
        "insert into public.donations (id, tenant_id, amount, currency, status, intake_format) values ($1, $2, 1500, 'usd', 'pending', 'legacy_header')",
        [randomUUID(), tenantId],
      );
    }

    async function waitsOnLock(pid: number, settled: Promise<Settled>) {
      let done = false;
      void settled.then(() => {
        done = true;
      });
      for (let i = 0; i < 100 && !done; i += 1) {
        const r = await admin.query(
          "select wait_event_type from pg_stat_activity where pid = $1",
          [pid],
        );
        if (r.rows[0]?.wait_event_type === "Lock") return true;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return false;
    }

    async function tenantStatus(tenantId: string) {
      return (
        await admin.query<{ status: string }>(
          "select status from public.tenants where id = $1",
          [tenantId],
        )
      ).rows[0]?.status;
    }

    it("sees a checkout that held the organization first: the close waits for it, then refuses", async () => {
      const tenantId = tenants[0]!;
      await beginCheckout(tenantId);
      await beginAsOperator("read committed");
      const close = settle(closer.query(CLOSE_SQL, [tenantId]));
      expect(await waitsOnLock(closerPid, close)).toBe(true);
      await checkout.query("commit");
      const outcome = await close;
      await closer.query("rollback");
      expect([outcome.code, outcome.message]).toEqual([
        "40001",
        "tenant_has_active_obligations",
      ]);
      expect(await tenantStatus(tenantId)).toBe("active");
    });

    it("blocks a checkout that arrives while the organization closes: it waits, then reads the organization closed", async () => {
      const tenantId = tenants[1]!;
      await beginAsOperator("read committed");
      const closed = await settle(closer.query(CLOSE_SQL, [tenantId]));
      expect(closed.code, closed.message).toBeNull();
      await checkout.query("begin isolation level read committed");
      const lock = settle(checkout.query(SHARE_LOCK_SQL, [tenantId]));
      expect(await waitsOnLock(checkoutPid, lock)).toBe(true);
      await closer.query("commit");
      const seen = await lock;
      await checkout.query("rollback");
      expect([seen.code, seen.result]).toEqual([null, "closed"]);
      expect(await tenantStatus(tenantId)).toBe("closed");
    });

    it("refuses to close under REPEATABLE READ, whose snapshot would miss a checkout that commits while the close waits", async () => {
      const tenantId = tenants[2]!;
      await beginCheckout(tenantId);
      await beginAsOperator("repeatable read");
      const close = settle(closer.query(CLOSE_SQL, [tenantId]));
      await waitsOnLock(closerPid, close);
      await checkout.query("commit");
      const outcome = await close;
      await closer.query(outcome.code ? "rollback" : "commit");
      const pending = await admin.query(
        "select count(*)::int as n from public.donations where tenant_id = $1 and status = 'pending'",
        [tenantId],
      );
      expect(pending.rows).toEqual([{ n: 1 }]);
      expect(
        [outcome.code, outcome.message, await tenantStatus(tenantId)],
        "the close must not commit an organization closed over a pending checkout",
      ).toEqual(["25001", "read_committed_required", "active"]);
    });

    it("refuses to close under SERIALIZABLE as well, before it reads or writes anything", async () => {
      const tenantId = tenants[3]!;
      await beginAsOperator("serializable");
      const outcome = await settle(closer.query(CLOSE_SQL, [tenantId]));
      await closer.query("rollback");
      expect([outcome.code, outcome.message]).toEqual([
        "25001",
        "read_committed_required",
      ]);
      expect(await tenantStatus(tenantId)).toBe("active");
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 lane A4 (wp3a #3b, #3c): closure reads a reconciled legacy refund by its own amount, and the handoff check names no always-true column (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const operator = randomUUID();
    let seq = 0;

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query("insert into auth.users (id) values ($1)", [operator]);
      await db.query("delete from authz.memberships where user_id = $1", [
        operator,
      ]);
      await db.query(
        "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'a4 closure', 'AL-2671 lane A4 closure operator')",
        [operator],
      );
    });

    afterAll(async () => {
      try {
        await db.query("rollback");
      } finally {
        await db.end();
      }
    });

    async function closeAsOperator(tenantId: string): Promise<Settled> {
      const sp = `sp_a4_close_${++seq}`;
      await db.query(`savepoint ${sp}`);
      try {
        const session = await createProviderSession(db, operator);
        await db.query("set local role authenticated");
        await db.query(
          "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', '', true)",
          [
            JSON.stringify({
              sub: operator,
              role: "authenticated",
              aal: "aal2",
              session_id: session,
            }),
          ],
        );
        const res = await db.query(CLOSE_SQL, [tenantId]);
        await db.query("reset role");
        await db.query(`release savepoint ${sp}`);
        return { code: null, message: "", result: res.rows[0]?.r };
      } catch (err) {
        await db.query(`rollback to savepoint ${sp}`);
        await db.query(`release savepoint ${sp}`);
        const e = err as { code?: string; message?: string };
        return { code: e.code ?? "?", message: e.message ?? String(err) };
      }
    }

    async function tenantWithRefund(input: {
      status: string;
      amount: number;
      refundAmount: number;
      refundIds: string[];
      attemptReference: string;
      attemptAmount: number;
    }) {
      const tenantId = randomUUID();
      const donationId = randomUUID();
      await db.query(
        "insert into public.tenants (id, name, slug, status) values ($1::uuid, 'A4 closure', 'a4-closure-' || $1::text, 'active')",
        [tenantId],
      );
      await db.query(
        `insert into public.donations (id, tenant_id, amount, currency, status, intake_format)
         values ($1, $2, $3, 'usd', 'completed', 'legacy_header')`,
        [donationId, tenantId, input.amount],
      );
      await db.query(
        `insert into public.contribution_refund_attempts (
           tenant_id, donation_id, idempotency_key, requested_amount, state,
           provider_outcome, provider_reference_id, finalized_at
         )
         values ($1, $2, 'a4-' || $3::text, $4, 'finalized',
                 '{"status": "local_update_failed"}'::jsonb, $3::text, now())`,
        [tenantId, donationId, input.attemptReference, input.attemptAmount],
      );
      await db.query(
        `update public.donations
            set refund_amount = $3, stripe_refund_ids = $4::text[], status = $5
          where tenant_id = $1 and id = $2`,
        [
          tenantId,
          donationId,
          input.refundAmount,
          input.refundIds,
          input.status,
        ],
      );
      return tenantId;
    }

    it("closes an organization whose only partial legacy refund the gift already records", async () => {
      const tenantId = await tenantWithRefund({
        status: "completed",
        amount: 5000,
        refundAmount: 2000,
        refundIds: ["re_a4_partial"],
        attemptReference: "re_a4_partial",
        attemptAmount: 2000,
      });
      const outcome = await closeAsOperator(tenantId);
      expect(outcome.code, outcome.message).toBeNull();
      expect(outcome.result).toMatchObject({
        previousStatus: "active",
        status: "closed",
        changed: true,
      });
    });

    it("still closes over a whole legacy refund the gift records", async () => {
      const tenantId = await tenantWithRefund({
        status: "refunded",
        amount: 5000,
        refundAmount: 5000,
        refundIds: ["re_a4_whole"],
        attemptReference: "re_a4_whole",
        attemptAmount: 5000,
      });
      const outcome = await closeAsOperator(tenantId);
      expect(outcome.code, outcome.message).toBeNull();
    });

    it("refuses while the gift does not yet record the refund the provider made", async () => {
      for (const unrecorded of [
        { refundAmount: 0, refundIds: [] as string[], attempt: "re_a4_none" },
        {
          refundAmount: 2000,
          refundIds: ["re_a4_other"],
          attempt: "re_a4_new",
        },
        {
          refundAmount: 1000,
          refundIds: ["re_a4_short"],
          attempt: "re_a4_short",
        },
      ]) {
        const tenantId = await tenantWithRefund({
          status: "completed",
          amount: 5000,
          refundAmount: unrecorded.refundAmount,
          refundIds: unrecorded.refundIds,
          attemptReference: unrecorded.attempt,
          attemptAmount: 2000,
        });
        const outcome = await closeAsOperator(tenantId);
        expect([unrecorded, outcome.code, outcome.message]).toEqual([
          unrecorded,
          "40001",
          "tenant_has_active_obligations",
        ]);
      }
    });

    it("checks the handoff target's provisioning row without the always-true completion test", async () => {
      const def = await db.query<{ def: string }>(
        "select pg_get_functiondef('platform.operator_handoff_target(uuid,uuid,text,text)'::regprocedure) as def",
      );
      expect(def.rows[0]?.def).not.toMatch(/core_completed_at/i);
    });
  },
);
