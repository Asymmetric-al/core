import { CURRENCY_METADATA } from "./metadata";
import type { CurrencyMetadata } from "./metadata";

export { CURRENCY_METADATA, type CurrencyMetadata } from "./metadata";

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

function metadata(code: string): CurrencyMetadata {
  const value = CURRENCY_METADATA[code.trim().toUpperCase()];

  if (!value) {
    throw new MoneyError(`Unknown monetary currency: ${code}`);
  }

  return value;
}

export function isSupportedCurrency(code: string): boolean {
  return Object.hasOwn(CURRENCY_METADATA, code.trim().toUpperCase());
}

export function minorUnitExponent(code: string): CurrencyMetadata["exponent"] {
  return metadata(code).exponent;
}

function checkedInteger(value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError("Money must use safe integer minor units.");
  }
}

function isNumericInput(value: string | number): value is number {
  return typeof value === "number";
}

function isStringNumericLiteral(
  value: string,
): value is Intl.StringNumericLiteral {
  return /^[+-]?\d+(?:\.\d+)?$/.test(value);
}

/** Plain decimal major units only: no binary multiplication or silent rounding. */
export function parseMoneyToMinorUnits(
  input: string | number,
  code: string,
): number {
  const exponent = minorUnitExponent(code);

  if (isNumericInput(input) && !Number.isFinite(input)) {
    throw new MoneyError("Money must be finite.");
  }

  const decimal = String(input).trim();

  const [, sign, whole, fraction = ""] =
    /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(decimal) ?? [];

  if (whole === undefined) {
    throw new MoneyError("Money must be a plain decimal amount.");
  }

  if (fraction.slice(exponent).replaceAll("0", "").length > 0) {
    throw new MoneyError(`Amount exceeds ${code} minor-unit precision.`);
  }

  const magnitude = BigInt(
    whole + fraction.slice(0, exponent).padEnd(exponent, "0"),
  );

  const units = Number(sign === "-" ? -magnitude : magnitude);
  checkedInteger(units);

  return units;
}

const MAX_MONEY_FORMATTERS = 8;

const moneyFormatters: {
  locale: string;
  currency: CurrencyMetadata;
  formatter: Intl.NumberFormat;
}[] = [];

function moneyFormatter(currency: CurrencyMetadata, locale: string) {
  for (const entry of moneyFormatters) {
    if (entry.currency === currency && entry.locale === locale) {
      return entry.formatter;
    }
  }

  const formatter = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.code,
    minimumFractionDigits: currency.exponent,
    maximumFractionDigits: currency.exponent,
  });

  const resolvedLocale = formatter.resolvedOptions().locale;

  if (resolvedLocale !== locale) {
    return formatter;
  }

  if (moneyFormatters.length === MAX_MONEY_FORMATTERS) {
    moneyFormatters.pop();
  }

  moneyFormatters.unshift({ currency, locale: resolvedLocale, formatter });

  return formatter;
}

export function minorUnitsToDecimal(minorUnits: number, code: string): string {
  checkedInteger(minorUnits);
  const { exponent } = metadata(code);

  const digits = BigInt(minorUnits < 0 ? -minorUnits : minorUnits)
    .toString()
    .padStart(exponent + 1, "0");

  const major =
    exponent === 0
      ? digits
      : `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;

  return `${minorUnits < 0 ? "-" : ""}${major}`;
}

/** Explicit locale affects presentation alone; retain exact decimal-string units. */
export function formatMoney(
  minorUnits: number,
  code: string,
  locale: string,
): string {
  const currency = metadata(code);

  if (!locale?.trim()) {
    throw new MoneyError("Money formatting requires an explicit locale.");
  }

  const decimal = minorUnitsToDecimal(minorUnits, code);

  const formatter = moneyFormatter(currency, locale);

  if (!isStringNumericLiteral(decimal)) {
    throw new MoneyError("Money decimal representation is invalid.");
  }

  return formatter.format(decimal);
}

export function assertTransactable(
  code: string,
  tenantSettlementCurrency: string,
): void {
  const currency = metadata(code).code;
  const settlement = metadata(tenantSettlementCurrency).code;

  if (currency !== settlement) {
    throw new MoneyError(
      "Currency must match the independently resolved settlement currency.",
    );
  }
}

export type StripeMoneyOperation = "charge" | "payout";

function providerRules(code: string, operation: StripeMoneyOperation) {
  const value = metadata(code);

  if (operation !== "charge" && operation !== "payout") {
    throw new MoneyError("Unknown provider money operation.");
  }

  return {
    exponent:
      operation === "charge"
        ? value.stripeChargeExponent
        : value.stripePayoutExponent,
    multiple:
      operation === "charge"
        ? value.stripeChargeMultiple
        : value.stripePayoutMultiple,
    canonicalExponent: value.exponent,
  };
}

function convertUnits(
  units: number,
  fromExponent: number,
  toExponent: number,
): number {
  checkedInteger(units);
  const factor = 10n ** BigInt(Math.abs(toExponent - fromExponent));
  const integer = BigInt(units);

  if (fromExponent > toExponent && integer % factor !== 0n) {
    throw new MoneyError("Provider representation would lose minor units.");
  }

  const converted = Number(
    fromExponent > toExponent ? integer / factor : integer * factor,
  );

  checkedInteger(converted);

  return converted;
}

/** Representation validation only: not provider/route qualification or activation. */
export function toStripeMinorUnits(
  units: number,
  code: string,
  operation: StripeMoneyOperation,
): number {
  const rules = providerRules(code, operation);

  const providerUnits = convertUnits(
    units,
    rules.canonicalExponent,
    rules.exponent,
  );

  if (providerUnits % rules.multiple !== 0) {
    throw new MoneyError("Amount violates provider minor-unit constraints.");
  }

  return providerUnits;
}

export function fromStripeMinorUnits(
  units: number,
  code: string,
  operation: StripeMoneyOperation,
): number {
  const rules = providerRules(code, operation);
  checkedInteger(units);

  if (units % rules.multiple !== 0) {
    throw new MoneyError("Amount violates provider minor-unit constraints.");
  }

  return convertUnits(units, rules.exponent, rules.canonicalExponent);
}
