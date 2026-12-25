import { describe, expect, it, vi } from "vitest";

import { createGithubBotEveAuditIdentity } from "@asym/api/eve/audit";
import {
  authorizeEveStrictAutoMergeTrigger,
  evaluateEveStrictAutoMerge,
  executeEveStrictAutoMerge,
} from "@asym/api/eve/strict-auto-merge";
import type {
  EveStrictAutoMergeDependencies,
  EveStrictAutoMergeEvidence,
  EveStrictAutoMergeInput,
} from "@asym/api/eve/strict-auto-merge";

import type { EveAuditEventRecord } from "@asym/api/eve/audit";
import type { EveGovernanceSnapshot } from "@asym/api/eve/governance/types";

const HEAD_SHA = "a".repeat(40);

const identity = createGithubBotEveAuditIdentity({
  actorProfileId: "11111111-1111-4111-8111-111111111111",
  actorRole: "super_admin",
  botId: "eve-asymmetric[bot]",
  initiatorId: "github:42",
  initiatorType: "github_sender",
  tenantId: "22222222-2222-4222-8222-222222222222",
});

function protection() {
  return {
    bypassAllowanceCount: 0,
    dismissStaleReviews: true,
    enforceAdmins: true,
    requireCodeOwnerReviews: false,
    requireLastPushApproval: false,
    requiredApprovingReviewCount: 1,
    requiredChecks: [{ appId: 15_368, context: "ci-gate" }],
    requiredConversationResolution: true,
    strictStatusChecks: true,
  };
}

function evidence(
  overrides: Partial<EveStrictAutoMergeEvidence> = {},
): EveStrictAutoMergeEvidence {
  return {
    activeRulesetCount: 0,
    baseBranch: "develop",
    changedPathsComplete: true,
    draft: false,
    expectedHeadSha: HEAD_SHA,
    headSha: HEAD_SHA,
    issueBranchVerified: true,
    issueLinkVerified: true,
    issueNumber: 432,
    mergeable: true,
    mergeableState: "clean",
    merged: false,
    observedChecks: [
      {
        appId: 15_368,
        conclusion: "success",
        context: "ci-gate",
        status: "completed",
      },
    ],
    observedReviews: [
      {
        commitId: HEAD_SHA,
        login: "maintainer",
        state: "APPROVED",
        submittedAt: "2026-07-17T12:00:00.000Z",
        userType: "User",
      },
    ],
    open: true,
    protectedAreas: [],
    protection: protection(),
    pullRequestNumber: 900,
    pullRequestUrl: "https://github.com/Asymmetric-al/core/pull/900",
    ...overrides,
  };
}

function mergeInput(): EveStrictAutoMergeInput {
  return {
    accountableLogin: "maintainer",
    accountableTrigger: "github:42:delivery:one",
    actorProfileId: "11111111-1111-4111-8111-111111111111",
    expectedHeadSha: HEAD_SHA,
    identity,
    installationId: 42,
    owner: "Asymmetric-al",
    pullRequestNumber: 900,
    repo: "core",
    runId: "33333333-3333-4333-8333-333333333333",
  };
}

function governance(activeRunsPaused = false): EveGovernanceSnapshot {
  return {
    source: "persisted",
    releaseEnabled: true,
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
    stateVersion: 16,
    updatedAt: "2026-07-17T00:00:00.000Z",
  };
}

function governanceWith(
  overrides: Partial<EveGovernanceSnapshot>,
  switches: Partial<EveGovernanceSnapshot["killSwitchState"]> = {},
): EveGovernanceSnapshot {
  const cleared = governance();

  return {
    ...cleared,
    ...overrides,
    killSwitchState: { ...cleared.killSwitchState, ...switches },
  };
}

