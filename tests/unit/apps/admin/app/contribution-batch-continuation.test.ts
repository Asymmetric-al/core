import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import {
  BULK_RECEIPT_CREATE_UNKNOWN,
  createContributionBatch,
  readContributionBatchResponse,
} from "../../../../../apps/admin/app/(app)/contributions/batch-continuation";
import { ApiHttpError } from "../../../../../packages/api/src/shared/http-errors";
import { withPlatformOperation } from "../../../../../packages/api/src/shared/with-operation";

import type * as AuthModule from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";

const auth = vi.hoisted(() => ({ context: vi.fn() }));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: auth.context,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: vi.fn(() => ({ client: {}, error: null })),
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: vi.fn(() => ({})),
}));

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
    auth.context.mockResolvedValue(staff());

    const request = () =>
      new NextRequest(
        "https://admin.example.test/api/admin/contribution-batches",
        {
          method: "POST",
          headers: { cookie: "__Host-sb-127-auth-token=test-session" },
        },
      );

    const route = (answer: () => never | Response) =>
      withPlatformOperation(async () => answer() as never)(request());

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

    expect(read).toBeInstanceOf(Error);
    expect((read as Error).name).toBe("Error");
    expect((read as Error).message).toBe(
      "This confirmation was already used. Close the dialog and start again.",
    );

    const failed = await route(() => {
      throw new Error("database down");
    });

    expect(failed.status).toBe(500);
    expect(failed.headers.get(ROUTE_REFUSAL_HEADER)).toBeNull();

    const done = await route(() =>
      Response.json({ batch: { ...runningBatch, status: "complete" } }),
    );

    expect(done.headers.get(ROUTE_REFUSAL_HEADER)).toBeNull();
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
      let created: unknown = "still waiting";
      void createContributionBatch(async (signal?: AbortSignal) => {
        signals.push(signal);

        return stalled();
      }).then(
        () => {
          created = "answered";
        },
        (error: unknown) => {
          created = error;
        },
      );
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(created).toMatchObject({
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
