import { z } from "zod";
import type { AutomationRule } from "../../../../../packages/api/src/admin/mission-control-automations/types";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  callerHeaders,
  callerFetch,
  administrator,
} from "./organization-funds-fixture";

const caller = {
  ...administrator,
  staffRole: "development",
} satisfies typeof administrator;

const saves: unknown[] = [];
const rejected: unknown[] = [];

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

const expectedSave = {
  p_tenant_id: caller.tenantId,
  p_rule_id: null,
  p_name: validAutomationRule.name,
  p_mode: validAutomationRule.mode,
  p_trigger: validAutomationRule.trigger,
  p_conditions: validAutomationRule.conditions,
  p_actions: validAutomationRule.actions,
  p_run_mode: validAutomationRule.runMode,
  p_enabled: false,
  p_activation_status: "draft",
};

function createJsonRequest(body: unknown): NextRequest {
  return new NextRequest(
    "https://admin.example.test/api/admin/mission-control/automations",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...callerHeaders(caller),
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
        ...callerHeaders(caller),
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
    saves.length = 0;
    rejected.length = 0;

    const send = callerFetch(caller, async (url, request) => {
      if (
        url.pathname !== "/rest/v1/rpc/save_mission_control_automation_rule" ||
        request.method !== "POST" ||
        saves.length > 0
      ) {
        throw new Error(`Unexpected request ${request.method} ${url.pathname}`);
      }

      saves.push(await request.json());

      return Response.json({
        id: "rule_1",
        ...validAutomationRule,
        run_mode: validAutomationRule.runMode,
        activation_status: "draft",
      });
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        try {
          return await send(input, init);
        } catch (error) {
          rejected.push(error);
          throw error;
        }
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();

    if (rejected.length > 0) {
      throw new AggregateError(
        rejected.splice(0),
        "Unexpected offline request",
      );
    }
  });

  it("accepts wrapped rule payloads after route-level validation (D-18: AL-2677 WP4b Wave 3: the store runs on the caller's session client)", async () => {
    const POST = await loadPostRoute();

    const response = await POST(
      createJsonRequest({ rule: validAutomationRule }),
    );

    expect(response.status).toBe(201);
    expect(saves).toEqual([expectedSave]);
  });

  it("accepts direct rule payloads for compatibility", async () => {
    const POST = await loadPostRoute();

    const response = await POST(createJsonRequest(validAutomationRule));

    expect(response.status).toBe(201);
    expect(saves).toEqual([expectedSave]);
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
    expect(saves).toEqual([]);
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
      expect(saves).toEqual([]);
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

    expect(saves).toEqual([expectedSave]);
    expect(saves[0]).not.toHaveProperty("activationReady");

    const activation = await POST(
      createJsonRequest({
        rule: { ...validAutomationRule, enabled: true },
        activationReady: {
          hasFreshPreview: true,
          hasSuccessfulTestRun: true,
          activityLogConfigured: true,
        },
      }),
    );

    expect(activation.status).toBe(400);
    expect(saves).toHaveLength(1);
  });

  it("surfaces store activation readiness failures as client errors", async () => {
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
    expect(saves).toEqual([]);
  });
});
