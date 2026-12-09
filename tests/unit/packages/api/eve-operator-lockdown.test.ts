import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthContext } from "@asym/auth/context";

const h = vi.hoisted(() => ({
  auth: null as unknown,
  operator: false,
  operatorCheckFails: false,
  calls: [] as string[],
}));

function recordingClient() {
  const rows = Promise.resolve({ data: [], error: null, count: 0 });
  const chain: object = new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === "then") return rows.then.bind(rows);
        if (prop === "single" || prop === "maybeSingle")
          return () => Promise.resolve({ data: null, error: null });
        return () => chain;
      },
    },
  );
  return {
    from: (table: string) => {
      h.calls.push(`from ${table}`);
      return chain;
    },
    rpc: (name: string) => {
      if (name === "platform_operator_session")
        return Promise.resolve(
          h.operatorCheckFails
            ? {
                data: null,
                error: { code: "08006", message: "connection failure" },
              }
            : h.operator
              ? { data: { operator_id: USER }, error: null }
              : {
                  data: null,
                  error: { code: "42501", message: "not an operator" },
                },
        );
      h.calls.push(`rpc ${name}`);
      return chain;
    },
    storage: { from: () => chain },
  };
}

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => recordingClient(),
}));
vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: recordingClient(), error: null }),
}));
vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: async () => h.auth,
}));
vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: () => ({}),
}));

import * as adminMemory from "../../../../apps/admin/app/api/admin/eve/admin-memory/route";
import * as approvalBudget from "../../../../apps/admin/app/api/admin/eve/approval-budget/route";
import * as engineeringMonitors from "../../../../apps/admin/app/api/admin/eve/engineering-monitors/route";
import * as governance from "../../../../apps/admin/app/api/admin/eve/governance/route";
import * as launchOperators from "../../../../apps/admin/app/api/admin/eve/launch-readiness/operators/route";
import * as launchReadiness from "../../../../apps/admin/app/api/admin/eve/launch-readiness/route";
import * as modelPolicy from "../../../../apps/admin/app/api/admin/eve/model-policy/route";
import * as notifications from "../../../../apps/admin/app/api/admin/eve/notifications/route";
import * as retention from "../../../../apps/admin/app/api/admin/eve/retention/route";

const TENANT = "00000000-0000-0000-0000-000000000001";
const USER = "00000000-0000-4000-8000-0000000a2910";
const NOT_AN_OPERATOR =
  "Forbidden: requires a platform operator whose session passed a second factor";

type Handler = (request: NextRequest) => Promise<Response>;

const ROUTES: Record<string, Record<string, unknown>> = {
  "admin-memory": adminMemory,
  "approval-budget": approvalBudget,
  "engineering-monitors": engineeringMonitors,
  governance,
  "launch-readiness/operators": launchOperators,
  "launch-readiness": launchReadiness,
  "model-policy": modelPolicy,
  notifications,
  retention,
};

const METHODS = ["GET", "POST", "PATCH", "DELETE"] as const;

const CASES = Object.entries(ROUTES).flatMap(([path, route]) =>
  METHODS.filter((method) => typeof route[method] === "function").map(
    (method) => [`${method} /api/admin/eve/${path}`, path, method] as const,
  ),
);

function caller(isTenantAdmin: boolean): AuthContext {
  return {
    isAuthenticated: true,
    userId: USER,
    email: "staff@example.test",
    tenantId: TENANT,
    profileId: "00000000-0000-4000-8000-0000000b2910",
    role: isTenantAdmin ? "admin" : "staff",
    memberships: [
      {
        tenantId: TENANT,
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin,
      },
    ],
    assignment: {
      assignmentId: "00000000-0000-4000-8000-0000000c2910",
      userId: USER,
      tenantId: TENANT,
      revision: "1",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin,
    },
  } as unknown as AuthContext;
}

