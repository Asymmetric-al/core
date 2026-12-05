import { describe, expect, it } from "vitest";

// eslint-disable-next-line no-restricted-imports -- TODO(admin-ui-boundary-regression) App module regression test at its public boundary.
import {
  approverChoosesDelivery,
  formatReceiptFieldList,
  receiptOutcomeStatusLabel,
  resolveReceiptDeliveryError,
} from "../../../../../apps/admin/app/(app)/contributions/receipt-delivery-model";

type DeliveryContext = NonNullable<
  Parameters<typeof resolveReceiptDeliveryError>[0]["receiptDelivery"]
>;

const closed: DeliveryContext = {
  options: [
    { choice: "email", available: false, blockedReason: "Closed." },
    { choice: "pdf", available: false, blockedReason: "Closed." },
    { choice: "defer", available: false, blockedReason: "Closed." },
  ],
  defaultChoice: null,
  deferReasonRequired: true,
  requireDeliveryAction: true,
  donor: { email: null, doNotEmail: false },
  approverChoosesFor: ["amount_correction"],
};
const untouched = { choice: null, deferReason: "" };

describe("receipt delivery labels", () => {
  it("names every server receipt outcome in staff wording", () => {
    expect(receiptOutcomeStatusLabel("emailed")).toBe("Emailed to the donor");
    expect(receiptOutcomeStatusLabel("pdf_generated")).toBe("PDF generated");
    expect(receiptOutcomeStatusLabel("deferred")).toBe("Deferred");
    expect(receiptOutcomeStatusLabel("blocked")).toBe("Blocked");
    expect(receiptOutcomeStatusLabel("not_required")).toBe("Not required");
    expect(receiptOutcomeStatusLabel("failed")).toBe("Failed");
    expect(receiptOutcomeStatusLabel("bounced")).toBe("Not delivered");
    expect(receiptOutcomeStatusLabel("unrecognized")).toBe(
      "Delivery state not recognized",
    );
  });

  it("still reads an unknown stored outcome as words, never snake_case", () => {
    expect(receiptOutcomeStatusLabel("queued_for_review")).toBe(
      "Queued for review",
    );
  });

  it("lists changed receipt fields as a readable phrase", () => {
    expect(formatReceiptFieldList([])).toBe("");
    expect(formatReceiptFieldList(["amount"])).toBe("amount");
    // "designation" also covers missionary-only and designation-line
    // changes, so it is not narrowed to "fund designation".
    expect(formatReceiptFieldList(["amount", "designation"])).toBe(
      "amount and designation",
    );
    expect(
      formatReceiptFieldList(["amount", "designation", "payment status"]),
    ).toBe("amount, designation and payment status");
    expect(formatReceiptFieldList(["gift_date"])).toBe("gift date");
  });
});

describe("the receipt choice of a correction whose approver chooses (AL-2681)", () => {
  it("holds no request whose approver chooses, and names only the corrections the server listed", () => {
    expect(approverChoosesDelivery(closed, "amount_correction")).toBe(true);
    expect(approverChoosesDelivery(closed, "fund_correction")).toBe(false);
    expect(approverChoosesDelivery(null, "amount_correction")).toBe(false);
    expect(
      resolveReceiptDeliveryError({
        receiptDelivery: closed,
        value: untouched,
        approverChooses: true,
      }),
    ).toBeNull();
  });

  it("still asks the approver, a direct applier and a requester with an option to choose", () => {
    expect(
      resolveReceiptDeliveryError({
        receiptDelivery: closed,
        value: untouched,
      }),
    ).toBe("Choose how the updated receipt is delivered.");
    const direct = { ...closed, approverChoosesFor: [] };
    expect(
      resolveReceiptDeliveryError({
        receiptDelivery: direct,
        value: untouched,
        approverChooses: approverChoosesDelivery(direct, "amount_correction"),
      }),
    ).toBe("Choose how the updated receipt is delivered.");
    const withOption: DeliveryContext = {
      ...direct,
      options: [
        { choice: "email", available: false, blockedReason: "Closed." },
        { choice: "pdf", available: true, blockedReason: null },
        { choice: "defer", available: false, blockedReason: "Closed." },
      ],
    };
    expect(
      resolveReceiptDeliveryError({
        receiptDelivery: withOption,
        value: untouched,
        approverChooses: approverChoosesDelivery(
          withOption,
          "amount_correction",
        ),
      }),
    ).toBe("Choose how the updated receipt is delivered.");
  });
});
