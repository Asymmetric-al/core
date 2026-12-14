import { describe, expect, it } from "vitest";

import {
  DONATION_ID,
  freshState,
  stub,
  TENANT_ID,
} from "./contribution-receipt-stub";
import { loadContributionDetailFromSupabase } from "../../../../../packages/api/src/admin/contribution-operations/operations";

describe("contribution detail labels", () => {
  it("Mission Control's staff detail still labels each line by the worker's profile", async () => {
    const detail = await loadContributionDetailFromSupabase({
      supabaseAdmin: stub(freshState(true)),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    expect(
      detail.designations.lines.map((line) => line.missionaryName),
    ).toEqual(["Profile Rowan", "Profile Vale", "Profile Xu", "Profile Gone"]);
  });
});
