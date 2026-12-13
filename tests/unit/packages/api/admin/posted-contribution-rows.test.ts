import { describe, expect, it, vi } from "vitest";

import { loadSharedContributionRowInputs } from "../../../../../packages/api/src/admin/contribution-shared/row-inputs";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

const donation = {
  id: "gift",
  donor_id: "donor",
  currency: "usd",
  status: "completed",
  intake_format: "line_based",
  amount: 10_000,
  fund_id: null,
  missionary_id: null,
};
const line = {
  line_number: 1,
  fund_id: "fund",
  fund_name: "Current designation",
  missionary_id: "worker",
  worker_public_name: null,
  amount: "6500",
  is_fee_cover: false,
};
const projection = {
  donation_id: "gift",
  correction_state: "applied",
  line_count: 1,
  lines: [line],
};

function page(
  data: unknown,
  error: { message: string } | null = null,
  header = true,
) {
  const client = strictTableClient({
    contribution_corrections: [],
    contribution_correction_requests: [],
    contribution_adjustments: [],
    staged_gift_allocations: [],
    posted_gifts: [
      { tenant_id: header ? "a" : "b", donation_id: "gift", id: "posted" },
      { tenant_id: "a", donation_id: "second", id: "posted2" },
      { tenant_id: "a", donation_id: "off-page", id: "posted3" },
      { tenant_id: "b", donation_id: "foreign", id: "posted4" },
    ],
    funds: [
      { tenant_id: "a", id: "fund", name: "Old name", missionary_id: "worker" },
      { tenant_id: "b", id: "fund", name: "Foreign name" },
    ],
  });
  const rpc = vi.fn(async () => ({ data, error }));
  const input = {
    tenantId: "a",
    donations: [
      donation,
      { ...donation, id: "second" },
      { ...donation, id: "legacy", intake_format: "legacy_header" },
      { ...donation, id: "staged" },
    ],
    stagedGifts: [
      { id: "one", donation_id: "gift", status: "posted" },
      { id: "two", donation_id: "second", status: "refunded" },
      { id: "three", donation_id: "staged", status: "received" },
    ],
    readMissionaryLabels: async () => new Map([["worker", "Private name"]]),
    postedClient: { rpc },
  };
  return {
    rpc,
    load: () => loadSharedContributionRowInputs(client as never, input),
  };
}

const second = {
  ...projection,
  donation_id: "second",
  correction_state: "none",
  lines: [{ ...line, amount: 0 }],
};

describe("staff posted contribution rows", () => {
  it("loads the visible posted keys in one call, keeps zero, and respects an intentionally absent public worker name", async () => {
    const { load, rpc } = page([second, projection]);
    const result = await load();
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "staff_posted_contribution_rows",
      {
        p_tenant_id: "a",
        p_donation_ids: ["gift", "second"],
      },
    );
    expect(
      result.effectiveByDonationId.get("second")?.effective.amountCents,
    ).toBe(0);
    expect(result.designationSetByDonationId.get("gift")?.lines).toMatchObject([
      {
        fundId: "fund",
        fundName: "Current designation",
        missionaryId: "worker",
        missionaryName: null,
        amountCents: 6500,
      },
    ]);
    expect(
      result.effectiveByDonationId.get("legacy")?.effective.amountCents,
    ).toBe(10_000);
    expect(
      result.effectiveByDonationId.get("staged")?.effective.amountCents,
    ).toBe(10_000);
    expect(result.correctionsByDonationId.get("gift")).toEqual([
      { status: "applied" },
    ]);
    expect(result.correctionsByDonationId.get("second")).toBeUndefined();
    expect([...result.postedDonationIds]).toEqual(["gift", "second"]);
  });

  it("propagates pending posted correction status and split lines with a single fee line", async () => {
    const splitProjection = {
      donation_id: "gift",
      correction_state: "pending",
      line_count: 3,
      lines: [
        { ...line, line_number: 1, amount: 4800, fund_name: "General support" },
        {
          ...line,
          line_number: 2,
          amount: 3200,
          fund_id: "fund-2",
          fund_name: "Worker fund",
          worker_public_name: "Public Worker",
        },
        {
          ...line,
          line_number: 3,
          amount: 300,
          fund_id: "fee-fund",
          fund_name: "Fee cover",
          missionary_id: null,
          worker_public_name: null,
          is_fee_cover: true,
        },
      ],
    };
    const { load } = page([second, splitProjection]);
    const result = await load();
    expect(
      result.effectiveByDonationId.get("gift")?.effective.amountCents,
    ).toBe(8300);
    expect(result.correctionsByDonationId.get("gift")).toEqual([
      { status: "pending" },
    ]);
    expect(result.designationSetByDonationId.get("gift")?.lines).toMatchObject([
      { amountCents: 4800, fundName: "General support", missionaryName: null },
      {
        amountCents: 3200,
        fundName: "Worker fund",
        missionaryName: "Public Worker",
      },
      { amountCents: 300, fundName: "Fee cover", missionaryName: null },
    ]);
  });

  it.each([
    ["missing gift", [second]],
    ["empty lines", [second, { ...projection, lines: [] }]],
    ["incomplete split", [second, { ...projection, line_count: 2 }]],
    [
      "repeated line",
      [second, { ...projection, line_count: 2, lines: [line, line] }],
    ],
    [
      "repeated fee",
      [
        second,
        {
          ...projection,
          line_count: 3,
          lines: [
            line,
            { ...line, line_number: 2, is_fee_cover: true },
            { ...line, line_number: 3, is_fee_cover: true },
          ],
        },
      ],
    ],
    ["repeated gift", [second, second]],
    ["unexpected gift", [second, { ...projection, donation_id: "foreign" }]],
    [
      "unknown status",
      [second, { ...projection, correction_state: "unknown" }],
    ],
    [
      "invalid amount",
      [second, { ...projection, lines: [{ ...line, amount: null }] }],
    ],
  ])("refuses stale intake on %s", async (_, data) => {
    await expect(page(data).load()).rejects.toMatchObject({ status: 500 });
  });

  it("propagates a failed posted read", async () => {
    await expect(
      page(null, { message: "unavailable" }).load(),
    ).rejects.toMatchObject({ status: 500 });
  });

  it("does not substitute intake when the stage is posted and the tenant has no matching header", async () => {
    await expect(page([second], null, false).load()).rejects.toMatchObject({
      status: 500,
    });
  });
});
