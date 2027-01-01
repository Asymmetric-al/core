import { formatMoney, parseMoneyToMinorUnits } from "@asym/api/money";
import { useIsHydrated } from "@asym/lib/hooks/use-locale-format";

export const decimalOf = (minor: number, exponent: number) => {
  if (exponent === 0) {
    return String(minor);
  }

  const digits = String(minor).padStart(exponent + 1, "0");

  return `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
};

export function minorOf(text: string, currency: string) {
  try {
    const minor = parseMoneyToMinorUnits(text, currency);

    return minor > 0 ? minor : null;
  } catch {
    return null;
  }
}

export function useMoney() {
  const hydrated = useIsHydrated();
  const locale = (hydrated && navigator.language) || "en-US";

  return ({
    amountMinor,
    currency,
  }: {
    amountMinor: number;
    currency: string;
  }) => formatMoney(amountMinor, currency, locale);
}
