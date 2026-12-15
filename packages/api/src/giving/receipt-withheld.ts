export type ReceiptWithheld = "gift_refunded" | "gift_not_posted";

export function receiptWithheld(gift: {
  intakeFormat?: string | null;
  status: string;
  correctedPaymentStatus?: string | null;
}): ReceiptWithheld | null {
  if (
    gift.status === "refunded" ||
    gift.correctedPaymentStatus === "refunded"
  ) {
    return "gift_refunded";
  }

  if (gift.intakeFormat === "line_based" && gift.status !== "posted") {
    return "gift_not_posted";
  }

  return null;
}
