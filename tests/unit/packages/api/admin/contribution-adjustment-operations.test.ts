import { describe, expect, it } from "vitest";

import { isStaleContributionErrorMessage } from "../../../../../packages/api/src/admin/contribution-operations/catalog";

describe("contribution operations", () => {
  it("distinguishes stale saves from unrelated errors", () => {
    expect(
      isStaleContributionErrorMessage(
        "This gift changed since you loaded it. Reload the latest detail, review the changes, and submit the action again.",
      ),
    ).toBe(true);
    expect(isStaleContributionErrorMessage("Unknown fund.")).toBe(false);
  });
});
