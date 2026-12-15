import { describe, expect, it } from "vitest";

import { ApiHttpError, toErrorResponse } from "../../src/shared/http-errors";

describe("session refusal response headers", () => {
  it.each([
    [new Error("Unauthorized"), 401, "Unauthorized"],
    [new Error("Forbidden"), 403, "Forbidden"],
  ] as const)(
    "protects %s while retaining the error and request ID",
    async (failure, status, message) => {
      const response = toErrorResponse(failure, undefined, "request-1");
      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toEqual({
        error: message,
        requestId: "request-1",
      });
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("pragma")).toBe("no-cache");
      expect(response.headers.get("expires")).toBe("0");
    },
  );

  it("retains explicit refusal headers and code alongside the session policy", async () => {
    const response = toErrorResponse(
      new ApiHttpError(
        401,
        "Unauthorized",
        { "x-asym-scope-refused": "generation_mismatch" },
        "SCOPE_REFUSED",
      ),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: "Unauthorized",
      code: "SCOPE_REFUSED",
    });
    expect(response.headers.get("x-asym-scope-refused")).toBe(
      "generation_mismatch",
    );
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("keeps an explicit cache policy from making a refusal storable", () => {
    const response = toErrorResponse(
      new ApiHttpError(403, "Forbidden", {
        "cache-control": "public, max-age=60",
      }),
    );

    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("retains an error's stricter cache policy and cookie", () => {
    const response = toErrorResponse(
      new ApiHttpError(403, "Forbidden", {
        "cache-control": "private, no-store, no-transform",
        "set-cookie": "preference=; Max-Age=0; Path=/",
      }),
    );

    expect(response.headers.get("cache-control")).toBe(
      "private, no-store, no-transform",
    );
    expect(response.headers.get("set-cookie")).toBe(
      "preference=; Max-Age=0; Path=/",
    );
    expect(response.headers.get("expires")).toBe("0");
  });

  it("preserves the supplied headers on other errors", () => {
    const response = toErrorResponse(
      new ApiHttpError(429, "Later", { "Retry-After": "12" }),
    );

    expect(response.headers.get("retry-after")).toBe("12");
    expect(response.headers.has("cache-control")).toBe(false);
  });
});
