import { randomUUID } from "node:crypto";

import { Client } from "pg";
import type { QueryResult } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

import { observeQuery } from "./site-fixture";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import {
  BEGIN_SQL,
  beginArgs,
  removeTwoTenants,
  rest2aWorld,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Fixture, Hosts, Side } from "../issue-2681/wp8a-rest2a-harness";
import { createProviderSession } from "../shared/provider-session";
import {
  readColumn,
  readInteger,
  readOptionalColumn,
  readRequiredRow,
  readText,
} from "../../../fixtures/pg-results";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const CLOSE_SQL =
  "select public.set_tenant_status($1::uuid, 'closed', 'A4 close race') as r";

type Settled = { code: string | null; message: string; result?: unknown };

type World = { side: Side; hosts: Hosts };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate job requires TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

function refusal(error: unknown) {
  const fields = isRecord(error) ? error : undefined;

  return {
    code: readText(fields?.code ?? "?"),
    message: readText(fields?.message ?? String(error)),
  };
}

async function settle(query: Promise<QueryResult>): Promise<Settled> {
  let result: QueryResult;

  try {
    result = await query;
  } catch (error) {
    return refusal(error);
  }

  return {
    code: null,
    message: "",
    result: readOptionalColumn(result.rows[0], "r"),
  };
}

