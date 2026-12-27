import { describe, expect, it } from "vitest";

import { buildMissionaryDonorRows } from "../../../../../packages/api/src/missionary-portal/donors";

function timelineEntry(stored: {
  status?: string | null;
  gift_type?: string | null;
}) {
  const [partner] = buildMissionaryDonorRows({
    workerId: "worker",
    monthlyDonorIds: [],
    donors: [
      {
        id: "partner",
        ministry_assignment_id: "worker",
        frequency: null,
        giving_preferences: { defaultAnonymousToRecipient: false },
        named_to_worker: true,
        donor_is_restricted_party: false,
      },
    ],
    activities: [
      {
        id: "entry",
        donor_id: "partner",
        type: "gift",
        date: "2026-11-01",
        created_at: "2026-11-01",
        title: "Gift",
        ...stored,
      },
    ],
    pledges: [],
  });

  return partner?.activities[0];
}

describe("the wording of a gift on a partner's timeline", () => {
  it.each([
    ["done", "Completed"],
    ["completed", "Completed"],
    ["PENDING", "Pending"],
    ["failed", "Failed"],
    ["", undefined],
    [null, undefined],
  ])("says the stored status %j as %j", (status, words) => {
    expect(timelineEntry({ status })?.status).toBe(words);
  });

  it.each([
    ["online", "Online"],
    ["CHECK", "Check"],
    ["cash", "Cash"],
    ["bank_transfer", "Bank Transfer"],
    ["stock", "Stock"],
    ["in_kind", "In-Kind"],
    ["unknown", undefined],
    ["", undefined],
    [null, undefined],
  ])("says the stored gift type %j as %j", (giftType, words) => {
    expect(timelineEntry({ gift_type: giftType })?.gift_type).toBe(words);
  });
});