function call(path: string, method: (typeof METHODS)[number]) {
  const origin = "https://admin.example.test";
  const handler = ROUTES[path]![method] as Handler;
  return handler(
    new NextRequest(`${origin}/api/admin/eve/${path}`, {
      method,
      headers: {
        cookie: "__Host-sb-127-auth-token=session",
        origin,
        "sec-fetch-site": "same-origin",
        ...(method === "GET" ? {} : { "content-type": "application/json" }),
      },
      body: method === "GET" ? undefined : "{}",
    }),
  );
}

async function errorOf(response: Response): Promise<unknown> {
  try {
    return ((await response.clone().json()) as { error?: unknown }).error;
  } catch {
    return undefined;
  }
}

const ADMITTED: Record<
  string,
  { status: number; firstCall: string | null; error: string | null }
> = {
  "GET /api/admin/eve/admin-memory": {
    status: 403,
    firstCall: "rpc tenant_member_directory",
    error:
      "Private memory requires a tenant-bound profile matching the authenticated tenant.",
  },
  "POST /api/admin/eve/admin-memory": {
    status: 403,
    firstCall: "rpc tenant_member_directory",
    error:
      "Private memory requires a tenant-bound profile matching the authenticated tenant.",
  },
  "PATCH /api/admin/eve/admin-memory": {
    status: 403,
    firstCall: "rpc tenant_member_directory",
    error:
      "Private memory requires a tenant-bound profile matching the authenticated tenant.",
  },
  "DELETE /api/admin/eve/admin-memory": {
    status: 403,
    firstCall: "rpc tenant_member_directory",
    error:
      "Private memory requires a tenant-bound profile matching the authenticated tenant.",
  },
  "GET /api/admin/eve/approval-budget": {
    status: 400,
    firstCall: "from eve_budget_usage_windows",
    error: "Invalid input: expected object, received array",
  },
  "POST /api/admin/eve/approval-budget": {
    status: 400,
    firstCall: null,
    error:
      "Invalid discriminator value. Expected 'execute' | 'request_approval' | 'decide_approval' | 'override_budget'",
  },
  "GET /api/admin/eve/engineering-monitors": {
    status: 200,
    firstCall: "from eve_engineering_monitor_configs",
    error: null,
  },
  "GET /api/admin/eve/governance": {
    status: 200,
    firstCall: "rpc read_eve_governance_snapshot_for_session",
    error: null,
  },
  "POST /api/admin/eve/governance": {
    status: 201,
    firstCall: "rpc read_eve_governance_snapshot_for_session",
    error: null,
  },
  "PATCH /api/admin/eve/governance": {
    status: 400,
    firstCall: null,
    error:
      'Invalid option: expected one of "all_automation"|"active_runs"|"github_actions"|"production_writes"|"sandbox_networking"|"dynamic_workflows"|"model_policy_changes"|"force_approval"',
  },
  "GET /api/admin/eve/launch-readiness/operators": {
    status: 200,
    firstCall: "rpc tenant_operators",
    error: null,
  },
  "GET /api/admin/eve/launch-readiness": {
    status: 200,
    firstCall: "rpc read_eve_governance_snapshot_for_session",
    error: null,
  },
  "POST /api/admin/eve/launch-readiness": {
    status: 400,
    firstCall: null,
    error: "Invalid Eve launch request.",
  },
  "GET /api/admin/eve/model-policy": {
    status: 400,
    firstCall: "rpc read_eve_model_policy_catalog",
    error: "Invalid input: expected object, received array",
  },
  "POST /api/admin/eve/model-policy": {
    status: 400,
    firstCall: null,
    error: "Invalid input: expected object, received undefined",
  },
  "PATCH /api/admin/eve/model-policy": {
    status: 400,
    firstCall: null,
    error:
      "Invalid discriminator value. Expected 'evaluate' | 'activate' | 'rollback' | 'override_budget'",
  },
  "GET /api/admin/eve/notifications": {
    status: 500,
    firstCall: "rpc read_eve_governance_snapshot_for_session",
    error: "Internal error",
  },
  "PATCH /api/admin/eve/notifications": {
    status: 400,
    firstCall: null,
    error: "Invalid Eve notification request.",
  },
  "GET /api/admin/eve/retention": {
    status: 200,
    firstCall: "rpc read_eve_retention_categories_for_session",
    error: null,
  },
  "POST /api/admin/eve/retention": {
    status: 400,
    firstCall: null,
    error:
      "Invalid discriminator value. Expected 'store_artifact' | 'download_artifact' | 'set_hold' | 'clear_hold' | 'run_expiry'",
  },
};

