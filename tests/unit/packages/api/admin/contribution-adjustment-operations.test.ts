import { describe, expect, it } from "vitest";

import { isStaleContributionErrorMessage } from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import * as contributionOperationsIndex from "../../../../../packages/api/src/admin/contribution-operations/index";
import * as contributionOperations from "../../../../../packages/api/src/admin/contribution-operations/operations";

describe("retired legacy contribution corrections", () => {
  it("removes applyContributionCorrection from operations and barrel exports", () => {
    expect(
      Object.hasOwn(contributionOperations, "applyContributionCorrection"),
    ).toBe(false);
    expect(
      Object.hasOwn(contributionOperationsIndex, "applyContributionCorrection"),
    ).toBe(false);
  });

  it("preserves stale-save error detection helpers for active contribution operations", () => {
    expect(
      isStaleContributionErrorMessage(
        "This gift changed since you loaded it. Reload the latest detail, review the changes, and submit the action again.",
      ),
    ).toBe(true);
    expect(isStaleContributionErrorMessage("Unknown fund.")).toBe(false);
  });
});
