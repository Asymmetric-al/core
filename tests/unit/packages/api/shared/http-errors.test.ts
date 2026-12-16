import { ScopeRefusedError } from "@asym/auth/context";
import { SCOPE_REFUSED_HEADER } from "@asym/database/request-scope-headers";
import {
  WORKER_RECORD_CHANGED,
  WORKER_RECORD_CHANGED_MESSAGE,
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
} from "@asym/database/worker-record-state";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  ApiHttpError,
  ApiOperatorRefusal,
  ApiResponseContractError,
  logApiError,
  reportOperationFailure,
  toApiHttpError,
  toErrorResponse,
  WORKER_RECORD_CHANGED_HINT,
  WORKER_RECORD_NOT_SET_UP_HINT,
} from "../../../../../packages/api/src/shared/http-errors";

const mocks = vi.hoisted(() => ({
  captureError:
    vi.fn<typeof import("@asym/lib/monitoring/sentry").captureError>(),
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({
  captureError: mocks.captureError,
}));

describe("toErrorResponse and toApiHttpError database error sanitization (AL-2671)", () => {
  beforeEach(() => {
    mocks.captureError.mockReset();
  });

  it.each([
    {
      label: "foreign key violation (23503)",
      error: {
        code: "23503",
        message:
          'insert or update on table "donations" violates foreign key constraint "donations_donor_id_fkey"',
        details:
          'Key (donor_id)=(00000000-0000-4000-8000-000000000099) is not present in table "donors".',
        hint: "Verify donor reference",
      },
      expectedStatus: 409,
      expectedMessage: "Conflict with an existing record.",
      forbiddenSubstrings: [
        "donations",
        "donations_donor_id_fkey",
        "foreign key",
        "00000000-0000-4000-8000-000000000099",
        "donors",
      ],
    },
    {
      label: "unique violation (23505)",
      error: {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "profiles_email_key"',
        details: "Key (email)=(secret@example.test) already exists.",
        hint: "Use another email",
      },
      expectedStatus: 409,
      expectedMessage: "Conflict with an existing record.",
      forbiddenSubstrings: [
        "duplicate key",
        "profiles_email_key",
        "secret@example.test",
        "Key (email)",
      ],
    },
    {
      label: "insufficient privilege / RLS violation (42501)",
      error: {
        code: "42501",
        message: 'new row violates row-level security policy for table "posts"',
        details: "Failing row contains (tenant-secret-123).",
        hint: "Check tenant policy",
      },
      expectedStatus: 403,
      expectedMessage: "You do not have permission to perform this action.",
      forbiddenSubstrings: [
        "row-level security",
        "posts",
        "tenant-secret-123",
        "new row violates",
      ],
    },
    {
      label: "PostgREST single-row error (PGRST116)",
      error: {
        code: "PGRST116",
        message: "JSON object requested, multiple (or no) rows returned",
        details: "The result contains 0 rows",
        hint: null,
      },
      expectedStatus: 404,
      expectedMessage: "Record not found.",
      forbiddenSubstrings: [
        "JSON object requested",
        "multiple (or no) rows",
        "0 rows",
      ],
    },
    {
      label: "invalid text representation (22P02)",
      error: {
        code: "22P02",
        message: 'invalid input syntax for type uuid: "bad-uuid-secret"',
        details: "invalid uuid input",
        hint: null,
      },
      expectedStatus: 400,
      expectedMessage: "Invalid request.",
      forbiddenSubstrings: ["invalid input syntax", "uuid", "bad-uuid-secret"],
    },
    {
      label: "unmapped database server error (500)",
      error: {
        code: "42P01",
        message: 'relation "internal_audit_ledger" does not exist',
        details: "schema public lookup failed",
      },
      expectedStatus: 500,
      expectedMessage: "Internal error",
      forbiddenSubstrings: [
        "internal_audit_ledger",
        "does not exist",
        "schema public",
      ],
    },
  ])(
    "never leaks raw PostgreSQL or PostgREST text for $label",
    async ({ error, expectedStatus, expectedMessage, forbiddenSubstrings }) => {
      const response = toErrorResponse(error, "Fallback message", "req-db-1");
      expect(response.status).toBe(expectedStatus);
      const rawText = await response.text();

      for (const forbidden of forbiddenSubstrings) {
        expect(rawText).not.toContain(forbidden);
      }

      expect(JSON.parse(rawText)).toEqual({
        error: expectedMessage,
        requestId: "req-db-1",
      });
    },
  );

  it("never leaks raw Error.message when an Error instance carries a mapped database code or HTTP status", async () => {
    const pgErrorInstance = Object.assign(
      new Error(
        'duplicate key value violates unique constraint "memberships_tenant_user_key"',
      ),
      {
        code: "23505",
        details: "Key (email)=(private@example.test) already exists.",
      },
    );

    const conflictResponse = toErrorResponse(pgErrorInstance);
    expect(conflictResponse.status).toBe(409);
    const conflictBody = await conflictResponse.text();
    expect(conflictBody).not.toContain("memberships_tenant_user_key");
    expect(conflictBody).not.toContain("private@example.test");
    expect(JSON.parse(conflictBody)).toEqual({
      error: "Conflict with an existing record.",
    });

    const statusOnlyError = Object.assign(
      new Error(
        'Could not find the "secret_column" column of "profiles" in the schema cache',
      ),
      { status: 400, code: "PGRST204" },
    );

    const badRequestResponse = toErrorResponse(statusOnlyError);
    expect(badRequestResponse.status).toBe(400);
    const badRequestBody = await badRequestResponse.text();
    expect(badRequestBody).not.toContain("secret_column");
    expect(badRequestBody).not.toContain("schema cache");
    expect(JSON.parse(badRequestBody)).toEqual({
      error: "Invalid request.",
    });
  });

  it("never echoes raw database text even when a caller forwards error.message as fallbackMessage", async () => {
    const rlsError = {
      code: "42501",
      message: 'new row violates row-level security policy for table "donors"',
    };

    const response = toErrorResponse(rlsError, rlsError.message);
    expect(response.status).toBe(403);
    const body: unknown = await response.json();
    expect(body).toEqual({
      error: "You do not have permission to perform this action.",
    });

    const raw409 = {
      status: 409,
      message:
        'duplicate key value violates unique constraint "funds_tenant_name_key"',
    };

    const raw409Response = toErrorResponse(raw409, raw409.message);
    expect(raw409Response.status).toBe(409);
    await expect(raw409Response.json()).resolves.toEqual({
      error: "Conflict with an existing record.",
    });

    const paddedStatusOnly = {
      status: 400,
      message: '  raw column "secret_column" violation  ',
    };

    const paddedStatusOnlyResponse = toErrorResponse(
      paddedStatusOnly,
      'raw column "secret_column" violation',
    );

    expect(paddedStatusOnlyResponse.status).toBe(400);
    await expect(paddedStatusOnlyResponse.json()).resolves.toEqual({
      error: "Invalid request.",
    });
  });

  it("does not treat a database error whose message mentions Forbidden as a plain auth refusal", async () => {
    const dbError = Object.assign(
      new Error(
        'Forbidden: new row violates row-level security policy for table "secret_ledger"',
      ),
      { code: "42501" },
    );

    const response = toErrorResponse(dbError);
    expect(response.status).toBe(403);
    const body: unknown = await response.json();
    expect(body).toEqual({
      error: "You do not have permission to perform this action.",
    });
  });

  it("maps wrapped database errors on error.cause without leaking inner database text", async () => {
    const wrapped = new Error("query wrapper failed", {
      cause: {
        code: "23503",
        message:
          'update or delete on table "users" violates foreign key constraint "account_links_user_id_fkey"',
      },
    });

    const response = toErrorResponse(wrapped);
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(text).not.toContain("account_links_user_id_fkey");
    expect(text).not.toContain("query wrapper failed");
    expect(JSON.parse(text)).toEqual({
      error: "Conflict with an existing record.",
    });
  });

  it("preserves explicit intentional product errors, Zod validation, scope refusal, session outage, and workspace refusals", async () => {
    const apiErrRes = toErrorResponse(
      new ApiHttpError(
        409,
        "A pending invitation already exists.",
        undefined,
        "INVITE_EXISTS",
      ),
    );

    expect(apiErrRes.status).toBe(409);
    await expect(apiErrRes.json()).resolves.toEqual({
      error: "A pending invitation already exists.",
      code: "INVITE_EXISTS",
    });

    const operatorRefusalRes = toErrorResponse(
      new ApiOperatorRefusal(503, "Platform operator verification is paused."),
    );

    expect(operatorRefusalRes.status).toBe(503);
    await expect(operatorRefusalRes.json()).resolves.toEqual({
      error: "Platform operator verification is paused.",
    });

    const contractErrRes = toErrorResponse(
      new ApiResponseContractError(
        500,
        "Response schema contract check failed.",
      ),
    );

    expect(contractErrRes.status).toBe(500);
    await expect(contractErrRes.json()).resolves.toEqual({
      error: "Response schema contract check failed.",
    });

    const scopeRes = toErrorResponse(new ScopeRefusedError("tenant_mismatch"));
    expect(scopeRes.status).toBe(401);
    expect(scopeRes.headers.get(SCOPE_REFUSED_HEADER)).toBe("tenant_mismatch");
    await expect(scopeRes.json()).resolves.toEqual({ error: "Unauthorized" });

    const parsed = z
      .object({ email: z.string().email("Enter a valid email address.") })
      .safeParse({ email: "bad" });

    expect(parsed.success).toBe(false);
    const zodRes = toErrorResponse(parsed.success ? null : parsed.error);
    expect(zodRes.status).toBe(400);
    await expect(zodRes.json()).resolves.toEqual({
      error: "Enter a valid email address.",
    });

    const outageError = new Error("upstream auth timeout");
    outageError.name = "SessionUnavailableError";
    const outageRes = toErrorResponse(outageError);
    expect(outageRes.status).toBe(503);
    await expect(outageRes.json()).resolves.toEqual({
      error: "Session verification is unavailable.",
      code: "SESSION_UNAVAILABLE",
    });

    const notSetUpRes = toErrorResponse({
      code: "42501",
      hint: WORKER_RECORD_NOT_SET_UP_HINT,
      message: "raw worker hint detail",
    });

    expect(notSetUpRes.status).toBe(409);
    await expect(notSetUpRes.json()).resolves.toEqual({
      error: WORKER_RECORD_NOT_SET_UP_MESSAGE,
      code: WORKER_RECORD_NOT_SET_UP,
    });

    const changedRes = toErrorResponse({
      code: "42501",
      hint: WORKER_RECORD_CHANGED_HINT,
      message: "raw worker changed detail",
    });

    expect(changedRes.status).toBe(409);
    await expect(changedRes.json()).resolves.toEqual({
      error: WORKER_RECORD_CHANGED_MESSAGE,
      code: WORKER_RECORD_CHANGED,
    });

    const capabilityRes = toErrorResponse(
      new Error("Forbidden: requires admin.dashboard.access"),
    );

    expect(capabilityRes.status).toBe(403);
    await expect(capabilityRes.json()).resolves.toEqual({
      error: "Forbidden: requires admin.dashboard.access",
    });

    const unauthRes = toErrorResponse(new Error("Unauthorized"));
    expect(unauthRes.status).toBe(401);
    await expect(unauthRes.json()).resolves.toEqual({ error: "Unauthorized" });

    const normalized500 = toApiHttpError(
      new Error('relation "secret_table" does not exist'),
    );

    expect(normalized500.status).toBe(500);
    expect(normalized500.message).toBe("Internal error");
  });
});

describe("logApiError and reportOperationFailure structured log sanitization (AL-2671)", () => {
  beforeEach(() => {
    mocks.captureError.mockReset();
  });

  it("logApiError logs only operation, safe error name, and validated error code without PostgreSQL details or raw error objects", () => {
    const consoleSpy = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      logApiError("admin.members.role", {
        code: "23505",
        message:
          'duplicate key value violates unique constraint "profiles_email_key"',
        details: "Key (email)=(secret@example.test) already exists.",
        hint: "Email must be unique on table public.profiles",
      });

      expect(consoleSpy).toHaveBeenCalledOnce();
      expect(consoleSpy).toHaveBeenCalledWith(
        "[admin.members.role] Request failed",
        {
          operation: "admin.members.role",
          name: "Error",
          code: "23505",
        },
      );
      const serialized = JSON.stringify(consoleSpy.mock.calls);
      expect(serialized).not.toContain("secret@example.test");
      expect(serialized).not.toContain("profiles_email_key");
      expect(serialized).not.toContain("Key (email)");
      expect(serialized).not.toContain("public.profiles");

      consoleSpy.mockClear();

      const customErr = Object.assign(new TypeError("raw leak"), {
        code: "unsafe-code-secret@example.test",
        details: "Key (token)=(super-secret-value) already exists.",
      });

      logApiError("posts.comments.read", customErr);
      expect(consoleSpy).toHaveBeenCalledWith(
        "[posts.comments.read] Request failed",
        {
          operation: "posts.comments.read",
          name: "TypeError",
          code: null,
        },
      );
      expect(JSON.stringify(consoleSpy.mock.calls)).not.toContain(
        "super-secret-value",
      );
      expect(JSON.stringify(consoleSpy.mock.calls)).not.toContain("raw leak");
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it("logApiError preserves validated database error codes through toApiHttpError and Error.cause without logging raw details", () => {
    const consoleSpy = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      const normalized = toApiHttpError(
        {
          code: "42P01",
          message: 'relation "secret_table" does not exist',
          details: "Key (email)=(secret@example.test) leaked",
        },
        "Failed to load donor portal",
      );

      logApiError("donor.portal.read", normalized);

      expect(consoleSpy).toHaveBeenCalledWith(
        "[donor.portal.read] Request failed",
        {
          operation: "donor.portal.read",
          name: "ApiHttpError",
          code: "42P01",
        },
      );
      const normalizedLogged = JSON.stringify(consoleSpy.mock.calls);
      expect(normalizedLogged).not.toContain("secret_table");
      expect(normalizedLogged).not.toContain("secret@example.test");
      expect(normalizedLogged).not.toContain("does not exist");

      consoleSpy.mockClear();

      const wrapped = new Error("Failed to resolve donor context", {
        cause: {
          code: "42P01",
          message: 'relation "secret_donors" does not exist',
          details: "secret-cause-detail",
        },
      });

      logApiError("feed-preferences.get", wrapped);

      expect(consoleSpy).toHaveBeenCalledWith(
        "[feed-preferences.get] Request failed",
        {
          operation: "feed-preferences.get",
          name: "Error",
          code: "42P01",
        },
      );
      const wrappedLogged = JSON.stringify(consoleSpy.mock.calls);
      expect(wrappedLogged).not.toContain("secret_donors");
      expect(wrappedLogged).not.toContain("secret-cause-detail");
      expect(wrappedLogged).not.toContain("Failed to resolve donor context");
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it("reportOperationFailure never emits PostgreSQL details, constraint names, or PII to console or Sentry", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      const dbErr = Object.assign(
        new Error(
          'duplicate key value violates unique constraint "profiles_email_key"',
        ),
        {
          code: "23505",
          details: "Key (email)=(secret@example.test) already exists.",
          hint: 'Check constraint "profiles_email_key"',
        },
      );

      await reportOperationFailure("withOperation", dbErr, "req-log-1", 500);

      const serialized = JSON.stringify([
        ...consoleSpy.mock.calls,
        ...mocks.captureError.mock.calls.map(([err, ctx, tags]) => ({
          name: err instanceof Error ? err.name : null,
          message: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : null,
          ctx,
          tags,
        })),
      ]);

      expect(serialized).not.toContain("secret@example.test");
      expect(serialized).not.toContain("profiles_email_key");
      expect(serialized).not.toContain("Key (email)");
      expect(serialized).not.toContain("duplicate key");
      expect(consoleSpy).toHaveBeenCalledWith(
        "[withOperation] Request failed",
        expect.objectContaining({
          requestId: "req-log-1",
          status: 500,
          name: "Error",
          code: "23505",
        }),
      );
    } finally {
      consoleSpy.mockRestore();
    }
  });
});
