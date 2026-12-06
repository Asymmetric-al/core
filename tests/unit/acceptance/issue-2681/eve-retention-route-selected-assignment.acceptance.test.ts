import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { E2EAuthMembership } from "../../../../packages/auth/e2e-auth";

/**
 * AL-2681 pull request A: the retention route's gate and the database command
 * ask one question, about the selected assignment. The resolver keeps only
 * the selected assignment as the context's memberships
 * (`packages/auth/context.ts`, `getAuthContext`), so the route's
 * administrator check (`isTenantAdministrator`,
 * `hasTenantAdministratorMembership`) asks whether that row is flagged;
 * `tenant_guard.begin_human_command` asks the same row, named by the
 * request, for `eve.manage`. A person with two staff rows in one
 * organization, the unflagged one selected, is refused at the route, and no
 * command leaves for the database.
 *
 * Real route code throughout: the retention route, `withPlatformOperation`,
 * the resolver and the request session client. Only `next/headers`, the
 * service-key client, the audit log and the Supabase network are stand-ins.
 */

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ getAll: () => [], set: () => undefined })),
  headers: vi.fn(async () => {
    throw new Error("an API request carries its own headers");
  }),
}));
vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({
    client: new Proxy(
      {},
      {
        get: (_target, key) => {
          throw new Error(`service-key client used: ${String(key)}`);
        },
      },
    ),
    error: null,
  }),
}));
vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: vi.fn(() => ({})),
}));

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

const ENV_KEYS = [
  "E2E_AUTH_BYPASS",
  "NODE_ENV",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "E2E_AUTH_SECRET",
  "E2E_AUTH_ALLOWED_SUPABASE_REFS",
] as const;
const savedEnv = Object.fromEntries(
  ENV_KEYS.map((key) => [key, process.env[key]]),
);

/** Every request that left for Supabase's Data API, with its headers. */
const dataApi: Array<{ url: string; headers: Headers }> = [];

beforeEach(() => {
  Object.assign(process.env, {
    E2E_AUTH_BYPASS: "true",
    NODE_ENV: "development",
    NEXT_PUBLIC_SUPABASE_URL: SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "example-anon-key",
    E2E_AUTH_SECRET: "eve-retention-selected-assignment-secret",
    E2E_AUTH_ALLOWED_SUPABASE_REFS: "example",
  });
  dataApi.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input);
      const headers = new Headers(
        init.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      const path = new URL(url).pathname;
      if (headers.get("authorization") === "Bearer verified-unit-session") {
        if (path === "/auth/v1/user")
          return Response.json({
            id: USER,
            aud: "authenticated",
            email: "staff@example.test",
          });
        if (path === "/rest/v1/profiles") return Response.json({ id: USER });
        if (path === "/rest/v1/rpc/current_user_assignments")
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
      if (url.startsWith(`${SUPABASE_URL}/rest/v1/`)) {
        dataApi.push({ url, headers });
        if (path === "/rest/v1/rpc/set_eve_retention_hold")
          return Response.json({ holdId: HOLD });
        return Response.json([]);
      }
      return Response.json({ message: "not served here" }, { status: 404 });
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

/** A hold, set from Mission Control's retention page under one assignment. */
async function setHold(assignment: E2EAuthMembership) {
  const { POST } =
    await import("../../../../packages/api/src/eve/retention/route");
  return POST(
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
    expect(sent[0]!.headers.get("x-asym-tenant")).toBe(ORG);
    expect(sent[0]!.headers.get("x-asym-assignment")).toBe(FLAGGED.id);
  });
});
