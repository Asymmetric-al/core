import { formatMoney, isSupportedCurrency } from "@asym/api/money";

export function isSettledGift(status: string): boolean {
  return status === "Paid";
}

type GiftAmounts = {
  amount: number;
  amountCents?: number;
  currency?: string;
  refundedAmount?: number;
  refundedAmountCents?: number;
  reversedAmountCents?: number;
  status: string;
};

export function originalGiftUnits(
  gift: Pick<GiftAmounts, "amount" | "amountCents">,
) {
  return gift.amountCents ?? Math.round(gift.amount * 100);
}

export function refundedGiftUnits(gift: GiftAmounts) {
  return (
    gift.refundedAmountCents ?? Math.round((gift.refundedAmount ?? 0) * 100)
  );
}

export function historyGiftStatus(gift: GiftAmounts) {
  if (isSettledGift(gift.status) && (gift.reversedAmountCents ?? 0) > 0) {
    return "Partially reversed";
  }

  return isSettledGift(gift.status) && refundedGiftUnits(gift) > 0
    ? "Partially refunded"
    : gift.status;
}

export function settledGiftCents(gift: GiftAmounts) {
  if (!isSettledGift(gift.status)) {
    return 0;
  }

  return Math.max(
    0,
    originalGiftUnits(gift) -
      refundedGiftUnits(gift) -
      (gift.reversedAmountCents ?? 0),
  );
}

export function giftCurrencyTotals(gifts: GiftAmounts[]) {
  const totals = new Map<
    string,
    { currency: string; paidUnits: number; processingUnits: number }
  >();

  for (const gift of gifts) {
    const currency = gift.currency?.trim().toUpperCase() || "USD";

    const total = totals.get(currency) ?? {
      currency,
      paidUnits: 0,
      processingUnits: 0,
    };

    total.paidUnits += settledGiftCents(gift);

    if (gift.status === "Processing") {
      total.processingUnits += originalGiftUnits(gift);
    }

    totals.set(currency, total);
  }

  return [...totals.values()].sort((a, b) =>
    a.currency.localeCompare(b.currency),
  );
}

export function formatGiftMoney(units: number, currency = "USD") {
  if (!Number.isSafeInteger(units) || !isSupportedCurrency(currency)) {
    return "Amount unavailable";
  }

  return formatMoney(units, currency, "en-US");
}