describe.skipIf(!ADMIN_URL)(
  "AL-2671 lane A4 (wp3a #1, fix round): the production checkout command (public.begin_line_gift as service_role) that runs while an operator closes the organization is either seen or blocked (real stack, committed sessions)",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    const checkout = new Client({ connectionString: ADMIN_URL });
    const closer = new Client({ connectionString: ADMIN_URL });
    const blocker = new Client({ connectionString: ADMIN_URL });
    const operator = randomUUID();
    const fixtures: Fixture[] = [];
    const worlds: World[] = [];
    let sessionId = "";
    let closerPid = 0;
    let checkoutPid = 0;

    beforeAll(async () => {
      await Promise.all([
        admin.connect(),
        checkout.connect(),
        closer.connect(),
        blocker.connect(),
      ]);
      closerPid = readInteger(
        readColumn(
          (await closer.query("select pg_backend_pid() as p")).rows[0],
          "p",
        ),
      );
      checkoutPid = readInteger(
        readColumn(
          (await checkout.query("select pg_backend_pid() as p")).rows[0],
          "p",
        ),
      );

      for (let i = 0; i < 2; i += 1) {
        const world = await rest2aWorld(admin);
        fixtures.push(world.fx);
        worlds.push(
          { side: world.A, hosts: world.hostsA },
          { side: world.B, hosts: world.hostsB },
        );
      }

      await admin.query("begin");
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

    afterEach(async () => {
      await blocker.query("rollback");
      await closer.query("rollback");
      await checkout.query("rollback");
    });

    afterAll(async () => {
      try {
        const tenants = worlds.map((world) => world.side.tenant);
        await admin.query("begin");
        await admin.query("set local session_replication_role = replica");

        for (const table of [
          "public.donor_portal_hosts",
          "public.site_domains",
          "public.sites",
        ]) {
          await admin.query(
            `delete from ${table} where tenant_id = any($1::uuid[])`,
            [tenants],
          );
        }

        await admin.query("commit");

        for (const fx of fixtures) {
          await removeTwoTenants(admin, fx);
        }

        await admin.query("begin");
        await admin.query(
          "delete from authz.platform_operators where user_id = $1",
          [operator],
        );
        await admin.query("delete from auth.users where id = $1", [operator]);
        await admin.query("commit");
      } finally {
        await Promise.all([
          admin.end(),
          checkout.end(),
          closer.end(),
          blocker.end(),
        ]);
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

    async function beginCheckout() {
      await checkout.query("begin isolation level read committed");
      await checkout.query(
        "select pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await checkout.query("set local role service_role");
    }

    function checkoutGift(world: World) {
      return settle(
        checkout.query(
          BEGIN_SQL,
          beginArgs({
            host: world.hosts.site,
            lines: [{ fund: world.side.fund, amount: 1500 }],
          }),
        ),
      );
    }

    async function holdSiteDomain(world: World) {
      await blocker.query("begin");
      await blocker.query(
        "select 1 from public.site_domains where host = $1 for update",
        [world.hosts.site],
      );
    }

    async function waitsOnLock(pid: number, settled: Promise<Settled>) {
      const progress = observeQuery(settled);

      for (let i = 0; i < 100 && !progress.settled(); i += 1) {
        const r = await admin.query(
          "select wait_event_type from pg_stat_activity where pid = $1",
          [pid],
        );

        if (readOptionalColumn(r.rows[0], "wait_event_type") === "Lock") {
          return true;
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 50);
        });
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

    async function giftWork(tenantId: string) {
      return (
        await admin.query<{ gifts: number; requests: number }>(
          `select (select count(*)::int from public.donations where tenant_id = $1) as gifts,
                  (select count(*)::int from public.donation_saga_outbox where tenant_id = $1) as requests`,
          [tenantId],
        )
      ).rows[0];
    }

    it("sees a checkout that holds the organization first: the close waits for the checkout's organization lock, then refuses, and the checkout's gift and provider request stand", async () => {
      const world = readRequiredRow(worlds[0]);
      await holdSiteDomain(world);
      await beginCheckout();
      const gift = checkoutGift(world);
      await expect(
        waitsOnLock(checkoutPid, gift),
        "the checkout pauses at the Site, after it has taken the organization",
      ).resolves.toBe(true);
      await beginAsOperator("read committed");
      const close = settle(closer.query(CLOSE_SQL, [world.side.tenant]));
      await expect(
        waitsOnLock(closerPid, close),
        "the close must wait for the checkout's organization lock",
      ).resolves.toBe(true);
      await blocker.query("rollback");
      const created = await gift;
      expect(created.code, created.message).toBeNull();
      expect(created.result).toMatchObject({ outcome: "created" });
      await checkout.query("commit");
      const outcome = await close;
      await closer.query("rollback");
      expect([outcome.code, outcome.message]).toEqual([
        "40001",
        "tenant_has_active_obligations",
      ]);
      await expect(tenantStatus(world.side.tenant)).resolves.toBe("active");
      await expect(giftWork(world.side.tenant)).resolves.toEqual({
        gifts: 1,
        requests: 1,
      });
    });

    it("blocks a checkout that arrives while the organization closes: it waits, then refuses as the organization is closed, with no gift and no provider request", async () => {
      const world = readRequiredRow(worlds[1]);
      await beginAsOperator("read committed");
      const closed = await settle(closer.query(CLOSE_SQL, [world.side.tenant]));
      expect(closed.code, closed.message).toBeNull();
      await beginCheckout();
      const gift = checkoutGift(world);
      await expect(
        waitsOnLock(checkoutPid, gift),
        "the checkout must wait for the closing organization",
      ).resolves.toBe(true);
      await closer.query("commit");
      const refused = await gift;
      await checkout.query("rollback");
      expect([refused.code, refused.message]).toEqual([
        "55000",
        "organization_inactive",
      ]);
      await expect(tenantStatus(world.side.tenant)).resolves.toBe("closed");
      await expect(giftWork(world.side.tenant)).resolves.toEqual({
        gifts: 0,
        requests: 0,
      });
    });

    it("refuses to close under REPEATABLE READ, whose snapshot would miss a checkout that commits while the close waits", async () => {
      const world = readRequiredRow(worlds[2]);
      await beginCheckout();
      const created = await checkoutGift(world);
      expect(created.code, created.message).toBeNull();
      await beginAsOperator("repeatable read");
      const close = settle(closer.query(CLOSE_SQL, [world.side.tenant]));
      await waitsOnLock(closerPid, close);
      await checkout.query("commit");
      const outcome = await close;
      await closer.query(outcome.code ? "rollback" : "commit");
      await expect(giftWork(world.side.tenant)).resolves.toEqual({
        gifts: 1,
        requests: 1,
      });
      expect(
        [outcome.code, outcome.message, await tenantStatus(world.side.tenant)],
        "the close must not commit an organization closed over a pending checkout",
      ).toEqual(["25001", "read_committed_required", "active"]);
    });

    it("refuses to close under SERIALIZABLE as well, before it reads or writes anything", async () => {
      const world = readRequiredRow(worlds[3]);
      await beginAsOperator("serializable");

      const outcome = await settle(
        closer.query(CLOSE_SQL, [world.side.tenant]),
      );

      await closer.query("rollback");
      expect([outcome.code, outcome.message]).toEqual([
        "25001",
        "read_committed_required",
      ]);
      await expect(tenantStatus(world.side.tenant)).resolves.toBe("active");
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 lane A4 (wp3a #3b, #3c): closure reads a reconciled legacy refund by its own amount, and the handoff check names no always-true column (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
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

        return {
          code: null,
          message: "",
          result: readOptionalColumn(res.rows[0], "r"),
        };
      } catch (error) {
        await db.query(`rollback to savepoint ${sp}`);
        await db.query(`release savepoint ${sp}`);

        return refusal(error);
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
