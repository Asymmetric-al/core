import { describe, expect, it } from "vitest";

import { readContributionBatchResponse } from "../../../../../apps/admin/app/(app)/contributions/batch-continuation";
import {
  CONTRIBUTION_COLUMN_SIZES,
  CONTRIBUTION_DEFAULT_COLUMNS_WIDTH,
  getVisibleContributionColumnsWidth,
} from "../../../../../apps/admin/app/(app)/contributions/columns";
import {
  boneyardContributionsFixture,
  formatPaymentMethod,
} from "../../../../../apps/admin/app/(app)/contributions/data";
import { matchesContributionSearch } from "../../../../../apps/admin/app/(app)/contributions/hub-model";
import {
  getHubSharedFilterFacetValue,
  hubSharedContributionFilterChips,
  matchesHubPaymentStatusSelection,
  matchesHubSharedFilterSelection,
} from "../../../../../apps/admin/app/(app)/contributions/shared-filters";
import { heldWriteTitle } from "../../../../../apps/admin/app/(app)/contributions/unknown-outcome-title";

describe("contributions lint repair preservation", () => {
  it("parses valid contribution batch payloads while preserving extra fields and rejecting malformed payloads", async () => {
    const validResponse = {
      ok: true,
      json: async () => ({
        batch: {
          id: "batch-1",
          status: "running",
          executionMode: "immediate",
          summary: {
            processed: 2,
            succeeded: 2,
            skipped: 0,
            failed: 0,
            followUpTasksCreated: 0,
          },
        },
        nextAction: {
          method: "POST",
          href: "/api/admin/contribution-batches/batch-1/process",
        },
      }),
    };

    const parsed = await readContributionBatchResponse(
      validResponse,
      "unknown batch outcome",
    );

    expect(parsed.batch.id).toBe("batch-1");
    expect(parsed.batch.status).toBe("running");
    expect(parsed.nextAction?.href).toBe(
      "/api/admin/contribution-batches/batch-1/process",
    );

    const invalidResponse = {
      ok: true,
      json: async () => ({ batch: { status: "running" } }),
    };

    await expect(
      readContributionBatchResponse(invalidResponse, "unknown batch outcome"),
    ).rejects.toThrow("unknown batch outcome");
  });

  it("preserves contribution search matching across strings, anonymous rows, and non-string filter inputs", () => {
    const [firstRow, secondRow] = boneyardContributionsFixture;
    expect(firstRow).toBeDefined();
    expect(secondRow).toBeDefined();

    if (!firstRow || !secondRow) {
      return;
    }

    expect(matchesContributionSearch(firstRow, "Sarah")).toBe(true);
    expect(matchesContributionSearch(firstRow, firstRow.id)).toBe(true);
    expect(matchesContributionSearch(firstRow, "")).toBe(true);
    expect(matchesContributionSearch(firstRow, null)).toBe(true);
    expect(matchesContributionSearch(firstRow, 42)).toBe(true);
    expect(matchesContributionSearch(firstRow, "nonexistent-donor")).toBe(
      false,
    );

    const anonymousRow = { ...firstRow, isAnonymous: true };
    expect(matchesContributionSearch(anonymousRow, "Sarah")).toBe(false);
    expect(matchesContributionSearch(anonymousRow, "anonymous")).toBe(true);
  });

  it("preserves shared filter facet extraction, chip options, and selection matching", () => {
    const [firstRow] = boneyardContributionsFixture;
    expect(firstRow).toBeDefined();

    if (!firstRow) {
      return;
    }

    expect(hubSharedContributionFilterChips.length).toBeGreaterThan(0);
    expect(getHubSharedFilterFacetValue(firstRow, "approval_state")).toBe(
      "none",
    );
    expect(getHubSharedFilterFacetValue(firstRow, "crm_post_state")).toBe(
      "not_required",
    );
    expect(
      getHubSharedFilterFacetValue(firstRow, "designation_issue"),
    ).toBeNull();
    expect(
      matchesHubSharedFilterSelection(firstRow, "approval_state", ["none"]),
    ).toBe(true);
    expect(
      matchesHubSharedFilterSelection(firstRow, "approval_state", "none"),
    ).toBe(true);
    expect(
      matchesHubSharedFilterSelection(firstRow, "approval_state", [123, null]),
    ).toBe(true);
    expect(matchesHubPaymentStatusSelection(firstRow, ["completed"])).toBe(
      true,
    );
    expect(matchesHubPaymentStatusSelection(firstRow, ["failed"])).toBe(false);
  });

  it("preserves column width sums, payment method formatting, and held write titles", () => {
    expect(CONTRIBUTION_DEFAULT_COLUMNS_WIDTH).toBeGreaterThan(0);

    const hiddenDonorWidth = getVisibleContributionColumnsWidth({
      donorName: false,
    });

    const allVisibleWidth = getVisibleContributionColumnsWidth({});

    expect(allVisibleWidth - hiddenDonorWidth).toBe(
      CONTRIBUTION_COLUMN_SIZES.donorName,
    );

    expect(formatPaymentMethod("Credit Card")).toBe("Credit card");
    expect(formatPaymentMethod("Bank Transfer")).toBe("Bank transfer");
    expect(formatPaymentMethod("Check")).toBe("Check");

    expect(heldWriteTitle("refund")).toBe("Refund may have been sent");
    expect(heldWriteTitle("resend_receipt")).toBe("Receipt may have been sent");
    expect(heldWriteTitle("unknown_action")).toBe("Change may have been made");
  });
});
