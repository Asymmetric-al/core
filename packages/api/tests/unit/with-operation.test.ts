import { getAuthContext, requestScopeOf } from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { getAdminClient } from "@asym/database/supabase/admin";
import { createClient } from "@asym/database/supabase/server";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { captureError } from "@asym/lib/monitoring/sentry";
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";
import { createRequestSessionClient } from "../../src/shared/request-session-client";
import {
  withOperation,
  withPlatformOperation,
} from "../../src/shared/with-operation";

const errorBodySchema = z.looseObject({
  error: z.string(),
  requestId: z.string(),
  code: z.string().optional(),
});

const okBodySchema = z.strictObject({ ok: z.boolean() });

const scope = vi.hoisted(() => ({
  tenantId: "tenant-1",
  assignmentId: "assignment-1",
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({ captureError: vi.fn() }));

// The real session client (the operator check of AL-2675 WP2c reaches its
// stubbed RPC through it), marked so the caller lane's handler can be shown
// to receive exactly it (AL-2677).
vi.mock("../../src/shared/request-session-client", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("../../src/shared/request-session-client")
    >();

  return {
    ...original,
    createRequestSessionClient: vi.fn(
      async (...args: Parameters<typeof original.createRequestSessionClient>) =>
        Object.assign(await original.createRequestSessionClient(...args), {
          kind: "caller",
        }),
    ),
  };
});

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: vi.fn(),
}));

// AL-2675 (WP2c): the shared operator check runs on the caller's own session
// client (`public.platform_operator_session()`); its answer is stubbed.
vi.mock("@asym/database/supabase/server", () => ({
  createClient: vi.fn(),
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: vi.fn(() => ({
    logExport: vi.fn(),
    log: vi.fn(),
    logDonation: vi.fn(),
    logPost: vi.fn(),
    logRoleChange: vi.fn(),
  })),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: vi.fn(),
  requestScopeOf: vi.fn(() => scope),
  requireAuth: vi.fn(
    (context: {
      isAuthenticated?: boolean;
      userId?: string | null;
      tenantId?: string | null;
      role?: string | null;
      profileId?: string | null;
    }) => {
      if (
        !context?.isAuthenticated ||
        !context.userId ||
        !context.tenantId ||
        !context.role ||
        !context.profileId
      ) {
        throw new Error("Unauthorized");
      }
    },
  ),
}));

type TestAuthContext = AuthContext;

const mockedGetAdminClient = vi.mocked(getAdminClient);
const mockedGetAuthContext = vi.mocked(getAuthContext);
const mockedCreateAuditLogger = vi.mocked(createAuditLogger);

const operatorRpc = vi.fn<
  (fn: string) => Promise<{
    data: { operator_id: string } | null;
    error: { code: string; message: string } | null;
  }>
>();

const fakeAdminClient = createFakeSupabaseClient(async () =>
  Response.json(null),
);

function createFakeOperatorSessionClient() {
  return createFakeSupabaseClient(async (input) => {
    const fn = postgrestRequestUrl(input).pathname.replace(
      /^\/rest\/v1\/rpc\//,
      "",
    );

    const answer = await operatorRpc(fn);

    if (answer.error) {
      return Response.json(answer.error, { status: 500 });
    }

    return Response.json(answer.data);
  });
}

const AN_OPERATOR = { data: { operator_id: "user-1" }, error: null };

const NOT_AN_OPERATOR = {
  data: null,
  error: {
    code: "42501",
    message: "platform: the caller is not a platform operator",
  },
};

const authenticatedAdmin: TestAuthContext = {
  userId: "user-1",
  email: "admin@example.com",
  tenantId: "tenant-1",
  role: "admin",
  profileId: "profile-1",
  isAuthenticated: true,
  memberships: [],
};

/**
 * A signed-in request: it carries the Supabase session cookie, so the shared
 * operator check asks the database (review WC3).
 */
function createRequest(): NextRequest {
  return new NextRequest("http://localhost/api/test", {
    method: "POST",
    headers: { cookie: "sb-127-auth-token=session" },
  });
}

function expectBodyHasRequestId(body: { requestId: string }) {
  expect(body.requestId.length).toBeGreaterThan(0);
}

