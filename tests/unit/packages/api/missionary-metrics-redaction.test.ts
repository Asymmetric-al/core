import { describe, expect, it } from "vitest";

import { redactAnonymousGiftDonors } from "../../../../packages/api/src/missionaries/metrics";

const gift = (id: string, donorId: string | null) => ({
  id,
  amount: 5000,
  donor_id: donorId,
});

describe("missionary metrics gift redaction", () => {
  it("keeps the donor id only when the partner reader names the donor to the worker (AL-2671 lane A4 fix round, N2)", () => {
    const rows = redactAnonymousGiftDonors(
      [gift("g1", "named"), gift("g2", "anonymous"), gift("g3", "unset")],
      [
        {
          id: "named",
          named_to_worker: true,
          giving_preferences: null,
          donor_is_restricted_party: false,
        },
        {
          id: "anonymous",
          named_to_worker: false,
          giving_preferences: { defaultAnonymousToRecipient: false },
          donor_is_restricted_party: false,
        },
        {
          id: "unset",
          giving_preferences: { defaultAnonymousToRecipient: false },
          donor_is_restricted_party: false,
        },
      ],
    );

    expect(rows.map((row) => row.donor_id)).toEqual(["named", null, null]);
  });

  it("fails closed when the donor's preferences can't be found", () => {
    const rows = redactAnonymousGiftDonors([gift("g1", "missing")], []);
    expect(rows[0]?.donor_id).toBeNull();
  });

  it("leaves gifts without a donor as they are", () => {
    const rows = redactAnonymousGiftDonors([gift("g1", null)], []);
    expect(rows).toEqual([gift("g1", null)]);
  });
});
