import { sessionCookie, withRequestStore } from "./next-request-store";
import { offlineFetch } from "./offline-supabase";
import { loadFieldPolicies } from "../../src/field-policies/reader";
import { toApiHttpError } from "../../src/shared/http-errors";
import { createFakeSupabaseClient } from "../fixtures/fake-supabase-client";
import type { AuthContext, AuthContextReader } from "@asym/auth/context";
import type {
  OperationContext,
  OperationOptions,
  PlatformOperationContext,
} from "../../src/shared/with-operation";
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";

const mockedGetAuthContext = vi.fn<AuthContextReader["getAuthContext"]>();

const captureError =
  vi.fn<typeof import("@asym/lib/monitoring/sentry").captureError>();

const ports = { readAuth: mockedGetAuthContext, captureError };

async function loadOperations() {
  const api = await import("../../src/shared/with-operation");
  const { createAuditLogger } = await import("@asym/lib/audit/logger");

  const withOperation: typeof api.withOperation = (handler, options) =>
    api.withOperation(handler, options, ports);

  const withPlatformOperation: typeof api.withPlatformOperation = (
    handler,
    options,
  ) => api.withPlatformOperation(handler, options, ports);

  return {
    withOperation,
    withPlatformOperation,
    withoutPrivilegedClient: async (run: () => Promise<NextResponse>) => {
      const getAdminClient = vi.fn(() => ({
        client: null,
        error: "The privileged client was asked for",
      }));

      const response = await api.runWithOperationResources(
        { createAuditLogger, getAdminClient },
        run,
      );

      return { response, getAdminClient };
    },
  };
}

vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");

const { withOperation, withPlatformOperation, withoutPrivilegedClient } =
  await loadOperations();

vi.unstubAllEnvs();

const errorBodySchema = z.looseObject({
  error: z.string(),
  requestId: z.string(),
  code: z.string().optional(),
});

const okBodySchema = z.strictObject({ ok: z.boolean() });

const scope = { tenantId: "tenant-1", assignmentId: "assignment-1" };

const auditWrites: unknown[] = [];
const calls: string[] = [];

const operatorRpc = vi.fn<
  (fn: string) => Promise<{
    data: { operator_id: string } | null;
    error: { code: string; message: string } | null;
  }>
>();

const proofOnly: OperationOptions = { freshProof: true };

const freshStaffSession = {
  state: "active",
  user_id: "user-1",
  session_id: "session-1",
  proof: "password",
};

type StaffSessionAnswer = Omit<typeof freshStaffSession, "proof"> & {
  proof: string | null;
};

const staffSession = vi.fn<(args: unknown) => StaffSessionAnswer>();

async function database(url: URL, request: Request) {
  const fn = url.pathname.replace("/rest/v1/rpc/", "");
  calls.push(fn);
  const headers = request.headers;

  if (fn === "record_export_audit") {
    z.literal("Bearer offline-admin").parse(headers.get("authorization"));
    auditWrites.push(await request.json());

    return Response.json(null);
  }

  expect([
    "check_staff_session",
    "current_user_assignments",
    "platform_operator_session",
  ]).toContain(fn);
  expect(headers.get("authorization")).toBe("Bearer offline-user");
  expect(headers.get("apikey")).toBe("test-anon-key");
  expect(headers.get("x-asym-tenant")).toBe(scope.tenantId);
  expect(headers.get("x-asym-assignment")).toBe(scope.assignmentId);

  if (fn === "current_user_assignments") {
    return Response.json([]);
  }

  if (fn === "check_staff_session") {
    return Response.json(staffSession(await request.json()));
  }

  const answer = await operatorRpc(fn);

  return answer.error
    ? Response.json(answer.error, { status: 400 })
    : Response.json(answer.data);
}

const AN_OPERATOR = { data: { operator_id: "user-1" }, error: null };

const NOT_AN_OPERATOR = {
  data: null,
  error: {
    code: "42501",
    message: "platform: the caller is not a platform operator",
  },
};

