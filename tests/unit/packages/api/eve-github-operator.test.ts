import { describe, expect, it, vi } from "vitest";

import { executeEvePolicyTracerAsIdentity } from "@asym/api/eve/approval-budget";
import type { EvePolicyConsultResult } from "@asym/api/eve/approval-budget";
import { createGithubBotEveAuditIdentity } from "@asym/api/eve/audit";
import type { EveAuditEventRecord } from "@asym/api/eve/audit";
import {
  EVE_GITHUB_OPERATOR_OPERATIONS,
  executeEveGithubOperation,
  prepareEveGithubOperation,
} from "@asym/api/eve/github-operator";
import type { EveGithubOperatorInput } from "@asym/api/eve/github-operator";

import type { EveGovernanceSnapshot } from "@asym/api/eve/governance/types";
import { STOPS_DURING_RUN } from "../../helpers/eve-governance-stops";
import { eveRpcClient } from "./eve-rpc-client";

const identity = createGithubBotEveAuditIdentity({
  actorProfileId: "11111111-1111-4111-8111-111111111111",
  actorRole: "super_admin",
  botId: "eve-asymmetric[bot]",
  initiatorId: "github:42",
  initiatorType: "github_sender",
  tenantId: "22222222-2222-4222-8222-222222222222",
});

function input(
  request: EveGithubOperatorInput["request"],
): EveGithubOperatorInput {
  return {
    accountableTrigger: "github:42:delivery:one",
    actorProfileId: "11111111-1111-4111-8111-111111111111",
    identity,
    installationId: 42,
    owner: "Asymmetric-al",
    repo: "core",
    request,
    runId: "33333333-3333-4333-8333-333333333333",
  };
}

function governance(
  releaseEnabled = true,
  activeRunsPaused = false,
): EveGovernanceSnapshot {
  return {
    source: "persisted",
    releaseEnabled,
    emergencyOff: false,
    killSwitchState: {
      all_automation: false,
      active_runs: activeRunsPaused,
      github_actions: false,
      production_writes: false,
      sandbox_networking: false,
      dynamic_workflows: false,
      model_policy_changes: false,
      force_approval: false,
    },
    policyStatus: "ready",
    stateVersion: 12,
    updatedAt: "2026-07-17T00:00:00.000Z",
  };
}

