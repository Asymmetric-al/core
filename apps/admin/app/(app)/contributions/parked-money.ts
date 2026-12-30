import { formatMoney, isSupportedCurrency } from "@asym/api/money";

export function parkedMoney(
  amount: number | undefined,
  currency: string | undefined,
) {
  if (amount === undefined || !currency) {
    return null;
  }

  return isSupportedCurrency(currency)
    ? formatMoney(amount, currency, "en-US")
    : `${amount} minor units (${currency.toUpperCase()})`;
}
