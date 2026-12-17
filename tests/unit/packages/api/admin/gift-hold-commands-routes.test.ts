import { expectUnusedAdminClient } from "../../../../fixtures/expect-unused-admin-client";
import { getCurrentScope } from "@sentry/nextjs";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import {
  giftHoldResolutionAnswerSchema,
  largeGiftThresholdAnswerSchema,
} from "../../../../../packages/api/src/admin/contribution-operations/answers";
import {
  createLargeGiftThresholdHandler,
  createResolveHoldHandler,
} from "../../../../../packages/api/src/admin/contributions/posting-commands";
import { SupabaseClient } from "../../../../../node_modules/@supabase/supabase-js/dist/index.cjs";
import type * as AuthModule from "../../../../../packages/auth/context";
import type { AuthContext } from "../../../../../packages/auth/context";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

afterAll(expectUnusedAdminClient);

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const OTHER_TENANT = "00000000-0000-4000-8000-0000000000b2";
const HOLD = "00000000-0000-4000-8000-00000000c001";
const GIFT = "00000000-0000-4000-8000-00000000c002";

const RAW_DATABASE_TEXT =
  'tenant_guard: relation "public.staged_gift_holds" leaked internals';

const h = {
  auth: vi.fn<typeof AuthModule.getAuthContext>(),
  serviceKeyUsed: vi.fn(() => {
    throw new Error("Forbidden service client");
  }),
  captureError: vi.fn(),
};

const resolveHoldPOST = createResolveHoldHandler(h.auth);
const largeGiftThresholdPATCH = createLargeGiftThresholdHandler(h.auth);
const transportFailures: unknown[] = [];

aroundEach(async (run) => {
  await runWithOperationResources(
    { createAuditLogger, getAdminClient: h.serviceKeyUsed },
    run,
  );
});

function makeAuth(
  staffRole: "finance" | "development",
  isTenantAdmin = false,
): AuthContext {
  return {
    userId: "00000000-0000-4000-9000-000000000001",
    email: "staff@example.org",
    tenantId: TENANT,
    role: isTenantAdmin ? "admin" : "staff",
    memberships: [
      {
        tenantId: TENANT,
        role: "staff",
        staffRole,
        isActive: true,
        isTenantAdmin,
      },
    ],
    assignment: {
      assignmentId: "00000000-0000-4000-8000-00000000a0a1",
      userId: "00000000-0000-4000-9000-000000000001",
      tenantId: TENANT,
      revision: "1",
      membershipRole: "staff",
      staffRole,
      isTenantAdmin,
    },
    assignmentDenial: null,
    profileId: "00000000-0000-4000-8000-000000000001",
    isAuthenticated: true,
  };
}

