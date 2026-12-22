import { loadEveEngineeringMonitorAdminView } from "@asym/api/eve/engineering-monitors";
import { describe, expect, it } from "vitest";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

const TENANT = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const NOW = "2026-12-05T12:00:00.000Z";

function config(id: string, type: string) {
  return {
    id,
    tenant_id: TENANT,
    monitor_type: type,
    enabled: false,
    paused: true,
    source_type: "schedule",
    schedule: "*/5 * * * *",
    threshold: {},
    severity_rules: {},
    destination_policy: { kind: "none", minimumSeverity: "high" },
    owner_key: "platform-engineering",
    repo_owner: "Asymmetric-al",
    repo_name: "core",
    dedupe_window_seconds: 3600,
    freshness_window_seconds: 3600,
    policy_version: 1,
    checkpoint: null,
    next_run_at: NOW,
    last_run_at: NOW,
  };
}

function run(id: number, monitor: string, status: string, count: number) {
  const started = new Date(Date.parse(NOW) + id * 300_000).toISOString();

  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    tenant_id: TENANT,
    monitor_id: monitor,
    status,
    finding_count: count,
    started_at: started,
    completed_at: status === "running" ? null : started,
    reason: null,
  };
}

describe("Eve engineering monitor admin view", () => {
  it("keeps each monitor's latest started run independent of the tenant's 50 most recent runs and lease releases", async () => {
    const configs = [
      config("quiet", "ci_failure"),
      { ...config("busy", "failing_eval"), last_run_at: null },
      config("never-started", "stale_pull_request"),
    ];

    const ledger = strictTableClient({
      eve_engineering_monitor_runs: [
        run(1, "quiet", "succeeded", 7),
        run(2, "quiet", "failed", 3),
        ...Array.from({ length: 51 }, (_, i) =>
          run(i + 3, "busy", "blocked", 0),
        ),
        run(54, "busy", "running", 0),
        { ...run(55, "quiet", "suppressed", 0), tenant_id: OTHER },
      ],
    });

    const sessionClient = createFakeSupabaseClient(async (input, init) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      const table = pathname.slice("/rest/v1/".length);
      expect(searchParams.get("tenant_id")).toBe(`eq.${TENANT}`);

      if (table === "eve_engineering_findings") {
        return new Headers(init?.headers).get("prefer")?.includes("count=exact")
          ? Response.json([], { headers: { "content-range": "*/0" } })
          : Response.json([]);
      }

      if (table === "eve_engineering_monitor_runs") {
        const result = await ledger
          .from(table)
          .select(searchParams.get("select") ?? "")
          .eq("tenant_id", TENANT)
          .order("started_at", {
            ascending: searchParams.get("order") !== "started_at.desc",
          })
          .limit(Number(searchParams.get("limit")));

        return Response.json(result.data);
      }

      expect(table).toBe("eve_engineering_monitor_configs");
      expect(searchParams.get("select")).toContain(
        "last_run:eve_engineering_monitor_runs(status,finding_count)",
      );
      expect(searchParams.get("last_run.tenant_id")).toBe(`eq.${TENANT}`);
      expect(searchParams.get("last_run.order")).toBe(
        "started_at.desc,id.desc",
      );
      expect(searchParams.get("last_run.limit")).toBe("1");

      const rows = await Promise.all(
        configs.map(async (row) => {
          const result = await ledger
            .from("eve_engineering_monitor_runs")
            .select("status,finding_count")
            .eq("tenant_id", row.tenant_id)
            .eq("monitor_id", row.id)
            .order("started_at", { ascending: false })
            .order("id", { ascending: false })
            .limit(1);

          return { ...row, last_run: result.data };
        }),
      );

      return Response.json(rows);
    });

    const view = await loadEveEngineeringMonitorAdminView({
      sessionClient,
      tenantId: TENANT,
    });

    expect(view.findings).toEqual([]);
    expect(view.recentRuns).toHaveLength(50);
    expect(new Set(view.recentRuns.map((item) => item.monitorId))).toEqual(
      new Set(["busy"]),
    );
    expect(view.configs.map((row) => [row.id, row.lastRun])).toEqual([
      ["quiet", { status: "failed", findingCount: 3 }],
      ["busy", { status: "running", findingCount: 0 }],
      ["never-started", null],
    ]);
  });
});