describe("Eve GitHub operator guardrails", () => {
  it("exposes the mutating allowlist without any merge operation", () => {
    expect(EVE_GITHUB_OPERATOR_OPERATIONS).toHaveLength(7);
    expect(EVE_GITHUB_OPERATOR_OPERATIONS).toContain("push_safe_fix");
    expect(EVE_GITHUB_OPERATOR_OPERATIONS.join(" ")).not.toMatch(/merge/u);
  });

  it("requires issue-derived branches and inserts the closing issue link", () => {
    expect(() =>
      prepareEveGithubOperation(
        input({
          operation: "create_branch",
          issueNumber: 431,
          branch: "eve/free-floating-change",
          baseBranch: "develop",
        }),
      ),
    ).toThrow(/issue-first traceability/u);

    const prepared = prepareEveGithubOperation(
      input({
        operation: "open_pull_request",
        issueNumber: 431,
        branch: "eve/issue-431-safe-fix",
        baseBranch: "develop",
        title: "fix: safe improvement",
        body: "Explains the bounded engineering change.",
        productDirection: false,
      }),
    );

    expect(
      prepared.request.operation === "open_pull_request"
        ? prepared.request.body
        : "",
    ).toContain("Closes #431");
  });

  it("blocks business data, sensitive files, and unapproved protected paths", () => {
    expect(() =>
      prepareEveGithubOperation(
        input({
          operation: "create_issue",
          title: "Investigate donor record",
          body: "Contact donor@example.com about their payment.",
        }),
      ),
    ).toThrow(/business-data boundary/u);
    expect(() =>
      prepareEveGithubOperation(
        input({
          operation: "push_safe_fix",
          issueNumber: 431,
          branch: "eve/issue-431-safe-fix",
          commitMessage: "fix: update configuration",
          productDirection: false,
          changedFiles: [
            { path: ".env.production", status: "added", content: "SAFE=x" },
          ],
        }),
      ),
    ).toThrow(/sensitive path or content/u);
    expect(() =>
      prepareEveGithubOperation(
        input({
          operation: "push_safe_fix",
          issueNumber: 431,
          branch: "eve/issue-431-safe-fix",
          commitMessage: "fix: update workflow",
          productDirection: false,
          changedFiles: [
            {
              path: ".github/workflows/ci.yml",
              status: "modified",
              content: "name: CI",
            },
          ],
        }),
      ),
    ).toThrow(/approval ID/u);
  });

  it("requires OpenSpec in a product-direction implementation", () => {
    expect(() =>
      prepareEveGithubOperation(
        input({
          operation: "push_safe_fix",
          issueNumber: 431,
          branch: "eve/issue-431-product-change",
          commitMessage: "feat: add product behavior",
          changedFiles: [
            {
              path: "packages/ui/product.ts",
              status: "added",
              content: "export {};",
            },
          ],
          productDirection: true,
        }),
      ),
    ).toThrow(/update OpenSpec/u);
  });

  it("fails closed without an app-owned product-direction classification", () => {
    expect(() =>
      prepareEveGithubOperation(
        // @ts-expect-error AL-2728: A pull request missing productDirection must also be rejected at runtime.
        input({
          operation: "open_pull_request",
          issueNumber: 431,
          branch: "eve/issue-431-safe-fix",
          baseBranch: "develop",
          title: "fix: safe improvement",
          body: "Explains the bounded engineering change.",
        }),
      ),
    ).toThrow(/product-direction classification/u);
  });

  it("blocks business data found inside a proposed source change", () => {
    expect(() =>
      prepareEveGithubOperation(
        input({
          operation: "push_safe_fix",
          issueNumber: 431,
          branch: "eve/issue-431-safe-fix",
          commitMessage: "fix: update safe documentation",
          productDirection: false,
          changedFiles: [
            {
              path: "docs/guide.md",
              status: "modified",
              content:
                "Contact a-real-donor@example.com for the tenant balance.",
            },
          ],
        }),
      ),
    ).toThrow(/business-data boundary/u);
  });
});

