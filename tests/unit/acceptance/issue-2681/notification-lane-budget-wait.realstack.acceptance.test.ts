import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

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
import { readBoolean, readRows } from "./postgres-result";

const WEBHOOK = "https://discord.com/api/webhooks/2681/lane-budget-token";

const http = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock("@asym/database/supabase/admin", async () => {
  const harness = await import("./wp8b-3-p3-harness");

  return {
    getAdminClient: () => {
      const service = harness.serviceClient(
        process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "",
      );

      return {
        client: {
          ...service,
          rpc: (name: string, params?: Parameters<typeof service.rpc>[1]) =>
            name === "read_eve_governance_for_worker"
              ? Promise.resolve({
                  data: {
                    release_enabled: true,
                    emergency_off: false,
                    kill_switch_state: OPEN_SWITCHES,
                    policy_status: "ready",
                    policy_summary: null,
                    state_version: 7,
                    updated_at: new Date().toISOString(),
                  },
                  error: null,
                })
              : service.rpc(name, params),
        },
        error: null,
      };
    },
  };
});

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
      vi.stubGlobal("fetch", vi.fn(discord));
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
      await removeLaneOrgs(db, orgs).catch(() => undefined);
      await db.end();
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
