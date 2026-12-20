import { describe, expect, it } from "vitest";

import { getGivingHistoryRows } from "../../../../../apps/missionary/app/donors/donors-page-model";
import { getMissionaryDonorRows } from "../../../../../packages/api/src/missionary-portal/donors";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import { createDonorListClient } from "../../../../../packages/api/tests/fixtures/missionary-donors-client";
import {
  expectedFieldPolicyRows,
  loadManifest,
} from "../../../../../scripts/verify/field-policy-census.mjs";

const policies = expectedFieldPolicyRows(loadManifest());

const partner = {
  id: "ada",
  name: "Ada",
  named_to_worker: true,
  donor_is_restricted_party: false,
  last_gift_date: null,
};

const line = {
  posted_gift_id: "imported",
  donor_id: partner.id,
  is_anonymous: false,
  gift_date: "2026-12-01",
  currency: "usd",
  effective_amount_cents: 6000,
  fee_cover_amount_cents: 150,
};

const legacy = {
  id: "legacy-net",
  donor_id: partner.id,
  status: "succeeded",
  amount: 6001,
  refund_amount: 200,
  currency: "cad",
  gift_date: "2026-11-16",
};

function read(input: {
  posted?: object[];
  legacy?: object[];
  activities?: object[];
  donors?: object[];
  fields?: typeof policies;
  error?: { message: string };
}) {
  const { client, queries } = createDonorListClient(
    {
      donors: { data: input.donors ?? [partner], error: null },
      donor_pledges: { data: [], error: null },
      donor_activities: { data: input.activities ?? [], error: null },
      missionary_posted_effective_lines: {
        data: input.posted ?? [],
        error: null,
      },
      missionary_own_legacy_gifts: {
        data: input.legacy ?? [],
        error: input.error ?? null,
      },
    },
    "worker",
    input.fields ?? policies,
  );

  const page = getMissionaryDonorRows({
    sessionClient: client,
    profileId: "profile",
    assignmentId: "assignment",
    tenantId: "tenant",
  });

  return { page, queries };
}

