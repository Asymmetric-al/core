import { describe, expect, it } from "vitest";

import {
  DONATION_ID,
  freshState,
  stub,
  TENANT_ID,
} from "./contribution-receipt-stub";
import { loadContributionDetailFromSupabase } from "../../../../../packages/api/src/admin/contribution-operations/operations";

describe("contribution detail labels", () => {
  it("Mission Control's staff detail names each line's worker from their own record, by alias when restricted or high risk, never from a login", async () => {
    const detail = await loadContributionDetailFromSupabase({
      supabaseAdmin: stub(freshState(true)),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    expect(
      detail.designations.lines.map((line) => line.missionaryName),
    ).toEqual(["Cedar", "Party Vale", "Name withheld", "Name withheld"]);
  });
});
