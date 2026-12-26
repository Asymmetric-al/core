import "next/dist/server/node-environment-baseline";
import { readdirSync } from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isPlainObject } from "../../../../packages/api/src/eve/value-guards";
import { defined } from "../../../../packages/api/tests/fixtures/defined";
import { admittedEveRouteExamples as ADMITTED } from "../../../../packages/api/tests/fixtures/eve-operator-route-examples";

import type { RoleClass } from "@asym/auth/context";
import type { MembershipRole, StaffSubrole } from "@asym/database/types";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { createAuthRequests } from "../../auth/next-auth-request";

import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import { emptyAdminClient, stubEveSession } from "./eve-route-fixture";

type RouteState = {
  operator: boolean;
  operatorCheckFails: boolean;
  calls: string[];
  findingsRange?: { offset: string | null; limit: string | null };
};

const h = vi.hoisted((): RouteState => ({
  operator: false,
  operatorCheckFails: false,
  calls: [],
}));

const readTables = new Set([
  "eve_budget_usage_windows",
  "eve_budget_emergency_overrides",
  "eve_action_approvals",
  "eve_policy_decisions",
  "eve_engineering_monitor_configs",
  "eve_engineering_findings",
  "eve_engineering_monitor_runs",
  "eve_run_summaries",
  "eve_audit_events",
  "eve_launch_manifests",
  "eve_launch_reviews",
  "eve_launch_records",
  "eve_launch_permission_grants",
  "eve_replay_artifacts",
  "eve_retention_holds",
  "eve_retention_lifecycle_events",
]);

const reads = new Set([
  "tenant_member_directory",
  "read_eve_approval_policy_catalog_for_session",
  "read_eve_governance_snapshot_for_session",
  "read_eve_model_policy_catalog",
  "tenant_operators",
  "read_eve_retention_categories_for_session",
]);

const requests = createAuthRequests();

async function answerEveQuery(url: URL, request: Request) {
  if (request.method === "GET") {
    const table = url.pathname.slice("/rest/v1/".length);

    if (
      !url.pathname.startsWith("/rest/v1/") ||
      !readTables.has(table) ||
      url.searchParams.get("tenant_id") !== `eq.${TENANT}`
    ) {
      throw new Error(`Unexpected Eve table ${table}`);
    }

    h.calls.push(
      table === "eve_retention_holds"
        ? `from ${table} ${url.searchParams.get("status")}`
        : `from ${table}`,
    );

    if (table === "eve_engineering_findings") {
      h.findingsRange = {
        offset: url.searchParams.get("offset"),
        limit: url.searchParams.get("limit"),
      };
    }

    return request.headers.get("prefer")?.includes("count=exact")
      ? Response.json([], { headers: { "content-range": "*/0" } })
      : Response.json([]);
  }

  const fn = url.pathname.slice("/rest/v1/rpc/".length);

  if (fn !== "platform_operator_session") {
    h.calls.push(`rpc ${fn}`);
  }

  const body: unknown = await request.json();

  if (fn === "platform_operator_session") {
    z.strictObject({}).parse(body);

    if (h.operatorCheckFails) {
      return Response.json(
        { code: "08006", message: "connection failure" },
        { status: 400 },
      );
    }

    return h.operator
      ? Response.json({ operator_id: USER })
      : Response.json(
          { code: "42501", message: "not an operator" },
          { status: 403 },
        );
  }

  if (fn === "append_eve_audit_event_for_session") {
    z.strictObject({
      p_tenant_id: z.literal(TENANT),
      p_event: z.looseObject({
        action: z.literal("audit.tracer.verify"),
        result: z.literal("succeeded"),
      }),
    }).parse(body);

    return Response.json(null);
  }

  if (!reads.has(fn)) {
    throw new Error(`Unexpected Eve command ${fn}`);
  }

  z.strictObject({
    p_tenant_id: z.literal(TENANT),
    p_limit: z.number().optional(),
  }).parse(body);

  return Response.json([]);
}

const TENANT = "00000000-0000-0000-0000-000000000001";
const USER = "00000000-0000-4000-8000-0000000a2910";

const NOT_AN_OPERATOR =
  "Forbidden: requires a platform operator whose session passed a second factor";

const handlerSchema = z.function({ input: [z.instanceof(NextRequest)] });

const EVE_ROUTE_ROOT = fileURLToPath(
  new URL("../../../../apps/admin/app/api/admin/eve", import.meta.url),
);

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = nodePath.join(dir, entry.name);

    if (entry.isDirectory()) {
      return routeFiles(full);
    }

    return /^route\.[cm]?[jt]sx?$/.test(entry.name) ? [full] : [];
  });
}

