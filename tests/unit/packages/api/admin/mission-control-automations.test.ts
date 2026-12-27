import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  assertAutomationPermission,
  canManageAutomations,
} from "../../../../../packages/api/src/admin/mission-control-automations/permissions";
import {
  automationRuleSchema,
  compileSimpleAutomation,
} from "../../../../../packages/api/src/admin/mission-control-automations/schemas";
import {
  loadMissionControlAutomationDashboard,
  saveMissionControlAutomationRule,
} from "../../../../../packages/api/src/admin/mission-control-automations/store";
import {
  planContributionAutomationAction,
  planTaskAutomationAction,
} from "../../../../../packages/api/src/admin/mission-control-automations/adapters";
import {
  createAutomationPreview,
  ensureActivationReady,
} from "../../../../../packages/api/src/admin/mission-control-automations/preview";
import { evaluateAutomationRule } from "../../../../../packages/api/src/admin/mission-control-automations/evaluator";

import type { AuthenticatedContext } from "@asym/auth/context";
import type { Json } from "@asym/database/types";

type QueryResult = {
  data?: unknown;
  error?: { message: string } | null;
};

type QueryCall = {
  table: string;
  selected?: string;
  filters: [string, string, unknown][];
};

/**
 * One result per table, or a list answered in call order (the last one
 * repeats) for a table the code reads more than once.
 */
function createMissionControlAutomationsSupabaseStub(
  resultsByTable: Record<string, QueryResult | QueryResult[]>,
) {
  const calls: QueryCall[] = [];
  const commands: { name: string; args: Record<string, Json> }[] = [];
  const callsByTable = new Map<string, number>();

  const supabaseAdmin = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.slice("/rest/v1/".length);

    if (table.startsWith("rpc/")) {
      const name = table.slice(4);

      const args = await parsePostgrestJsonBody(
        init,
        z.record(z.string(), z.json()),
      );

      commands.push({ name, args });
      const configured = resultsByTable[name] ?? { data: null };
      const result = Array.isArray(configured) ? configured[0] : configured;

      return result?.error
        ? Response.json(result.error, { status: 400 })
        : Response.json(result?.data ?? null);
    }

    const configured = resultsByTable[table] ?? { data: [] };
    const index = callsByTable.get(table) ?? 0;
    callsByTable.set(table, index + 1);

    const result = Array.isArray(configured)
      ? (configured[Math.min(index, configured.length - 1)] ?? { data: [] })
      : configured;

    const filters: QueryCall["filters"] = [];

    for (const [column, filter] of searchParams) {
      if (filter.startsWith("in.(")) {
        filters.push(["in", column, filter.slice(4, -1).split(",")]);
      }

      if (filter.startsWith("eq.")) {
        filters.push(["eq", column, filter.slice(3)]);
      }

      if (filter.startsWith("gte.")) {
        filters.push(["gte", column, filter.slice(4)]);
      }
    }

    calls.push({
      table,
      filters,
      selected: searchParams.get("select") ?? undefined,
    });

    if (result.error) {
      return Response.json(result.error, { status: 400 });
    }

    const offset = searchParams.get("offset");
    const limit = searchParams.get("limit");

    if (table === "mission_control_automation_rules") {
      const rows = z.array(z.record(z.string(), z.json())).parse(result.data);

      const query = strictTableClient({ [table]: rows }, { cap: 1000 })
        .from(table)
        .select(z.string().parse(searchParams.get("select")));

      for (const [kind, column, value] of filters) {
        if (kind === "eq") {
          query.eq(column, z.string().parse(value));
        } else if (kind === "in") {
          query.in(column, z.array(z.string()).parse(value));
        }
      }

      for (const term of searchParams.get("order")?.split(",") ?? []) {
        const [column, direction] = term.split(".");
        query.order(z.string().parse(column), {
          ascending: direction !== "desc",
        });
      }

      if (limit !== null) {
        query.range(Number(offset), Number(offset) + Number(limit) - 1);
      }

      return Response.json((await query).data);
    }

    if (Array.isArray(result.data) && limit !== null) {
      const start = offset === null ? 0 : Number(offset);

      const count =
        offset === null ? Number(limit) : Math.min(Number(limit), 1000);

      return Response.json(result.data.slice(start, start + count));
    }

    return Response.json(result.data ?? null);
  });

  return { calls, commands, supabaseAdmin };
}

