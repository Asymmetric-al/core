import { AuthClient } from "@supabase/supabase-js";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { POST } from "../../../../packages/api/src/operator/tenant-status";

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handler(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const OP_USER = "00000000-0000-4000-9000-0000000000f1";
const OPS_HOST = "ops.asymmetric.al";

const NEXT_ROUTE_PATH = path.resolve(
  import.meta.dirname,
  "../../../../apps/admin/app/api/operator/tenants/[tenantId]/status/route.ts",
);

const sessionRead = vi.fn();

function opPost(
  tenantId: string,
  body: unknown,
  init: {
    host?: string;
    headers?: Record<string, string>;
    rawBody?: string;
  } = {},
) {
  const host = init.host ?? OPS_HOST;

  const request = new NextRequest(
    `https://${host}/api/operator/tenants/${tenantId}/status`,
    {
      method: "POST",
      headers: {
        host,
        authorization: "Bearer operator-fixture",
        "content-type": "application/json",
        ...init.headers,
      },
      body: init.rawBody ?? JSON.stringify(body),
    },
  );

  const read = request.headers.get.bind(request.headers);
  let checkedSession = false;

  vi.spyOn(request.headers, "get").mockImplementation((name) => {
    if (name.toLowerCase() === "authorization") {
      if (checkedSession) {
        sessionRead();
      }

      checkedSession = true;
    }

    return read(name);
  });

  return request;
}

function routeCtx(tenantId: string) {
  return { params: Promise.resolve({ tenantId }) };
}

function mockSessionClient(options: {
  user?: { id: string } | null;
  userError?: { message: string } | null;
  operatorSession?: {
    data: unknown;
    error: { code?: string; message: string } | null;
  };
  setTenantStatus?: {
    data: unknown;
    error: { code?: string; message: string } | null;
  };
}) {
  const rpc = vi.fn(
    async (fn: string, _args?: import("@asym/database/types").JsonObject) => {
      if (fn === "platform_operator_session") {
        return (
          options.operatorSession ?? {
            data: { operator_id: OP_USER },
            error: null,
          }
        );
      }

      if (fn === "set_tenant_status") {
        return (
          options.setTenantStatus ?? {
            data: {
              tenantId: TENANT_A,
              previousStatus: "active",
              status: "suspended",
              changed: true,
              updatedAt: "2026-12-09T10:00:00.000Z",
            },
            error: null,
          }
        );
      }

      throw new Error(`Unexpected operator command ${fn}`);
    },
  );

  vi.stubGlobal(
    "fetch",
    checkedFetch(async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);

      if (request.headers.get("authorization") !== "Bearer operator-fixture") {
        throw new Error("Expected the operator session");
      }

      if (pathname === "/auth/v1/user" && request.method === "GET") {
        return Response.json(
          options.userError ??
            (options.user === undefined ? { id: OP_USER } : options.user),
          { status: options.userError ? 401 : 200 },
        );
      }

      if (!pathname.startsWith("/rest/v1/rpc/") || request.method !== "POST") {
        throw new Error(`Unexpected operator query ${pathname}`);
      }

      const name = pathname.slice(13);
      const args = z.record(z.string(), z.json()).parse(await request.json());

      const { data, error } =
        Object.keys(args).length > 0 ? await rpc(name, args) : await rpc(name);

      return Response.json(error ?? data, { status: error ? 400 : 200 });
    }),
  );

  return { rpc };
}

