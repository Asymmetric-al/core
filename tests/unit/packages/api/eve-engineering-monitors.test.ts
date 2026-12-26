import { createServiceEveAuditIdentity } from "@asym/api/eve/audit";
import {
  createEveEngineeringFindingDedupeKey,
  createEveEngineeringMonitorDefaults,
  EVE_ENGINEERING_MONITOR_TYPES,
  evaluateEveEngineeringMonitorGate,
  isEveProductOpportunityMonitor,
  loadEveEngineeringFindingByDedupe,
  parseEveEngineeringMonitorType,
  prepareEveEngineeringFinding,
} from "@asym/api/eve/engineering-monitors";
import { publishEveGithubMonitorComment } from "@asym/api/eve/github-review";
import { describe, expect, it, vi } from "vitest";

import { strictReadFetch } from "./admin/organization-funds-fixture";
import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { assertNever } from "../../../../packages/api/src/eve/value-guards";
import { STOPS_DURING_RUN } from "../../helpers/eve-governance-stops";
import { defined } from "../../../../packages/api/tests/fixtures/defined";

import type { EveAuditEventRecord } from "@asym/api/eve/audit";
import type {
  EveEngineeringMonitorConfig,
  EveEngineeringMonitorEvidence,
} from "@asym/api/eve/engineering-monitors";
import type { EveGovernanceSnapshot } from "@asym/api/eve/governance";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const NOW = "2026-07-18T08:30:00.000Z";

function config(type: EveEngineeringMonitorConfig["type"]) {
  return {
    ...defined(
      createEveEngineeringMonitorDefaults({
        now: NOW,
        policyVersion: 7,
        tenantId: TENANT_ID,
      }).find((candidate) => candidate.type === type),
    ),
    enabled: true,
    paused: false,
  };
}

const governance: EveGovernanceSnapshot = {
  source: "persisted",
  releaseEnabled: true,
  emergencyOff: false,
  killSwitchState: {
    all_automation: false,
    active_runs: false,
    github_actions: false,
    production_writes: false,
    sandbox_networking: false,
    dynamic_workflows: false,
    model_policy_changes: false,
    force_approval: false,
  },
  policyStatus: "ready",
  stateVersion: 7,
  updatedAt: NOW,
};

function evidence(
  type: EveEngineeringMonitorConfig["type"],
): EveEngineeringMonitorEvidence {
  const base = {
    observedAt: NOW,
    repository: "Asymmetric-al/core" as const,
    safeUrl: "https://github.com/Asymmetric-al/core/actions/runs/42",
    targetId: "target:42",
    targetRevision: "abc123",
  };

  switch (type) {
    case "ci_failure": {
      return {
        ...base,
        type,
        checkId: "42",
        conclusion: "failure",
        workflowName: "CI",
      };
    }

    case "stale_pull_request": {
      return {
        ...base,
        type,
        blocked: false,
        draft: false,
        lastActivityAt: "2026-07-10T08:30:00.000Z",
        pullRequestNumber: 42,
        thresholdSeconds: 604_800,
      };
    }

    case "failing_eval": {
      return {
        ...base,
        type,
        caseId: "case-42",
        deterministicStatus: "failed",
        judgeStatus: "not_used",
        suite: "Eve Runtime Evaluations",
      };
    }

    case "dependency_security_alert": {
      return {
        ...base,
        type,
        advisoryId: "GHSA-1234",
        advisorySeverity: "critical",
        affectedScope: "zod:runtime",
        alertSource: "dependabot",
      };
    }

    case "protected_area_pull_request": {
      return {
        ...base,
        type,
        matchedRules: ["environment-file"],
        pullRequestNumber: 42,
        reviewState: "review_requested",
      };
    }

    case "budget_rate_limit": {
      return {
        ...base,
        type,
        remaining: 0,
        resetAt: "2026-07-18T09:00:00.000Z",
        scope: "core",
        status: "exhausted",
        total: 5000,
      };
    }

    default: {
      return assertNever(type);
    }
  }
}

