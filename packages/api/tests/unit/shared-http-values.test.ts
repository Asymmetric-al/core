import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  ApiHttpError,
  ApiResponseContractError,
  ensureJsonBody,
  logApiError,
  readJsonBodyOrNull,
  respondToSessionOutage,
  toApiHttpError,
  toErrorResponse,
} from "../../src/shared/http-errors";

describe("untrusted HTTP values", () => {
  it("keeps JSON primitives, arrays, overflow and optional malformed bodies distinct", async () => {
    const request = (body: string, type = "application/json") =>
      new Request("https://example.test", {
        method: "POST",
        body,
        headers: { "content-type": type },
      });

    await expect(ensureJsonBody(request("false"))).resolves.toBe(false);
    await expect(
      ensureJsonBody(request('{"__proto__":{"flag":true},"name":"Ada"}')),
    ).resolves.toStrictEqual({ ["__proto__"]: { flag: true }, name: "Ada" });
    await expect(
      ensureJsonBody(request('[null, {"value":1e400}]')),
    ).resolves.toEqual([null, { value: Infinity }]);
    await expect(ensureJsonBody(request("{"))).rejects.toMatchObject({
      status: 400,
    });
    await expect(readJsonBodyOrNull(request("{"))).resolves.toBeNull();
    await expect(
      readJsonBodyOrNull(request("", "text/plain")),
    ).resolves.toBeNull();
    await expect(
      readJsonBodyOrNull(request("false", "text/plain")),
    ).rejects.toMatchObject({ status: 415 });
  });

  it("keeps explicit status precedence, raw-message redaction and the five-level cause boundary", () => {
    const cause = { code: "23505", message: "private" };
    const wrap = { cause: { cause: { cause: { cause: { cause } } } } };

    expect(toApiHttpError(wrap)).toMatchObject({
      status: 409,
      message: "Conflict with an existing record.",
      cause: wrap,
    });
    expect(toApiHttpError({ ...wrap, status: 403 }).status).toBe(409);
    expect(toApiHttpError({ cause: wrap }).status).toBe(500);
    expect(toApiHttpError({ status: 403, cause }).status).toBe(409);
    expect(
      toApiHttpError(
        {
          status: 422.5,
          response: { status: 429 },
          cause: { message: "hidden" },
        },
        "hidden",
      ),
    ).toMatchObject({
      status: 429,
      message: "Too many requests.",
    });
    expect(
      toApiHttpError({ code: "other", cause: { status: 404 } }).status,
    ).toBe(500);
    expect(toApiHttpError({ code: 3, cause: { status: 404 } }).status).toBe(
      404,
    );
    expect(toApiHttpError({ response: { status: "403" } }).status).toBe(500);
    expect(
      toApiHttpError(Object.assign(new Error("Forbidden"), { details: null }))
        .status,
    ).toBe(500);
    expect(
      toApiHttpError(Object.assign(new Error("Forbidden"), { code: "" }))
        .status,
    ).toBe(403);
  });

  it("keeps the first usable nested validation message", () => {
    const schema = z.union([
      z.string("Invalid input"),
      z.number("Enter a number"),
    ]);

    const result = schema.safeParse(false);

    expect(toApiHttpError(result.error)).toMatchObject({
      status: 400,
      message: "Enter a number",
    });
  });

  it("distinguishes safe failures from hidden messages and omits blank metadata", async () => {
    const generic = new ApiHttpError(500, "private", undefined, "PRIVATE");
    const contract = new ApiResponseContractError(500, "Try again");
    const refusal = new ApiResponseContractError(503, "Operator refused");

    expect(toApiHttpError(generic)).toBe(generic);
    await expect(
      toErrorResponse(generic, undefined, "").json(),
    ).resolves.toEqual({ error: "Internal error" });
    await expect(toErrorResponse(contract).json()).resolves.toEqual({
      error: "Try again",
    });
    await expect(toErrorResponse(refusal).json()).resolves.toEqual({
      error: "Operator refused",
    });
    await expect(
      toErrorResponse(new ApiHttpError(400, "Bad", undefined, "")).json(),
    ).resolves.toEqual({ error: "Bad" });

    const scope = Object.assign(new Error("No membership"), {
      name: "ScopeRefusedError",
      reason: 3,
    });

    expect(toErrorResponse(scope).headers.get("x-asym-scope-refused")).toBe(
      "refused",
    );

    const outage = Object.assign(new Error("private"), {
      name: "SessionUnavailableError",
    });

    await expect(respondToSessionOutage(outage).json()).resolves.toEqual({
      error: "Session verification is unavailable.",
      code: "SESSION_UNAVAILABLE",
    });
    expect(() => respondToSessionOutage(generic)).toThrow(generic);
  });

  it("preserves the diagnostic name, cause and optional fields for each HTTP error type", () => {
    const cause = new Error("internal");
    const headers = { "x-retry": "later" };

    for (const [Failure, name] of [
      [ApiHttpError, "ApiHttpError"],
      [ApiResponseContractError, "ApiResponseContractError"],
    ] as const) {
      const error = new Failure(503, "Unavailable", headers, "PAUSED", {
        cause,
      });

      expect(error).toBeInstanceOf(ApiHttpError);
      expect(error.name).toBe(name);
      expect(error.status).toBe(503);
      expect(error.code).toBe("PAUSED");
      expect(error.headers).toBe(headers);
      expect(error.cause).toBe(cause);
    }
  });

  it("logs a response contract failure by type without exposing the message or cause", () => {
    const log = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      const cause = new Error("private details");

      const error = new ApiResponseContractError(
        502,
        "Upload failed",
        undefined,
        undefined,
        { cause },
      );

      logApiError("upload.image", error);
      expect(log).toHaveBeenCalledExactlyOnceWith(
        "[upload.image] Request failed",
        {
          operation: "upload.image",
          name: "ApiResponseContractError",
          code: null,
        },
      );
    } finally {
      log.mockRestore();
    }
  });
});