function makeReq(method: "POST" | "PATCH", path: string, body: unknown) {
  return new NextRequest(`https://admin.example.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: "Bearer caller-token",
      "x-asym-tenant": OTHER_TENANT,
    },
    body: JSON.stringify(body),
  });
}

const resolveHold = (body: unknown) =>
  resolveHoldPOST(
    makeReq("POST", "/api/admin/contributions/resolve-hold", body),
  );

const setThreshold = (body: unknown) =>
  largeGiftThresholdPATCH(
    makeReq("PATCH", "/api/admin/contributions/large-gift-threshold", body),
  );

const RESOLVED = {
  tenant_id: TENANT,
  hold_id: HOLD,
  staged_gift_id: GIFT,
  hold_reason: "large_gift",
  recheck: { rechecked: false },
  open_holds: 0,
};

const responseBody = z.looseObject({ error: z.string().optional() });

async function bodyOf(response: Response) {
  return responseBody.parse(await response.json());
}

describe("AL-2681: caller-token gift hold and large-gift threshold commands", () => {
  const rpc =
    vi.fn<
      (
        name: string,
        args: unknown,
      ) => Promise<{ data: unknown; error: unknown }>
    >();

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        try {
          const request = new Request(input, init);
          const path = new URL(request.url).pathname;

          if (
            request.method !== "POST" ||
            request.headers.get("authorization") !== "Bearer caller-token" ||
            request.headers.get("x-asym-tenant") !== TENANT ||
            request.headers.get("x-asym-assignment") !==
              "00000000-0000-4000-8000-00000000a0a1" ||
            (path !== "/rest/v1/rpc/resolve_gift_hold" &&
              path !== "/rest/v1/rpc/set_large_gift_threshold")
          ) {
            throw new Error(`Unexpected request ${path}`);
          }

          const args = z
            .record(z.string(), z.json())
            .parse(await request.json());

          const { data, error } = await rpc(
            path.slice("/rest/v1/rpc/".length),
            args,
          );

          return Response.json(error ?? data, {
            status: error === null ? 200 : 400,
          });
        } catch (error) {
          transportFailures.push(error);
          throw error;
        }
      },
    );
    vi.spyOn(console, "error").mockReturnValue(undefined);
    rpc.mockReset();
    h.auth.mockReset();
    h.serviceKeyUsed.mockReset();
    h.captureError.mockReset();
    vi.spyOn(getCurrentScope(), "captureException").mockImplementation(
      (exception, hint) => {
        h.captureError(exception, hint);

        return "offline";
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    const rejected = transportFailures.splice(0);

    if (rejected.length > 0) {
      throw new AggregateError(rejected, "Unexpected offline request");
    }
  });

  describe("POST /api/admin/contributions/resolve-hold", () => {
    it("resolves the hold on the caller's token under auth.tenantId, never the tenant header, with the trimmed reason, and answers the open hold count", async () => {
      h.auth.mockResolvedValue(makeAuth("finance"));
      rpc.mockResolvedValueOnce({ data: RESOLVED, error: null });

      const res = await resolveHold({
        holdId: HOLD,
        reason: "  Confirmed the large gift with the donor  ",
      });

      expect(res.status).toBe(200);
      expect(rpc).toHaveBeenCalledExactlyOnceWith("resolve_gift_hold", {
        p_tenant_id: TENANT,
        p_hold_id: HOLD,
        p_reason: "Confirmed the large gift with the donor",
      });
      const answer = giftHoldResolutionAnswerSchema.parse(await bodyOf(res));
      expect(answer.result).toEqual({
        holdId: HOLD,
        stagedGiftId: GIFT,
        holdReason: "large_gift",
        openHolds: 0,
      });
      expect(h.serviceKeyUsed).not.toHaveBeenCalled();
    });

    it("refuses an assignment without contributions.apply_corrections before reaching the database", async () => {
      h.auth.mockResolvedValue(makeAuth("development"));

      const res = await resolveHold({
        holdId: HOLD,
        reason: "Confirmed the large gift",
      });

      expect(res.status).toBe(403);
      expect(rpc).not.toHaveBeenCalled();
      expect(h.serviceKeyUsed).not.toHaveBeenCalled();
    });

    it.each([
      ["a hold id that is not a UUID", { holdId: "hold-1", reason: "Valid" }],
      ["a missing hold id", { reason: "Valid reason" }],
      [
        "a reason under 3 characters after trimming",
        { holdId: HOLD, reason: "  ab  " },
      ],
      [
        "a reason over 500 characters",
        { holdId: HOLD, reason: "x".repeat(501) },
      ],
      ["a missing reason", { holdId: HOLD }],
      ["a reason that is not text", { holdId: HOLD, reason: 42 }],
    ])("answers 400 for %s without calling the database", async (_, body) => {
      h.auth.mockResolvedValue(makeAuth("finance"));
      const res = await resolveHold(body);
      expect(res.status).toBe(400);
      expect((await bodyOf(res)).error).toBeTypeOf("string");
      expect(rpc).not.toHaveBeenCalled();
    });

    it.each([
      [
        "a hold outside the entered organization (42501 not_found)",
        { code: "42501", message: "not_found" },
        404,
        "This hold was not found in your organization.",
      ],
      [
        "a hold that is already resolved (55000)",
        { code: "55000", message: "gift_hold_already_resolved" },
        409,
        "This hold is already resolved. Reload the gift to see its current holds.",
      ],
      [
        "a caller whose authority lapsed (42501)",
        {
          code: "42501",
          message:
            "tenant_guard: the caller no longer holds the authority this command requires",
        },
        403,
        "Resolving a gift hold needs a finance assignment that can apply corrections.",
      ],
      [
        "a reason the database refuses (22023)",
        { code: "22023", message: "gift_hold_reason_invalid" },
        400,
        "A reason of 3 to 500 characters is required.",
      ],
      [
        "a concurrent write (40001)",
        { code: "40001", message: "could not serialize access" },
        409,
        "The gift changed while the hold was being resolved. Reload the gift and try again.",
      ],
      [
        "an open hold on a closed gift (23514 staged_gift_refunded_or_closed)",
        { code: "23514", message: "staged_gift_refunded_or_closed" },
        409,
        "This gift is closed, so its holds stay as evidence and cannot be resolved.",
      ],
    ])(
      "maps %s to a fixed message without the database's words",
      async (_, error, status, message) => {
        h.auth.mockResolvedValue(makeAuth("finance"));
        rpc.mockResolvedValueOnce({ data: null, error });

        const res = await resolveHold({
          holdId: HOLD,
          reason: "Confirmed the large gift",
        });

        expect(res.status).toBe(status);
        const body = await bodyOf(res);
        expect(body.error).toBe(message);
        expect(JSON.stringify(body)).not.toContain(error.message);
        expect(JSON.stringify(body)).not.toContain("tenant_guard");
      },
    );

    it("answers 401 SESSION_EXPIRED when the staff session lapsed in the database", async () => {
      h.auth.mockResolvedValue(makeAuth("finance"));
      rpc.mockResolvedValueOnce({
        data: null,
        error: {
          code: "42501",
          message: "Staff verification required.",
          hint: "SESSION_EXPIRED",
        },
      });

      const res = await resolveHold({
        holdId: HOLD,
        reason: "Confirmed the large gift",
      });

      expect(res.status).toBe(401);
      await expect(bodyOf(res)).resolves.toMatchObject({
        code: "SESSION_EXPIRED",
      });
    });

    it("answers a non-leaking 500 and reports a sanitized failure for an unexpected database error", async () => {
      h.auth.mockResolvedValue(makeAuth("finance"));
      rpc.mockResolvedValueOnce({
        data: null,
        error: { code: "XX000", message: RAW_DATABASE_TEXT },
      });

      const res = await resolveHold({
        holdId: HOLD,
        reason: "Confirmed the large gift",
      });

      expect(res.status).toBe(500);
      const body = await bodyOf(res);
      expect(body.error).toBe("Failed to resolve gift hold.");
      expect(body.requestId).toBeTypeOf("string");
      expect(JSON.stringify(body)).not.toContain(RAW_DATABASE_TEXT);
      expect(h.captureError).toHaveBeenCalledOnce();
      expect(JSON.stringify(h.captureError.mock.calls)).not.toContain(
        RAW_DATABASE_TEXT,
      );
    });

    it("answers a non-leaking 500 for any other check refusal (23514), so only a closed gift reads as closed", async () => {
      h.auth.mockResolvedValue(makeAuth("finance"));
      rpc.mockResolvedValueOnce({
        data: null,
        error: { code: "23514", message: "gift_hold_sealed" },
      });

      const res = await resolveHold({
        holdId: HOLD,
        reason: "Confirmed the large gift",
      });

      expect(res.status).toBe(500);
      const body = await bodyOf(res);
      expect(body.error).toBe("Failed to resolve gift hold.");
      expect(JSON.stringify(body)).not.toContain("gift_hold_sealed");
    });

    it("answers a non-leaking 500 when the database call throws", async () => {
      h.auth.mockResolvedValue(makeAuth("finance"));

      const failure = new Error(RAW_DATABASE_TEXT);
      rpc.mockRejectedValueOnce(failure);

      const failedRpc = vi
        .spyOn(SupabaseClient.prototype, "rpc")
        .mockImplementationOnce(function rejectingRpc(
          this: SupabaseClient,
          ...args
        ) {
          const query = this.schema("public").rpc(...args);
          query.throwOnError();

          return query;
        });

      const res = await resolveHold({
        holdId: HOLD,
        reason: "Confirmed the large gift",
      });

      expect(res.status).toBe(500);

      const args = {
        p_tenant_id: TENANT,
        p_hold_id: HOLD,
        p_reason: "Confirmed the large gift",
      };

      expect(failedRpc).toHaveBeenCalledExactlyOnceWith(
        "resolve_gift_hold",
        args,
      );
      expect(failedRpc).toHaveReturnedTimes(1);
      expect(rpc).toHaveBeenCalledExactlyOnceWith("resolve_gift_hold", args);
      expect(transportFailures[0]).toBe(failure);
      transportFailures.shift();
      expect(h.auth).toHaveBeenCalledOnce();
      expect(h.serviceKeyUsed).not.toHaveBeenCalled();

      const body = await bodyOf(res);
      expect(body).toEqual({
        error: "Internal error",
        requestId: z.uuid().parse(body.requestId),
      });
      expect(JSON.stringify(body)).not.toContain(RAW_DATABASE_TEXT);
      expect(h.captureError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ message: "Request failed" }),
        expect.anything(),
      );
      expect(JSON.stringify(h.captureError.mock.calls)).not.toContain(
        RAW_DATABASE_TEXT,
      );
    });

    it("answers 500 rather than a success when the database's answer has an unexpected shape", async () => {
      h.auth.mockResolvedValue(makeAuth("finance"));
      rpc.mockResolvedValueOnce({ data: { hold_id: HOLD }, error: null });

      const res = await resolveHold({
        holdId: HOLD,
        reason: "Confirmed the large gift",
      });

      expect(res.status).toBe(500);
      expect((await bodyOf(res)).error).toBe("Failed to resolve gift hold.");
    });
  });

  describe("PATCH /api/admin/contributions/large-gift-threshold", () => {
    it.each([
      [250_000, 250_000],
      [null, null],
    ])(
      "sets the threshold to %s on the caller's token under auth.tenantId",
      async (thresholdCents, answered) => {
        h.auth.mockResolvedValue(makeAuth("finance", true));
        rpc.mockResolvedValueOnce({
          data: { tenant_id: TENANT, large_gift_threshold_cents: answered },
          error: null,
        });

        const res = await setThreshold({
          thresholdCents,
          reason: " Board set a new review level ",
        });

        expect(res.status).toBe(200);
        expect(rpc).toHaveBeenCalledWith("set_large_gift_threshold", {
          p_tenant_id: TENANT,
          p_threshold_cents: thresholdCents,
          p_reason: "Board set a new review level",
        });
        const answer = largeGiftThresholdAnswerSchema.parse(await bodyOf(res));
        expect(answer.result).toEqual({ largeGiftThresholdCents: answered });
        expect(h.serviceKeyUsed).not.toHaveBeenCalled();
      },
    );

    it.each([
      ["finance staff without contributions.manage_settings", "finance"],
      ["development staff", "development"],
    ] as const)(
      "refuses %s before reaching the database",
      async (_, staffRole) => {
        h.auth.mockResolvedValue(makeAuth(staffRole, false));

        const res = await setThreshold({
          thresholdCents: 100_000,
          reason: "Board set a new review level",
        });

        expect(res.status).toBe(403);
        expect(rpc).not.toHaveBeenCalled();
      },
    );

    it.each([
      ["zero", { thresholdCents: 0, reason: "Valid reason" }],
      ["a negative amount", { thresholdCents: -100, reason: "Valid reason" }],
      [
        "a fraction of a cent",
        { thresholdCents: 10.5, reason: "Valid reason" },
      ],
      ["text", { thresholdCents: "1000", reason: "Valid reason" }],
      [
        "an amount beyond a safe integer",
        { thresholdCents: Number.MAX_SAFE_INTEGER + 2, reason: "Valid reason" },
      ],
      ["a missing threshold", { reason: "Valid reason" }],
      ["a short reason", { thresholdCents: 1000, reason: "no" }],
      ["a missing reason", { thresholdCents: 1000 }],
    ])("answers 400 for %s without calling the database", async (_, body) => {
      h.auth.mockResolvedValue(makeAuth("finance", true));
      const res = await setThreshold(body);
      expect(res.status).toBe(400);
      expect(rpc).not.toHaveBeenCalled();
    });

    it.each([
      [
        { code: "22023", message: "large_gift_threshold_invalid" },
        400,
        "The large-gift threshold must be a positive number of cents, or none.",
      ],
      [
        { code: "22023", message: "large_gift_threshold_reason_invalid" },
        400,
        "A reason of 3 to 500 characters is required.",
      ],
      [
        {
          code: "42501",
          message:
            "tenant_guard: the caller no longer holds the authority this command requires",
        },
        403,
        "Changing the large-gift threshold needs an assignment that can manage contribution settings.",
      ],
      [
        { code: "40001", message: "could not serialize access" },
        409,
        "The setting changed at the same time. Reload and try again.",
      ],
    ])(
      "maps database refusal %o to a fixed message",
      async (refusal, status, message) => {
        h.auth.mockResolvedValue(makeAuth("finance", true));
        rpc.mockResolvedValueOnce({ data: null, error: refusal });

        const res = await setThreshold({
          thresholdCents: 100_000,
          reason: "Board set a new review level",
        });

        expect(res.status).toBe(status);
        const body = await bodyOf(res);
        expect(body.error).toBe(message);
        expect(JSON.stringify(body)).not.toContain(refusal.message);
      },
    );

    it("answers a non-leaking 500 for an unexpected database error", async () => {
      h.auth.mockResolvedValue(makeAuth("finance", true));
      rpc.mockResolvedValueOnce({
        data: null,
        error: { code: "XX000", message: RAW_DATABASE_TEXT },
      });

      const res = await setThreshold({
        thresholdCents: 100_000,
        reason: "Board set a new review level",
      });

      expect(res.status).toBe(500);
      const body = await bodyOf(res);
      expect(body.error).toBe("Failed to update the large-gift threshold.");
      expect(JSON.stringify(body)).not.toContain(RAW_DATABASE_TEXT);
      expect(h.captureError).toHaveBeenCalledOnce();
    });

    it("answers a non-leaking 500 when a database error carries no SQLSTATE code on hold or threshold commands", async () => {
      h.auth.mockResolvedValue(makeAuth("finance", true));
      rpc.mockResolvedValueOnce({
        data: null,
        error: { message: RAW_DATABASE_TEXT },
      });

      const holdRes = await resolveHold({
        holdId: HOLD,
        reason: "Confirmed the large gift",
      });

      expect(holdRes.status).toBe(500);
      expect(JSON.stringify(await bodyOf(holdRes))).not.toContain(
        RAW_DATABASE_TEXT,
      );

      rpc.mockResolvedValueOnce({
        data: null,
        error: { message: RAW_DATABASE_TEXT },
      });

      const thresholdRes = await setThreshold({
        thresholdCents: null,
        reason: "Board cleared the review threshold",
      });

      expect(thresholdRes.status).toBe(500);
      expect(JSON.stringify(await bodyOf(thresholdRes))).not.toContain(
        RAW_DATABASE_TEXT,
      );
    });
  });
});
