import type { IdentifierHeader } from "./headers";
import { plainText } from "./identifiers";

const NOTHING_THERE = new Set([
  "",
  "blank",
  "confidential",
  "declined",
  "missing",
  "n",
  "na",
  "nil",
  "no",
  "none",
  "notapplicable",
  "notavailable",
  "notgiven",
  "notonfile",
  "notprovided",
  "null",
  "onfile",
  "pending",
  "private",
  "received",
  "redacted",
  "refused",
  "removed",
  "requested",
  "tbd",
  "unknown",
  "withheld",
  "y",
  "yes",
]);

const LONGEST_NOTHING = 40;

const MASK = /[*•●#]{2}|(?<!\p{L})x{2,}(?!\p{L})/iu;

const ONLY_MASK = /^x+$/u;

const ZIP_WITH_FOUR = /^\d{5}[\s\p{Pd}\u2212]\d{4}$/u;

const SOMETHING_ELSE =
  /@|^\(?\+|^\(\d{3}\)|^(?:\d{1,2}([/.-])\d{1,2}\1(?:19|20)\d{2}|(?:19|20)\d{2}([/.-])\d{1,2}\2\d{1,2})$/u;

const FLAGS = { nothing: 1, moved: 2, masked: 4, zip: 8, long: 16 };

const DIGITS_FROM = 32;

const MOST_DIGITS = 31;

const LONG_FROM = 5;

export function traitsOf(cell: string): number {
  const text = plainText(cell).trim();
  const whole = /^\d+\.0+$/u.test(text) ? text.replace(/\.0+$/u, "") : text;
  const digits = whole.replaceAll(/\D/gu, "").length;

  const letters =
    text.length > LONGEST_NOTHING
      ? text
      : text.toLowerCase().replaceAll(/\P{L}/gu, "");

  const isNothing =
    digits === 0 && (NOTHING_THERE.has(letters) || ONLY_MASK.test(letters));

  return (
    Math.min(digits, MOST_DIGITS) * DIGITS_FROM +
    (isNothing ? FLAGS.nothing : 0) +
    (SOMETHING_ELSE.test(text) ? FLAGS.moved : 0) +
    (MASK.test(text) ? FLAGS.masked : 0) +
    (ZIP_WITH_FOUR.test(text) ? FLAGS.zip : 0) +
    (text.length >= LONG_FROM ? FLAGS.long : 0)
  );
}

interface Traits {
  readonly digits: number;
  readonly isMasked: boolean;
  readonly isZip: boolean;
  readonly isLong: boolean;
}

const personNumber = ({ digits, isMasked, isZip }: Traits) =>
  isMasked ? digits <= 9 : [4, 9].includes(digits) && !isZip;

const CAN_BE: Readonly<Record<IdentifierHeader, (traits: Traits) => boolean>> =
  {
    ssn: personNumber,
    sin: personNumber,
    card_number: ({ digits, isMasked }) =>
      digits <= 19 && (isMasked || digits === 4 || digits >= 12),
    card_security_code: ({ digits, isMasked }) =>
      digits <= 4 && (isMasked || digits >= 3),
    passport: ({ digits, isLong }) => digits > 0 && isLong,
    bank_account: ({ digits, isMasked }) => digits >= (isMasked ? 1 : 4),
  };

export function couldHold(
  kinds: readonly IdentifierHeader[],
  traits: number,
): boolean {
  const has = (flag: number) => Math.floor(traits / flag) % 2 === 1;

  if (kinds.length === 0 || has(FLAGS.nothing)) {
    return true;
  }

  const read = {
    digits: Math.floor(traits / DIGITS_FROM),
    isMasked: has(FLAGS.masked),
    isZip: has(FLAGS.zip),
    isLong: has(FLAGS.long),
  };

  return !has(FLAGS.moved) && kinds.some((kind) => CAN_BE[kind](read));
}