function automationRuleRow(overrides: Record<string, Json> = {}) {
  return {
    tenant_id: "tenant_1",
    id: "rule_1",
    name: "Receipt follow-up",
    mode: "advanced",
    trigger: { kind: "contribution_issue_created" },
    conditions: [],
    actions: [{ kind: "create_task", issueType: "receipt_failed" }],
    run_mode: "automatic",
    enabled: false,
    activation_status: "draft",
    updated_at: "2026-05-30T00:00:00.000Z",
    ...overrides,
  };
}

function authContext(
  overrides: Partial<AuthenticatedContext>,
): AuthenticatedContext {
  return {
    userId: "user_1",
    email: "admin@example.com",
    tenantId: "tenant_1",
    role: "admin",
    // AL-2675: an administrator is the flagged staff row.
    memberships: [
      {
        tenantId: "tenant_1",
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin: true,
      },
    ],
    profileId: "profile_1",
    isAuthenticated: true,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("mission control automation permissions", () => {
  it("allows admins with automation:manage compatibility to manage automations", () => {
    expect(canManageAutomations(authContext({}))).toBe(true);
    expect(() => assertAutomationPermission(authContext({}))).not.toThrow();
  });

  it("blocks non-admin staff from managing automations", () => {
    expect(
      canManageAutomations(
        authContext({
          role: "staff",
          memberships: [
            {
              tenantId: "tenant_1",
              role: "staff",
              staffRole: "development",
              isActive: true,
              isTenantAdmin: false,
            },
          ],
        }),
      ),
    ).toBe(false);
    expect(() =>
      assertAutomationPermission(
        authContext({
          role: "staff",
          memberships: [
            {
              tenantId: "tenant_1",
              role: "staff",
              staffRole: "development",
              isActive: true,
              isTenantAdmin: false,
            },
          ],
        }),
      ),
    ).toThrow("automation:manage");
  });
});

const taskOnFailedReceipt = {
  when: "receipt_failed",
  // oxlint-disable-next-line unicorn/no-thenable -- AL-2728: compileSimpleAutomation requires "then" to be the string "create_task", never a function.
  then: "create_task",
} satisfies Omit<Parameters<typeof compileSimpleAutomation>[0], "name">;

describe("mission control automation schemas", () => {
  it("rejects arbitrary code action definitions", () => {
    expect(() =>
      automationRuleSchema.parse({
        name: "Unsafe",
        mode: "advanced",
        trigger: { kind: "contribution_action_completed" },
        conditions: [],
        actions: [{ kind: "run_javascript", code: "process.exit()" }],
        runMode: "automatic",
        enabled: false,
      }),
    ).toThrow(z.ZodError);
  });

  it("compiles simple mode into the same declarative rule shape", () => {
    expect(
      compileSimpleAutomation({
        name: "Create task on failed receipt",
        ...taskOnFailedReceipt,
      }),
    ).toEqual(
      expect.objectContaining({
        mode: "simple",
        trigger: { kind: "contribution_issue_created" },
        actions: [{ kind: "create_task", issueType: "receipt_failed" }],
      }),
    );
  });

  it.each(["refund", "crm_repost", "stripe_replay"])(
    "rejects unsupported %s contribution execution (AL-2681 part C-2b fix round F1: stripe_replay is retired)",
    (actionType) => {
      expect(() =>
        automationRuleSchema.parse({
          name: "Unsupported automation",
          mode: "advanced",
          trigger: { kind: "contribution_issue_created" },
          conditions: [],
          actions: [{ kind: "contribution_action", actionType }],
          runMode: "review_first",
          enabled: false,
        }),
      ).toThrow(z.ZodError);
    },
  );

  it("allows provider-backed donor notifications without widening contribution execution", () => {
    expect(() =>
      automationRuleSchema.parse({
        name: "Refund notification",
        mode: "advanced",
        trigger: { kind: "contribution_action_completed" },
        conditions: [],
        actions: [{ kind: "send_donor_notification", actionType: "refund" }],
        runMode: "review_first",
        enabled: false,
      }),
    ).not.toThrow();
  });
});

describe("mission control automation preview and evaluation", () => {
  it("previews matching records and proposed task actions without mutation", async () => {
    const fetchCandidates = vi.fn().mockResolvedValue([
      {
        id: "record_1",
        eventKind: "contribution_issue_created",
        issueType: "receipt_failed",
      },
      {
        id: "record_2",
        eventKind: "contribution_issue_created",
        issueType: "crm_post_failed",
      },
    ]);

    const preview = await createAutomationPreview({
      rule: compileSimpleAutomation({
        name: "Receipt follow-up",
        ...taskOnFailedReceipt,
      }),
      fetchCandidates,
    });

    expect(preview.matchedRecords).toEqual([{ id: "record_1" }]);
    expect(preview.proposedChanges[0]).toEqual(
      expect.objectContaining({
        recordId: "record_1",
        action: "create_task",
      }),
    );
    expect(fetchCandidates).toHaveBeenCalledExactlyOnceWith();
  });

  it("does not match records from the wrong trigger kind", () => {
    const result = evaluateAutomationRule({
      rule: {
        id: "rule_1",
        name: "Receipt follow-up",
        mode: "advanced",
        trigger: { kind: "contribution_issue_created" },
        conditions: [{ kind: "always" }],
        actions: [{ kind: "create_task", issueType: "receipt_failed" }],
        runMode: "automatic",
        enabled: true,
      },
      record: {
        id: "record_1",
        eventKind: "contribution_action_completed",
        issueType: "receipt_failed",
      },
    });

    expect(result).toEqual({ matches: false, plannedActions: [] });
  });

  it("does not match advanced rules without explicit conditions", () => {
    const result = evaluateAutomationRule({
      rule: {
        id: "rule_1",
        name: "Receipt follow-up",
        mode: "advanced",
        trigger: { kind: "contribution_issue_created" },
        conditions: [],
        actions: [{ kind: "create_task", issueType: "receipt_failed" }],
        runMode: "automatic",
        enabled: true,
      },
      record: {
        id: "record_1",
        eventKind: "contribution_issue_created",
        issueType: "receipt_failed",
      },
    });

    expect(result).toEqual({ matches: false, plannedActions: [] });
  });

  it("blocks activation until preview and test run are complete", () => {
    expect(() =>
      ensureActivationReady({
        hasFreshPreview: true,
        hasSuccessfulTestRun: false,
        activityLogConfigured: true,
      }),
    ).toThrow("test run");
  });

  it("blocks saving enabled automations without activation readiness", async () => {
    await expect(
      saveMissionControlAutomationRule({
        tenantId: "tenant_1",
        rule: {
          name: "Unsafe active rule",
          mode: "advanced",
          trigger: { kind: "contribution_issue_created" },
          conditions: [],
          actions: [{ kind: "create_task", issueType: "receipt_failed" }],
          runMode: "automatic",
          enabled: true,
        },
        client: createFakeSupabaseClient(async () => {
          throw new Error("Invalid rules must fail before database access");
        }),
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "Automation activation requires a fresh preview.",
    });
  });

  it("rejects active lifecycle status when the rule is disabled", async () => {
    await expect(
      saveMissionControlAutomationRule({
        tenantId: "tenant_1",
        rule: {
          id: "rule_active_disabled",
          name: "Contradictory active rule",
          mode: "advanced",
          trigger: { kind: "contribution_issue_created" },
          conditions: [],
          actions: [{ kind: "create_task", issueType: "receipt_failed" }],
          runMode: "automatic",
          enabled: false,
          activationStatus: "active",
        },
        client: createFakeSupabaseClient(async () => {
          throw new Error("Invalid rules must fail before database access");
        }),
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "Active automation status requires the rule to be enabled.",
    });
  });

  it("preserves provided non-active lifecycle status on disabled updates (D-18: AL-2677 WP4b Wave 3: the save is the save_mission_control_automation_rule command)", async () => {
    const { commands, supabaseAdmin } =
      createMissionControlAutomationsSupabaseStub({
        save_mission_control_automation_rule: {
          data: automationRuleRow({
            id: "rule_ready",
            activation_status: "ready",
          }),
        },
      });

    const savedRule = await saveMissionControlAutomationRule({
      tenantId: "tenant_1",
      rule: {
        id: "rule_ready",
        name: "Ready rule",
        mode: "advanced",
        trigger: { kind: "contribution_issue_created" },
        conditions: [],
        actions: [{ kind: "create_task", issueType: "receipt_failed" }],
        runMode: "automatic",
        enabled: false,
        activationStatus: "ready",
      },
      client: supabaseAdmin,
    });

    const args: unknown = expect.objectContaining({
      p_tenant_id: "tenant_1",
      p_rule_id: "rule_ready",
      p_enabled: false,
      p_activation_status: "ready",
    });

    expect(commands).toEqual([
      { name: "save_mission_control_automation_rule", args },
    ]);
    expect(savedRule.activationStatus).toBe("ready");
  });

  it("does not overwrite lifecycle status on disabled updates when status is omitted (D-18: AL-2677 WP4b Wave 3: the save is the save_mission_control_automation_rule command)", async () => {
    const { commands, supabaseAdmin } =
      createMissionControlAutomationsSupabaseStub({
        save_mission_control_automation_rule: {
          data: automationRuleRow({
            id: "rule_paused",
            activation_status: "paused",
          }),
        },
      });

    const savedRule = await saveMissionControlAutomationRule({
      tenantId: "tenant_1",
      rule: {
        id: "rule_paused",
        name: "Paused rule",
        mode: "advanced",
        trigger: { kind: "contribution_issue_created" },
        conditions: [],
        actions: [{ kind: "create_task", issueType: "receipt_failed" }],
        runMode: "automatic",
        enabled: false,
      },
      client: supabaseAdmin,
    });

    const args: unknown = expect.objectContaining({
      p_rule_id: "rule_paused",
      p_activation_status: null,
    });

    expect(commands).toEqual([
      { name: "save_mission_control_automation_rule", args },
    ]);
    expect(savedRule.activationStatus).toBe("paused");
  });

  it("parses a stored donor notification rule and plans nothing for it: no send, no error and no failure log (D-18, AL-2681: the correction notification sender is gone, so the kind stays readable but plans no action)", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});

    const rule = automationRuleSchema.parse({
      name: "Notify donor",
      mode: "advanced",
      trigger: { kind: "contribution_action_completed" },
      conditions: [{ kind: "always" }],
      actions: [
        { kind: "send_donor_notification", actionType: "refund" },
        { kind: "create_task", issueType: "receipt_failed" },
      ],
      runMode: "review_first",
      enabled: true,
    });

    const result = evaluateAutomationRule({
      rule,
      record: {
        id: "record_1",
        eventKind: "contribution_action_completed",
        issueType: "refund",
      },
    });

    expect(result.matches).toBe(true);
    expect(result.plannedActions).toEqual([
      expect.objectContaining({
        kind: "create_task",
        method: "createMissionControlTask",
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain("notification");
    expect(errors).not.toHaveBeenCalled();
    expect(warnings).not.toHaveBeenCalled();
    errors.mockRestore();
    warnings.mockRestore();
  });

  it("plans supported contribution actions through the shared contribution service", () => {
    const result = evaluateAutomationRule({
      rule: {
        id: "rule_1",
        name: "Amount correction review",
        mode: "advanced",
        trigger: { kind: "contribution_action_completed" },
        conditions: [{ kind: "always" }],
        actions: [
          {
            kind: "contribution_action",
            actionType: "amount_correction",
          },
        ],
        runMode: "review_first",
        enabled: true,
      },
      record: {
        id: "donation_1",
        eventKind: "contribution_action_completed",
        issueType: "correction_review",
      },
    });

    expect(result.plannedActions).toEqual([
      {
        kind: "contribution_action",
        service: "contribution_operations",
        input: {
          actionType: "amount_correction",
          contributionId: "donation_1",
        },
      },
    ]);
  });

  it("domain adapters point automations at shared services (D-18, AL-2681: the donor notification adapter is deleted with the sender it named)", () => {
    expect(
      planContributionAutomationAction({
        actionType: "amount_correction",
        contributionId: "donation_1",
      }),
    ).toMatchObject({
      service: "contribution_operations",
      input: { actionType: "amount_correction", contributionId: "donation_1" },
    });

    expect(
      planTaskAutomationAction({
        issueType: "receipt_failed",
        contributionId: "donation_1",
      }),
    ).toMatchObject({
      service: "mission_control_tasks",
      method: "createMissionControlTask",
    });
  });
});

describe("mission control automation dashboard summary", () => {
  it.each([100, 101, 1001])(
    "lists and counts all %i quiet drafts for this tenant in saved order",
    async (count) => {
      const tied = Array.from({ length: count - 1 }, (_, index) =>
        automationRuleRow({ id: `rule_${String(index).padStart(4, "0")}` }),
      );

      const oldest = automationRuleRow({
        id: "oldest",
        name: "Oldest quiet draft",
        updated_at: "2026-05-29T00:00:00.000Z",
      });

      const { supabaseAdmin } = createMissionControlAutomationsSupabaseStub({
        mission_control_automation_rules: {
          data: [
            oldest,
            ...tied.toReversed(),
            automationRuleRow({ id: "foreign", tenant_id: "tenant_2" }),
          ],
        },
        mission_control_automation_activity_logs: { data: [] },
      });

      const dashboard = await loadMissionControlAutomationDashboard({
        client: supabaseAdmin,
        tenantId: "tenant_1",
      });

      expect(dashboard.summary).toMatchObject({
        totalRules: count,
        draftRules: count,
      });
      expect(dashboard.automationRules.map((rule) => rule.id)).toEqual([
        ...tied.map((row) => row.id),
        "oldest",
      ]);
      expect(dashboard.automationRules.at(-1)).toMatchObject({
        name: "Oldest quiet draft",
        runs24h: 0,
        failedRuns24h: 0,
      });
    },
  );

  it("quarantines persisted CRM repost rules without breaking dashboard reads", async () => {
    const { supabaseAdmin } = createMissionControlAutomationsSupabaseStub({
      mission_control_automation_rules: {
        data: [
          automationRuleRow({
            id: "legacy_crm_repost",
            name: "Legacy CRM repost",
            enabled: true,
            activation_status: "active",
            actions: [
              { kind: "contribution_action", actionType: "crm_repost" },
            ],
          }),
        ],
      },
      mission_control_automation_activity_logs: { data: [] },
    });

    const dashboard = await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    expect(dashboard.automationRules).toEqual([
      expect.objectContaining({
        id: "legacy_crm_repost",
        enabled: false,
        activationStatus: "disabled",
        actions: [{ kind: "create_task", issueType: "crm_post_failed" }],
      }),
    ]);
    expect(dashboard.summary).toMatchObject({
      totalRules: 1,
      activeRules: 0,
      pausedRules: 1,
      invalidRules: 0,
    });
  });

  it("disables mixed CRM repost rules while preserving valid actions", async () => {
    const { supabaseAdmin } = createMissionControlAutomationsSupabaseStub({
      mission_control_automation_rules: {
        data: [
          automationRuleRow({
            id: "mixed_crm_repost",
            name: "Mixed CRM repost",
            enabled: true,
            activation_status: "active",
            actions: [
              { kind: "contribution_action", actionType: "crm_repost" },
              { kind: "contribution_action", actionType: "resend_receipt" },
            ],
          }),
        ],
      },
      mission_control_automation_activity_logs: { data: [] },
    });

    const dashboard = await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    expect(dashboard.automationRules).toEqual([
      expect.objectContaining({
        id: "mixed_crm_repost",
        enabled: false,
        activationStatus: "disabled",
        actions: [
          { kind: "contribution_action", actionType: "resend_receipt" },
        ],
      }),
    ]);
    expect(dashboard.summary).toMatchObject({
      totalRules: 1,
      activeRules: 0,
      pausedRules: 1,
      invalidRules: 0,
    });
  });

  it("AL-2681 part C-2b fix round F1: quarantines a persisted Replay Stripe event rule, disabled, with a provider task in its place", async () => {
    const { supabaseAdmin } = createMissionControlAutomationsSupabaseStub({
      mission_control_automation_rules: {
        data: [
          automationRuleRow({
            id: "legacy_stripe_replay",
            name: "Legacy Stripe replay",
            enabled: true,
            activation_status: "active",
            actions: [
              { kind: "contribution_action", actionType: "stripe_replay" },
            ],
          }),
          automationRuleRow({
            id: "mixed_stripe_replay",
            name: "Mixed Stripe replay",
            enabled: true,
            activation_status: "active",
            actions: [
              { kind: "contribution_action", actionType: "stripe_replay" },
              { kind: "contribution_action", actionType: "resend_receipt" },
            ],
          }),
        ],
      },
      mission_control_automation_activity_logs: { data: [] },
    });

    const dashboard = await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    expect(dashboard.automationRules).toEqual([
      expect.objectContaining({
        id: "legacy_stripe_replay",
        enabled: false,
        activationStatus: "disabled",
        actions: [{ kind: "create_task", issueType: "provider_failed" }],
      }),
      expect.objectContaining({
        id: "mixed_stripe_replay",
        enabled: false,
        activationStatus: "disabled",
        actions: [
          { kind: "contribution_action", actionType: "resend_receipt" },
        ],
      }),
    ]);
    expect(dashboard.summary).toMatchObject({
      activeRules: 0,
      invalidRules: 0,
    });
  });

  it("counts persisted rules by activation state", async () => {
    const { supabaseAdmin } = createMissionControlAutomationsSupabaseStub({
      mission_control_automation_rules: {
        data: [
          automationRuleRow({
            id: "rule_active",
            name: "Active rule",
            enabled: true,
            activation_status: "active",
          }),
          automationRuleRow({
            id: "rule_draft",
            name: "Draft rule",
            enabled: false,
            activation_status: "draft",
          }),
          automationRuleRow({
            id: "rule_paused",
            name: "Paused rule",
            enabled: false,
            activation_status: "paused",
          }),
          automationRuleRow({
            id: "rule_ready",
            name: "Ready rule",
            enabled: false,
            activation_status: "ready",
          }),
          automationRuleRow({
            id: "rule_disabled_active",
            name: "Invalid disabled active rule",
            enabled: false,
            activation_status: "active",
          }),
        ],
      },
      mission_control_automation_activity_logs: { data: [] },
    });

    const dashboard = await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    expect(dashboard.summary).toMatchObject({
      totalRules: 5,
      activeRules: 1,
      draftRules: 1,
      pausedRules: 1,
      readyRules: 1,
      invalidRules: 1,
      executions24h: 0,
      failedRuns24h: 0,
      activityLogBacked: true,
      integrationHealthBacked: false,
    });
    expect(
      dashboard.summary.activeRules +
        dashboard.summary.draftRules +
        dashboard.summary.invalidRules +
        dashboard.summary.pausedRules +
        dashboard.summary.readyRules,
    ).toBe(dashboard.summary.totalRules);
    expect(dashboard.automationRules[0]).toHaveProperty(
      "activationStatus",
      "active",
    );
  });

  it("counts executions and failed runs from recent activity logs", async () => {
    const { supabaseAdmin } = createMissionControlAutomationsSupabaseStub({
      mission_control_automation_rules: {
        data: [
          automationRuleRow({
            id: "rule_active",
            enabled: true,
            activation_status: "active",
          }),
        ],
      },
      mission_control_automation_activity_logs: {
        data: [
          { failures: [] },
          { failures: [{ message: "Action failed" }] },
          { failures: "not-an-array" },
        ],
      },
    });

    const dashboard = await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    expect(dashboard.summary.executions24h).toBe(3);
    expect(dashboard.summary.failedRuns24h).toBe(1);
  });

  it("carries each rule's runs, failed runs and last failure from the last 24 hours", async () => {
    const { calls, supabaseAdmin } =
      createMissionControlAutomationsSupabaseStub({
        mission_control_automation_rules: {
          data: [
            automationRuleRow({ id: "rule_failing", name: "Failing rule" }),
            automationRuleRow({ id: "rule_clean", name: "Clean rule" }),
            automationRuleRow({ id: "rule_idle", name: "Idle rule" }),
          ],
        },
        mission_control_automation_activity_logs: {
          data: [
            {
              rule_id: "rule_failing",
              failures: [{ message: "Action failed" }],
              created_at: "2026-11-10T09:30:00.000Z",
            },
            {
              rule_id: "rule_clean",
              failures: [],
              created_at: "2026-11-10T09:00:00.000Z",
            },
            {
              rule_id: "rule_failing",
              failures: [],
              created_at: "2026-11-10T08:45:00.000Z",
            },
            {
              rule_id: "rule_failing",
              failures: [{ message: "Provider timeout" }],
              created_at: "2026-11-10T08:00:00.000Z",
            },
            // A run whose rule was deleted, or never had one.
            {
              rule_id: null,
              failures: [{ message: "Orphaned failure" }],
              created_at: "2026-11-10T07:00:00.000Z",
            },
          ],
        },
      });

    const dashboard = await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    const activityCall = calls.find(
      (call) => call.table === "mission_control_automation_activity_logs",
    );

    expect(activityCall?.selected).toContain("rule_id");

    const byId = new Map(
      dashboard.automationRules.map((rule) => [rule.id, rule]),
    );

    expect(byId.get("rule_failing")).toMatchObject({
      runs24h: 3,
      failedRuns24h: 2,
      lastFailureAt: "2026-11-10T09:30:00.000Z",
    });
    expect(byId.get("rule_clean")).toMatchObject({
      runs24h: 1,
      failedRuns24h: 0,
      lastFailureAt: null,
    });
    expect(byId.get("rule_idle")).toMatchObject({
      runs24h: 0,
      failedRuns24h: 0,
      lastFailureAt: null,
    });
    // The summary still counts every failed run, attributed or not.
    expect(dashboard.summary.failedRuns24h).toBe(3);
    expect(dashboard.summary.executions24h).toBe(5);
  });

  it("lists rules past the first page that ran, so their failures are not blamed on deleted rules", async () => {
    const pageRows = Array.from({ length: 1000 }, (_, index) =>
      automationRuleRow({ id: `rule_${index}`, name: `Rule ${index}` }),
    );

    const { calls, supabaseAdmin } =
      createMissionControlAutomationsSupabaseStub({
        mission_control_automation_rules: {
          data: [
            ...pageRows,
            automationRuleRow({
              id: "rule_older",
              name: "Older busy rule",
              updated_at: "2026-05-29T00:00:00.000Z",
            }),
          ],
        },
        mission_control_automation_activity_logs: {
          data: [
            {
              rule_id: "rule_older",
              failures: [{ message: "Action failed" }],
              created_at: "2026-11-10T09:30:00.000Z",
            },
            {
              rule_id: "rule_older",
              failures: [],
              created_at: "2026-11-10T09:00:00.000Z",
            },
            {
              rule_id: "rule_3",
              failures: [],
              created_at: "2026-11-10T08:00:00.000Z",
            },
            // A deleted rule's run: the foreign key cleared its rule_id.
            {
              rule_id: null,
              failures: [{ message: "Orphaned failure" }],
              created_at: "2026-11-10T07:00:00.000Z",
            },
          ],
        },
      });

    const dashboard = await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    const ruleCalls = calls.filter(
      (call) => call.table === "mission_control_automation_rules",
    );

    for (const call of ruleCalls) {
      expect(call.filters).toContainEqual(["eq", "tenant_id", "tenant_1"]);
    }

    expect(dashboard.automationRules).toHaveLength(1001);
    expect(
      dashboard.automationRules.find((rule) => rule.id === "rule_older"),
    ).toMatchObject({
      name: "Older busy rule",
      runs24h: 2,
      failedRuns24h: 1,
      lastFailureAt: "2026-11-10T09:30:00.000Z",
    });
    expect(dashboard.summary.totalRules).toBe(1001);
    expect(dashboard.summary.failedRuns24h).toBe(2);
    // Only the run with no rule on record is left unattributed.
    expect(dashboard.summary.failedRunsWithoutRule24h).toBe(1);
  });

  it("counts a failed run as without a rule when its rule can't be read", async () => {
    const { supabaseAdmin } = createMissionControlAutomationsSupabaseStub({
      mission_control_automation_rules: {
        data: [automationRuleRow({ id: "rule_1" })],
      },
      mission_control_automation_activity_logs: {
        data: [
          {
            rule_id: "rule_gone",
            failures: [{ message: "Action failed" }],
            created_at: "2026-11-10T09:30:00.000Z",
          },
        ],
      },
    });

    const dashboard = await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    expect(dashboard.automationRules.map((rule) => rule.id)).toEqual([
      "rule_1",
    ]);
    expect(dashboard.summary.failedRunsWithoutRule24h).toBe(1);
  });

  it("does not fetch rules by id when their activity is already accounted for", async () => {
    const { calls, supabaseAdmin } =
      createMissionControlAutomationsSupabaseStub({
        mission_control_automation_rules: {
          data: [automationRuleRow({ id: "rule_1" })],
        },
        mission_control_automation_activity_logs: {
          data: [
            {
              rule_id: "rule_1",
              failures: [{ message: "Action failed" }],
              created_at: "2026-11-10T09:30:00.000Z",
            },
          ],
        },
      });

    const dashboard = await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    expect(dashboard.automationRules).toHaveLength(1);
    expect(calls.flatMap((call) => call.filters)).not.toContainEqual([
      "in",
      "id",
      expect.anything(),
    ]);
    expect(dashboard.summary.failedRunsWithoutRule24h).toBe(0);
  });

  it("rejects a failed later page instead of reporting a partial rule total", async () => {
    const { supabaseAdmin } = createMissionControlAutomationsSupabaseStub({
      mission_control_automation_rules: [
        { data: [automationRuleRow()] },
        { error: { message: "rules unavailable" } },
      ],
      mission_control_automation_activity_logs: {
        data: [
          {
            rule_id: "rule_9",
            failures: [],
            created_at: "2026-11-10T09:30:00.000Z",
          },
        ],
      },
    });

    await expect(
      loadMissionControlAutomationDashboard({
        client: supabaseAdmin,
        tenantId: "tenant_1",
      }),
    ).rejects.toThrow("rules unavailable");
  });

  it("keeps the latest failure time whatever order the log rows arrive in", async () => {
    const { supabaseAdmin } = createMissionControlAutomationsSupabaseStub({
      mission_control_automation_rules: {
        data: [automationRuleRow({ id: "rule_1" })],
      },
      mission_control_automation_activity_logs: {
        data: [
          {
            rule_id: "rule_1",
            failures: [{ message: "Older" }],
            created_at: "2026-11-10T01:00:00.000Z",
          },
          {
            rule_id: "rule_1",
            failures: [{ message: "Newer" }],
            created_at: "2026-11-10T05:00:00.000Z",
          },
        ],
      },
    });

    const dashboard = await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    expect(dashboard.automationRules[0]).toMatchObject({
      failedRuns24h: 2,
      lastFailureAt: "2026-11-10T05:00:00.000Z",
    });
  });

  it("scopes activity queries to the tenant and the last 24 hours", async () => {
    const earliestExpectedCutoff = Date.now() - 24 * 60 * 60 * 1000 - 1000;

    const { calls, supabaseAdmin } =
      createMissionControlAutomationsSupabaseStub({
        mission_control_automation_rules: { data: [] },
        mission_control_automation_activity_logs: { data: [] },
      });

    await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    const activityCall = calls.find(
      (call) => call.table === "mission_control_automation_activity_logs",
    );

    expect(activityCall).toBeTruthy();
    expect(activityCall?.filters).toContainEqual([
      "eq",
      "tenant_id",
      "tenant_1",
    ]);

    const cutoffFilter = activityCall?.filters.find(
      ([operator, column]) => operator === "gte" && column === "created_at",
    );

    const cutoff = Date.parse(z.string().parse(cutoffFilter?.[2]));

    expect(Number.isNaN(cutoff)).toBe(false);
    expect(cutoff).toBeGreaterThanOrEqual(earliestExpectedCutoff);
    expect(cutoff).toBeLessThanOrEqual(Date.now());
  });

  it("does not mask activity log query failures as zero activity", async () => {
    const { supabaseAdmin } = createMissionControlAutomationsSupabaseStub({
      mission_control_automation_rules: { data: [] },
      mission_control_automation_activity_logs: {
        error: { message: "activity log unavailable" },
      },
    });

    await expect(
      loadMissionControlAutomationDashboard({
        client: supabaseAdmin,
        tenantId: "tenant_1",
      }),
    ).rejects.toThrow("activity log unavailable");
  });

  it("does not return demo dashboard defaults", async () => {
    const { supabaseAdmin } = createMissionControlAutomationsSupabaseStub({
      mission_control_automation_rules: { data: [] },
      mission_control_automation_activity_logs: { data: [] },
    });

    const dashboard = await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    expect(dashboard.summary).toEqual({
      totalRules: 0,
      activeRules: 0,
      pausedRules: 0,
      readyRules: 0,
      draftRules: 0,
      invalidRules: 0,
      executions24h: 0,
      failedRuns24h: 0,
      failedRunsWithoutRule24h: 0,
      activityLogBacked: true,
      integrationHealthBacked: false,
    });
  });
});

describe("automation activity beyond one page", () => {
  it("counts every run in the 24-hour window, past the first 1,000 rows", async () => {
    const rows = Array.from({ length: 2500 }, (_, index) => ({
      rule_id: index < 1200 ? "rule_busy" : "rule_quiet",
      failures: index === 2400 ? [{ message: "Provider timeout" }] : [],
      created_at: new Date(
        Date.UTC(2026, 10, 10, 9, 0, 0) - index * 1000,
      ).toISOString(),
    }));

    const { supabaseAdmin } = createMissionControlAutomationsSupabaseStub({
      mission_control_automation_rules: {
        data: [
          automationRuleRow({ id: "rule_busy", name: "Busy rule" }),
          automationRuleRow({ id: "rule_quiet", name: "Quiet rule" }),
        ],
      },
      mission_control_automation_activity_logs: { data: rows },
    });

    const dashboard = await loadMissionControlAutomationDashboard({
      client: supabaseAdmin,
      tenantId: "tenant_1",
    });

    const byId = new Map(
      dashboard.automationRules.map((rule) => [rule.id, rule]),
    );

    expect(byId.get("rule_quiet")).toMatchObject({
      runs24h: 1300,
      failedRuns24h: 1,
    });
    expect(byId.get("rule_busy")).toMatchObject({
      runs24h: 1200,
      failedRuns24h: 0,
    });
    expect(dashboard.summary).toMatchObject({
      executions24h: 2500,
      failedRuns24h: 1,
    });
  });
});
