import { describe, expect, it } from "vitest";

import { buildMissionaryDonorRows } from "../../../../../packages/api/src/missionary-portal/donors";

function partnerWithFrequency(frequency: string | null) {
  const [partner] = buildMissionaryDonorRows({
    workerId: "worker",
    monthlyDonorIds: [],
    donors: [
      {
        id: "partner",
        ministry_assignment_id: "worker",
        frequency,
        giving_preferences: { defaultAnonymousToRecipient: false },
        named_to_worker: true,
        donor_is_restricted_party: false,
      },
    ],
    activities: [],
    pledges: [
      {
        id: "pledge",
        donor_id: "partner",
        amount: 1000,
        currency: "USD",
        frequency,
        created_at: "2026-11-01",
        total_paid: 0,
        total_expected: 1000,
      },
    ],
  });

  return partner;
}

describe("missionary partner giving frequency", () => {
  it("leaves a blank stored frequency blank instead of naming one", () => {
    const partner = partnerWithFrequency("");

    expect(partner?.frequency).toBe("");
    expect(partner?.recurring_donations[0]?.frequency).toBe("");
  });

  it("leaves a missing frequency blank for the partner, who never said one-time, and reads the commitment as monthly (FR-99)", () => {
    const partner = partnerWithFrequency(null);

    expect(partner?.frequency).toBe("");
    expect(partner?.recurring_donations[0]?.frequency).toBe("Monthly");
  });

  it("names a stored frequency whatever its letter case", () => {
    const partner = partnerWithFrequency("ANNUAL");

    expect(partner?.frequency).toBe("Annually");
    expect(partner?.recurring_donations[0]?.frequency).toBe("Annually");
  });
});
