import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import {
  BULK_RECEIPT_CREATE_UNKNOWN,
  BULK_RECEIPT_PROCESS_UNKNOWN,
  continueContributionBatch,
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

const processAction = {
  method: "POST" as const,
  href: "/api/admin/contribution-batches/batch_1/process",
};

describe("contribution batch continuation", () => {
  it("continues a running batch through multiple bounded process requests", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        response({
          batch: {
            ...runningBatch,
            summary: { ...runningBatch.summary, processed: 25, succeeded: 25 },
          },
        }),
      )
      .mockResolvedValueOnce(
        response({
          batch: {
            ...runningBatch,
            status: "complete",
            summary: { ...runningBatch.summary, processed: 40, succeeded: 40 },
          },
        }),
      );

    const onProgress = vi.fn<() => void>();

    const result = await continueContributionBatch({
      fetcher,
      initialResponse: {
        batch: runningBatch,
        nextAction: processAction,
      },
      maxProcessRequests: 3,
      onProgress,
    });

    expect(fetcher).toHaveBeenCalledTimes(2);
    const signal: unknown = expect.any(AbortSignal);
    expect(fetcher).toHaveBeenNthCalledWith(1, processAction.href, {
      method: "POST",
      signal,
    });
    expect(fetcher).toHaveBeenNthCalledWith(2, processAction.href, {
      method: "POST",
      signal,
    });
    expect(onProgress).toHaveBeenLastCalledWith(result.batch);
    expect(result.batch.status).toBe("complete");
    expect(result.batch.summary.processed).toBe(40);
  });

  it.each(["complete", "complete_with_issues", "failed", "cancelled"] as const)(
    "stops without another request when the batch is %s",
    async (status) => {
      const fetcher = vi.fn();

      const initialResponse = {
        batch: { ...runningBatch, status },
        nextAction: processAction,
      };

      const result = await continueContributionBatch({
        fetcher,
        initialResponse,
      });

      expect(result).toBe(initialResponse);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it("fails safely when a running batch has no process action", async () => {
    await expect(
      continueContributionBatch({
        fetcher: vi.fn(),
        initialResponse: { batch: runningBatch },
      }),
    ).rejects.toThrow("did not provide a continuation action");
  });

  it("rejects an unsafe process action instead of fetching an arbitrary URL", async () => {
    const fetcher = vi.fn();

    await expect(
      continueContributionBatch({
        fetcher,
        initialResponse: {
          batch: runningBatch,
          nextAction: {
            method: "POST",
            href: "https://example.com/collect",
          },
        },
      }),
    ).rejects.toThrow("invalid continuation action");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("stops at the explicit request bound while preserving the resume action", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(response({ batch: runningBatch }));

    const onContinuationAction = vi.fn<() => void>();

    await expect(
      continueContributionBatch({
        fetcher,
        initialResponse: {
          batch: runningBatch,
          nextAction: processAction,
        },
        maxProcessRequests: 2,
        onContinuationAction,
      }),
    ).rejects.toThrow("paused after 2 process requests");

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(onContinuationAction).toHaveBeenLastCalledWith(processAction);
  });

  it("surfaces an API error message from a failed process request", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        response({ error: "Batch processing is unavailable." }, false),
      );

    await expect(
      continueContributionBatch({
        fetcher,
        initialResponse: {
          batch: runningBatch,
          nextAction: processAction,
        },
      }),
    ).rejects.toThrow("Batch processing is unavailable.");
  });

  it("takes a gateway's JSON 4xx, which the route never marked, as an unknown outcome for the first request and for a step, so the token and the step are kept (red: taken as a refusal, and the token dropped)", async () => {
    await expect(
      createContributionBatch(() => Promise.resolve(gatewayAnswer())),
    ).rejects.toMatchObject({
      name: "UnknownOutcomeError",
      message: BULK_RECEIPT_CREATE_UNKNOWN,
    });

    const onContinuationAction = vi.fn<() => void>();
    await expect(
      continueContributionBatch({
        fetcher: vi.fn().mockResolvedValue(gatewayAnswer()),
        initialResponse: { batch: runningBatch, nextAction: processAction },
        onContinuationAction,
      }),
    ).rejects.toMatchObject({
      name: "UnknownOutcomeError",
      message: BULK_RECEIPT_PROCESS_UNKNOWN,
    });
    expect(onContinuationAction).toHaveBeenLastCalledWith(processAction);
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

  it("gives the first request and each step a deadline that covers reading the answer, so an answer whose body never arrives is an unknown outcome, the request is aborted, and the step is kept (red: it waited for ever)", async () => {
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

      const onContinuationAction = vi.fn<() => void>();
      const continued = vi.fn<(error: unknown) => void>();

      const continuedResult = continueContributionBatch({
        fetcher: (_path: string, init?: RequestInit) => {
          signals.push(init?.signal ?? undefined);

          return Promise.resolve(stalled());
        },
        initialResponse: { batch: runningBatch, nextAction: processAction },
        onContinuationAction,
      }).catch(continued);

      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(continued).toHaveBeenCalledOnce();
      await continuedResult;
      expect(continued.mock.calls[0]?.[0]).toMatchObject({
        name: "UnknownOutcomeError",
        message: BULK_RECEIPT_PROCESS_UNKNOWN,
      });
      expect(onContinuationAction).toHaveBeenLastCalledWith(processAction);
      expect(signals).toHaveLength(2);
      expect(signals.map((signal) => signal?.aborted)).toEqual([true, true]);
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
