import { describe, expect, it, vi } from "vitest";

import { assertExpectedRevisionMatches } from "../../../../../packages/api/src/admin/contribution-operations/action-runtime";
import { resolveCorrectionApprovalPolicy } from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import {
  parseContributionCommand,
  serializeContributionCommand,
} from "../../../../../packages/api/src/admin/contribution-operations/command";
import {
  loadContributionDetailFromSupabase,
  loadDesignationSetData,
  readDesignationAllocation,
  readDesignationFund,
} from "../../../../../packages/api/src/admin/contribution-operations/operations";
import {
  parseReceiptDeliverySelection,
  resolveTenantReceiptDeliveryPolicy,
} from "../../../../../packages/api/src/admin/contribution-operations/receipt-delivery";
import {
  loadFundPublicNames,
  loadWorkerPublicNames,
  loadWorkerReceiptNames,
} from "../../../../../packages/api/src/admin/contribution-operations/worker-public-names";
import {
  DONATION_ID,
  freshState,
  FUND_W,
  OTHER_WORKER,
  stub,
  TENANT_ID,
  V,
  W,
  X,
} from "./contribution-receipt-stub";

function ownsSelect<T extends { select: object }>(
  prototype: unknown,
  builder: T,
): prototype is Pick<T, "select"> {
  return (
    typeof prototype === "object" &&
    prototype !== null &&
    "select" in prototype &&
    prototype.select === builder.select
  );
}