const authenticatedAdmin: AuthContext = {
  assignment: {
    ...scope,
    userId: "user-1",
    revision: "1",
    membershipRole: "staff",
    staffRole: "finance",
    isTenantAdmin: true,
  },
  userId: "user-1",
  email: "admin@example.com",
  tenantId: "tenant-1",
  role: "admin",
  profileId: "profile-1",
  isAuthenticated: true,
  memberships: [],
};

async function callerOnlyOperation() {
  vi.resetModules();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "invalid-origin");

  try {
    const { withOperation: caller } = await loadOperations();

    const { getAdminClient } = await import("@asym/database/supabase/admin");
    expect(getAdminClient).toThrow(/supabaseUrl/i);

    return caller;
  } finally {
    vi.unstubAllEnvs();
  }
}

function createRequest(): NextRequest {
  return new NextRequest("http://localhost/api/test", {
    method: "POST",
    headers: { authorization: "Bearer offline-user" },
  });
}

function expectBodyHasRequestId(body: { requestId: string }) {
  expect(body.requestId.length).toBeGreaterThan(0);
}

describe("withOperation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    auditWrites.length = 0;
    offlineFetch(database);
    operatorRpc.mockResolvedValue(AN_OPERATOR);
    staffSession.mockReset().mockReturnValue(freshStaffSession);
  });

  it("hands the caller only the session client for the resolved assignment", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
    const request = createRequest();

    const caller = await callerOnlyOperation();

    const response = await caller(async (ctx) => {
      expectTypeOf(ctx).not.toHaveProperty("supabaseAdmin");
      expect(ctx).not.toHaveProperty("supabaseAdmin");

      const { data, error } = await ctx.sessionClient.rpc(
        "current_user_assignments",
      );

      expect(error).toBeNull();
      expect(data).toEqual([]);

      return NextResponse.json({ ok: true });
    })(request);

    expect(response.status).toBe(200);
    expect(calls).toEqual(["current_user_assignments"]);
  });

  it("marks a sessionless UI identity and refuses before constructing a client", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
    const handler = vi.fn(async () => NextResponse.json({ ok: true }));

    const caller = await callerOnlyOperation();

    const response = await caller(handler)(
      new NextRequest("http://localhost/api/test"),
    );

    expect(response.status).toBe(401);
    const sessionBody = errorBodySchema.parse(await response.json());
    expect(sessionBody).toMatchObject({
      error: "A Supabase session is required.",
      code: "SESSION_REQUIRED",
    });
    expectBodyHasRequestId(sessionBody);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(handler).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("keeps a missing active assignment non-cacheable at the caller client boundary", async () => {
    mockedGetAuthContext.mockResolvedValue({
      ...authenticatedAdmin,
      assignment: null,
    });
    const run = vi.fn();
    const response = await withOperation(run)(createRequest());
    expect(response.status).toBe(403);
    const assignmentBody = errorBodySchema.parse(await response.json());
    expect(assignmentBody).toEqual({
      error: "Active assignment required",
      requestId: assignmentBody.requestId,
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ["caller", withOperation],
    ["platform", withPlatformOperation],
  ] as const)(
    "%s refuses a login whose resolver found no active assignment",
    async (_name, wrap) => {
      mockedGetAuthContext.mockResolvedValue({
        ...authenticatedAdmin,
        isAuthenticated: false,
        tenantId: null,
        role: null,
        assignment: null,
        assignmentDenial: "no_assignment",
      });
      const run = vi.fn();
      const response = await wrap(run)(createRequest());
      expect(response.status).toBe(401);
      const unauthorizedBody = errorBodySchema.parse(await response.json());
      expect(unauthorizedBody).toEqual({
        error: "Unauthorized",
        requestId: unauthorizedBody.requestId,
      });
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(run).not.toHaveBeenCalled();
    },
  );

  it("protects a handler refusal when adding its request ID", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

    const response = await withOperation(async () =>
      NextResponse.json(
        { error: "Forbidden" },
        { status: 403, headers: { "x-reason": "domain" } },
      ),
    )(createRequest());

    expect(response.status).toBe(403);
    const forbiddenBody = errorBodySchema.parse(await response.json());
    expect(forbiddenBody).toEqual({
      error: "Forbidden",
      requestId: forbiddenBody.requestId,
    });
    expect(response.headers.get("x-reason")).toBe("domain");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("returns 503 with requestId when the platform client is unavailable", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

    vi.resetModules();

    const { withPlatformOperation: withoutAdmin } = await loadOperations();

    const handler = withoutAdmin(async () => NextResponse.json({ ok: true }));
    const response = await handler(createRequest());

    expect(response.status).toBe(503);
    const body = errorBodySchema.parse(await response.json());
    expect(body).toMatchObject({
      error:
        "Admin endpoints are disabled because SUPABASE_SERVICE_ROLE_KEY is not configured.",
    });
    expectBodyHasRequestId(body);
    expect(calls).toEqual([]);
  });

  it.each([
    ["caller", withOperation],
    ["platform", withPlatformOperation],
  ] as const)(
    "%s returns 401 with requestId when request is unauthenticated",
    async (_name, wrap) => {
      mockedGetAuthContext.mockResolvedValue({
        userId: null,
        email: null,
        tenantId: null,
        role: null,
        profileId: null,
        isAuthenticated: false,
        memberships: [],
      });

      const handler = wrap(async () => NextResponse.json({ ok: true }));
      const request = createRequest();
      const response = await handler(request);

      expect(response.status).toBe(401);
      const body = errorBodySchema.parse(await response.json());
      expect(body).toMatchObject({ error: "Unauthorized" });
      expect(response.headers.get("cache-control")).toContain("no-store");
      expectBodyHasRequestId(body);
      expect(mockedGetAuthContext).toHaveBeenCalledWith(request);
    },
  );

  // Rewritten by AL-2675 (WP2c, part 1): the `roles` option (role names) is
  // gone; the one platform gate is the shared operator check in the database.
  it("returns 403 with requestId when the platform operator check refuses", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
    operatorRpc.mockResolvedValue(NOT_AN_OPERATOR);
    const run = vi.fn();

    const handler = withOperation(
      async () => {
        run();

        return NextResponse.json({ ok: true });
      },
      { platformOperator: true },
    );

    const response = await handler(createRequest());

    expect(response.status).toBe(403);
    const body = errorBodySchema.parse(await response.json());
    expect(body).toMatchObject({
      error:
        "Forbidden: requires a platform operator whose session passed a second factor",
    });
    expectBodyHasRequestId(body);
    expect(run).not.toHaveBeenCalled();
    expect(operatorRpc).toHaveBeenCalledWith("platform_operator_session");
  });

  it("refuses when the check confirms someone else, and fails closed when the check itself fails", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
    const run = vi.fn();

    const handler = withOperation(
      async () => {
        run();

        return NextResponse.json({ ok: true });
      },
      { platformOperator: true },
    );

    operatorRpc.mockResolvedValue({
      data: { operator_id: "someone-else" },
      error: null,
    });
    expect((await handler(createRequest())).status).toBe(403);

    operatorRpc.mockResolvedValue({
      data: null,
      error: { code: "PGRST202", message: "function not found" },
    });
    expect((await handler(createRequest())).status).toBe(500);
    expect(run).not.toHaveBeenCalled();
  });

  // Review of WP2c part 1, WC3: a request with no Supabase session (the
  // test-only bypass identity is one) is "not an operator", never a 500.
  describe.each([
    ["no credentials", new Headers()],
    [
      "a test identity only",
      new Headers({ cookie: "asym_e2e_auth=signed-value" }),
    ],
    [
      "an unrelated cookie",
      new Headers({
        cookie: "theme=dark; sb-project-auth-token-code-verifier=abc",
      }),
    ],
    [
      "a non-bearer header",
      new Headers({ authorization: "Basic dXNlcjpwYXNz" }),
    ],
    ["an empty bearer token", new Headers({ authorization: "Bearer   " })],
  ] as const)("%s", (_scenario, headers) => {
    it.each([
      ["caller", withOperation],
      ["platform", withPlatformOperation],
    ] as const)(
      "%s refuses the platform gate with 403 and asks no database without a Supabase session",
      async (_name, wrap) => {
        mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
        operatorRpc.mockResolvedValue({
          data: null,
          error: { code: "PGRST202", message: "function not found" },
        });
        const run = vi.fn();

        const handler = wrap(
          async () => {
            run();

            return NextResponse.json({ ok: true });
          },
          { platformOperator: true },
        );

        const response = await handler(
          new NextRequest("http://localhost/api/test", {
            method: "POST",
            headers,
          }),
        );

        expect(response.status).toBe(403);
        const refusalBody = errorBodySchema.parse(await response.json());
        expect(refusalBody).toEqual({
          error:
            "Forbidden: requires a platform operator whose session passed a second factor",
          requestId: refusalBody.requestId,
        });
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(run).not.toHaveBeenCalled();
        expect(calls).toEqual([]);
        expect(operatorRpc).not.toHaveBeenCalled();
      },
    );
  });

  it.each([
    ["one cookie", false],
    ["a chunked cookie", true],
  ])(
    "uses the caller's session for the operator check with %s",
    async (_name, chunked) => {
      mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
      const value = sessionCookie();

      const cookie = chunked
        ? `theme=dark; sb-127-auth-token.0=${value.slice(0, 30)}; sb-127-auth-token.1=${value.slice(30)}`
        : `sb-127-auth-token=${value}`;

      const request = new NextRequest("http://localhost/api/test", {
        method: "POST",
        headers: { cookie },
      });

      const handler = withPlatformOperation(
        async () => NextResponse.json({ ok: true }),
        { platformOperator: true },
      );

      const result = await withRequestStore(request, () => handler(request));
      expect(result.status).toBe(200);
      expect(calls).toEqual(["platform_operator_session"]);
      expect(operatorRpc).toHaveBeenCalledExactlyOnceWith(
        "platform_operator_session",
      );
    },
  );

  it("runs the operator check at most once per request, and only when asked", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

    const unasked = withOperation(async () => NextResponse.json({ ok: true }));
    expect((await unasked(createRequest())).status).toBe(200);
    expect(operatorRpc).not.toHaveBeenCalled();

    const asked = withOperation(
      async ({ isPlatformOperator }) => {
        await expect(isPlatformOperator()).resolves.toBe(true);
        await expect(isPlatformOperator()).resolves.toBe(true);

        return NextResponse.json({ ok: true });
      },
      { platformOperator: true },
    );

    expect((await asked(createRequest())).status).toBe(200);
    expect(operatorRpc).toHaveBeenCalledOnce();
  });

  describe.each([
    ["caller", withOperation],
    ["platform", withPlatformOperation],
  ] as const)(
    "a route that asks for a fresh proof through %s",
    (name, wrap) => {
      async function call(request: NextRequest, options = proofOnly) {
        const run = vi.fn(async () => NextResponse.json({ ok: true }));

        const { response, getAdminClient } = await withoutPrivilegedClient(() =>
          wrap(run, options)(request),
        );

        return { refused: response, run, getAdminClient };
      }

      it.each([
        [
          "a session whose proof is no longer fresh",
          { proof: null },
          403,
          "FRESH_PROOF_REQUIRED",
        ],
        [
          "a proof made another way than by password",
          { proof: "otp" },
          403,
          "FRESH_PROOF_REQUIRED",
        ],
        ["an expired session", { state: "expired" }, 401, "SESSION_EXPIRED"],
        ["a login that is not staff", { state: "forbidden" }, 403, "FORBIDDEN"],
        [
          "a login the staff session rules do not cover",
          { state: "unrestricted" },
          403,
          "FORBIDDEN",
        ],
        [
          "another person's fresh proof",
          { user_id: "someone-else" },
          403,
          "FORBIDDEN",
        ],
        [
          "an answer that cannot be read",
          { state: "unknown" },
          503,
          "SESSION_UNAVAILABLE",
        ],
      ])(
        "refuses %s before the handler or a privileged client",
        async (_case, change, status, code) => {
          mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
          staffSession.mockReturnValue({ ...freshStaffSession, ...change });

          const { refused, run, getAdminClient } = await call(createRequest());

          expect(refused.status).toBe(status);
          const body = errorBodySchema.parse(await refused.json());
          expect(body.code).toBe(code);
          expectBodyHasRequestId(body);
          expect(refused.headers.get("cache-control")).toContain("no-store");
          expect(refused.headers.get("x-asym-fresh-proof")).toBe(
            code === "FRESH_PROOF_REQUIRED" ? "required" : null,
          );
          expect(run).not.toHaveBeenCalled();
          expect(getAdminClient).not.toHaveBeenCalled();
          expect(staffSession).toHaveBeenCalledExactlyOnceWith({
            p_tenant_id: scope.tenantId,
            p_touch: false,
          });
          expect(calls).toEqual(["check_staff_session"]);
        },
      );

      it("refuses an identity without a session, and asks the database nothing", async () => {
        mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

        const { refused, run, getAdminClient } = await call(
          new NextRequest("http://localhost/api/test"),
        );

        expect(refused.status).toBe(401);
        const body = errorBodySchema.parse(await refused.json());
        expect(body.code).toBe("SESSION_REQUIRED");
        expectBodyHasRequestId(body);
        expect(refused.headers.get("cache-control")).toContain("no-store");
        expect(refused.headers.get("pragma")).toBe("no-cache");
        expect(run).not.toHaveBeenCalled();
        expect(getAdminClient).not.toHaveBeenCalled();
        expect(calls).toEqual([]);
      });

      it("refuses a missing active assignment, and asks the database nothing", async () => {
        mockedGetAuthContext.mockResolvedValue({
          ...authenticatedAdmin,
          assignment: null,
        });

        const { refused, run, getAdminClient } = await call(createRequest());

        expect(refused.status).toBe(403);
        expect(errorBodySchema.parse(await refused.json()).error).toBe(
          "Active assignment required",
        );
        expect(refused.headers.get("cache-control")).toContain("no-store");
        expect(refused.headers.get("pragma")).toBe("no-cache");
        expect(run).not.toHaveBeenCalled();
        expect(getAdminClient).not.toHaveBeenCalled();
        expect(calls).toEqual([]);
      });

      it("checks who may run the operation before it asks for a proof", async () => {
        mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
        operatorRpc.mockResolvedValue(NOT_AN_OPERATOR);

        const { refused, run } = await call(createRequest(), {
          freshProof: true,
          platformOperator: true,
        });

        expect(refused.status).toBe(403);
        expect(
          errorBodySchema.parse(await refused.json()).code,
        ).toBeUndefined();
        expect(run).not.toHaveBeenCalled();
        expect(staffSession).not.toHaveBeenCalled();
      });

      it("runs the handler once on a fresh proof", async () => {
        mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

        const run = vi.fn(
          async (context: OperationContext | PlatformOperationContext) => {
            expect("supabaseAdmin" in context).toBe(name === "platform");
            expect("sessionClient" in context).toBe(name === "caller");

            if ("sessionClient" in context) {
              await context.sessionClient.rpc("current_user_assignments");
            }

            return NextResponse.json({ ok: true });
          },
        );

        const response = await wrap(run, { freshProof: true })(createRequest());

        expect(response.status).toBe(200);
        expect(run).toHaveBeenCalledOnce();
        expect(calls).toEqual(
          name === "caller"
            ? ["check_staff_session", "current_user_assignments"]
            : ["check_staff_session"],
        );
      });

      it("asks for no proof when the route does not", async () => {
        mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
        staffSession.mockReturnValue({ ...freshStaffSession, proof: null });

        const response = await wrap(async () =>
          NextResponse.json({ ok: true }),
        )(createRequest());

        expect(response.status).toBe(200);
        expect(staffSession).not.toHaveBeenCalled();
      });
    },
  );

  it("asks a platform route for a session only when the route asks for a fresh proof", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
    const run = vi.fn(async () => NextResponse.json({ ok: true }));

    const response = await withPlatformOperation(run)(
      new NextRequest("http://localhost/api/test"),
    );

    expect(response.status).toBe(200);
    expect(run).toHaveBeenCalledOnce();
    expect(calls).toEqual([]);
  });

  it("adds requestId to handler-returned JSON error responses", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

    const handler = withOperation(
      async () =>
        NextResponse.json({ error: "Domain failure" }, { status: 422 }),
      { platformOperator: true },
    );

    const response = await handler(createRequest());

    expect(response.status).toBe(422);
    const body = errorBodySchema.parse(await response.json());
    expect(body).toMatchObject({ error: "Domain failure" });
    expectBodyHasRequestId(body);
  });

  it.each([
    { error: "Domain failure", requestId: "domain-id" },
    { error: "Domain failure", requestId: "" },
    { validation: ["choose a value"] },
    { error: 12 },
  ])(
    "preserves JSON refusals with an existing request ID or a different error format (%j)",
    async (body) => {
      mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

      const handler = withOperation(
        async () => NextResponse.json(body, { status: 422 }),
        { platformOperator: true },
      );

      const response = await handler(createRequest());

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toStrictEqual(body);
    },
  );

  it.each([
    { sent: "plain text", type: "text/plain", body: "Conflict" },
    { sent: "unreadable JSON", type: "application/json", body: "{" },
  ])("passes through a refusal that is $sent", async ({ type, body }) => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

    const response = await withOperation(
      async () =>
        new NextResponse(body, {
          status: 409,
          headers: { "content-type": type },
        }),
    )(createRequest());

    expect(response.status).toBe(409);
    await expect(response.text()).resolves.toBe(body);
  });

  it("drops the length of a refusal whose body it extends", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
    const refusal = JSON.stringify({ error: "Conflict" });

    const response = await withOperation(
      async () =>
        new NextResponse(refusal, {
          status: 409,
          headers: {
            "content-type": "application/json",
            "content-length": String(refusal.length),
          },
        }),
    )(createRequest());

    expect(response.status).toBe(409);
    expect(response.headers.has("content-length")).toBe(false);
    expectBodyHasRequestId(errorBodySchema.parse(await response.json()));
  });

  it("passes through successful handler response when checks pass", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

    const handler = withOperation(
      async ({ auth, requestId, audit }) => {
        await audit.logExport("crm_export_created", "report");
        expect(auth.userId).toBe("user-1");
        expect(requestId).toBeTypeOf("string");

        return NextResponse.json({ ok: true }, { status: 200 });
      },
      { platformOperator: true },
    );

    const response = await handler(createRequest());

    expect(response.status).toBe(200);
    const body = okBodySchema.parse(await response.json());
    expect(body).toEqual({ ok: true });
    expect(auditWrites).toEqual([
      {
        p_membership_id: scope.assignmentId,
        p_actor_user_id: "user-1",
        p_action: "crm_export_created",
        p_resource_type: "report",
        p_resource_id: null,
        p_details: {},
        p_ip_address: null,
        p_user_agent: null,
      },
    ]);
  });

  it("rethrows Next.js prerender bailout errors instead of returning 500", async () => {
    const prerenderError = Object.assign(
      new Error(
        "Route /api/admin/missionaries needs to bail out of prerendering at this point because it used request.headers.",
      ),
      { digest: "NEXT_PRERENDER_INTERRUPTED" },
    );

    mockedGetAuthContext.mockRejectedValue(prerenderError);

    const handler = withOperation(async () => NextResponse.json({ ok: true }));

    await expect(handler(createRequest())).rejects.toBe(prerenderError);
  });

  it.each([
    {
      mark: "the interrupted digest",
      signal: Object.assign(new Error("interrupted"), {
        digest: "NEXT_PRERENDER_INTERRUPTED",
      }),
    },
    {
      mark: "the hanging promise digest",
      signal: Object.assign(new Error("hanging"), {
        digest: "HANGING_PROMISE_REJECTION",
      }),
    },
    {
      mark: "the bailout message",
      signal: new Error("needs to bail out of prerendering at this point"),
    },
  ])(
    "rethrows a prerender signal that carries only $mark",
    async ({ signal }) => {
      mockedGetAuthContext.mockRejectedValue(signal);

      await expect(
        withOperation(async () => NextResponse.json({ ok: true }))(
          createRequest(),
        ),
      ).rejects.toBe(signal);
    },
  );

  it.each(["handler failed", null, undefined, 7])(
    "answers a thrown primitive (%s) with 500 instead of rethrowing it",
    async (thrown) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});

      try {
        mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

        const handler = vi
          .fn<() => Promise<NextResponse>>()
          .mockRejectedValue(thrown);

        const response = await withOperation(handler)(createRequest());

        expect(handler).toHaveBeenCalledOnce();
        expect(response.status).toBe(500);
      } finally {
        logged.mockRestore();
      }
    },
  );

  // Fix check M1: an error with an empty message keeps its own frames, not
  // the reporter's. Node heads such a stack with "Error", not "Error: "
  // (Vitest formats stacks itself, so the native form is given here).
  it("keeps the frames of an error with an empty message", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

    const handler = withOperation(async () => {
      // oxlint-disable-next-line unicorn/error-message -- Exercise a thrown error with no message so normalization cannot fall back to it AL-2728
      const error = new Error();
      error.stack = "Error\n    at throwsEmptyError (handler.ts:1:1)";
      throw error;
    });

    const response = await handler(createRequest());
    expect(response.status).toBe(500);
    const stack = captureError.mock.calls.at(-1)?.[0].stack;
    expect(stack).toBe(
      "Error: Request failed\n    at throwsEmptyError (handler.ts:1:1)",
    );
    logged.mockRestore();
  });

  it("normalizes async handler failures with requestId", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

    const handler = withOperation(async () => {
      await Promise.resolve();
      throw Object.assign(
        new TypeError("private note\n    at private content"),
        { code: "23514" },
      );
    });

    const response = await handler(createRequest());

    expect(response.status).toBe(500);
    const body = errorBodySchema.parse(await response.json());
    expect(body).toMatchObject({ error: "Internal error" });

    const { stack } = z
      .object({ stack: z.string() })
      .parse(logged.mock.calls[0]?.[1]);

    expect(stack).toContain("with-operation.test.ts");

    const diagnostic = {
      requestId: body.requestId,
      status: 500,
      name: "TypeError",
      code: "23514",
      stack,
    };

    expect(logged).toHaveBeenCalledExactlyOnceWith(
      "[withOperation] Request failed",
      diagnostic,
    );
    expect(captureError).toHaveBeenCalledWith(expect.any(Error), diagnostic, {
      request_id: body.requestId,
    });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("private");
    expect(captureError.mock.calls.at(-1)?.[0].stack).not.toContain("private");
    logged.mockRestore();
    expectBodyHasRequestId(body);
  });

  it("tells the error tracker when the field rules are refused, but not when the caller is", async () => {
    const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
    captureError.mockClear();

    const refusal = { code: "42501", message: "private table" };

    const answers = [
      await withOperation(async () => {
        await loadFieldPolicies({
          sessionClient: createFakeSupabaseClient(async () =>
            Response.json(refusal, { status: 403 }),
          ),
          surface: "missionary",
          recordType: "donors",
        });

        return NextResponse.json(null);
      })(createRequest()),
      await withOperation(async () => {
        throw toApiHttpError(refusal);
      })(createRequest()),
    ];

    for (const answer of answers) {
      expect(answer.status).toBe(403);
      await expect(answer.json()).resolves.toMatchObject({
        error: "You do not have permission to perform this action.",
      });
    }

    expect(captureError).toHaveBeenCalledOnce();
    expect(captureError.mock.calls[0]?.[1]).toMatchObject({
      status: 403,
      code: "42501",
    });
    expect(captureError.mock.calls[0]?.[0].stack).toContain(
      "loadFieldPolicies",
    );
    expect(JSON.stringify(captureError.mock.calls)).not.toContain("private");
    logged.mockRestore();
  });
});
