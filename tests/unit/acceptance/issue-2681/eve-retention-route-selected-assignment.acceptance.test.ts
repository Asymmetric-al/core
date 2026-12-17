import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { E2EAuthMembership } from "../../../../packages/auth/e2e-auth";

const SUPABASE_URL = "https://example.supabase.co";
const ORG = "00000000-0000-0000-0000-000000000001";
const USER = "00000000-0000-4000-8000-0000000e2e50";
const HOLD = "00000000-0000-4000-8000-0000000e2e5f";

const FLAGGED: E2EAuthMembership = {
  id: "00000000-0000-4000-8000-0000000e2e51",
  tenantId: ORG,
  role: "staff",
  staffRole: "development",
  isTenantAdmin: true,
};

const UNFLAGGED: E2EAuthMembership = {
  ...FLAGGED,
  id: "00000000-0000-4000-8000-0000000e2e52",
  isTenantAdmin: false,
};

const unexpected: string[] = [];
const dataApi: { url: string; headers: Headers }[] = [];

beforeEach(() => {
  vi.stubEnv("E2E_AUTH_BYPASS", "true");
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "example-anon-key");
  vi.stubEnv("E2E_AUTH_SECRET", "eve-retention-selected-assignment-secret");
  vi.stubEnv("E2E_AUTH_ALLOWED_SUPABASE_REFS", "example");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "forbidden-admin-client");
  unexpected.length = 0;
  dataApi.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input);

      const headers = new Headers(
        init.headers ?? (input instanceof Request ? input.headers : undefined),
      );

      const { origin, pathname: path } = new URL(url);

      const method =
        init.method ?? (input instanceof Request ? input.method : "GET");

      if (
        origin === SUPABASE_URL &&
        headers.get("apikey") === "example-anon-key" &&
        headers.get("authorization") === "Bearer verified-unit-session"
      ) {
        if (method === "GET" && path === "/auth/v1/user") {
          return Response.json({
            id: USER,
            aud: "authenticated",
            email: "staff@example.test",
          });
        }

        if (method === "GET" && path === "/rest/v1/profiles") {
          return Response.json({ id: USER });
        }

        if (
          method === "POST" &&
          path === "/rest/v1/rpc/platform_operator_session"
        ) {
          return Response.json({ operator_id: USER });
        }

        if (
          method === "POST" &&
          path === "/rest/v1/rpc/current_user_assignments"
        ) {
          return Response.json(
            [FLAGGED, UNFLAGGED].map((row) => ({
              id: row.id,
              user_id: USER,
              tenant_id: row.tenantId,
              role: row.role,
              staff_role: row.staffRole,
              is_tenant_admin: row.isTenantAdmin,
              updated_at: "2026-11-01T00:00:00Z",
            })),
          );
        }

        if (
          method === "POST" &&
          path === "/rest/v1/rpc/set_eve_retention_hold"
        ) {
          dataApi.push({ url, headers });

          return Response.json({ holdId: HOLD });
        }
      }

      unexpected.push(`${method} ${path}`);

      return Response.json({ message: "not served here" }, { status: 404 });
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();

  vi.unstubAllEnvs();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected Supabase requests: ${unexpected.join(", ")}`);
  }
});

async function setHold(assignment: E2EAuthMembership) {
  const { POST } =
    await import("../../../../packages/api/src/eve/retention/route");

  return await POST(
    new NextRequest("http://localhost:3030/api/admin/eve/retention", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-asym-tenant": assignment.tenantId,
        "x-asym-assignment": assignment.id,
        authorization: "Bearer verified-unit-session",
        "x-asym-role-class": "staff",
      },
      body: JSON.stringify({
        action: "set_hold",
        holdType: "incident",
        scopeType: "category",
        targetId: "replay_artifact",
        reason: "Incident review",
      }),
    }),
  );
}

function commands() {
  return dataApi.filter(({ url }) =>
    url.includes("/rest/v1/rpc/set_eve_retention_hold"),
  );
}

describe("the retention route asks about the selected assignment, as the command does", () => {
  it("refuses a person whose unflagged row is selected, though their other row in the organization is flagged, before any command is called", async () => {
    const response = await setHold(UNFLAGGED);

    expect(response.status).toBe(403);
    expect(commands()).toEqual([]);
  });

  it("calls the command once, carrying the flagged row, when that row is selected", async () => {
    const response = await setHold(FLAGGED);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      result: { holdId: HOLD },
    });
    const sent = commands();
    expect(sent).toHaveLength(1);
    const [command] = sent;

    if (!command) {
      throw new TypeError("Expected a retention command");
    }

    expect(command.headers.get("x-asym-tenant")).toBe(ORG);
    expect(command.headers.get("x-asym-assignment")).toBe(FLAGGED.id);
  });
});
