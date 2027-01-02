import { minorUnitExponent, parseMoneyToMinorUnits } from "../../money";
import { BANK_AMOUNT_LIMIT } from "./bank-answer";
import type { BankReading } from "./bank-answer";

const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

const DATE =
  /^(?<first>\d{1,4}|[a-z]{3,9})[\s./-]+(?<second>\d{1,2}|[a-z]{3,9})[\s,./-]+(?<third>\d{1,4})(?:[ t]\d{1,2}:\d{2}(?::\d{2})?)?$/iu;

const COMPACT_DATE = /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})$/u;

function monthOf(part: string) {
  const named = MONTHS.indexOf(part.slice(0, 3).toLowerCase());

  return named === -1 ? Number(part) : named + 1;
}

const ORDERS = {
  ymd: ([year = "", month = "", day = ""]: readonly string[]) => ({
    year,
    month,
    day,
  }),
  mdy: ([month = "", day = "", year = ""]: readonly string[]) => ({
    year,
    month,
    day,
  }),
  dmy: ([day = "", month = "", year = ""]: readonly string[]) => ({
    year,
    month,
    day,
  }),
} as const;

export function readBankDate(
  text: string,
  order: BankReading["dateOrder"],
): string | null {
  const cell = text.trim();
  const compact = order === "ymd" ? COMPACT_DATE.exec(cell)?.groups : undefined;
  const loose = DATE.exec(cell)?.groups;

  const parts =
    compact === undefined
      ? ORDERS[order]([
          loose?.first ?? "",
          loose?.second ?? "",
          loose?.third ?? "",
        ])
      : {
          year: compact.year ?? "",
          month: compact.month ?? "",
          day: compact.day ?? "",
        };

  if (!/^(?:\d{2}|\d{4})$/u.test(parts.year) || !/^\d{1,2}$/u.test(parts.day)) {
    return null;
  }

  const year =
    parts.year.length === 2 ? 2000 + Number(parts.year) : Number(parts.year);

  const month = monthOf(parts.month);
  const day = Number(parts.day);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);

  return year >= 1900 &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : null;
}

const symbolsOf = (currency: string) =>
  (["symbol", "narrowSymbol", "code"] as const).flatMap((currencyDisplay) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      currencyDisplay,
    })
      .formatToParts(1)
      .flatMap(({ type, value }) => (type === "currency" ? [value] : [])),
  );

type Amount =
  | { readonly ok: true; readonly minor: number; readonly minus: boolean }
  | {
      readonly ok: false;
      readonly code: "amount_unreadable" | "amount_too_large";
    };

export function amountReader(currency: string, decimalMark: "." | ",") {
  const symbols = [...new Set(symbolsOf(currency))].sort(
    (left, right) => right.length - left.length,
  );

  const grouping = decimalMark === "." ? "," : ".";
  const digits = /^\d+$/u;

  const grouped = new RegExp(
    `^\\d{1,3}(?:(?:[${grouping}]\\d{3})+|(?: \\d{3})+|(?:'\\d{3})+)$`,
    "u",
  );

  const exponent = minorUnitExponent(currency);

  return (text: string): Amount => {
    let body = text
      .replaceAll(/[\u00A0\u202F\u2009]/gu, " ")
      .replaceAll("\u2212", "-")
      .replaceAll("\u2019", "'")
      .trim();

    let signs = 0;

    if (/^\(.*\)$/u.test(body)) {
      signs += 1;
      body = body.slice(1, -1).trim();
    }

    let plus = 0;

    const takeSigns = () => {
      if (/^[+-]/u.test(body)) {
        signs += body.startsWith("-") ? 1 : 0;
        plus += body.startsWith("+") ? 1 : 0;
        body = body.slice(1).trim();
      } else if (/[+-]$/u.test(body)) {
        signs += body.endsWith("-") ? 1 : 0;
        plus += body.endsWith("+") ? 1 : 0;
        body = body.slice(0, -1).trim();
      }
    };

    takeSigns();

    const symbol = symbols.find(
      (one) =>
        body.toUpperCase().startsWith(one.toUpperCase()) ||
        body.toUpperCase().endsWith(one.toUpperCase()),
    );

    if (symbol !== undefined) {
      body = body.toUpperCase().startsWith(symbol.toUpperCase())
        ? body.slice(symbol.length).trim()
        : body.slice(0, -symbol.length).trim();
      takeSigns();
    }

    const [whole = "", fraction, ...rest] = body.split(decimalMark);

    if (
      rest.length > 0 ||
      signs + plus > 1 ||
      !(digits.test(whole) || grouped.test(whole)) ||
      (fraction !== undefined &&
        (!digits.test(fraction) ||
          (fraction.length === 3 && exponent < 3) ||
          /[1-9]/u.test(fraction.slice(exponent))))
    ) {
      return { ok: false, code: "amount_unreadable" };
    }

    const plain = whole.replaceAll(/\D/gu, "").replace(/^0+(?=\d)/u, "");

    if (plain.length > String(BANK_AMOUNT_LIMIT).length - exponent) {
      return { ok: false, code: "amount_too_large" };
    }

    return {
      ok: true,
      minor: parseMoneyToMinorUnits(
        fraction === undefined ? plain : `${plain}.${fraction}`,
        currency,
      ),
      minus: signs === 1,
    };
  };
}
