import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { z } from "zod";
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
  ADMIN_URL,
  IN_MIGRATE_JOB,
  laneAttempts,
  laneOrg,
  laneRecord,
  laneRow,
  pauseLaneOrgs,
  removeLaneOrgs,
} from "./notification-lane-harness";
import type { LaneOrg } from "./notification-lane-harness";
import { runEveNotificationSweep } from "../../../../packages/eve-runtime/src/notifications/sweep";
import { serviceClient } from "./wp8b-3-p3-harness";
import { readBoolean, readRow, readRows, readText } from "./postgres-result";

const WEBHOOK = "https://discord.com/api/webhooks/2681/lane-budget-token";

vi.hoisted(() => {
  if (process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL) {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "notification-test-client");
  }
});

const http = { calls: new Array<string>() };
const transportFailures: unknown[] = [];

afterEach(() => {
  if (transportFailures.length > 0) {
    throw new AggregateError(
      transportFailures.splice(0),
      "Unexpected budget sweep traffic",
    );
  }
});

function rejectedSweepQuery(error: unknown) {
  const failure = readRow(error);
  transportFailures.push(new Error(readText(failure.message)));

  return Response.json(failure, { status: 400 });
}

const budgetCommands = new Set([
  "due_eve_notification_records",
  "claim_eve_notification_record",
  "read_eve_notification_worker_context",
  "consult_eve_runtime_budget_policy",
  "defer_eve_notification_attempt",
  "complete_eve_notification_attempt",
]);

async function discord(input: RequestInfo | URL) {
  const url = String(input instanceof Request ? input.url : input);
  http.calls.push(url);

  if (url !== `${WEBHOOK}?wait=true`) {
    throw new Error("Unexpected notification destination");
  }

  return Response.json(
    { id: `discord-${randomUUID()}` },
    {
      status: 200,
      headers: { "content-type": "application/json" },
    },
  );
}

async function sweepRequest(input: RequestInfo | URL, init?: RequestInit) {
  try {
    const request = new Request(input, init);
    const { method, headers } = request;
    const { origin, pathname, searchParams } = new URL(request.url);

    if (method === "POST" && request.url === `${WEBHOOK}?wait=true`) {
      return await discord(request);
    }

    if (
      origin !== "https://example.supabase.co" ||
      headers.get("apikey") !== "notification-test-client" ||
      headers.get("authorization") !== "Bearer notification-test-client"
    ) {
      throw new Error("Unexpected budget sweep client");
    }

    const client = serviceClient(ADMIN_URL);
    const rpc = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];

    if (rpc && method === "POST" && !searchParams.size) {
      const params = readRow(await request.json());

      if (
        rpc === "read_eve_governance_for_worker" &&
        !Object.keys(params).length
      ) {
        return Response.json({
          release_enabled: true,
          emergency_off: false,
          kill_switch_state: OPEN_SWITCHES,
          policy_status: "ready",
          policy_summary: null,
          state_version: 7,
          updated_at: new Date().toISOString(),
        });
      }

      if (!budgetCommands.has(rpc)) {
        throw new Error("Unexpected budget sweep RPC");
      }

      const { data, error } = await client.rpc(rpc, params);

      if (error !== null) {
        return rejectedSweepQuery(error);
      }

      return Response.json(data);
    }

    const table = /^\/rest\/v1\/([a-z_]+)$/.exec(pathname)?.[1];

    if (
      method === "POST" &&
      !searchParams.size &&
      (table === "eve_session_ownership" || table === "eve_audit_events")
    ) {
      const row = z.record(z.string(), z.json()).parse(await request.json());
      const { data, error } = await client.from(table).insert(row);

      if (error !== null) {
        if (
          table === "eve_session_ownership" &&
          readRow(error).code === "23505"
        ) {
          return Response.json(error, { status: 409 });
        }

        return rejectedSweepQuery(error);
      }

      return Response.json(data);
    }

    if (
      method === "GET" &&
      searchParams.size === 2 &&
      (table === "eve_session_ownership" ||
        table === "eve_notification_records")
    ) {
      const field = table === "eve_session_ownership" ? "session_id" : "id";
      const columns = readText(searchParams.get("select"));
      const value = readText(searchParams.get(field));

      if (!value.startsWith("eq.") || !/^[a-z_]+(?:,[a-z_]+)*$/.test(columns)) {
        throw new Error("Unexpected budget sweep query");
      }

      const { data, error } = await client
        .from(table)
        .select(columns)
        .eq(field, value.slice(3));

      if (error !== null) {
        return rejectedSweepQuery(error);
      }

      return Response.json(data);
    }

    throw new Error("Unexpected budget sweep request");
  } catch (error) {
    transportFailures.push(error);
    throw error;
  }
}