beforeEach(() => {
  h.calls.length = 0;
  h.operator = false;
  h.operatorCheckFails = false;
});

describe("ADR-0241 / AL-2910: every /api/admin/eve route is a verified platform operator's", () => {
  it("covers every mounted Eve route method", () => {
    expect(CASES.map(([name]) => name)).toEqual([
      "GET /api/admin/eve/admin-memory",
      "POST /api/admin/eve/admin-memory",
      "PATCH /api/admin/eve/admin-memory",
      "DELETE /api/admin/eve/admin-memory",
      "GET /api/admin/eve/approval-budget",
      "POST /api/admin/eve/approval-budget",
      "GET /api/admin/eve/engineering-monitors",
      "GET /api/admin/eve/governance",
      "POST /api/admin/eve/governance",
      "PATCH /api/admin/eve/governance",
      "GET /api/admin/eve/launch-readiness/operators",
      "GET /api/admin/eve/launch-readiness",
      "POST /api/admin/eve/launch-readiness",
      "GET /api/admin/eve/model-policy",
      "POST /api/admin/eve/model-policy",
      "PATCH /api/admin/eve/model-policy",
      "GET /api/admin/eve/notifications",
      "PATCH /api/admin/eve/notifications",
      "GET /api/admin/eve/retention",
      "POST /api/admin/eve/retention",
    ]);
  });

  it.each(CASES)(
    "%s refuses tenant staff with 403 before any data access",
    async (_name, path, method) => {
      h.auth = caller(false);
      const response = await call(path, method);
      expect(response.status).toBe(403);
      expect(h.calls).toEqual([]);
    },
  );

  it.each(CASES)(
    "%s refuses a tenant administrator without a verified operator session with 403 before any data access",
    async (_name, path, method) => {
      h.auth = caller(true);
      const response = await call(path, method);
      expect(response.status).toBe(403);
      expect(await errorOf(response)).toBe(NOT_AN_OPERATOR);
      expect(h.calls).toEqual([]);
    },
  );

  it("names, for every route, an answer only its own handler gives", () => {
    expect(Object.keys(ADMITTED)).toEqual(CASES.map(([name]) => name));
    for (const answer of Object.values(ADMITTED)) {
      expect(
        answer.firstCall !== null ||
          (answer.error !== null &&
            answer.error !== NOT_AN_OPERATOR &&
            answer.error !== "Internal error"),
      ).toBe(true);
    }
  });

  it.each(CASES)(
    "%s admits a verified AAL2 platform operator, and the route's own handler answers (AL-2910 fix round H7.5: an answer from the gate no longer passes)",
    async (name, path, method) => {
      h.auth = caller(true);
      h.operator = true;
      const expected = ADMITTED[name]!;
      const response = await call(path, method);
      expect(response.status).toBe(expected.status);
      expect(h.calls[0] ?? null).toBe(expected.firstCall);
      if (expected.error !== null) {
        expect(await errorOf(response)).toBe(expected.error);
      }
    },
  );

  it.each(CASES)(
    "%s refuses a tenant administrator when the operator check fails, before any data access",
    async (_name, path, method) => {
      h.auth = caller(true);
      h.operator = true;
      h.operatorCheckFails = true;
      const response = await call(path, method);
      expect(response.status).toBe(500);
      expect(await errorOf(response)).toBe("Internal error");
      expect(h.calls).toEqual([]);
    },
  );
});
