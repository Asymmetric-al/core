import type { JsonObject } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { assert, describe, expect, it } from "vitest";

import { loadDesignationSetData } from "../../../../../packages/api/src/admin/contribution-operations/operations";
import { deriveFundType } from "../../../../../packages/api/src/admin/contribution-shared/designation-set";
import { resolveSharedFundDisplayName } from "../../../../../packages/api/src/admin/contribution-shared/row-contract";

type Rows = Record<string, JsonObject[]>;

function fakeAdmin(rows: Rows) {
  const selects: Record<string, string> = {};

  const client = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.slice("/rest/v1/".length);
    const columns = searchParams.get("select");

    if (columns !== null) {
      selects[table] = columns;
    }

    return Response.json(rows[table] ?? []);
  });

  return { selects, client };
}

describe("AL-2681 WP8a part 2 rest, PR 1, issue 2776: the contribution detail's fund metadata carries funds.system_purpose", () => {
  it("selects system_purpose and maps it, so the fee-cover fund is named as the list names it", async () => {
    const admin = fakeAdmin({
      staged_gift_allocations: [
        {
          id: "a1",
          amount: 300,
          fund_id: "5d1b0a47-4b2f-4b4a-9c39-2f6f2b7a9e10",
          missionary_id: null,
          memo: null,
        },
      ],
      funds: [
        {
          id: "5d1b0a47-4b2f-4b4a-9c39-2f6f2b7a9e10",
          name: "Processing",
          missionary_id: null,
          goal_amount: null,
          start_date: null,
          end_date: null,
          system_purpose: "fee_cover",
        },
      ],
    });

    const data = await loadDesignationSetData({
      supabaseAdmin: admin.client,
      tenantId: "t1",
      stagedGiftId: "7e0c0a51-9f3c-4a1d-8a52-5f0b7f2a8c11",
      donationFundId: null,
      extraFundIds: [],
      extraMissionaryIds: [],
    });

    expect(admin.selects.funds).toContain("system_purpose");
    expect(data.funds).toEqual([
      expect.objectContaining({
        id: "5d1b0a47-4b2f-4b4a-9c39-2f6f2b7a9e10",
        system_purpose: "fee_cover",
      }),
    ]);
    const [feeCoverFund] = data.funds;
    assert.isDefined(feeCoverFund);
    expect(resolveSharedFundDisplayName(feeCoverFund)).toBe(
      "Processing Fee Fund",
    );
  });
});

describe("AL-2681 WP8d PR 1, T2: the contribution detail's fund metadata carries funds.fund_kind", () => {
  it("selects fund_kind and maps it, so a dateless campaign fund is labelled a campaign, not general", async () => {
    const fundId = "8c2f4d61-3b7a-4e0f-9a15-6d2e8b1c4f70";

    const admin = fakeAdmin({
      funds: [
        {
          id: fundId,
          name: "Spring appeal",
          missionary_id: null,
          goal_amount: 0,
          start_date: null,
          end_date: null,
          system_purpose: null,
          fund_kind: "campaign",
        },
      ],
    });

    const data = await loadDesignationSetData({
      supabaseAdmin: admin.client,
      tenantId: "t1",
      stagedGiftId: null,
      donationFundId: fundId,
      extraFundIds: [],
      extraMissionaryIds: [],
    });

    expect(admin.selects.funds).toContain("fund_kind");
    expect(data.funds).toEqual([
      expect.objectContaining({ id: fundId, fund_kind: "campaign" }),
    ]);
    const [campaignFund] = data.funds;
    assert.isDefined(campaignFund);
    expect(deriveFundType(campaignFund)).toBe("campaign");
  });
});

describe("the contribution detail's fund metadata carries funds.restriction_class (FR-69)", () => {
  it("selects restriction_class and maps it, so a purpose-restricted fund is not typed as general", async () => {
    const fundId = "2f7be0b9-64f3-4c0e-8d3a-0f1a5a6f9b21";

    const admin = fakeAdmin({
      funds: [
        {
          id: fundId,
          name: "Building Fund",
          missionary_id: null,
          goal_amount: null,
          start_date: null,
          end_date: null,
          system_purpose: null,
          fund_kind: "organization",
          restriction_class: "purpose_restricted",
        },
      ],
    });

    const data = await loadDesignationSetData({
      supabaseAdmin: admin.client,
      tenantId: "t1",
      stagedGiftId: null,
      donationFundId: fundId,
      extraFundIds: [],
      extraMissionaryIds: [],
    });

    expect(admin.selects.funds).toContain("restriction_class");
    expect(data.funds).toEqual([
      expect.objectContaining({
        id: fundId,
        restriction_class: "purpose_restricted",
      }),
    ]);
  });
});