describe("AL-2676 WP3a part 2b: operator tenant status route", () => {
  beforeEach(() => {
    vi.stubEnv("OPERATIONS_NAMES", OPS_HOST);
    sessionRead.mockReset();
    vi.stubGlobal(
      "fetch",
      checkedFetch(async () => {
        throw new Error("No operator request expected");
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    const rejected = transportFailures.splice(0);

    if (rejected.length > 0) {
      throw new AggregateError(rejected, "Unexpected offline request");
    }
  });

  it("re-exports the canonical @asym/api operator tenant status POST handler", () => {
    expect(existsSync(NEXT_ROUTE_PATH)).toBe(true);
    expect(readFileSync(NEXT_ROUTE_PATH, "utf-8").trim()).toBe(
      'export { POST } from "@asym/api/operator/tenant-status";',
    );
  });

  it("returns 404 for non-operations hosts without creating a session client", async () => {
    const response = await POST(
      opPost(
        TENANT_A,
        { status: "suspended", reason: "Billing hold" },
        { host: "admin.ministry.org" },
      ),
      routeCtx(TENANT_A),
    );

    expect(response.status).toBe(404);
    expect(sessionRead).not.toHaveBeenCalled();
  });

  it("returns 401 when the request carries no session", async () => {
    const response = await POST(
      opPost(
        TENANT_A,
        { status: "suspended", reason: "Billing hold" },
        { headers: { authorization: "" } },
      ),
      routeCtx(TENANT_A),
    );

    expect(response.status).toBe(401);
    expect(sessionRead).not.toHaveBeenCalled();
  });

  it("returns 403 when platform_operator_session refuses a non-operator or aal1 session", async () => {
    const { rpc } = mockSessionClient({
      operatorSession: {
        data: null,
        error: {
          code: "42501",
          message:
            "platform: a platform command needs a session verified with a second factor",
        },
      },
    });

    const response = await POST(
      opPost(TENANT_A, { status: "suspended", reason: "Billing hold" }),
      routeCtx(TENANT_A),
    );

    expect(response.status).toBe(403);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("platform_operator_session");
  });

  it.each([
    { data: null },
    { data: {} },
    { data: { operator_id: 42 } },
    { data: { operator_id: "someone-else" } },
    { data: [{ operator_id: OP_USER }] },
  ])(
    "refuses a malformed or mismatched operator result %j before changing a tenant",
    async ({ data }) => {
      const { rpc } = mockSessionClient({
        operatorSession: { data, error: null },
      });

      const response = await POST(
        opPost(TENANT_A, { status: "suspended", reason: "Billing hold" }),
        routeCtx(TENANT_A),
      );

      expect(response.status).toBe(403);
      expect(rpc).toHaveBeenCalledExactlyOnceWith("platform_operator_session");
    },
  );

  it.each([
    { digest: "NEXT_PRERENDER_INTERRUPTED" },
    { digest: "HANGING_PROMISE_REJECTION" },
    new Error("bail out of prerendering"),
  ])(
    "propagates Next control flow without converting it to JSON",
    async (failure) => {
      vi.spyOn(AuthClient.prototype, "getUser").mockRejectedValueOnce(failure);

      await expect(
        POST(
          opPost(TENANT_A, { status: "suspended", reason: "Billing hold" }),
          routeCtx(TENANT_A),
        ),
      ).rejects.toBe(failure);
    },
  );

  it("returns 400 on invalid tenantId path parameter before calling set_tenant_status", async () => {
    const { rpc } = mockSessionClient({});

    const response = await POST(
      opPost("not-a-uuid", { status: "suspended", reason: "Billing hold" }),
      routeCtx("not-a-uuid"),
    );

    expect(response.status).toBe(400);
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).not.toHaveBeenCalledWith(
      "set_tenant_status",
      expect.anything(),
    );
  });

  it.each([
    ["malformed JSON", { rawBody: "{not-json" }],
    ["invalid status", { body: { status: "deleted", reason: "Valid reason" } }],
    ["missing reason", { body: { status: "suspended" } }],
    ["blank reason", { body: { status: "suspended", reason: "   \t\n  " } }],
    [
      "reason over 500 characters",
      { body: { status: "suspended", reason: "x".repeat(501) } },
    ],
  ])(
    "returns 400 on %s before calling set_tenant_status",
    async (_label, input) => {
      const { rpc } = mockSessionClient({});

      const response = await POST(
        opPost(TENANT_A, "body" in input ? input.body : {}, {
          rawBody: "rawBody" in input ? input.rawBody : undefined,
        }),
        routeCtx(TENANT_A),
      );

      expect(response.status).toBe(400);
      expect(rpc).not.toHaveBeenCalledWith(
        "set_tenant_status",
        expect.anything(),
      );
    },
  );

  it("calls public.set_tenant_status on sessionClient with trimmed reason and returns 200 with no-store headers", async () => {
    const { rpc } = mockSessionClient({});

    const response = await POST(
      opPost(TENANT_A, {
        status: "suspended",
        reason: "  Compliance hold pending review  ",
      }),
      routeCtx(TENANT_A),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(rpc).toHaveBeenCalledWith("set_tenant_status", {
      p_tenant_id: TENANT_A,
      p_status: "suspended",
      p_reason: "Compliance hold pending review",
    });
    await expect(response.json()).resolves.toEqual({
      tenantId: TENANT_A,
      previousStatus: "active",
      status: "suspended",
      changed: true,
      updatedAt: "2026-12-09T10:00:00.000Z",
    });
  });

  it.each([
    [
      "42501",
      "platform: the caller is not a platform operator",
      403,
      "FORBIDDEN",
    ],
    ["P0002", "platform: organization not found", 404, "NOT_FOUND"],
    ["22023", "platform: invalid tenant status", 400, "INVALID_INPUT"],
    [
      "40001",
      "tenant_has_active_obligations",
      409,
      "TENANT_HAS_ACTIVE_OBLIGATIONS",
    ],
    ["40001", "tenant_closed_is_terminal", 409, "TENANT_CLOSED_IS_TERMINAL"],
    ["XX000", "unexpected database error", 500, "INTERNAL_ERROR"],
  ])(
    "maps SQL error %s (%s) to HTTP %i",
    async (code, message, expectedStatus, expectedCode) => {
      mockSessionClient({
        setTenantStatus: { data: null, error: { code, message } },
      });

      const response = await POST(
        opPost(TENANT_A, { status: "closed", reason: "Offboarding complete" }),
        routeCtx(TENANT_A),
      );

      expect(response.status).toBe(expectedStatus);

      const body = z
        .object({ code: z.string(), requestId: z.string() })
        .parse(await response.json());

      expect(body.requestId).toBeTruthy();
      expect(body.code).toBeTruthy();

      expect(body.code).toBe(expectedCode);
    },
  );
});