describe("Partners giving history and Last gift", () => {
  it("shows the current designated share once with no activity writer or payment method", async () => {
    const { page } = read({
      posted: [line, { ...line, effective_amount_cents: 4000 }],
      legacy: [legacy],
    });

    const row = defined((await page).donors[0]);
    const history = getGivingHistoryRows(row);
    expect(history).toEqual([
      expect.objectContaining({
        date: "2026-12-01",
        amount: 10_000,
        currency: "USD",
      }),
      expect.objectContaining({
        date: "2026-11-16",
        amount: 5801,
        currency: "CAD",
      }),
    ]);
    expect(history[0]?.gift_type).toBeUndefined();
    expect(row).toMatchObject({
      last_gift_date: "2026-12-01",
      last_gift_amount: 10_000,
      last_gift_currency: "USD",
      joined_date: "2026-11-16",
      total_given: null,
    });
  });

  it("uses Home's descending gift ID order when both sources have the same date", async () => {
    const { page } = read({
      posted: [{ ...line, posted_gift_id: "a" }],
      legacy: [{ ...legacy, id: "b", gift_date: line.gift_date }],
    });

    const row = defined((await page).donors[0]);
    expect(getGivingHistoryRows(row).map((gift) => gift.amount)).toEqual([
      5801, 6000,
    ]);
    expect(row).toMatchObject({
      last_gift_amount: 5801,
      last_gift_currency: "CAD",
    });
  });

  it("finds the latest settled legacy share past the first page, net of its own refund", async () => {
    const { page, queries } = read({
      legacy: [
        ...Array.from({ length: 500 }, (_, i) => ({
          ...legacy,
          id: String(i),
          status: "pending",
        })),
        legacy,
        {
          ...legacy,
          id: "refunded",
          gift_date: "2026-11-17",
          refund_amount: 6001,
        },
        { ...legacy, id: "failed", gift_date: "2026-11-18", status: "failed" },
        { ...legacy, id: "moved", gift_date: "2026-11-19", donor_id: null },
      ],
    });

    const row = defined((await page).donors[0]);
    expect(row).toMatchObject({
      last_gift_date: "2026-11-16",
      last_gift_amount: 5801,
      last_gift_currency: "CAD",
    });
    expect(getGivingHistoryRows(row)).toEqual([
      expect.objectContaining({
        date: "2026-11-16",
        amount: 5801,
        currency: "CAD",
      }),
    ]);
    expect(queries.missionary_own_legacy_gifts?.operations).toEqual(
      expect.arrayContaining([
        { method: "eq", column: "tenant_id", value: "tenant" },
        { method: "in", column: "donor_id", values: [partner.id] },
        expect.objectContaining({ method: "range", from: 504 }),
      ]),
    );
  });

  it("follows partial reversal, full reversal and reinstatement without reviving old gift activities", async () => {
    for (const share of [7500, 5000, 0, 7500]) {
      const { page } = read({
        posted: [{ ...line, effective_amount_cents: share }],
        activities: [
          {
            id: "stale",
            donor_id: partner.id,
            type: "gift",
            date: "2023-04-01",
            title: "Old gift",
            amount: 9999,
          },
          {
            id: "call",
            donor_id: partner.id,
            type: "call",
            date: "2026-12-02",
            title: "Called Ada",
          },
        ],
      });

      const row = defined((await page).donors[0]);
      expect(row.activities.map((activity) => activity.title)).toEqual(
        share ? ["Called Ada", "Gift"] : ["Called Ada"],
      );
      expect(row.joined_date).toBe(share ? "2026-12-01" : "");
      expect(row.last_gift_amount).toBe(share || null);
      expect(row.last_gift_date).toBe(share ? "2026-12-01" : null);
    }
  });

  it("requires both a named partner and a visible gift and never adds a donor to the roster", async () => {
    const { page, queries } = read({
      donors: [
        partner,
        { ...partner, id: "restricted", donor_is_restricted_party: true },
        { ...partner, id: "withheld", named_to_worker: null },
      ],
      posted: [
        line,
        { ...line, is_anonymous: true },
        { ...line, posted_gift_id: "private", donor_id: "restricted" },
        { ...line, posted_gift_id: "unnamed", donor_id: "withheld" },
        { ...line, posted_gift_id: "unknown", is_anonymous: null },
        { ...line, posted_gift_id: "outside-roster", donor_id: "outsider" },
      ],
      legacy: [
        { ...legacy, donor_id: "restricted" },
        { ...legacy, donor_id: "withheld" },
      ],
    });

    const { donors } = await page;
    expect(donors).toHaveLength(3);
    expect(queries.missionary_own_legacy_gifts?.operations).toContainEqual({
      method: "in",
      column: "donor_id",
      values: [partner.id],
    });

    for (const row of donors) {
      expect(row).toMatchObject({
        activities: [],
        last_gift_amount: null,
        last_gift_date: null,
      });
    }
  });

  it("withholds unqualified money and gifts whose dates are denied by policy", async () => {
    const { page } = read({
      posted: [{ ...line, currency: "ZZZ" }],
      legacy: [legacy],
      fields: policies.filter(
        (field) =>
          field.record_type !== "donations" || field.field_key !== "gift_date",
      ),
    });

    const row = defined((await page).donors[0]);
    expect(getGivingHistoryRows(row)).toEqual([
      expect.objectContaining({
        date: "2026-12-01",
        amount: null,
        currency: null,
      }),
    ]);
    expect(row).toMatchObject({
      last_gift_amount: null,
      last_gift_currency: null,
    });
  });

  it("does not present a failed history read as an empty result", async () => {
    await expect(
      read({ error: { message: "unavailable" } }).page,
    ).rejects.toMatchObject({ status: 500 });
  });
});