const OPEN_SWITCHES = {
  all_automation: false,
  active_runs: false,
  github_actions: false,
  production_writes: false,
  sandbox_networking: false,
  dynamic_workflows: false,
  model_policy_changes: false,
  force_approval: false,
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 R2: an alert over its organization's hourly limit waits for the next window, more severe first (real stack, real budget consult)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const orgs: LaneOrg[] = [];
    let saved: ReturnType<typeof readRows>[number] | undefined;

    const spend = async (tenant: string, left: number) =>
      await db.query(
        `INSERT INTO public.eve_budget_usage_windows
           (tenant_id, budget_id, window_started_at, used_requests)
         SELECT $1, b.id, w.started, b.max_requests - $2
           FROM public.eve_operational_budgets AS b
          CROSS JOIN LATERAL (VALUES
            (pg_catalog.to_timestamp(floor(extract(epoch FROM pg_catalog.now()) / b.window_seconds) * b.window_seconds)),
            (pg_catalog.to_timestamp((floor(extract(epoch FROM pg_catalog.now()) / b.window_seconds) + 1) * b.window_seconds))
          ) AS w(started)
          WHERE b.scope_type = 'expensive_feature'
            AND b.scope_id = 'operator-notifications'
         ON CONFLICT (tenant_id, budget_id, window_started_at)
         DO UPDATE SET used_requests = EXCLUDED.used_requests`,
        [tenant, left],
      );

    const waitsForWindow = async (id: string) => {
      const result = await db.query(
        `SELECT r.next_attempt_at > pg_catalog.clock_timestamp()
                  AND (extract(epoch FROM r.next_attempt_at)::numeric % b.window_seconds) < 5 AS waits
             FROM public.eve_notification_records AS r,
                  public.eve_operational_budgets AS b
            WHERE r.id = $1
              AND b.scope_type = 'expensive_feature'
              AND b.scope_id = 'operator-notifications'`,
        [id],
      );

      const waits = readRows(result.rows)[0]?.waits;

      return waits === null || waits === undefined ? waits : readBoolean(waits);
    };

    beforeAll(async () => {
      await db.connect();
      saved = readRows(
        (
          await db.query(
            "SELECT release_enabled, emergency_off, policy_status, kill_switch_state FROM public.eve_governance_state WHERE id = 'global'",
          )
        ).rows,
      )[0];
      await db.query(
        "UPDATE public.eve_governance_state SET release_enabled = true, emergency_off = false, policy_status = 'ready', kill_switch_state = $1::jsonb WHERE id = 'global'",
        [JSON.stringify(OPEN_SWITCHES)],
      );
      vi.stubEnv("EVE_DISCORD_WEBHOOK_URL", WEBHOOK);
      vi.stubGlobal("fetch", vi.fn(sweepRequest));
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();

      if (saved) {
        await db.query(
          "UPDATE public.eve_governance_state SET release_enabled = $1, emergency_off = $2, policy_status = $3, kill_switch_state = $4::jsonb WHERE id = 'global'",
          [
            saved.release_enabled,
            saved.emergency_off,
            saved.policy_status,
            JSON.stringify(saved.kill_switch_state),
          ],
        );
      }

      await pauseLaneOrgs(db, orgs).catch(() => undefined);

      try {
        await removeLaneOrgs(db, orgs);
      } finally {
        await db.end();
      }
    });

    it("behind a full window every alert waits, unsent and not suppressed, until the database's next window; when it opens with one delivery left the critical alert is sent ahead of the older low one, which waits again, and an alert whose delivery time ended meanwhile is never sent", async () => {
      const a = await laneOrg(db, "Budget wait");
      orgs.push(a);
      vi.stubEnv("EVE_GITHUB_TENANT_ID", a.tenant);

      const low = await laneRecord(db, a.tenant, {
        severity: "low",
        createdIn: -900,
        nextIn: -600,
      });

      const critical = await laneRecord(db, a.tenant, {
        severity: "critical",
        createdIn: -300,
        nextIn: -60,
      });

      const lapsing = await laneRecord(db, a.tenant, {
        severity: "high",
        createdIn: -900,
        nextIn: -500,
        deliveryIn: 3000,
      });

      await spend(a.tenant, 0);

      await runEveNotificationSweep();

      expect(http.calls).toEqual([]);

      for (const id of [low, critical, lapsing]) {
        await expect(laneRow(db, id)).resolves.toMatchObject({
          status: "pending",
          attempt_count: 0,
          lease_token: null,
          provider_response_class: "budget_exhausted",
        });
        await expect(waitsForWindow(id)).resolves.toBe(true);
        await expect(laneAttempts(db, id)).resolves.toEqual([]);
      }

      await db.query(
        `UPDATE public.eve_notification_records
            SET next_attempt_at = pg_catalog.now() - CASE id WHEN $1::uuid THEN interval '20 seconds' ELSE interval '10 seconds' END
          WHERE id = ANY($2::uuid[])`,
        [low, [low, critical, lapsing]],
      );
      await db.query(
        "UPDATE public.eve_notification_records SET delivery_expires_at = pg_catalog.now() - interval '1 second' WHERE id = $1",
        [lapsing],
      );
      await spend(a.tenant, 1);

      await runEveNotificationSweep();

      expect(http.calls).toEqual([`${WEBHOOK}?wait=true`]);
      await expect(laneRow(db, critical)).resolves.toMatchObject({
        status: "delivered",
        attempt_count: 1,
      });
      await expect(laneRow(db, low)).resolves.toMatchObject({
        status: "pending",
        attempt_count: 0,
        provider_response_class: "budget_exhausted",
      });
      await expect(waitsForWindow(low)).resolves.toBe(true);
      await expect(laneRow(db, lapsing)).resolves.toMatchObject({
        status: "pending",
        attempt_count: 0,
      });
      await expect(laneAttempts(db, lapsing)).resolves.toEqual([]);
    });
  },
);
