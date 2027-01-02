import {
  CENTS_LIMIT,
  RATE_LIMIT,
} from "@asym/api/admin/accounting/native-choices";

const DOLLARS = /^\$?\s*(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/u;

const PERCENT = /^(\d+)(?:\.(\d{1,2}))?\s*%?$/u;

function hundredthsOf(text: string, pattern: RegExp, limit: number) {
  const [, whole, part = ""] = pattern.exec(text.trim()) ?? [];

  if (whole === undefined) {
    return null;
  }

  const hundredths = Number(whole.replaceAll(",", "") + part.padEnd(2, "0"));

  return hundredths <= limit ? hundredths : null;
}

export const centsOf = (text: string) =>
  hundredthsOf(text, DOLLARS, CENTS_LIMIT);

export function signedCentsOf(text: string) {
  const [, minus, amount = ""] = /^\s*([-−])?(.*)$/su.exec(text) ?? [];
  const cents = centsOf(amount);

  return cents === null || cents === 0 || !minus ? cents : -cents;
}

export const rateOf = (text: string) => hundredthsOf(text, PERCENT, RATE_LIMIT);

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

export const inDollars = (cents: number | string) => {
  const signed = BigInt(cents);
  const whole = signed < 0n ? -signed : signed;
  const part = String(whole % 100n).padStart(2, "0");

  return `${signed < 0n ? "-" : ""}${USD.format(whole / 100n)}.${part}`;
};

export const plainAmount = (hundredths: number) =>
  (hundredths / 100).toFixed(2);
