import { describe, expect, it } from "vitest";

import {
  loadAppliedLegacyAdjustments,
  legacyWorkerShareCents,
  ownLegacyGiftNet,
  splitCents,
} from "../../src/shared/effective-legacy-gifts";
import { effectiveGiftCurrency } from "../../src/shared/gift-currency";
import { mapContributionAdjustmentRow } from "../../src/admin/contribution-shared/effective-values";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";

describe("legacy gift projections", () => {
  it("distributes whole cents in descending weight order and keeps ties stable", () => {
    expect(splitCents(5, [1, 2, 2, 2])).toEqual([0, 2, 2, 1]);
    expect(splitCents(7, [0, 0])).toEqual([7, 0]);
    expect(splitCents(-3, [1, 1])).toEqual([-1, -2]);
    expect(splitCents(0, [1, 2])).toEqual([0, 0]);
    expect(splitCents(5, [])).toEqual([]);
    expect(splitCents(Number.NaN, [1])).toEqual([Number.NaN]);
  });

  it("keeps unsettled states and only labels a zero settled net as refunded", () => {
    expect(
      ownLegacyGiftNet({ amount: 4, refund_amount: 5, status: "completed" }),
    ).toEqual({
      amount: 0,
      refund_amount: 0,
      status: "refunded",
    });
    expect(
      ownLegacyGiftNet({ amount: 4, refund_amount: -5, status: "completed" }),
    ).toEqual({
      amount: 4,
      refund_amount: 0,
      status: "completed",
    });
    expect(ownLegacyGiftNet({ amount: undefined })).toEqual({
      amount: 0,
      refund_amount: 0,
      status: "pending",
    });
    expect(ownLegacyGiftNet({ amount: 0, status: "failed" }).status).toBe(
      "failed",
    );
  });

  it("distinguishes absent, corrected and malformed currency", () => {
    const correction = (currency?: string | number) =>
      mapContributionAdjustmentRow({ effective_values: { currency } });

    expect(effectiveGiftCurrency("usd", [correction()])).toBe("usd");
    expect(effectiveGiftCurrency("usd", [correction(" CAD ")])).toBe("cad");
    expect(effectiveGiftCurrency("usd", [correction(42)])).toBeNull();
  });

  it("pages past invalid donation IDs without changing offsets, status or tenant", async () => {
    const requests: URL[] = [];

    const client = createFakeSupabaseClient((input) => {
      requests.push(postgrestRequestUrl(input));

      return Promise.resolve(
        Response.json(
          requests.length === 1
            ? [
                { id: "bad", donation_id: 3, status: "applied" },
                {
                  id: "kept",
                  donation_id: "gift",
                  status: "applied",
                  effective_values: { amountCents: 37 },
                },
              ]
            : [],
        ),
      );
    });

    const rows = await loadAppliedLegacyAdjustments(
      client,
      ["gift", "gift", ""],
      "tenant-a",
      (error) => {
        throw new Error(error.message);
      },
    );

    expect([...rows.keys()]).toEqual(["gift"]);
    expect(rows.get("gift")).toMatchObject([
      { id: "kept", effectiveValues: { amountCents: 37 } },
    ]);
    expect(requests.map((url) => url.searchParams.get("offset"))).toEqual([
      "0",
      "2",
    ]);

    for (const url of requests) {
      expect(url.searchParams.get("tenant_id")).toBe("eq.tenant-a");
      expect(url.searchParams.get("status")).toBe("eq.applied");
      expect(url.searchParams.get("donation_id")).toBe("in.(gift)");
      expect(url.searchParams.get("order")).toBe("created_at.asc,id.asc");
    }
  });

  it("selects only the adjustment columns it maps, and filters on no tenant when it is given none or an empty one", async () => {
    const requests: URL[] = [];

    const client = createFakeSupabaseClient((input) => {
      requests.push(postgrestRequestUrl(input));

      return Promise.resolve(Response.json([]));
    });

    const refuse = (error: { message: string }) => {
      throw new Error(error.message);
    };

    await expect(
      loadAppliedLegacyAdjustments(
        client,
        ["gift-a", "gift-b"],
        undefined,
        refuse,
      ),
    ).resolves.toEqual(new Map());
    await expect(
      loadAppliedLegacyAdjustments(client, ["gift-a"], "", refuse),
    ).resolves.toEqual(new Map());
    await expect(
      loadAppliedLegacyAdjustments(client, [], "tenant-a", refuse),
    ).resolves.toEqual(new Map());

    const page = {
      select: "id,donation_id,status,effective_values,created_at",
      status: "eq.applied",
      order: "created_at.asc,id.asc",
      offset: "0",
      limit: "500",
    };

    expect(requests.map((url) => Object.fromEntries(url.searchParams))).toEqual(
      [
        { ...page, donation_id: "in.(gift-a,gift-b)" },
        { ...page, donation_id: "in.(gift-a)" },
      ],
    );
  });

  it("hands a failed page to onError, whose refusal ends the read before any later page or chunk", async () => {
    const requests: URL[] = [];

    const failure = {
      code: "42501",
      message: "permission denied for table contribution_adjustments",
      details: null,
      hint: null,
    };

    const client = createFakeSupabaseClient((input) => {
      requests.push(postgrestRequestUrl(input));

      return Promise.resolve(Response.json(failure, { status: 400 }));
    });

    const seen: unknown[] = [];
    const refusal = new Error("refused");

    await expect(
      loadAppliedLegacyAdjustments(
        client,
        Array.from({ length: 501 }, (_, index) => `gift-${index}`),
        "tenant-a",
        (error) => {
          seen.push(error);
          throw refusal;
        },
      ),
    ).rejects.toBe(refusal);

    expect(seen).toEqual([failure]);
    expect(
      requests.map((url) => [
        url.searchParams.get("tenant_id"),
        url.searchParams.get("donation_id")?.split(",").length,
      ]),
    ).toEqual([["eq.tenant-a", 150]]);
  });

  it("sums only the requested worker's lines, including negative corrections", () => {
    expect(
      legacyWorkerShareCents(
        {
          settled: true,
          paymentStatus: "completed",
          netAmountCents: 40,
          lines: [
            { amountCents: 10, missionaryId: "worker-a", fundId: null },
            { amountCents: 35, missionaryId: "worker-b", fundId: null },
            { amountCents: -5, missionaryId: "worker-a", fundId: null },
          ],
        },
        "worker-a",
      ),
    ).toBe(5);
  });
});
