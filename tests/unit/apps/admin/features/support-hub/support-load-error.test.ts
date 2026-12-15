import { describe, expect, it } from "vitest";

import {
  isSupportQueryValidationError,
  shouldRethrowSupportLoadError,
} from "../../../../../../apps/admin/features/support-hub/components/workspace/support-load-error";

describe("support load errors", () => {
  it("reads a query validation status from any thrown object", () => {
    expect(isSupportQueryValidationError({ status: 400 })).toBe(true);
    expect(isSupportQueryValidationError({ status: 422 })).toBe(true);
    expect(isSupportQueryValidationError({ status: "422" })).toBe(false);
    expect(isSupportQueryValidationError({ status: 500 })).toBe(false);
    expect(isSupportQueryValidationError(null)).toBe(false);
    expect(isSupportQueryValidationError("400")).toBe(false);
  });

  it("rethrows Next.js control flow and client refusals, not outages", () => {
    expect(
      shouldRethrowSupportLoadError({ digest: "NEXT_REDIRECT;push" }),
    ).toBe(true);
    expect(
      shouldRethrowSupportLoadError({ digest: "HANGING_PROMISE_REJECTION" }),
    ).toBe(true);
    expect(shouldRethrowSupportLoadError({ digest: "DYNAMIC_SERVER" })).toBe(
      false,
    );
    expect(shouldRethrowSupportLoadError({ digest: 7, status: 404 })).toBe(
      true,
    );
    expect(shouldRethrowSupportLoadError({ status: "404" })).toBe(false);
    expect(shouldRethrowSupportLoadError({ status: 500 })).toBe(false);
    expect(shouldRethrowSupportLoadError(undefined)).toBe(false);
    expect(shouldRethrowSupportLoadError("Unauthorized")).toBe(false);
  });

  it("rethrows a refused scope or an unauthorized error by its name or words", () => {
    expect(
      shouldRethrowSupportLoadError(
        Object.assign(new Error("No access"), { name: "ScopeRefusedError" }),
      ),
    ).toBe(true);
    expect(
      shouldRethrowSupportLoadError(new Error("401 Unauthorized request")),
    ).toBe(true);
    expect(shouldRethrowSupportLoadError(new Error("Forbidden"))).toBe(true);
    expect(shouldRethrowSupportLoadError(new Error("Gateway timeout"))).toBe(
      false,
    );
  });
});
