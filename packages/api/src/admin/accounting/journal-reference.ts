import { createHash } from "node:crypto";

import { QUICKBOOKS_LIMITS } from "./journal-limits";

import type { JournalKind } from "./journal-entry";

const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const KIND_LETTERS: Record<JournalKind, string> = {
  gifts: "G",
  refunds: "R",
  fees: "F",
  payouts: "P",
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const entityCode = (legalEntityId: string): string => {
  const digest = createHash("sha256").update(legalEntityId).digest();
  const drawn = digest.readUIntBE(0, 3);

  return [19, 14, 9, 4]
    .map((shift) => LETTERS.charAt((drawn >> shift) & 31))
    .join("");
};

const CORE_NUMBER = new RegExp(
  String.raw`(?<![\p{L}\p{N}])[${LETTERS}]{4}-\d+-\d{4}[${Object.values(KIND_LETTERS).join("")}]\d+`,
  "iu",
);

export const holdsCoreNumber = (text: string) => CORE_NUMBER.test(text);

interface ReferenceParts {
  readonly legalEntityId: string;
  readonly sequence: number;
  readonly month: string;
  readonly kind: JournalKind;
  readonly number: number;
}

export const referenceOf = ({
  legalEntityId,
  sequence,
  month,
  kind,
  number,
}: ReferenceParts): string =>
  [
    entityCode(legalEntityId),
    sequence,
    `${month.slice(2, 4)}${month.slice(5, 7)}${KIND_LETTERS[kind]}${number}`,
  ].join("-");

const LONGEST_NUMBER = 999;

export const referenceFits = (legalEntityId: string, sequence: number) =>
  referenceOf({
    legalEntityId,
    sequence,
    month: "2000-01",
    kind: "payouts",
    number: LONGEST_NUMBER,
  }).length <= QUICKBOOKS_LIMITS.reference.max;

export const monthWords = (month: string): string =>
  `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
