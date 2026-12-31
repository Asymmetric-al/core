import { booksAnswersSchema } from "@asym/api/admin/accounting/answer";
import type { BooksPreparation } from "@asym/api/admin/accounting/answer";
import type { OpeningReview } from "@asym/api/admin/accounting/opening-answer";
import type {
  OpeningLine,
  OpeningPackage,
} from "@asym/api/admin/accounting/opening-package";

import { plainLine } from "./opening-words";

const LINE_ORDER = [
  "account",
  "fundId",
  "balance",
  "closingBalance",
  "source",
  "reason",
  "purpose",
  "endsOn",
  "dateAlone",
  "perpetual",
  "giftId",
  "giftReference",
  "fileId",
] as const satisfies readonly (keyof OpeningLine)[];

const lineContent = (line: OpeningLine) =>
  JSON.stringify(LINE_ORDER.map((name) => line[name]));

const linesContent = (lines: readonly OpeningLine[]) =>
  JSON.stringify(lines.map((line) => lineContent(line)));

export const linesOf = ({ lines }: OpeningReview) =>
  lines.map((line) => plainLine(line));

export const packageOf = (review: OpeningReview): OpeningPackage => ({
  oldBooksAfterOpening: review.oldBooksAfterOpening,
  lines: linesOf(review),
});

export const samePackage = (one: OpeningPackage, other: OpeningPackage) =>
  one.oldBooksAfterOpening === other.oldBooksAfterOpening &&
  linesContent(one.lines) === linesContent(other.lines);

export const sameAnswers = (
  one: BooksPreparation["answers"],
  other: BooksPreparation["answers"],
) => {
  const plain = (answers: BooksPreparation["answers"]) => {
    const { openingPackage: _package, ...others } =
      booksAnswersSchema.parse(answers);

    return JSON.stringify(others);
  };

  return plain(one) === plain(other);
};

export const sameLines = (one: OpeningReview, other: OpeningReview) =>
  linesContent(linesOf(one)) === linesContent(linesOf(other));

export function lineNow(
  opened: OpeningReview,
  now: OpeningReview,
  line: number,
) {
  const before = linesOf(opened);
  const lines = linesOf(now).map((one) => lineContent(one));
  const wanted = before[line - 1];
  const content = wanted ? lineContent(wanted) : "";
  const alike = before.filter((one) => lineContent(one) === content).length;
  const left = lines.filter((one) => one === content).length;
  const place = lines[line - 1] === content ? line : lines.indexOf(content) + 1;

  if (place > 0 && left >= alike) {
    return { place, instead: null };
  }

  return { place: null, instead: lines.length === before.length ? line : null };
}

export function sameKind(
  opened: OpeningReview,
  now: OpeningReview,
  line: number,
) {
  const before = opened.lines[line - 1];

  return now.lines.filter(
    ({ account, fundId }) =>
      account === before?.account && fundId === before.fundId,
  );
}

export function alreadyAdded(
  opened: OpeningReview,
  now: OpeningReview,
  adding: readonly OpeningLine[],
) {
  const count = (review: OpeningReview, content: string) =>
    linesOf(review).filter((line) => lineContent(line) === content).length;

  const contents = new Set(adding.map((line) => lineContent(line)));

  return [...contents].filter(
    (content) => count(now, content) > count(opened, content),
  ).length;
}