describe("Eve engineering health monitors", () => {
  it("defines exactly six disabled, paused, destinationless defaults", () => {
    const values = createEveEngineeringMonitorDefaults({
      now: NOW,
      policyVersion: 7,
      tenantId: TENANT_ID,
    });

    expect(values.map((value) => value.type)).toEqual([
      ...EVE_ENGINEERING_MONITOR_TYPES,
    ]);
    expect(values).toHaveLength(6);
    expect(
      values.every(
        (value) =>
          !value.enabled &&
          value.paused &&
          value.destinationPolicy.kind === "none",
      ),
    ).toBe(true);
  });

  it("fails closed for product-opportunity and unknown monitor types", () => {
    expect(isEveProductOpportunityMonitor("product_opportunity_scan")).toBe(
      true,
    );
    expect(() =>
      parseEveEngineeringMonitorType("product_opportunity_scan"),
    ).toThrow("Invalid option");
    expect(() => parseEveEngineeringMonitorType("customer_health")).toThrow(
      "Invalid option",
    );
  });

  it("requires enabled, unpaused, current-policy Core scope and active governance", () => {
    expect(
      evaluateEveEngineeringMonitorGate({
        config: config("ci_failure"),
        governance,
      }),
    ).toEqual({ allowed: true, reason: "allowed" });
    expect(
      evaluateEveEngineeringMonitorGate({
        config: { ...config("ci_failure"), paused: true },
        governance,
      }).reason,
    ).toBe("paused");
    expect(
      evaluateEveEngineeringMonitorGate({
        config: { ...config("ci_failure"), policyVersion: 6 },
        governance,
      }).reason,
    ).toBe("policy_version_mismatch");
    expect(
      evaluateEveEngineeringMonitorGate({
        config: config("ci_failure"),
        governance: { ...governance, releaseEnabled: false },
      }).reason,
    ).toBe("governance_blocked");
  });

  it.each(EVE_ENGINEERING_MONITOR_TYPES)(
    "normalizes minimum safe %s evidence",
    (type) => {
      const finding = prepareEveEngineeringFinding({
        config: config(type),
        evidence: evidence(type),
        now: NOW,
        runId: "22222222-2222-4222-8222-222222222222",
      });

      expect(finding.signalType).toBe(type);
      expect(finding.observationCount).toBe(1);
      expect(finding.safeEvidence).not.toHaveProperty("rawLogs");
    },
  );

  it("rejects stale evidence, mismatched types, non-GitHub references, and business data", () => {
    expect(() =>
      prepareEveEngineeringFinding({
        config: config("ci_failure"),
        evidence: {
          ...evidence("ci_failure"),
          observedAt: "2026-01-01T00:00:00.000Z",
        },
        now: NOW,
        runId: crypto.randomUUID(),
      }),
    ).toThrow("stale");
    expect(() =>
      prepareEveEngineeringFinding({
        config: config("ci_failure"),
        evidence: evidence("failing_eval"),
        now: NOW,
        runId: crypto.randomUUID(),
      }),
    ).toThrow("does not match");
    expect(() =>
      prepareEveEngineeringFinding({
        config: config("ci_failure"),
        evidence: {
          ...evidence("ci_failure"),
          safeUrl: "https://example.com/run",
        },
        now: NOW,
        runId: crypto.randomUUID(),
      }),
    ).toThrow("Engineering monitor evidence must link to github.com.");
    expect(() =>
      prepareEveEngineeringFinding({
        config: config("ci_failure"),
        evidence: {
          ...evidence("ci_failure"),
          workflowName: "donor email: donor@example.com",
        },
        now: NOW,
        runId: crypto.randomUUID(),
      }),
    ).toThrow("data boundary");
  });

  it("finds a finding only by its own organization and key", async () => {
    const row = {
      tenant_id: TENANT_ID,
      id: "44444444-4444-4444-8444-444444444444",
      monitor_id: "monitor:ci_failure",
      run_id: "22222222-2222-4222-8222-222222222222",
      signal_type: "ci_failure",
      target_id: "target:42",
      target_revision: "abc123",
      first_observed_at: NOW,
      last_observed_at: NOW,
      severity: "high",
      status: "open",
      dedupe_key: "a".repeat(64),
      policy_version: 7,
      safe_evidence: {},
      decision_summary: "CI failed.",
      observation_count: 3,
    };

    const other = {
      ...row,
      tenant_id: "99999999-9999-4999-8999-999999999999",
      id: "55555555-5555-4555-8555-555555555555",
      observation_count: 8,
    };

    const otherKey = {
      ...row,
      id: "66666666-6666-4666-8666-666666666666",
      dedupe_key: "b".repeat(64),
      observation_count: 5,
    };

    const find = (rows: (typeof row)[]) =>
      loadEveEngineeringFindingByDedupe({
        dedupeKey: row.dedupe_key,
        supabaseAdmin: createFakeSupabaseClient(
          strictReadFetch({ eve_engineering_findings: rows }),
        ),
        tenantId: TENANT_ID,
      });

    await expect(find([other])).resolves.toBeUndefined();
    await expect(find([otherKey])).resolves.toBeUndefined();
    await expect(find([other, otherKey, row])).resolves.toMatchObject({
      id: "44444444-4444-4444-8444-444444444444",
      tenantId: TENANT_ID,
      observationCount: 3,
    });
  });

  it("deduplicates rolling signals and reopens resolved findings", () => {
    const first = prepareEveEngineeringFinding({
      config: config("stale_pull_request"),
      evidence: evidence("stale_pull_request"),
      now: NOW,
      runId: crypto.randomUUID(),
    });

    const nextEvidence = {
      ...evidence("stale_pull_request"),
      targetRevision: "def456",
    } satisfies EveEngineeringMonitorEvidence;

    expect(
      createEveEngineeringFindingDedupeKey({
        evidence: nextEvidence,
        monitorId: first.monitorId,
      }),
    ).toBe(first.dedupeKey);

    const reopened = prepareEveEngineeringFinding({
      config: config("stale_pull_request"),
      evidence: nextEvidence,
      existing: { ...first, status: "resolved" },
      now: NOW,
      runId: crypto.randomUUID(),
    });

    expect(reopened.status).toBe("open");
    expect(reopened.observationCount).toBe(2);
  });

  const monitorComment = {
    accountableTrigger: "schedule:ci",
    body: "CI is failing for the current revision.",
    dedupeKey: "a".repeat(64),
    headSha: "abc123",
    identity: createServiceEveAuditIdentity({
      initiatorId: "schedule:ci",
      initiatorType: "schedule",
      serviceId: "eve-monitor-scheduler",
      tenantId: TENANT_ID,
    }),
    installationId: 42,
    owner: "Asymmetric-al",
    pullRequestNumber: 42,
    repo: "core",
    runId: "33333333-3333-4333-8333-333333333333",
  } as const;

  it("publishes comments only after both governance and policy allow", async () => {
    const append = vi
      .fn<(record: EveAuditEventRecord) => Promise<void>>()
      .mockResolvedValue(undefined);

    const postComment = vi
      .fn()
      .mockResolvedValue({ posted: true, resourceId: "99" });

    const result = await publishEveGithubMonitorComment(monitorComment, {
      auditStore: { append },
      consultPolicy: vi.fn().mockResolvedValue({
        actionId: "engineering.github_operation.write",
        decision: "allow",
        reason: "operational_policy_allowed",
        trustZone: "engineering",
        writeClass: "operational",
      }),
      governanceStore: {
        loadSnapshot: vi.fn().mockResolvedValue(governance),
        recordDecision: vi.fn().mockResolvedValue(undefined),
      },
      postComment,
    });

    expect(result).toMatchObject({ published: true, resourceId: "99" });
    expect(postComment).toHaveBeenCalledOnce();
    expect(append).toHaveBeenCalledTimes(2);

    for (const [record] of append.mock.calls) {
      expect(record.decisionSummary).toContain(
        "Follow-up: Delete the bot comment and engage the GitHub actions kill switch in the Eve operations workspace.",
      );
    }
  });

  it.each([
    ["is stored", async () => undefined],
    [
      "cannot be stored",
      async () => {
        throw new Error("audit store unavailable");
      },
    ],
  ])(
    "returns a kernel refusal unchanged when its audit event %s",
    async (_, write) => {
      const append =
        vi.fn<(record: EveAuditEventRecord) => Promise<void>>(write);

      const consultPolicy = vi.fn();
      const postComment = vi.fn();

      const result = await publishEveGithubMonitorComment(monitorComment, {
        auditStore: { append },
        consultPolicy,
        governanceStore: {
          loadSnapshot: async () => ({
            ...governance,
            killSwitchState: {
              ...governance.killSwitchState,
              active_runs: true,
            },
          }),
          recordDecision: async () => undefined,
        },
        postComment,
      });

      expect(result).toEqual({
        published: false,
        reason: "kill_switch_active",
      });
      expect(consultPolicy).not.toHaveBeenCalled();
      expect(postComment).not.toHaveBeenCalled();
      expect(append.mock.calls).toMatchObject([
        [
          {
            action: "github.review.monitor_comment",
            policyId: "eve-governance-kernel",
            policyStatus: "blocked",
            result: "blocked",
            tenantId: TENANT_ID,
          },
        ],
      ]);
      expect(append.mock.calls[0]?.[0].decisionSummary).toContain(
        "kill_switch_active",
      );
    },
  );

  it.each(STOPS_DURING_RUN)(
    "withholds the comment when $stop arrives while earlier comments are read",
    async ({ loadStopped, reason }) => {
      const append = vi
        .fn<(record: EveAuditEventRecord) => Promise<void>>()
        .mockResolvedValue(undefined);

      const consultPolicy = vi.fn().mockResolvedValue({
        actionId: "engineering.github_operation.write",
        decision: "allow",
        reason: "operational_policy_allowed",
        trustZone: "engineering",
        writeClass: "operational",
      });

      const comments: string[] = [];
      let stopped = false;

      await expect(
        publishEveGithubMonitorComment(monitorComment, {
          auditStore: { append },
          consultPolicy,
          governanceStore: {
            loadSnapshot: async () =>
              stopped ? await loadStopped() : governance,
            recordDecision: async () => undefined,
          },
          async postComment({ body }, recheckGovernance) {
            stopped = true;
            const recheck = await recheckGovernance();

            if (!recheck.allowed) {
              return { posted: false, reason: recheck.reason };
            }

            comments.push(body);

            return { posted: true };
          },
        }),
      ).resolves.toEqual({ published: false, reason });
      expect(comments).toEqual([]);
      expect(consultPolicy).toHaveBeenCalledOnce();
      expect(append.mock.calls).toMatchObject([
        [{ result: "started" }],
        [{ policyId: "eve-governance-kernel", result: "blocked" }],
      ]);
      expect(append.mock.lastCall?.[0].decisionSummary).toContain(reason);
    },
  );
});
