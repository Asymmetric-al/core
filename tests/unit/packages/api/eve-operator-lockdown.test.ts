import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthContext } from "@asym/auth/context";

const h = vi.hoisted(() => ({
  auth: null as unknown,
  operator: false,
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
          h.operator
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

beforeEach(() => {
  h.calls.length = 0;
  h.operator = false;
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

  it.each(CASES)(
    "%s admits a verified AAL2 platform operator past the gate",
    async (_name, path, method) => {
      h.auth = caller(true);
      h.operator = true;
      const response = await call(path, method);
      const error = await errorOf(response);
      expect(error).not.toBe(NOT_AN_OPERATOR);
      expect(String(error ?? "")).not.toMatch(/tenant administrator/i);
      expect(response.status === 403 && h.calls.length === 0).toBe(false);
    },
  );
});
