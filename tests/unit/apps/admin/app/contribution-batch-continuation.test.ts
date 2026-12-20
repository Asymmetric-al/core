import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import {
  BULK_RECEIPT_CREATE_UNKNOWN,
  createContributionBatch,
  readContributionBatchResponse,
} from "../../../../../apps/admin/app/(app)/contributions/batch-continuation";
import { ApiHttpError } from "../../../../../packages/api/src/shared/http-errors";
import type { AuthContext } from "@asym/auth/context";

let unexpected: Error | undefined;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

function response(body: unknown, ok = true) {
  return {
    ok,
    status: ok ? 200 : 409,
    headers: new Headers(ok ? {} : { [ROUTE_REFUSAL_HEADER]: "1" }),
    json: vi.fn().mockResolvedValue(body),
  };
}

function gatewayAnswer() {
  return {
    ok: false,
    status: 429,
    headers: new Headers({ "content-type": "application/json" }),
    json: vi
      .fn()
      .mockResolvedValue({ error: "Too many requests", source: "gateway" }),
  };
}

const TENANT = "00000000-0000-4000-8000-0000000000a1";

function staff(): AuthContext {
  return {
    userId: "00000000-0000-4000-8000-0000000000b1",
    email: null,
    tenantId: TENANT,
    role: "staff",
    assignment: {
      assignmentId: "00000000-0000-4000-8000-000000000001",
      tenantId: TENANT,
      userId: "00000000-0000-4000-8000-0000000000b1",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: false,
      revision: "1",
    },
    memberships: [
      {
        tenantId: TENANT,
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin: false,
      },
    ],
    profileId: "00000000-0000-4000-8000-0000000000c1",
    isAuthenticated: true,
  };
}

const runningBatch = {
  id: "batch_1",
  status: "running" as const,
  executionMode: "background" as const,
  summary: {
    processed: 0,
    succeeded: 0,
    skipped: 0,
    failed: 0,
    followUpTasksCreated: 0,
  },
};

describe("contribution batch request", () => {
  it.each(["complete", "complete_with_issues", "failed", "cancelled"] as const)(
    "stops without another request when the batch is %s",
    async (status) => {
      const terminal = { batch: { ...runningBatch, status } };
      const send = vi.fn(async () => response(terminal));

      await expect(createContributionBatch(send)).resolves.toEqual(terminal);
      expect(send).toHaveBeenCalledOnce();
    },
  );

  it("takes a running batch, which this route no longer answers, as an unknown outcome, so the token is kept and a retry continues the same batch", async () => {
    await expect(
      createContributionBatch(() =>
        Promise.resolve(response({ batch: runningBatch })),
      ),
    ).rejects.toMatchObject({
      name: "UnknownOutcomeError",
      message: BULK_RECEIPT_CREATE_UNKNOWN,
    });
  });

  it("takes a gateway's JSON 4xx, which the route never marked, as an unknown outcome, so the token is kept (red: taken as a refusal, and the token dropped)", async () => {
    await expect(
      createContributionBatch(() => Promise.resolve(gatewayAnswer())),
    ).rejects.toMatchObject({
      name: "UnknownOutcomeError",
      message: BULK_RECEIPT_CREATE_UNKNOWN,
    });
  });

  it("takes a refusal the batch route answers through its operation wrapper as a refusal in its words, and marks no success or failure of the server", async () => {
    const expected = staff();
    const { assignment } = expected;
    assert.isOk(assignment);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-test-only");
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { method, url } = new Request(input, init);
        const project = "http://127.0.0.1:54321";

        if (method === "GET" && url === `${project}/auth/v1/user`) {
          return Response.json({ id: expected.userId, email: expected.email });
        }

        if (
          method === "GET" &&
          url ===
            `${project}/rest/v1/profiles?select=id&user_id=eq.${assignment.userId}`
        ) {
          return Response.json({ id: expected.profileId });
        }

        if (
          method === "POST" &&
          url === `${project}/rest/v1/rpc/current_user_assignments`
        ) {
          return Response.json([
            {
              id: assignment.assignmentId,
              user_id: assignment.userId,
              tenant_id: assignment.tenantId,
              role: assignment.membershipRole,
              staff_role: assignment.staffRole,
              is_tenant_admin: assignment.isTenantAdmin,
              updated_at: assignment.revision,
            },
          ]);
        }

        unexpected = new Error(`Unexpected request: ${method} ${url}`);

        throw unexpected;
      },
    );

    const { withPlatformOperation } =
      await import("../../../../../packages/api/src/shared/with-operation");

    const session = Buffer.from(
      JSON.stringify({
        access_token: "test-session",
        refresh_token: "offline-refresh",
        expires_at: 4_102_444_800,
      }),
    ).toString("base64url");

    const admissions = vi.fn();

    const request = () =>
      new NextRequest(
        "https://admin.example.test/api/admin/contribution-batches",
        {
          method: "POST",
          headers: {
            cookie: `__Host-sb-127-auth-token=base64-${session}`,
            "x-asym-role-class": "staff",
            "x-asym-tenant": TENANT,
            "x-asym-assignment": assignment.assignmentId,
          },
        },
      );

    const route = (answer: () => NextResponse) =>
      withPlatformOperation(async ({ auth }) => {
        admissions(auth);

        return answer();
      })(request());

    const refused = await route(() => {
      throw new ApiHttpError(
        409,
        "This confirmation was already used. Close the dialog and start again.",
      );
    });

    expect(refused.headers.get(ROUTE_REFUSAL_HEADER)).toBe("1");

    const read = await readContributionBatchResponse(
      refused,
      BULK_RECEIPT_CREATE_UNKNOWN,
    ).catch((error: unknown) => error);

    assert.instanceOf(read, Error);
    expect(read.name).toBe("Error");
    expect(read.message).toBe(
      "This confirmation was already used. Close the dialog and start again.",
    );

    const failed = await route(() => {
      throw new Error("database down");
    });

    expect(failed.status).toBe(500);
    expect(failed.headers.get(ROUTE_REFUSAL_HEADER)).toBeNull();

    const done = await route(() =>
      NextResponse.json({ batch: { ...runningBatch, status: "complete" } }),
    );

    expect(done.headers.get(ROUTE_REFUSAL_HEADER)).toBeNull();
    expect(admissions).toHaveBeenCalledTimes(3);
    expect(admissions).toHaveBeenCalledWith(expect.objectContaining(expected));
  });

  it("gives the request a deadline that covers reading the answer, so an answer whose body never arrives is an unknown outcome and the request is aborted (red: it waited for ever)", async () => {
    vi.useFakeTimers();

    try {
      const stalled = () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => new Promise<never>(() => {}),
      });

      const signals: (AbortSignal | undefined)[] = [];
      const created = vi.fn<(error: unknown) => void>();

      const createdResult = createContributionBatch(
        async (signal?: AbortSignal) => {
          signals.push(signal);

          return stalled();
        },
      ).catch(created);

      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(created).toHaveBeenCalledOnce();
      await createdResult;
      expect(created.mock.calls[0]?.[0]).toMatchObject({
        name: "UnknownOutcomeError",
        message: BULK_RECEIPT_CREATE_UNKNOWN,
      });

      expect(signals).toHaveLength(1);
      expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a successful response with an unknown batch status", async () => {
    await expect(
      readContributionBatchResponse(
        response({ batch: { ...runningBatch, status: "queued" } }),
        "Could not read contribution batch.",
      ),
    ).rejects.toThrow("Could not read contribution batch.");
  });
});