describe("withOperation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createClient).mockResolvedValue(
      createFakeOperatorSessionClient(),
    );
    operatorRpc.mockResolvedValue(AN_OPERATOR);
  });

  it("hands the caller only the session client for the resolved assignment", async () => {
    mockedGetAdminClient.mockReturnValue({
      client: null,
      error: "not configured",
    });
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
    const request = createRequest();

    const response = await withOperation(async (ctx) => {
      expectTypeOf(ctx).not.toHaveProperty("supabaseAdmin");
      expect(ctx).not.toHaveProperty("supabaseAdmin");
      expect(ctx.sessionClient).toMatchObject({ kind: "caller" });

      return NextResponse.json({ ok: true });
    })(request);

    expect(response.status).toBe(200);
    expect(createRequestSessionClient).toHaveBeenCalledWith(request, scope);
    expect(mockedGetAdminClient).not.toHaveBeenCalled();
  });

  it("marks a sessionless UI identity and refuses before constructing a client", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
    const handler = vi.fn(async () => NextResponse.json({ ok: true }));

    const response = await withOperation(handler)(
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
    expect(createRequestSessionClient).not.toHaveBeenCalled();
    expect(mockedGetAdminClient).not.toHaveBeenCalled();
  });

  it("keeps a missing active assignment non-cacheable at the caller client boundary", async () => {
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
    vi.mocked(requestScopeOf).mockReturnValueOnce(null);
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
    mockedGetAdminClient.mockReturnValue({
      client: null,
      error: "Admin client unavailable",
    });

    const handler = withPlatformOperation(async () =>
      NextResponse.json({ ok: true }),
    );

    const response = await handler(createRequest());

    expect(response.status).toBe(503);
    const body = errorBodySchema.parse(await response.json());
    expect(body).toMatchObject({ error: "Admin client unavailable" });
    expectBodyHasRequestId(body);
    expect(createRequestSessionClient).not.toHaveBeenCalled();
  });

  it.each([
    ["caller", withOperation],
    ["platform", withPlatformOperation],
  ] as const)(
    "%s returns 401 with requestId when request is unauthenticated",
    async (_name, wrap) => {
      mockedGetAdminClient.mockReturnValue({
        client: fakeAdminClient,
        error: null,
      });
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
    mockedGetAdminClient.mockReturnValue({
      client: fakeAdminClient,
      error: null,
    });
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
    mockedGetAdminClient.mockReturnValue({
      client: fakeAdminClient,
      error: null,
    });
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
        mockedGetAdminClient.mockReturnValue({
          client: fakeAdminClient,
          error: null,
        });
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
        expect(createRequestSessionClient).not.toHaveBeenCalled();
        expect(createClient).not.toHaveBeenCalled();
        expect(operatorRpc).not.toHaveBeenCalled();
      },
    );
  });

  it.each([
    ["one cookie", "sb-127-auth-token=base64-session"],
    [
      "a chunked cookie",
      "theme=dark; sb-127-auth-token.0=part; sb-127-auth-token.1=part",
    ],
  ])(
    "uses the caller's session for the operator check with %s",
    async (_name, cookie) => {
      mockedGetAdminClient.mockReturnValue({
        client: fakeAdminClient,
        error: null,
      });
      mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

      const request = new NextRequest("http://localhost/api/test", {
        method: "POST",
        headers: { cookie },
      });

      const handler = withPlatformOperation(
        async () => NextResponse.json({ ok: true }),
        { platformOperator: true },
      );

      expect((await handler(request)).status).toBe(200);
      expect(createRequestSessionClient).toHaveBeenCalledExactlyOnceWith(
        request,
        scope,
      );
      expect(createClient).toHaveBeenCalledOnce();
      expect(operatorRpc).toHaveBeenCalledExactlyOnceWith(
        "platform_operator_session",
      );
    },
  );

  it("runs the operator check at most once per request, and only when asked", async () => {
    mockedGetAdminClient.mockReturnValue({
      client: fakeAdminClient,
      error: null,
    });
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

  it("adds requestId to handler-returned JSON error responses", async () => {
    mockedGetAdminClient.mockReturnValue({
      client: fakeAdminClient,
      error: null,
    });
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
    mockedCreateAuditLogger.mockReturnValue({
      logExport: vi.fn(),
    });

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
      mockedGetAdminClient.mockReturnValue({
        client: fakeAdminClient,
        error: null,
      });
      mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
      mockedCreateAuditLogger.mockReturnValue({ logExport: vi.fn() });

      const handler = withOperation(
        async () => NextResponse.json(body, { status: 422 }),
        { platformOperator: true },
      );

      const response = await handler(createRequest());

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toStrictEqual(body);
    },
  );

  it("passes through successful handler response when checks pass", async () => {
    mockedGetAdminClient.mockReturnValue({
      client: fakeAdminClient,
      error: null,
    });
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);
    mockedCreateAuditLogger.mockReturnValue({
      logExport: vi.fn(),
    });

    const handler = withOperation(
      async ({ auth, requestId }) => {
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
    expect(mockedCreateAuditLogger).toHaveBeenCalledOnce();
  });

  it("rethrows Next.js prerender bailout errors instead of returning 500", async () => {
    mockedGetAdminClient.mockReturnValue({
      client: fakeAdminClient,
      error: null,
    });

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
    mockedGetAdminClient.mockReturnValue({
      client: fakeAdminClient,
      error: null,
    });
    mockedGetAuthContext.mockResolvedValue(authenticatedAdmin);

    const handler = withOperation(async () => {
      // oxlint-disable-next-line unicorn/error-message -- Exercise a thrown error with no message so normalization cannot fall back to it AL-2728
      const error = new Error();
      error.stack = "Error\n    at throwsEmptyError (handler.ts:1:1)";
      throw error;
    });

    const response = await handler(createRequest());
    expect(response.status).toBe(500);
    const stack = vi.mocked(captureError).mock.calls.at(-1)?.[0].stack;
    expect(stack).toBe(
      "Error: Request failed\n    at throwsEmptyError (handler.ts:1:1)",
    );
    logged.mockRestore();
  });

  it("normalizes async handler failures with requestId", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mockedGetAdminClient.mockReturnValue({
      client: fakeAdminClient,
      error: null,
    });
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
    expect(vi.mocked(captureError).mock.calls.at(-1)?.[0].stack).not.toContain(
      "private",
    );
    logged.mockRestore();
    expectBodyHasRequestId(body);
  });
});
