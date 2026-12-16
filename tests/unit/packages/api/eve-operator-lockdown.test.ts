import { readdirSync } from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { isPlainObject } from "../../../../packages/api/src/eve/value-guards";
import { defined } from "../../../../packages/api/tests/fixtures/defined";
import { admittedEveRouteExamples as ADMITTED } from "../../../../packages/api/tests/fixtures/eve-operator-route-examples";

import type { AuthContext } from "@asym/auth/context";

type RouteState = {
  auth: AuthContext | null;
  operator: boolean;
  operatorCheckFails: boolean;
  calls: string[];
};

const h = vi.hoisted((): RouteState => ({
  auth: null,
  operator: false,
  operatorCheckFails: false,
  calls: [],
}));

function recordingClient() {
  const rows = Promise.resolve({ data: [], error: null, count: 0 });

  const chain = new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === "then") {
          return rows.then.bind(rows);
        }

        if (prop === "single" || prop === "maybeSingle") {
          return () => Promise.resolve({ data: null, error: null });
        }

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
      if (name === "platform_operator_session") {
        if (h.operatorCheckFails) {
          return Promise.resolve({
            data: null,
            error: { code: "08006", message: "connection failure" },
          });
        }

        return Promise.resolve(
          h.operator
            ? { data: { operator_id: USER }, error: null }
            : {
                data: null,
                error: { code: "42501", message: "not an operator" },
              },
        );
      }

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

const TENANT = "00000000-0000-0000-0000-000000000001";
const USER = "00000000-0000-4000-8000-0000000a2910";

const NOT_AN_OPERATOR =
  "Forbidden: requires a platform operator whose session passed a second factor";

type Handler = (request: NextRequest) => Promise<Response>;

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

const ROUTES: Record<string, Record<string, unknown>> = Object.fromEntries(
  await Promise.all(
    ROUTE_FILES.map(
      async (file) =>
        [
          nodePath
            .relative(EVE_ROUTE_ROOT, nodePath.dirname(file))
            .split(nodePath.sep)
            .join("/"),
          (await import(file)) as Record<string, unknown>,
        ] as const,
    ),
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

const CASES = Object.entries(ROUTES).flatMap(([path, route]) =>
  METHODS.flatMap((method) =>
    typeof route[method] === "function"
      ? [[`${method} /api/admin/eve/${path}`, path, method] as const]
      : [],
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
  };
}

function requestFor(path: string, method: (typeof METHODS)[number]) {
  const origin = "https://admin.example.test";
  const carriesBody = method !== "GET" && method !== "HEAD";

  const headers = new Headers({
    cookie: "__Host-sb-127-auth-token=session",
    origin,
    "sec-fetch-site": "same-origin",
  });

  if (carriesBody) {
    headers.set("content-type", "application/json");
  }

  return new NextRequest(`${origin}/api/admin/eve/${path}`, {
    method,
    headers,
    body: carriesBody ? "{}" : undefined,
  });
}

function call(path: string, method: (typeof METHODS)[number]) {
  const handler = defined(ROUTES[path])[method] as Handler;

  return handler(requestFor(path, method));
}

async function errorOf(response: Response): Promise<unknown> {
  try {
    const body: unknown = await response.clone().json();

    if (isPlainObject(body) && "error" in body) {
      return body.error;
    }

    return undefined;
  } catch {
    return undefined;
  }
}

beforeEach(() => {
  h.calls.length = 0;
  h.operator = false;
  h.operatorCheckFails = false;
});

describe("ADR-0241 / AL-2910: every /api/admin/eve route is a verified platform operator's", () => {
  it("reads the Eve routes from the file tree, and probes every function each route file exports", () => {
    expect(ROUTE_FILES.length).toBeGreaterThan(0);
    expect(Object.keys(ROUTES)).toHaveLength(ROUTE_FILES.length);
    expect(CASES.map(([name]) => name).sort()).toEqual(
      Object.keys(ADMITTED).sort(),
    );

    for (const [route, exports] of Object.entries(ROUTES)) {
      const handlers = Object.entries(exports).flatMap(([name, value]) =>
        typeof value === "function" ? [name] : [],
      );

      expect(handlers.length, `${route} exports no handler`).toBeGreaterThan(0);

      for (const name of handlers) {
        expect(
          METHODS as readonly string[],
          `${route} exports ${name}`,
        ).toContain(name);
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
      await expect(errorOf(response)).resolves.toBe(NOT_AN_OPERATOR);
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
      const expected = defined(ADMITTED[name]);
      const response = await call(path, method);
      expect(response.status).toBe(expected.status);
      expect(h.calls[0] ?? null).toBe(expected.firstCall);

      if (expected.error === null) {
        return;
      }

      await expect(errorOf(response)).resolves.toBe(expected.error);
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
      await expect(errorOf(response)).resolves.toBe("Internal error");
      expect(h.calls).toEqual([]);
    },
  );
});