describe("contribution command boundaries", () => {
  it.each([0, -21, Number.NaN, Number.POSITIVE_INFINITY])(
    "keeps a numeric refund amount of %s in the typed command",
    (amount) => {
      const command = parseContributionCommand("refund", { amount });
      expect(command).toEqual({ type: "refund", amount, extras: {} });
      expect(serializeContributionCommand(command)).toEqual({ amount });
    },
  );

  it("preserves missing amounts and keeps malformed delivery choices in extras", () => {
    const receiptDelivery = ["pdf"];

    const command = parseContributionCommand("amount_correction", {
      receiptDelivery,
    });

    expect(command).toEqual({
      type: "amount_correction",
      extras: { receiptDelivery },
    });
    expect(serializeContributionCommand(command)).toEqual({ receiptDelivery });
    expect(Object.hasOwn(serializeContributionCommand(command), "amount")).toBe(
      false,
    );
  });

  it("omits absent resend options and preserves the exact receipt selection and extra keys", () => {
    const receipt = "ABCDEF12-1234-5678-90AB-ABCDEF123456";
    const currentReceipt = { adjustmentId: receipt, choice: "pdf" };
    const empty = parseContributionCommand("resend_receipt");
    expect(Object.keys(empty)).toEqual(["type", "stagedGiftId", "extras"]);

    const options = parseContributionCommand("resend_receipt", {
      currentReceipt,
      resendOf: receipt,
      stagedGiftId: " gift ",
      extra: false,
    });

    expect(Object.keys(options)).toEqual([
      "type",
      "resendOf",
      "currentReceipt",
      "stagedGiftId",
      "extras",
    ]);
    expect(serializeContributionCommand(options)).toEqual({
      stagedGiftId: " gift ",
      currentReceipt,
      resendOf: receipt.toLowerCase(),
      extra: false,
    });
    expect(() =>
      parseContributionCommand("resend_receipt", {
        resendOf: 1,
        currentReceipt: {},
      }),
    ).toThrow("Invalid receipt delivery id.");
    expect(() =>
      parseContributionCommand("resend_receipt", {
        currentReceipt: { ...currentReceipt, choice: "defer" },
      }),
    ).toThrow("Invalid current receipt selection.");
  });

  it("compares revision bytes and lets a blank current revision through", () => {
    expect(() =>
      assertExpectedRevisionMatches(
        { expectedRevision: "rev" },
        { revision: " rev " },
      ),
    ).toThrow("This gift changed");
    expect(() =>
      assertExpectedRevisionMatches(
        { expectedRevision: "rev" },
        { revision: " " },
      ),
    ).not.toThrow();
  });

  it("keeps policy defaults and accepts only the declared choices", () => {
    expect(
      resolveCorrectionApprovalPolicy({ ownership_mode: "unknown" })
        .ownershipMode,
    ).toBe("separation_of_duties");
    expect(
      resolveCorrectionApprovalPolicy({ ownership_mode: "one_approver" })
        .ownershipMode,
    ).toBe("one_approver");
    expect(
      resolveTenantReceiptDeliveryPolicy({ default_choice: " PDF " })
        .defaultChoice,
    ).toBe("email");
    expect(
      resolveTenantReceiptDeliveryPolicy({ default_choice: "defer" })
        .defaultChoice,
    ).toBe("defer");
    expect(
      parseReceiptDeliverySelection({ choice: "defer", deferReason: " " }),
    ).toEqual({ choice: "defer", deferReason: " " });
    expect(
      parseReceiptDeliverySelection({ choice: "pdf", deferReason: 42 }),
    ).toEqual({ choice: "pdf", deferReason: null });
    expect(parseReceiptDeliverySelection({ choice: "other" })).toBeNull();
  });

  it("skips holds only when requested and preserves the donor and payment on admin detail", async ({
    onTestFinished,
  }) => {
    const state = freshState(false);

    const request = {
      supabaseAdmin: stub(state),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    };

    const query = request.supabaseAdmin.from("staged_gift_holds");
    const prototype = Reflect.getPrototypeOf(query);

    if (!ownsSelect(prototype, query)) {
      throw new Error("Cannot observe PostgREST selection");
    }

    const select = vi.spyOn(prototype, "select");
    onTestFinished(() => select.mockRestore());

    const holdColumns =
      "id, reason, created_at, resolved_at, resolution_reason";

    const without = await loadContributionDetailFromSupabase({
      ...request,
      withHolds: false,
    });

    expect(
      state.selects.filter(([table]) => table === "staged_gift_holds"),
    ).toEqual([]);
    expect(select).not.toHaveBeenCalledWith(holdColumns);
    const detail = await loadContributionDetailFromSupabase(request);
    expect(
      select.mock.calls.filter(([columns]) => columns === holdColumns),
    ).toHaveLength(1);
    expect(
      state.selects.filter(([table]) => table === "staged_gift_holds"),
    ).toEqual([
      [
        "staged_gift_holds",
        "id,reason,created_at,resolved_at,resolution_reason",
      ],
    ]);
    expect(detail).toEqual(without);
    expect(detail.donor).toMatchObject({ id: "donor-1", name: "Ada Lovelace" });
    expect(detail.payment.stripe).toMatchObject({
      livemode: null,
      refundIds: [],
    });
    expect(detail.original.amountCents).toBe(25_000);
  });

  it("keeps finite allocation cents and explicit fee flags without coercing malformed fields", async () => {
    const state = freshState(false);

    state.allocations = [
      { id: "a", amount: -21, line_number: 0, is_fee_cover: false },
      { id: "b", amount: 0, line_number: "1", is_fee_cover: "true" },
      {
        id: "c",
        amount: Number.NaN,
        line_number: Number.POSITIVE_INFINITY,
        is_fee_cover: true,
      },
      { id: "d", amount: "25" },
      { id: "e" },
    ];
    state.funds = [
      { id: FUND_W, tenant_id: TENANT_ID, goal_amount: Number.NaN },
    ];

    expect(
      state.allocations
        .map(readDesignationAllocation)
        .map(({ id, amount, line_number, is_fee_cover }) => [
          id,
          amount,
          line_number,
          is_fee_cover,
        ]),
    ).toEqual([
      ["a", -21, 0, false],
      ["b", 0, null, null],
      ["c", 0, Number.POSITIVE_INFINITY, true],
      ["d", 0, null, null],
      ["e", 0, null, null],
    ]);
    expect(
      state.funds
        .map(readDesignationFund)
        .map(({ id, goal_amount }) => [id, goal_amount]),
    ).toEqual([[FUND_W, null]]);

    const { allocations, funds } = await loadDesignationSetData({
      supabaseAdmin: stub(state),
      tenantId: TENANT_ID,
      stagedGiftId: "staged-1",
      donationFundId: FUND_W,
      extraFundIds: [],
      extraMissionaryIds: [],
    });

    expect(
      allocations.map(({ id, amount, line_number, is_fee_cover }) => [
        id,
        amount,
        line_number,
        is_fee_cover,
      ]),
    ).toEqual([
      ["a", -21, 0, false],
      ["b", 0, null, null],
      ["c", 0, null, true],
      ["d", 0, null, null],
      ["e", 0, null, null],
    ]);
    expect(funds.map(({ id, goal_amount }) => [id, goal_amount])).toEqual([
      [FUND_W, null],
    ]);
  });

  it("keeps the tenant's worker names and hides workers without publishable details", async () => {
    const client = stub(freshState(true));
    const ids = [W, V, X, W, null, "bad", OTHER_WORKER];
    const names = await loadWorkerPublicNames(client, TENANT_ID, ids);
    expect([...names]).toEqual([
      [W, "Cedar"],
      [V, "Party Vale"],
      [X, null],
    ]);
    const receiptName = await loadWorkerReceiptNames(client, TENANT_ID, ids);
    expect([
      receiptName(W),
      receiptName(V),
      receiptName(X),
      receiptName(OTHER_WORKER),
    ]).toEqual(["Cedar", "Party Vale", "Project", "Project"]);

    const funds = [W, V, X, OTHER_WORKER].map((id) => ({
      id,
      missionaryId: id,
      name: "Fund",
      systemPurpose: null,
    }));

    const labels = await loadFundPublicNames(client, TENANT_ID, funds, names);
    expect([...labels]).toEqual([
      [W, "Cedar"],
      [V, "Fund"],
      [X, "Project"],
      [OTHER_WORKER, "Project"],
    ]);
  });

  it("propagates worker lookup failures on both receipt and staff reads", async () => {
    const state = freshState(true);
    state.failWorkerNames = 2;
    const client = stub(state);
    await expect(loadWorkerPublicNames(client, TENANT_ID, [W])).rejects.toThrow(
      "worker public names are unavailable",
    );
    await expect(
      loadWorkerReceiptNames(client, TENANT_ID, [W]),
    ).rejects.toThrow("worker public names are unavailable");
  });
});
