import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";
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

const MOVED = /^fund:([0-9a-f-]{36}):(.+)$/u;

const firstOf = ({ fundId, restrictionKey }: Named): Named => {
  const [, source, key] = MOVED.exec(restrictionKey) ?? [];

  return source === undefined || key === undefined
    ? { fundId, restrictionKey }
    : { fundId: source, restrictionKey: key };
};

export const goesBack = (
  { restrictionKey }: Pick<Named, "restrictionKey">,
  toFundId: string,
) => MOVED.exec(restrictionKey)?.[1] === toFundId;

export function wordsFor(terms: DonorTerms | null, one: Named) {
  const first = firstOf(one);

  return (
    terms?.sets.find(
      ({ fundId, termsKey }) =>
        fundId === first.fundId && termsKey === first.restrictionKey,
    )?.words ?? null
  );
}

const OPENING = /^opening:(\d+)$/u;

const NO_WORDS = "no words saved";

const PLACED = /^(?:missionary:)?line:([0-9a-f]{8})/u;

const TEAM_PLACED = "A gift your team placed";

export const isPlaced = (one: Named) =>
  PLACED.test(firstOf(one).restrictionKey);

export const placedMark = (termsKey: string) => PLACED.exec(termsKey)?.[1];

function placedWords(restrictionKey: string) {
  const mark = placedMark(restrictionKey);

  return mark === undefined
    ? null
    : `${restrictionKey.startsWith("missionary:") ? "A gift toward a missionary that your team placed" : TEAM_PLACED} (${mark})`;
}

type NamedFund = Pick<AccountingChart["funds"][number], "fundId" | "name">;

export function kindWords(
  restrictionKey: string,
  terms: DonorTerms | null,
  funds: readonly NamedFund[] = [],
) {
  const placed = placedWords(restrictionKey);

  if (placed !== null) {
    return placed;
  }

  const [, line] = OPENING.exec(restrictionKey) ?? [];

  if (line !== undefined) {
    return `From your opening, line ${line}`;
  }

  const [, source, key = ""] = MOVED.exec(restrictionKey) ?? [];

  if (source !== undefined) {
    const name =
      funds.find(({ fundId }) => fundId === source)?.name ??
      terms?.sets.find(({ fundId }) => fundId === source)?.fundName;

    const mark = placedMark(key);

    if (mark !== undefined) {
      return `${TEAM_PLACED} in ${name ?? "another fund"} (${mark}), moved here`;
    }

    return [
      `Gifts to ${name ?? "another fund"}, moved here`,
      restrictionKey.endsWith("no_words_saved") ? NO_WORDS : null,
    ]
      .filter(Boolean)
      .join(", ");
  }

  const gifts = restrictionKey.startsWith("missionary:")
    ? "Gifts toward missionaries"
    : "Gifts to the fund";

  return restrictionKey.endsWith("no_words_saved")
    ? `${gifts}, ${NO_WORDS}`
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

export const sinceWords = (
  one: Named & Partial<Pick<Restriction, "firstOn">>,
  dayName: (on: string) => string,
) =>
  isPlaced(one) && one.firstOn !== undefined
    ? `in these books since ${dayName(one.firstOn)}`
    : null;

export const restrictionLabel = (
  one: Named & Pick<Restriction, "purpose">,
  terms: DonorTerms | null,
  funds?: readonly NamedFund[],
) =>
  [
    kindWords(one.restrictionKey, terms, funds),
    shortened(one.purpose ?? wordsFor(terms, one) ?? ""),
  ]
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

export const canMove = ({
  fundName,
  restricted,
  endsBy,
  heldCents,
  restrictionKey,
}: Restriction) =>
  fundName !== null &&
  restricted &&
  heldCents > 0 &&
  endsBy !== null &&
  !restrictionKey.startsWith("missionary:");

export const sameEnd = (
  terms: DonorTerms | null,
  fundId: string,
  { endsBy, endsOn }: Pick<Restriction, "endsBy" | "endsOn">,
) =>
  terms?.sets.filter(({ decisions: [inForce], ...set }) => {
    if (set.fundId !== fundId || set.towardMissionaries) {
      return false;
    }

    return (
      inForce?.donorRestriction === "with_donor_restrictions" &&
      inForce.endsBy === endsBy &&
      inForce.endsOn === endsOn
    );
  }) ?? [];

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