const ROUTE_FILES = routeFiles(EVE_ROUTE_ROOT).sort();

const ROUTES = new Map(
  await Promise.all(
    ROUTE_FILES.map(async (file) => {
      const route: unknown = await import(file);

      if (!isRecord(route)) {
        throw new TypeError(`Invalid route module ${file}`);
      }

      const path = nodePath
        .relative(EVE_ROUTE_ROOT, nodePath.dirname(file))
        .split(nodePath.sep)
        .join("/");

      return [path, route] as const;
    }),
  ),
);

const METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;

const CASES = [...ROUTES].flatMap(([path, route]) =>
  METHODS.flatMap((method) =>
    handlerSchema.safeParse(route[method]).success
      ? [[`${method} /api/admin/eve/${path}`, path, method] as const]
      : [],
  ),
);

type Standing = {
  readonly role: MembershipRole;
  readonly staffRole: StaffSubrole | null;
  readonly isTenantAdmin: boolean;
};

const STAFF: Standing = {
  role: "staff",
  staffRole: "development",
  isTenantAdmin: false,
};

const ADMINISTRATOR: Standing = { ...STAFF, isTenantAdmin: true };

function caller(standing: Standing, assigned = true) {
  stubEveSession(
    {
      userId: USER,
      email: "staff@example.test",
      tenantId: TENANT,
      profileId: "00000000-0000-4000-8000-0000000b2910",
      assignmentId: "00000000-0000-4000-8000-0000000c2910",
      revision: "1",
      ...standing,
    },
    answerEveQuery,
    () => assigned,
  );
}

function requestFor(
  path: string,
  method: (typeof METHODS)[number],
  roleClass: RoleClass | null = "staff",
  search = "",
) {
  const origin = "https://admin.example.test";
  const carriesBody = method !== "GET" && method !== "HEAD";

  const session = Buffer.from(
    JSON.stringify({
      access_token: "session",
      refresh_token: "refresh-fixture",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      token_type: "bearer",
      user: { id: USER, email: "staff@example.test" },
    }),
  ).toString("base64url");

  const headers = new Headers({ origin, "sec-fetch-site": "same-origin" });

  if (roleClass !== null) {
    headers.set("cookie", `__Host-sb-127-auth-token=base64-${session}`);
    headers.set("x-asym-role-class", roleClass);
  }

  if (carriesBody) {
    headers.set("content-type", "application/json");
  }

  return new NextRequest(`${origin}/api/admin/eve/${path}${search}`, {
    method,
    headers,
    body: carriesBody ? "{}" : undefined,
  });
}

async function call(
  path: string,
  method: (typeof METHODS)[number],
  roleClass: RoleClass | null = "staff",
  search = "",
) {
  const handler = handlerSchema.parse(defined(ROUTES.get(path))[method]);
  const request = requestFor(path, method, roleClass, search);

  const response = await requests.inRequest(request, async () => {
    const result: unknown = await runWithOperationResources(
      {
        createAuditLogger,
        getAdminClient: () => ({ client: emptyAdminClient(), error: null }),
      },
      () => handler(request),
    );

    if (!(result instanceof Response)) {
      throw new TypeError(`Invalid ${method} response for ${path}`);
    }

    return result;
  });

  return response;
}

async function errorOf(response: Response) {
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);

  return isPlainObject(body) && "error" in body
    ? z.string().parse(body.error)
    : undefined;
}

beforeEach(() => {
  h.calls.length = 0;
  h.findingsRange = undefined;
  h.operator = false;
  h.operatorCheckFails = false;
});

afterEach(async () => {
  await requests.settle();
});

