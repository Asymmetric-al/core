import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import { z } from "zod";
import { callerFetch } from "./admin/organization-funds-fixture";
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as listOperators } from "../../../../packages/api/src/eve/launch-readiness/operators";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const ROW = "00000000-0000-4000-8000-00000000a0a1";
const USER = "00000000-0000-4000-9000-000000000001";

const h = vi.hoisted(() => ({
  rpc: vi.fn<
    (name: string, args?: unknown) => Promise<{ data: unknown; error: unknown }>
  >(),
  serviceKeyUsed: vi.fn(),
  scopes: new Array<unknown>(),
}));

function GET(req: NextRequest) {
  return runWithOperationResources(
    {
      createAuditLogger,
      getAdminClient: () => {
        h.serviceKeyUsed();
        throw new Error("service-key client used");
      },
    },
    () => listOperators(req),
  );
}

const transport = vi.fn<typeof fetch>();

function signIn(isTenantAdmin: boolean) {
  const dispatch = callerFetch(
    {
      userId: USER,
      profileId: USER,
      tenantId: TENANT,
      email: "operator@example.org",
      assignmentId: ROW,
      role: "staff",
      staffRole: "development",
      isTenantAdmin,
      revision: "1",
    },
    async (url, call) => {
      h.scopes.push({
        tenantId: call.headers.get("x-asym-tenant"),
        assignmentId: call.headers.get("x-asym-assignment"),
      });

      if (
        url.search ||
        (url.pathname !== "/rest/v1/rpc/platform_operator_session" &&
          url.pathname !== "/rest/v1/rpc/tenant_operators")
      ) {
        throw new Error(`Unexpected operator query ${url}`);
      }

      const fn = url.pathname.slice("/rest/v1/rpc/".length);
      const args: unknown = await call.json();

      if (fn === "platform_operator_session") {
        z.strictObject({}).parse(args);
      }

      const { data, error } =
        fn === "platform_operator_session"
          ? await h.rpc(fn)
          : await h.rpc(fn, args);

      return Response.json(error ?? data, {
        status: error === null ? 200 : 400,
      });
    },
    "operator-fixture",
  );

  transport.mockImplementation(async (input, init) => {
    const call = new Request(input, init);
    const url = new URL(call.url);

    const read =
      url.pathname === "/auth/v1/user" || url.pathname === "/rest/v1/profiles";

    if (
      url.origin !== "http://127.0.0.1:54321" ||
      call.method !== (read ? "GET" : "POST")
    ) {
      throw new Error(`Unexpected ${call.method} ${url}`);
    }

    return await dispatch(call);
  });
  vi.stubGlobal("fetch", transport);
}

function request() {
  return new NextRequest(
    "https://admin.example.test/api/admin/eve/launch-readiness/operators",
    {
      headers: {
        cookie: "__Host-sb-127-auth-token=session",
        authorization: "Bearer operator-fixture",
        "x-asym-role-class": "staff",
      },
    },
  );
}

const OPERATOR = { data: { operator_id: USER }, error: null };

const NOT_OPERATOR = {
  data: null,
  error: {
    code: "42501",
    message: "platform: the caller is not a platform operator",
  },
};

function answer(
  session: typeof OPERATOR | typeof NOT_OPERATOR,
  operators: { data: unknown; error: unknown },
) {
  h.rpc.mockImplementation(async (fn: string) => {
    if (fn === "platform_operator_session") {
      return session;
    }

    if (fn === "tenant_operators") {
      return operators;
    }

    throw new Error(`unexpected rpc ${fn}`);
  });
}

describe("GET /api/admin/eve/launch-readiness/operators (WP2c rest)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.scopes.length = 0;
    signIn(true);
  });

  it("lists the operators of the request's own organization on the caller's token", async () => {
    answer(OPERATOR, {
      data: [
        {
          id: "00000000-0000-4000-8000-0000000000c1",
          display_name: "Ada Operator",
          email: "ada@example.org",
        },
        {
          id: "00000000-0000-4000-8000-0000000000c2",
          display_name: null,
          email: null,
        },
      ],
      error: null,
    });
    const res = await GET(request());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      operators: [
        {
          id: "00000000-0000-4000-8000-0000000000c1",
          displayName: "Ada Operator",
          email: "ada@example.org",
        },
        {
          id: "00000000-0000-4000-8000-0000000000c2",
          displayName: null,
          email: null,
        },
      ],
    });
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(h.rpc).toHaveBeenCalledWith("platform_operator_session");
    expect(h.rpc).toHaveBeenCalledWith("tenant_operators", {
      p_tenant_id: TENANT,
    });
    expect(h.scopes.length).toBeGreaterThan(0);

    for (const scope of h.scopes) {
      expect(scope).toEqual({ tenantId: TENANT, assignmentId: ROW });
    }

    expect(h.serviceKeyUsed).not.toHaveBeenCalled();
  });

  it("answers an empty list as an empty list", async () => {
    answer(OPERATOR, { data: [], error: null });
    const res = await GET(request());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ operators: [] });
  });

  it("refuses with 403, reading no list, an administrator who is not a confirmed operator", async () => {
    answer(NOT_OPERATOR, { data: [], error: null });
    const res = await GET(request());
    expect(res.status).toBe(403);
    const body: unknown = await res.json();
    expect(body).not.toHaveProperty("operators");
    expect(h.rpc).not.toHaveBeenCalledWith(
      "tenant_operators",
      expect.anything(),
    );
  });

  it("refuses with 403 an operator who is not the tenant's administrator, before any database call", async () => {
    signIn(false);
    answer(OPERATOR, { data: [], error: null });
    const res = await GET(request());
    expect(res.status).toBe(403);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("turns the database's refusal (42501) into a 403, never an empty list", async () => {
    answer(OPERATOR, {
      data: null,
      error: {
        code: "42501",
        message:
          "platform: the caller holds no live staff row in this organization",
      },
    });
    const res = await GET(request());
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.not.toHaveProperty("operators");
  });

  it("answers 500, never an empty list, when the read fails or answers an unknown shape", async () => {
    for (const operators of [
      { data: null, error: { code: "XX000", message: "boom" } },
      { data: { not: "a list" }, error: null },
      { data: [{ id: 7 }], error: null },
    ]) {
      answer(OPERATOR, operators);
      const res = await GET(request());
      expect(res.status).toBe(500);
      await expect(res.json()).resolves.not.toHaveProperty("operators");
    }
  });

  it("is re-exported by the app route and imports nothing of the service-key lane", () => {
    const route = readFileSync(
      "apps/admin/app/api/admin/eve/launch-readiness/operators/route.ts",
      "utf-8",
    );

    expect(route.trim()).toBe(
      'export { GET } from "@asym/api/eve/launch-readiness/operators";',
    );

    const handler = readFileSync(
      "packages/api/src/eve/launch-readiness/operators.ts",
      "utf-8",
    );

    expect(handler).toMatch(/withOperation\(/);
    expect(handler).not.toMatch(
      /withPlatformOperation|supabase\/admin|getAdminClient|createAdminClient/,
    );
  });

  it("F7 (review of #2855): calls the session client's own rpc, with no double cast, and parses the answer by a schema", () => {
    const handler = readFileSync(
      "packages/api/src/eve/launch-readiness/operators.ts",
      "utf-8",
    );

    expect(handler).not.toMatch(/as unknown as/);
    expect(handler).toMatch(/sessionClient\.rpc\(\s*"tenant_operators"/);
    expect(handler).toMatch(/\.safeParse\(/);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (h.serviceKeyUsed.mock.calls.length > 0) {
    throw new Error("Unexpected service-key client");
  }

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});