describe("Eve GitHub operator control", () => {
  const approvalId = "aaaa4444-4444-4444-8444-444444444444";

  const allow = {
    actionId: "engineering.github_operation.write",
    decision: "allow",
    reason: "operational_policy_allowed",
    trustZone: "engineering",
    writeClass: "operational",
  } as const;

  async function safeFix(
    response: EvePolicyConsultResult,
    path = ".github/workflows/ci.yml",
    snapshot = governance(),
  ) {
    const { client, rpc } = eveRpcClient({ data: response, error: null });
    const audit: EveAuditEventRecord[] = [];

    const performOperation = vi.fn(
      async () => ({ performed: true, resourceId: "fix" }) as const,
    );

    const result = await executeEveGithubOperation(
      input({
        operation: "push_safe_fix",
        issueNumber: 431,
        branch: "eve/issue-431-safe-fix",
        commitMessage: "fix: update checks",
        productDirection: false,
        approvalId,
        changedFiles: [{ path, status: "modified", content: "name: CI" }],
      }),
      {
        auditStore: {
          append: async (record) => {
            audit.push(record);
          },
        },
        consultPolicy: (params) =>
          executeEvePolicyTracerAsIdentity({
            ...params,
            actionId: allow.actionId,
            supabaseAdmin: client,
          }),
        governanceStore: {
          loadSnapshot: async () => snapshot,
          recordDecision: async () => undefined,
        },
        performOperation,
      },
    );

    return { audit, performOperation, result, rpc };
  }

  it.each([
    ["ordinary allowance", allow],
    [
      "different approval",
      { ...allow, consumedApprovalId: "55555555-5555-4555-8555-555555555555" },
    ],
    [
      "different action",
      {
        ...allow,
        actionId: "engineering.review_artifact.write",
        consumedApprovalId: approvalId,
      },
    ],
  ] as const)("withholds a protected fix on %s", async (_, response) => {
    const { audit, performOperation, result } = await safeFix(response);

    expect(result).toMatchObject({
      executed: false,
      reason: "approval_required",
    });
    expect(performOperation).not.toHaveBeenCalled();
    expect(audit).toMatchObject([{ result: "blocked", policyStatus: "deny" }]);
    expect(audit[0]?.decisionSummary).toContain("approval_required");
  });

  it("accepts a protected fix only with the supplied approval consumed by its policy consult", async () => {
    const { audit, performOperation, result, rpc } = await safeFix({
      ...allow,
      consumedApprovalId: approvalId,
    });

    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "consult_eve_approval_budget_policy",
      expect.objectContaining({
        p_action_id: allow.actionId,
        p_approval_id: approvalId,
        p_target_key: "github_operation:35cc1d0f3c69fb3e44ea8ad906539ab5",
        p_tenant_id: identity.tenantId,
      }),
    );
    expect(result.executed).toBe(true);
    expect(performOperation).toHaveBeenCalledOnce();
    expect(audit.map((record) => record.result)).toEqual([
      "started",
      "succeeded",
    ]);
  });

  it("keeps ordinary safe fixes subject to the general policy", async () => {
    const { result } = await safeFix(allow, "docs/guide.md");

    expect(result.executed).toBe(true);
  });

  it.each([
    ["pause", "budget_exhausted"],
    ["deny", "policy_denied"],
  ] as const)(
    "preserves a protected fix's %s decision",
    async (decision, reason) => {
      const { audit, performOperation, result } = await safeFix({
        ...allow,
        decision,
        reason,
      });

      expect(result).toMatchObject({ executed: false, reason });
      expect(performOperation).not.toHaveBeenCalled();
      expect(audit).toMatchObject([
        { result: "blocked", policyStatus: decision },
      ]);
    },
  );

  it.each([
    ["github_actions", "kill_switch_active"],
    ["force_approval", "approval_required"],
  ] as const)(
    "respects %s before consulting policy for a protected fix",
    async (key, reason) => {
      const snapshot = governance();
      snapshot.killSwitchState[key] = true;

      const { performOperation, result, rpc } = await safeFix(
        { ...allow, consumedApprovalId: approvalId },
        undefined,
        snapshot,
      );

      expect(result).toMatchObject({ executed: false, reason });
      expect(performOperation).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("gates, performs, and audits one accountable operation", async () => {
    const audit: EveAuditEventRecord[] = [];

    const performOperation = vi.fn(
      async () => ({ performed: true, resourceId: "431" }) as const,
    );

    const result = await executeEveGithubOperation(
      input({
        operation: "create_issue",
        title: "Improve a bounded engineering path",
        body: "Issue-first work initiation for a safe repository improvement.",
      }),
      {
        auditStore: {
          append: async (record) => {
            audit.push(record);
          },
        },
        consultPolicy: vi.fn(async () => allow),
        governanceStore: {
          loadSnapshot: async () => governance(),
          recordDecision: async () => undefined,
        },
        performOperation,
      },
    );

    expect(result).toMatchObject({ executed: true, resourceId: "431" });
    expect(performOperation).toHaveBeenCalledOnce();
    expect(audit.map((record) => record.result)).toEqual([
      "started",
      "succeeded",
    ]);
    expect(audit[0]).toMatchObject({
      identityMode: "github_bot",
      initiatorId: "github:42",
      toolName: "github_operator",
    });
  });

  it("takes no policy or GitHub action while release is disabled", async () => {
    const consultPolicy = vi.fn();
    const performOperation = vi.fn();

    const result = await executeEveGithubOperation(
      input({
        operation: "create_issue",
        title: "Safe issue",
        body: "Safe engineering issue body.",
      }),
      {
        auditStore: { append: async () => undefined },
        consultPolicy,
        governanceStore: {
          loadSnapshot: async () => governance(false),
          recordDecision: async () => undefined,
        },
        performOperation,
      },
    );

    expect(result).toMatchObject({
      executed: false,
      reason: "release_disabled",
    });
    expect(consultPolicy).not.toHaveBeenCalled();
    expect(performOperation).not.toHaveBeenCalled();
  });

  it("takes no policy or GitHub action once active runs are paused", async () => {
    const consultPolicy = vi.fn(async () => ({
      actionId: "engineering.github_operation.write",
      decision: "allow" as const,
      reason: "operational_policy_allowed" as const,
      trustZone: "engineering" as const,
      writeClass: "operational" as const,
    }));

    const performOperation = vi.fn(
      async () => ({ performed: true, resourceId: "431" }) as const,
    );

    const result = await executeEveGithubOperation(
      input({
        operation: "create_issue",
        title: "Safe issue",
        body: "Safe engineering issue body.",
      }),
      {
        auditStore: { append: async () => undefined },
        consultPolicy,
        governanceStore: {
          loadSnapshot: async () => governance(true, true),
          recordDecision: async () => undefined,
        },
        performOperation,
      },
    );

    expect(result).toMatchObject({
      executed: false,
      reason: "kill_switch_active",
    });
    expect(consultPolicy).not.toHaveBeenCalled();
    expect(performOperation).not.toHaveBeenCalled();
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

      const result = await executeEveGithubOperation(
        input({
          operation: "create_issue",
          title: "Safe issue",
          body: "Safe engineering issue body.",
        }),
        {
          auditStore: { append },
          consultPolicy: vi.fn(async () => allow),
          governanceStore: {
            loadSnapshot: async () => governance(true, true),
            recordDecision: async () => undefined,
          },
          performOperation: vi.fn(
            async () => ({ performed: true, resourceId: "431" }) as const,
          ),
        },
      );

      expect(result).toEqual({
        executed: false,
        operation: "create_issue",
        reason: "kill_switch_active",
      });
      expect(append.mock.calls).toMatchObject([
        [
          {
            action: "github.operator.create_issue",
            policyId: "eve-governance-kernel",
            policyStatus: "blocked",
            result: "blocked",
            tenantId: identity.tenantId,
          },
        ],
      ]);
      expect(append.mock.calls[0]?.[0].decisionSummary).toContain(
        "kill_switch_active",
      );
    },
  );

  it.each(STOPS_DURING_RUN)(
    "withholds the operation when $stop arrives while GitHub is read",
    async ({ loadStopped, reason }) => {
      const audit: EveAuditEventRecord[] = [];
      const consultPolicy = vi.fn(async () => allow);
      const writes: string[] = [];
      let stopped = false;

      const result = await executeEveGithubOperation(
        input({
          operation: "create_issue",
          title: "Safe issue",
          body: "Safe engineering issue body.",
        }),
        {
          auditStore: {
            append: async (record) => {
              audit.push(record);
            },
          },
          consultPolicy,
          governanceStore: {
            loadSnapshot: async () =>
              stopped ? await loadStopped() : governance(),
            recordDecision: async () => undefined,
          },
          async performOperation({ request }, recheckGovernance) {
            stopped = true;
            const recheck = await recheckGovernance();

            if (!recheck.allowed) {
              return { performed: false, reason: recheck.reason };
            }

            writes.push(request.operation);

            return { performed: true };
          },
        },
      );

      expect(result).toEqual({
        executed: false,
        operation: "create_issue",
        reason,
      });
      expect(writes).toEqual([]);
      expect(consultPolicy).toHaveBeenCalledOnce();
      expect(audit).toMatchObject([
        { result: "started" },
        { policyId: "eve-governance-kernel", result: "blocked" },
      ]);
      expect(audit.at(-1)?.decisionSummary).toContain(reason);
    },
  );
});
