import type {
  BeyondEvidence,
  DueRelease,
  EvidenceLine,
  Restriction,
  SetAside,
} from "@asym/api/admin/accounting/restrictions-answer";
import type {
  DonorTerms,
  TermsEnd,
} from "@asym/api/admin/accounting/terms-answer";

import { inDollars } from "./amounts";

type Named = Pick<Restriction, "fundId" | "restrictionKey">;

export const restrictionId = ({ fundId, restrictionKey }: Named) =>
  `${fundId}/${restrictionKey}`;

export const wordsFor = (terms: DonorTerms | null, one: Named) =>
  terms?.sets.find(
    ({ fundId, termsKey }) =>
      fundId === one.fundId && termsKey === one.restrictionKey,
  )?.words ?? null;

const OPENING = /^opening:(\d+)$/u;

export function kindWords(restrictionKey: string) {
  const [, line] = OPENING.exec(restrictionKey) ?? [];

  if (line !== undefined) {
    return `From your opening, line ${line}`;
  }

  const gifts = restrictionKey.startsWith("missionary:")
    ? "Gifts toward missionaries"
    : "Gifts to the fund";

  return restrictionKey.endsWith("no_words_saved")
    ? `${gifts}, no words saved`
    : gifts;
}

const SHORT = 80;

const LETTERS = new Intl.Segmenter("en", { granularity: "grapheme" });

export function shortened(words: string) {
  const text = words.trim().replaceAll(/\s+/gu, " ");
  const letters = Array.from(LETTERS.segment(text), ({ segment }) => segment);

  return letters.length > SHORT
    ? `${letters.slice(0, SHORT).join("")}…`
    : letters.join("");
}

export const restrictionLabel = (
  one: Pick<Restriction, "restrictionKey" | "purpose">,
  words: string | null,
) =>
  [kindWords(one.restrictionKey), shortened(one.purpose ?? words ?? "")]
    .filter(Boolean)
    .join(": ");

export const setAsideId = ({
  entryId,
  ordinal,
  fundId,
  restrictionKey,
}: SetAside) => `${entryId}/${ordinal}/${fundId}/${restrictionKey}`;

export const NAMELESS_FUND = "A missionary’s fund";

export const accountWords = ({
  accountNumber,
  accountName,
}: Pick<DueRelease, "accountNumber" | "accountName">) =>
  accountName === null ? "An account" : `${accountNumber} ${accountName}`;

export const dueWords = (
  {
    entryDate,
    since,
    reference,
    ...account
  }: Pick<
    DueRelease,
    "entryDate" | "since" | "reference" | "accountNumber" | "accountName"
  >,
  dayName: (on: string) => string,
) =>
  [dayName(entryDate ?? since), accountWords(account), reference]
    .filter(Boolean)
    .join(" · ");

export function endWords(
  { endsBy }: Pick<Restriction, "endsBy">,
  lastDay: string | null,
) {
  switch (endsBy) {
    case null: {
      return "Not decided yet";
    }

    case "purpose": {
      return "When it’s spent for its purpose";
    }

    case "date": {
      return `When ${lastDay} has passed`;
    }

    case "purpose_and_date": {
      return `When it’s spent for its purpose and ${lastDay} has passed`;
    }

    case "placed_in_service": {
      return "When what it pays for is placed in service";
    }

    case "never": {
      return "Never: it’s kept for good";
    }

    default: {
      return endsBy satisfies never;
    }
  }
}

export const restsOnLines = (endsBy: TermsEnd | null) =>
  endsBy === "purpose" ||
  endsBy === "purpose_and_date" ||
  endsBy === "placed_in_service";

export const canRelease = (
  { fundName, restricted, endsBy, endsOn, heldCents }: Restriction,
  today: string,
) =>
  fundName !== null &&
  restricted &&
  heldCents > 0 &&
  (endsBy === "date" || restsOnLines(endsBy)) &&
  (endsOn === null || endsOn < today);

export const fitsEnd = (
  { kind, otherSource }: EvidenceLine,
  endsBy: TermsEnd | null,
) => !otherSource && (kind === "asset" || endsBy !== "placed_in_service");

export const beyondWords = ({
  releasedCents,
  excessCents,
}: Pick<BeyondEvidence, "releasedCents" | "excessCents">) =>
  `Releases of ${inDollars(releasedCents)} rest on it, ${inDollars(excessCents)} more than is left of it.`;

export const REVIEW_OPTIONS = [
  {
    value: "other_source",
    title: "Something else paid this expense, such as a grant",
  },
  {
    value: "not_released",
    title: "This restriction doesn’t cover this expense",
  },
] as const;

export const SET_ASIDE_WORDS: Record<SetAside["finding"], string> = {
  other_source: "Paid from another source",
  not_released: "Not released from this restriction",
};
