import { describe, expect, it } from "vitest";

import { loadGiftHolds } from "../../../../../packages/api/src/shared/line-based-gifts";

function holdsClient(rows: Array<Record<string, unknown>>) {
  const query = {
    select: () => query,
    eq: () => query,
    order: async () => ({ data: rows, error: null }),
  };
  return { from: () => query };
}

const hold = (id: string, reason: string) => ({
  id,
  reason,
  created_at: "2026-12-03T09:00:00.000Z",
  resolved_at: null,
  resolution_reason: null,
});

describe("AL-2681 WP8b PR 3, P1 (c): a gift hold carries the words staff see", () => {
  it("a hold for a failed automatic post reads as a person's task; a reason with no words yet, or a name an object inherits, carries no label", async () => {
    const holds = await loadGiftHolds(
      holdsClient([
        hold("h1", "auto_post_failed"),
        hold("h2", "large_gift"),
        hold("h3", "constructor"),
      ]),
      "tenant-a",
      "gift-a",
    );

    expect(holds.map((h) => [h.reason, h.label])).toEqual([
      [
        "auto_post_failed",
        "Automatic posting failed. Review and post by hand.",
      ],
      ["large_gift", null],
      ["constructor", null],
    ]);
  });

  it("AL-2681 E1-3: a hold for missing donor legal name carries clear words for staff", async () => {
    const holds = await loadGiftHolds(
      holdsClient([hold("h4", "donor_legal_name_missing")]),
      "tenant-a",
      "gift-a",
    );
    expect(holds[0]?.label).toBe(
      "Donor legal name is missing. Add the donor's legal name before posting.",
    );
  });
});