describe("ADR-0241 / AL-2910: every /api/admin/eve route is a verified platform operator's", () => {
  it("reads the Eve routes from the file tree, and probes every function each route file exports", () => {
    expect(ROUTE_FILES.length).toBeGreaterThan(0);
    expect([...ROUTES.keys()]).toHaveLength(ROUTE_FILES.length);
    expect(CASES.map(([name]) => name).sort()).toEqual(
      Object.keys(ADMITTED).sort(),
    );

    for (const [route, exports] of ROUTES) {
      const handlers = Object.entries(exports).flatMap(([name, value]) =>
        handlerSchema.safeParse(value).success ? [name] : [],
      );

      expect(handlers.length, `${route} exports no handler`).toBeGreaterThan(0);

      for (const name of handlers) {
        expect(METHODS, `${route} exports ${name}`).toContain(name);
      }
    }
  });

  it.each(METHODS)(
    "builds a %s request as a browser sends it: a JSON body only for a method that carries one (AL-2910 carry item 13)",
    (method) => {
      const carriesBody = method !== "GET" && method !== "HEAD";
      const request = requestFor("governance", method);
      expect(request.method).toBe(method);
      expect(request.body !== null).toBe(carriesBody);
      expect(request.headers.get("content-type")).toBe(
        carriesBody ? "application/json" : null,
      );
    },
  );

  it.each(CASES)(
    "%s refuses tenant staff with 403 before any data access",
    async (_name, path, method) => {
      caller(STAFF);
      const response = await call(path, method);
      expect(response.status).toBe(403);
      expect(h.calls).toEqual([]);
    },
  );

  it.each(CASES)(
    "%s refuses a tenant administrator without a verified operator session with 403 before any data access",
    async (_name, path, method) => {
      caller(ADMINISTRATOR);
      const response = await call(path, method);
      expect(response.status).toBe(403);
      await expect(errorOf(response)).resolves.toBe(NOT_AN_OPERATOR);
      expect(h.calls).toEqual([]);
    },
  );

  it.each(CASES)(
    "%s refuses a donor and a missionary with 403 before any data access (AL-2910)",
    async (_name, path, method) => {
      for (const role of ["donor", "missionary"] as const) {
        caller({ role, staffRole: null, isTenantAdmin: false });
        const response = await call(path, method, role);
        expect(response.status, role).toBe(403);
      }

      expect(h.calls).toEqual([]);
    },
  );

  it.each(CASES)(
    "%s refuses a signed-out visitor with 401 before any data access (AL-2910)",
    async (_name, path, method) => {
      caller(ADMINISTRATOR);
      h.operator = true;
      const response = await call(path, method, null);
      expect(response.status).toBe(401);
      expect(h.calls).toEqual([]);
    },
  );

  it.each(CASES)(
    "%s refuses a verified platform operator who holds no assignment with 401 before any data access (AL-2910)",
    async (_name, path, method) => {
      caller(ADMINISTRATOR, false);
      h.operator = true;
      const response = await call(path, method);
      expect(response.status).toBe(401);
      expect(h.calls).toEqual([]);
    },
  );

  it("names, for every route, an answer only its own handler gives", () => {
    expect(Object.keys(ADMITTED)).toEqual(CASES.map(([name]) => name));

    for (const answer of Object.values(ADMITTED)) {
      expect(
        ("requiredReads" in answer
          ? answer.requiredReads.length > 0
          : answer.firstCall !== null) ||
          (answer.error !== null &&
            answer.error !== NOT_AN_OPERATOR &&
            answer.error !== "Internal error"),
      ).toBe(true);
    }
  });

  it.each(CASES)(
    "%s admits a verified AAL2 platform operator, and the route's own handler answers (AL-2910 fix round H7.5: an answer from the gate no longer passes)",
    async (name, path, method) => {
      caller(ADMINISTRATOR);
      h.operator = true;
      const expected = defined(ADMITTED[name]);
      const response = await call(path, method);
      expect(response.status).toBe(expected.status);

      const concurrent = "requiredReads" in expected;
      expect(concurrent ? h.calls : [h.calls[0] ?? null]).toEqual(
        expect.arrayContaining(
          concurrent ? expected.requiredReads : [expected.firstCall],
        ),
      );

      if (expected.error === null) {
        return;
      }

      await expect(errorOf(response)).resolves.toBe(expected.error);
    },
  );

  it.each(["-1", "1.5", "page", "2000000001"])(
    "refuses engineering findings offset %s before any data access",
    async (offset) => {
      caller(ADMINISTRATOR);
      h.operator = true;

      const response = await call(
        "engineering-monitors",
        "GET",
        "staff",
        `?findingsOffset=${offset}`,
      );

      expect(response.status).toBe(400);
      await expect(errorOf(response)).resolves.toBe("Invalid page.");
      expect(h.calls).toEqual([]);
    },
  );

  it("reads an older page of engineering findings for a verified operator", async () => {
    caller(ADMINISTRATOR);
    h.operator = true;

    const response = await call(
      "engineering-monitors",
      "GET",
      "staff",
      "?findingsOffset=50",
    );

    expect(response.status).toBe(200);
    expect(h.calls).toContain("from eve_engineering_findings");
    expect(h.findingsRange).toEqual({ offset: "50", limit: "50" });
  });

  it.each(CASES)(
    "%s refuses a tenant administrator when the operator check fails, before any data access",
    async (_name, path, method) => {
      caller(ADMINISTRATOR);
      h.operator = true;
      h.operatorCheckFails = true;
      const response = await call(path, method);
      expect(response.status).toBe(500);
      await expect(errorOf(response)).resolves.toBe("Internal error");
      expect(h.calls).toEqual([]);
    },
  );
});
