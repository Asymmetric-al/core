import { z } from "zod";
import type { AutomationRule } from "../../../../../packages/api/src/admin/mission-control-automations/types";
import type * as AutomationStore from "../../../../../packages/api/src/admin/mission-control-automations/store";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";

import { ApiHttpError } from "../../../../../packages/api/src/shared/http-errors";

const getAuthContextMock =
  vi.fn<typeof import("@asym/auth/context").getAuthContext>();

const loadMissionControlAutomationDashboardMock =
  vi.fn<typeof AutomationStore.loadMissionControlAutomationDashboard>();

const saveMissionControlAutomationRuleMock =
  vi.fn<typeof AutomationStore.saveMissionControlAutomationRule>();

const sessionClient = { kind: "session" };

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: getAuthContextMock,
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: async () => sessionClient,
  }),
);

vi.mock(
  "../../../../../packages/api/src/admin/mission-control-automations/store",
  () => ({
    loadMissionControlAutomationDashboard:
      loadMissionControlAutomationDashboardMock,
    saveMissionControlAutomationRule: saveMissionControlAutomationRuleMock,
  }),
);

const errorResponse = z.looseObject({
  error: z.unknown(),
  requestId: z.unknown(),
});

const validAutomationRule = {
  name: "Receipt follow-up",
  mode: "advanced",
  trigger: { kind: "contribution_issue_created" },
  conditions: [],
  actions: [{ kind: "create_task", issueType: "receipt_failed" }],
  runMode: "automatic",
  enabled: false,
} satisfies AutomationRule;

function createJsonRequest(body: unknown): NextRequest {
  return new NextRequest(
    "https://admin.example.test/api/admin/mission-control/automations",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer fixture",
      },
      body: JSON.stringify(body),
    },
  );
}

function createRawRequest(body: string): NextRequest {
  return new NextRequest(
    "https://admin.example.test/api/admin/mission-control/automations",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer fixture",
      },
      body,
    },
  );
}

async function loadPostRoute() {
  const route =
    await import("../../../../../packages/api/src/admin/mission-control-automations/route");

  return route.POST;
}

describe("mission control automation POST route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAuthContextMock.mockResolvedValue({
      userId: "user_1",
      email: "admin@example.com",
      tenantId: "tenant_1",
      role: "admin",
      // AL-2675: an administrator is the flagged staff row.
      memberships: membershipsForRole("admin", "tenant_1"),
      assignment: {
        assignmentId: "assignment_1",
        userId: "user_1",
        tenantId: "tenant_1",
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: true,
        revision: "1",
      },
      profileId: "profile_1",
      isAuthenticated: true,
    });
    saveMissionControlAutomationRuleMock.mockResolvedValue({
      id: "rule_1",
      ...validAutomationRule,
    });
  });

  it("accepts wrapped rule payloads after route-level validation (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    const POST = await loadPostRoute();

    const response = await POST(
      createJsonRequest({ rule: validAutomationRule }),
    );

    expect(response.status).toBe(201);
    expect(saveMissionControlAutomationRuleMock).toHaveBeenCalledWith({
      client: sessionClient,
      tenantId: "tenant_1",
      rule: validAutomationRule,
    });
  });

  it("accepts direct rule payloads for compatibility", async () => {
    const POST = await loadPostRoute();

    const response = await POST(createJsonRequest(validAutomationRule));

    expect(response.status).toBe(201);
    expect(saveMissionControlAutomationRuleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        rule: validAutomationRule,
      }),
    );
  });

  it("rejects invalid rule bodies before calling the store", async () => {
    const POST = await loadPostRoute();

    const response = await POST(
      createJsonRequest({
        rule: {
          ...validAutomationRule,
          name: "",
        },
      }),
    );

    expect(response.status).toBe(400);
    const body = errorResponse.parse(await response.json());
    expect(body.error).toBeTypeOf("string");
    expect(body.requestId).toBeTypeOf("string");
    expect(saveMissionControlAutomationRuleMock).not.toHaveBeenCalled();
  });

  it.each(["refund", "stripe_replay"])(
    "rejects unsupported %s contribution execution before calling the store (AL-2681 part C-2b fix round F1: stripe_replay is retired)",
    async (actionType) => {
      const POST = await loadPostRoute();

      const response = await POST(
        createJsonRequest({
          rule: {
            ...validAutomationRule,
            actions: [{ kind: "contribution_action", actionType }],
          },
        }),
      );

      expect(response.status).toBe(400);
      expect(saveMissionControlAutomationRuleMock).not.toHaveBeenCalled();
    },
  );

  it("does not pass client-supplied activation readiness to the store", async () => {
    const POST = await loadPostRoute();

    const response = await POST(
      createJsonRequest({
        rule: validAutomationRule,
        activationReady: {
          hasFreshPreview: true,
          hasSuccessfulTestRun: true,
          activityLogConfigured: true,
        },
      }),
    );

    expect(response.status).toBe(201);

    const [saveInput] =
      saveMissionControlAutomationRuleMock.mock.calls[0] ?? [];

    expect(saveInput).toEqual(
      expect.objectContaining({
        rule: validAutomationRule,
      }),
    );
    expect(saveInput).not.toHaveProperty("activationReady");
  });

  it("surfaces store activation readiness failures as client errors", async () => {
    saveMissionControlAutomationRuleMock.mockRejectedValueOnce(
      new ApiHttpError(400, "Automation activation requires a fresh preview."),
    );
    const POST = await loadPostRoute();

    const response = await POST(
      createJsonRequest({
        rule: {
          ...validAutomationRule,
          enabled: true,
        },
      }),
    );

    expect(response.status).toBe(400);
    const body = errorResponse.parse(await response.json());
    expect(body.error).toBe("Automation activation requires a fresh preview.");
    expect(body.requestId).toBeTypeOf("string");
  });

  it("keeps invalid JSON responses on the existing 400 path", async () => {
    const POST = await loadPostRoute();

    const response = await POST(createRawRequest("{not-json"));

    expect(response.status).toBe(400);
    const body = errorResponse.parse(await response.json());
    expect(body.error).toBe("Invalid JSON body");
    expect(body.requestId).toBeTypeOf("string");
    expect(saveMissionControlAutomationRuleMock).not.toHaveBeenCalled();
  });
});