const STOPS_DURING_RUN = [
  {
    stop: "the emergency stop",
    reason: "emergency_off",
    loadStopped: async () => governanceWith({ emergencyOff: true }),
  },
  {
    stop: "a closed release gate",
    reason: "release_disabled",
    loadStopped: async () => governanceWith({ releaseEnabled: false }),
  },
  {
    stop: "the all_automation switch",
    reason: "kill_switch_active",
    loadStopped: async () => governanceWith({}, { all_automation: true }),
  },
  {
    stop: "the github_actions switch",
    reason: "kill_switch_active",
    loadStopped: async () => governanceWith({}, { github_actions: true }),
  },
  {
    stop: "the active_runs switch",
    reason: "kill_switch_active",
    loadStopped: async () => governanceWith({}, { active_runs: true }),
  },
  {
    stop: "the production_writes switch",
    reason: "kill_switch_active",
    loadStopped: async () => governanceWith({}, { production_writes: true }),
  },
  {
    stop: "a policy that is no longer ready",
    reason: "policy_not_ready",
    loadStopped: async () => governanceWith({ policyStatus: "blocked" }),
  },
  {
    stop: "a missing governance state",
    reason: "governance_unavailable",
    loadStopped: async () => null,
  },
  {
    stop: "an unreadable governance state",
    reason: "governance_unavailable",
    loadStopped: async () => {
      throw new Error("database unavailable");
    },
  },
];

function interruptedRun(input: {
  loadStopped: () => Promise<EveGovernanceSnapshot | null>;
  observed?: EveStrictAutoMergeEvidence;
  stopAfter: "inspection" | "merge refusal" | "never" | "started audit";
}) {
  const audit: EveAuditEventRecord[] = [];
  const comments: string[][] = [];

  let stopped = false;

  const reach = (step: typeof input.stopAfter) => {
    stopped ||= input.stopAfter === step;
  };

  const consultPolicy = vi.fn(async () => ({
    actionId: "engineering.github_merge.execute" as const,
    decision: "allow" as const,
    reason: "operational_policy_allowed" as const,
    trustZone: "engineering" as const,
    writeClass: "operational" as const,
  }));

  const merge = vi.fn(async () => {
    reach("merge refusal");

    return { merged: input.stopAfter !== "merge refusal" };
  });

  const dependencies: EveStrictAutoMergeDependencies = {
    auditStore: {
      append: async (record) => {
        audit.push(record);

        if (record.result === "started") {
          reach("started audit");
        }
      },
    },
    consultPolicy,
    async escalate({ reasons, recheckGovernance }) {
      const recheck = await recheckGovernance();

      if (!recheck.allowed) {
        return { escalated: false, reason: recheck.reason };
      }

      comments.push([...reasons]);

      return { escalated: true };
    },
    governanceStore: {
      loadSnapshot: async () =>
        stopped ? await input.loadStopped() : governance(),
      recordDecision: async () => undefined,
    },
    async inspect() {
      reach("inspection");

      return input.observed ?? evidence();
    },
    merge,
  };

  return { audit, comments, consultPolicy, dependencies, merge };
}

