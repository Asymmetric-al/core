import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  createEveEngineeringMonitorDefaults,
  prepareEveEngineeringFinding,
} from "@asym/api/eve/engineering-monitors";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";

import { collectEveEngineeringMonitorEvidence } from "../../packages/eve-runtime/src/monitors/collect";
import { auditMonitor } from "../../packages/eve-runtime/src/monitors/sweep";

import type { EveEngineeringMonitorType } from "@asym/api/eve/engineering-monitors";
import type { Database } from "../../packages/database/types/supabase.generated";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-07-18T08:30:00.000Z");

function config(type: EveEngineeringMonitorType) {
  const match = createEveEngineeringMonitorDefaults({
    now: NOW.toISOString(),
    policyVersion: 7,
    tenantId: TENANT_ID,
  }).find((candidate) => candidate.type === type);

  assert.isDefined(match);

  return match;
}

describe("Eve engineering monitor collectors", () => {
  it("collects only completed failing CI runs", async () => {
    const findings = await collectEveEngineeringMonitorEvidence({
      config: config("ci_failure"),
      github: async () => ({
        workflow_runs: [
          {
            conclusion: "failure",
            head_sha: "abc123",
            html_url: "https://github.com/Asymmetric-al/core/actions/runs/42",
            id: 42,
            name: "CI",
            updated_at: NOW.toISOString(),
          },
          {
            conclusion: "success",
            head_sha: "def456",
            html_url: "https://github.com/Asymmetric-al/core/actions/runs/43",
            id: 43,
            name: "CI",
            updated_at: NOW.toISOString(),
          },
        ],
      }),
      now: NOW,
    });

    expect(findings).toEqual([
      expect.objectContaining({
        type: "ci_failure",
        checkId: "42",
        targetRevision: "abc123",
      }),
    ]);
  });

  it("applies the persisted stale-PR age and blocker rules", async () => {
    const findings = await collectEveEngineeringMonitorEvidence({
      config: config("stale_pull_request"),
      github: async () => [
        {
          draft: false,
          head: { sha: "abc123" },
          html_url: "https://github.com/Asymmetric-al/core/pull/42",
          labels: [{ name: "blocked" }],
          number: 42,
          updated_at: "2026-07-10T08:30:00.000Z",
        },
        {
          head: { sha: "def456" },
          draft: false,
          labels: [],
          html_url: "https://github.com/Asymmetric-al/core/pull/43",
          number: 43,
          updated_at: "2026-07-18T08:00:00.000Z",
        },
      ],
      now: NOW,
    });

    expect(findings).toEqual([
      expect.objectContaining({
        blocked: true,
        pullRequestNumber: 42,
        type: "stale_pull_request",
      }),
    ]);
  });

  it("separates failing eval workflows from ordinary CI failures", async () => {
    const findings = await collectEveEngineeringMonitorEvidence({
      config: config("failing_eval"),
      github: async () => ({
        workflow_runs: [
          {
            conclusion: "failure",
            head_sha: "abc123",
            html_url: "https://github.com/Asymmetric-al/core/actions/runs/42",
            id: 42,
            name: "Eve Runtime Evaluations",
            updated_at: NOW.toISOString(),
          },
          {
            conclusion: "failure",
            head_sha: "def456",
            html_url: "https://github.com/Asymmetric-al/core/actions/runs/43",
            id: 43,
            name: "CI",
            updated_at: NOW.toISOString(),
          },
        ],
      }),
      now: NOW,
    });

    expect(findings).toEqual([
      expect.objectContaining({
        caseId: "42",
        suite: "Eve Runtime Evaluations",
        type: "failing_eval",
      }),
    ]);
  });

  it("normalizes Dependabot and code-scanning alerts", async () => {
    const findings = await collectEveEngineeringMonitorEvidence({
      config: config("dependency_security_alert"),
      github: async (path) =>
        path.includes("dependabot")
          ? [
              {
                created_at: "2026-01-01T00:00:00.000Z",
                dependency: { package: { name: "zod" }, scope: "runtime" },
                html_url:
                  "https://github.com/Asymmetric-al/core/security/dependabot/42",
                number: 42,
                security_advisory: {
                  ghsa_id: "GHSA-1234",
                  severity: "critical",
                },
              },
            ]
          : [
              {
                created_at: "2026-01-01T00:00:00.000Z",
                html_url:
                  "https://github.com/Asymmetric-al/core/security/code-scanning/43",
                most_recent_instance: { ref: "refs/heads/main" },
                number: 43,
                rule: {
                  security_severity_level: "high",
                  tags: ["security"],
                },
              },
            ],
      now: NOW,
    });

    expect(findings.map((finding) => finding.type)).toEqual([
      "dependency_security_alert",
      "dependency_security_alert",
    ]);
    expect(findings.map((finding) => finding.targetId)).toEqual([
      "dependabot-alert:42",
      "code-scanning-alert:43",
    ]);
    expect(findings.map((finding) => finding.observedAt)).toEqual([
      NOW.toISOString(),
      NOW.toISOString(),
    ]);

    for (const evidence of findings) {
      expect(() =>
        prepareEveEngineeringFinding({
          config: config("dependency_security_alert"),
          evidence,
          now: NOW.toISOString(),
          runId: "22222222-2222-4222-8222-222222222222",
        }),
      ).not.toThrow();
    }
  });

  it("creates a run summary before inserting a monitor audit event", async () => {
    const writes: string[] = [];
    let runSummary: unknown;
    let auditEvent: unknown;

    const client = createClient<Database>(
      "https://example.supabase.co",
      "fixture",
      {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          async fetch(input, init) {
            const request = new Request(input, init);
            const { pathname } = new URL(request.url);

            if (
              request.method === "POST" &&
              pathname ===
                "/rest/v1/rpc/record_eve_governance_decision_for_worker"
            ) {
              writes.push("run_summary");
              runSummary = z
                .object({
                  p_record: z.looseObject({
                    id: z.string(),
                    status: z.string(),
                  }),
                })
                .parse(await request.json()).p_record;

              return Response.json(null);
            }

            if (
              request.method === "POST" &&
              pathname === "/rest/v1/eve_audit_events"
            ) {
              writes.push("audit_event");
              auditEvent = await request.json();

              return new Response(null, { status: 201 });
            }

            throw new Error(
              `Unexpected request: ${request.method} ${pathname}`,
            );
          },
        },
      },
    );

    const runId = "22222222-2222-4222-8222-222222222222";

    await auditMonitor({
      action: "engineering_monitor.collection_started",
      config: config("ci_failure"),
      evidence: { policyVersion: 7 },
      result: "started",
      runId,
      supabaseAdmin: client,
    });

    expect(writes).toEqual(["run_summary", "audit_event"]);
    expect(runSummary).toEqual(
      expect.objectContaining({ id: runId, status: "started" }),
    );
    expect(auditEvent).toEqual(expect.objectContaining({ run_id: runId }));
    expect(
      z.object({ decision_summary: z.string() }).parse(auditEvent)
        .decision_summary,
    ).toContain(
      "Follow-up: Engage the Active runs kill switch in the Eve operations workspace.",
    );
  });

  it("reports only PRs that touch the protected-area registry", async () => {
    const findings = await collectEveEngineeringMonitorEvidence({
      config: config("protected_area_pull_request"),
      github: async (path) => {
        if (path.includes("/files")) {
          return [
            {
              filename: ".env.production",
              status: "added",
              contents_url:
                "https://api.github.com/repos/Asymmetric-al/core/contents/.env.production?ref=abc123",
            },
          ];
        }

        if (path.endsWith("/pulls/42")) {
          return { changed_files: 1, head: { sha: "abc123" } };
        }

        return [
          {
            head: { sha: "abc123" },
            html_url: "https://github.com/Asymmetric-al/core/pull/42",
            number: 42,
            requested_reviewers: [{}],
          },
        ];
      },
      now: NOW,
    });

    expect(findings).toEqual([
      expect.objectContaining({
        pullRequestNumber: 42,
        reviewState: "review_requested",
        type: "protected_area_pull_request",
      }),
    ]);
    expect(
      findings[0]?.type === "protected_area_pull_request" &&
        findings[0].matchedRules.length,
    ).toBeGreaterThan(0);
  });

  it("emits only rate-limit scopes at or below the persisted threshold", async () => {
    const findings = await collectEveEngineeringMonitorEvidence({
      config: config("budget_rate_limit"),
      github: async () => ({
        resources: {
          core: { limit: 5000, remaining: 0, reset: 1_768_736_400 },
          graphql: {
            limit: 5000,
            remaining: 4000,
            reset: 1_768_736_400,
          },
        },
      }),
      now: NOW,
    });

    expect(findings).toEqual([
      expect.objectContaining({
        scope: "core",
        status: "exhausted",
        type: "budget_rate_limit",
      }),
    ]);
  });

  it("reports every low rate-limit scope GitHub returns and skips empty ones", async () => {
    const findings = await collectEveEngineeringMonitorEvidence({
      config: config("budget_rate_limit"),
      github: async () => ({
        resources: {
          code_search: null,
          core: { limit: 5000, remaining: 4000, reset: 1_768_736_400 },
          graphql: { limit: 0, remaining: 0, reset: 1_768_736_400 },
          search: { limit: 30, remaining: 2, reset: 1_768_736_400 },
        },
      }),
      now: NOW,
    });

    expect(findings).toEqual([
      expect.objectContaining({
        remaining: 2,
        scope: "search",
        status: "near_limit",
        total: 30,
        type: "budget_rate_limit",
      }),
    ]);
  });

  it("skips CI runs with missing identity, name, or failed conclusion", async () => {
    const run = {
      conclusion: "failure",
      head_sha: "abc123",
      html_url: "https://github.com/Asymmetric-al/core/actions/runs/42",
      id: 42,
      name: "CI",
      updated_at: NOW.toISOString(),
    };

    const findings = await collectEveEngineeringMonitorEvidence({
      config: config("ci_failure"),
      github: async () => ({
        workflow_runs: [
          { ...run, id: 0 },
          { ...run, id: null },
          { ...run, id: 44, name: null },
          { ...run, conclusion: null, id: 45 },
          { ...run, conclusion: "neutral", id: 46 },
          { ...run, conclusion: "timed_out", id: 47 },
        ],
      }),
      now: NOW,
    });

    expect(findings).toEqual([
      expect.objectContaining({
        checkId: "47",
        conclusion: "timed_out",
        type: "ci_failure",
      }),
    ]);
  });

  function monitorWriteOutage(fail: "summary" | "audit" | "both") {
    const writes: unknown[] = [];

    const client = createClient<Database>(
      "https://example.supabase.co",
      "fixture",
      {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          async fetch(input, init) {
            const request = new Request(input, init);

            const kind = request.url.endsWith("/eve_audit_events")
              ? "audit"
              : "summary";

            writes.push(await request.json());

            return fail === kind || fail === "both"
              ? Response.json({ message: "write unavailable" }, { status: 500 })
              : Response.json(true);
          },
        },
      },
    );

    return { client, writes };
  }

  it.each([
    { result: "succeeded", status: "completed", fail: "summary" },
    { result: "failed", status: "failed", fail: "summary" },
    { result: "succeeded", status: "completed", fail: "both" },
  ] as const)(
    "preserves a $result collection and attempts its audit when $fail writes fail",
    async ({ result, status, fail }) => {
      const runId = crypto.randomUUID();
      const { client, writes } = monitorWriteOutage(fail);
      const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

      onTestFinished(() => warn.mockRestore());
      await auditMonitor({
        action:
          result === "succeeded"
            ? "engineering_monitor.collection_completed"
            : "engineering_monitor.collection_failed",
        config: config("ci_failure"),
        evidence: { findingCount: 1 },
        result,
        runId,
        supabaseAdmin: client,
      });

      expect(writes).toMatchObject([
        { p_record: { id: runId, status } },
        { p_record: { id: runId, status } },
        { run_id: runId, result },
      ]);
      expect(warn.mock.calls).toEqual([
        ["Eve run summary update unconfirmed", { runId, status }],
        ...(fail === "both"
          ? [["Eve monitor audit unconfirmed", { runId, result }]]
          : []),
      ]);
    },
  );

  it.each(["summary", "audit"] as const)(
    "still blocks collection if the starting %s fails",
    async (fail) => {
      const { client, writes } = monitorWriteOutage(fail);

      await expect(
        auditMonitor({
          action: "engineering_monitor.collection_started",
          config: config("ci_failure"),
          evidence: { policyVersion: 7 },
          result: "started",
          runId: crypto.randomUUID(),
          supabaseAdmin: client,
        }),
      ).rejects.toThrow("write unavailable");
      expect(writes).toHaveLength(fail === "summary" ? 1 : 2);
    },
  );
});