describe("Eve strict auto-merge policy", () => {
  it("passes only a protected, clean PR with successful checks and a current human approval", () => {
    expect(evaluateEveStrictAutoMerge(evidence())).toEqual({
      outcome: "merge",
      reasons: [],
    });
  });

  it("rejects an approval for an earlier head even when GitHub keeps stale reviews", () => {
    expect(
      evaluateEveStrictAutoMerge(
        evidence({
          observedReviews: [
            {
              commitId: "b".repeat(40),
              login: "maintainer",
              state: "APPROVED",
              submittedAt: "2026-07-17T12:00:00.000Z",
              userType: "User",
            },
          ],
          protection: {
            ...protection(),
            dismissStaleReviews: false,
          },
        }),
      ),
    ).toEqual({
      outcome: "escalate",
      reasons: ["required_human_review_missing"],
    });
  });

  it("blocks every protected-area finding even when checks and reviews pass", () => {
    expect(
      evaluateEveStrictAutoMerge(
        evidence({
          protectedAreas: [
            {
              path: "supabase/migrations/change.sql",
              rules: ["migrations_and_rls"],
            },
          ],
        }),
      ),
    ).toEqual({ outcome: "escalate", reasons: ["protected_area"] });
  });

  it("fails closed on stale heads, missing checks, bot-only reviews, bypasses, and unsupported protection", () => {
    const decision = evaluateEveStrictAutoMerge(
      evidence({
        activeRulesetCount: 1,
        headSha: "b".repeat(40),
        mergeable: null,
        mergeableState: "unknown",
        observedChecks: [],
        observedReviews: [
          {
            commitId: HEAD_SHA,
            login: "automation[bot]",
            state: "APPROVED",
            userType: "Bot",
          },
        ],
        protection: {
          ...protection(),
          bypassAllowanceCount: 1,
          enforceAdmins: false,
          requireCodeOwnerReviews: true,
          requireLastPushApproval: true,
        },
      }),
    );

    expect(decision.outcome).toBe("escalate");
    expect(decision.reasons).toEqual(
      expect.arrayContaining([
        "active_ruleset_unverified",
        "expected_head_changed",
        "mergeability_pending",
        "protection_bypass_configured",
        "protection_not_enforced_for_admins",
        "required_check_missing",
        "required_human_review_missing",
        "unsupported_code_owner_review_rule",
        "unsupported_last_push_approval_rule",
      ]),
    );
  });

  it("executes the merge only after governance, policy, and strict evidence pass", async () => {
    const audit: EveAuditEventRecord[] = [];

    const merge = vi.fn(async () => ({
      merged: true,
      resourceId: "c".repeat(40),
    }));

    const escalate = vi.fn(async () => ({ escalated: true }) as const);

    const result = await executeEveStrictAutoMerge(mergeInput(), {
      auditStore: {
        append: async (record) => {
          audit.push(record);
        },
      },
      consultPolicy: vi.fn(async () => ({
        actionId: "engineering.github_merge.execute" as const,
        decision: "allow" as const,
        reason: "operational_policy_allowed" as const,
        trustZone: "engineering" as const,
        writeClass: "operational" as const,
      })),
      escalate,
      governanceStore: {
        loadSnapshot: async () => governance(),
        recordDecision: vi.fn(async () => undefined),
      },
      inspect: vi.fn(async () => evidence()),
      merge,
    });

    expect(result).toMatchObject({ merged: true, reasons: [] });
    expect(merge).toHaveBeenCalledOnce();
    expect(escalate).not.toHaveBeenCalled();
    expect(audit.map((event) => event.result)).toEqual([
      "started",
      "succeeded",
    ]);
  });

  it("neither consults policy nor merges once active runs are paused", async () => {
    const audit: EveAuditEventRecord[] = [];

    const consultPolicy = vi.fn(async () => ({
      actionId: "engineering.github_merge.execute" as const,
      decision: "allow" as const,
      reason: "operational_policy_allowed" as const,
      trustZone: "engineering" as const,
      writeClass: "operational" as const,
    }));

    const merge = vi.fn(async () => ({ merged: true }));

    const result = await executeEveStrictAutoMerge(mergeInput(), {
      auditStore: {
        append: async (record) => {
          audit.push(record);
        },
      },
      consultPolicy,
      escalate: vi.fn(async () => ({ escalated: true }) as const),
      governanceStore: {
        loadSnapshot: async () => governance(true),
        recordDecision: async () => undefined,
      },
      inspect: vi.fn(async () => evidence()),
      merge,
    });

    expect(result).toMatchObject({
      merged: false,
      reasons: ["kill_switch_active"],
    });
    expect(consultPolicy).not.toHaveBeenCalled();
    expect(merge).not.toHaveBeenCalled();
    expect(audit.map((event) => event.result)).toEqual(["blocked"]);
  });

  it.each([
    { activeRunsPaused: false, authorized: true },
    { activeRunsPaused: true, authorized: false },
  ])(
    "authorizes a merge trigger: $authorized when active runs paused is $activeRunsPaused",
    async ({ activeRunsPaused, authorized }) => {
      await expect(
        authorizeEveStrictAutoMergeTrigger({
          accountableTrigger: "github:42:delivery:one",
          actorProfileId: "11111111-1111-4111-8111-111111111111",
          governanceStore: {
            loadSnapshot: async () => governance(activeRunsPaused),
            recordDecision: async () => undefined,
          },
          runId: "33333333-3333-4333-8333-333333333333",
          target: "Asymmetric-al/core#900:strict-auto-merge",
        }),
      ).resolves.toBe(authorized);
    },
  );

  it("posts an explicit escalation and never calls merge for a protected PR", async () => {
    const merge = vi.fn();
    const escalate = vi.fn(async () => ({ escalated: true }) as const);
    const audit: EveAuditEventRecord[] = [];

    const protectedEvidence = evidence({
      protectedAreas: [
        { path: "packages/auth/session.ts", rules: ["identity_data_runtime"] },
      ],
    });

    const result = await executeEveStrictAutoMerge(mergeInput(), {
      auditStore: {
        append: async (record) => {
          audit.push(record);
        },
      },
      consultPolicy: vi.fn(async () => ({
        actionId: "engineering.github_merge.execute" as const,
        decision: "allow" as const,
        reason: "operational_policy_allowed" as const,
        trustZone: "engineering" as const,
        writeClass: "operational" as const,
      })),
      escalate,
      governanceStore: {
        loadSnapshot: async () => governance(),
        recordDecision: vi.fn(async () => undefined),
      },
      inspect: vi.fn(async () => protectedEvidence),
      merge,
    });

    expect(result).toMatchObject({
      merged: false,
      reasons: ["protected_area"],
    });
    expect(escalate).toHaveBeenCalledWith(
      expect.objectContaining({
        evidence: protectedEvidence,
        reasons: ["protected_area"],
      }),
    );
    expect(merge).not.toHaveBeenCalled();
    expect(audit.at(-1)?.result).toBe("blocked");
  });

  it.each([undefined, 0, Number.NaN])(
    "blocks auto-merge with unverified_issue_provenance when issueNumber is %s",
    (issueNumber) => {
      const verdict = evaluateEveStrictAutoMerge(evidence({ issueNumber }));

      expect(verdict.outcome).not.toBe("merge");
      expect(verdict.reasons).toContain("unverified_issue_provenance");
    },
  );

  describe.each(STOPS_DURING_RUN)(
    "when $stop arrives during the run",
    ({ loadStopped, reason }) => {
      const refusal = {
        merged: false,
        pullRequestNumber: 900,
        reasons: [reason],
      };

      it.each(["inspection", "started audit"] as const)(
        "does not send the merge request after the %s",
        async (stopAfter) => {
          const run = interruptedRun({ loadStopped, stopAfter });

          await expect(
            executeEveStrictAutoMerge(mergeInput(), run.dependencies),
          ).resolves.toEqual(refusal);
          expect(run.merge).not.toHaveBeenCalled();
          expect(run.comments).toEqual([]);
          expect(run.audit.map((event) => event.result)).toEqual([
            "started",
            "blocked",
          ]);
          expect(run.audit.at(-1)?.decisionSummary).toContain(reason);
        },
      );

      it("does not comment on evidence that needs a person", async () => {
        const run = interruptedRun({
          loadStopped,
          observed: evidence({
            protectedAreas: [
              {
                path: "packages/auth/session.ts",
                rules: ["identity_data_runtime"],
              },
            ],
          }),
          stopAfter: "inspection",
        });

        await expect(
          executeEveStrictAutoMerge(mergeInput(), run.dependencies),
        ).resolves.toEqual(refusal);
        expect(run.merge).not.toHaveBeenCalled();
        expect(run.comments).toEqual([]);
        expect(run.audit.map((event) => event.result)).toEqual(["blocked"]);
        expect(run.audit.at(-1)?.decisionSummary).toContain(reason);
      });

      it("does not comment after GitHub refused the merge", async () => {
        const run = interruptedRun({
          loadStopped,
          stopAfter: "merge refusal",
        });

        await expect(
          executeEveStrictAutoMerge(mergeInput(), run.dependencies),
        ).resolves.toEqual(refusal);
        expect(run.merge).toHaveBeenCalledOnce();
        expect(run.comments).toEqual([]);
        expect(run.audit.map((event) => event.result)).toEqual([
          "started",
          "blocked",
        ]);
        expect(run.audit.at(-1)?.decisionSummary).toContain(reason);
      });
    },
  );

  it("merges once and consults policy once when the second read still allows it", async () => {
    const run = interruptedRun({
      loadStopped: async () => governance(true),
      stopAfter: "never",
    });

    const loadSnapshot = vi.spyOn(
      run.dependencies.governanceStore,
      "loadSnapshot",
    );

    await expect(
      executeEveStrictAutoMerge(mergeInput(), run.dependencies),
    ).resolves.toMatchObject({ merged: true, reasons: [] });
    expect(run.merge).toHaveBeenCalledOnce();
    expect(run.consultPolicy).toHaveBeenCalledOnce();
    expect(loadSnapshot).toHaveBeenCalledTimes(2);
    expect(run.comments).toEqual([]);
  });
});
