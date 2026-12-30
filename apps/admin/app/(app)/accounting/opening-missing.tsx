"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle, CircleCheck } from "lucide-react";

import { counted } from "./bank-words";
import { FieldLink, ProblemLinks } from "./books-form";
import { CHOOSE_A_FUND } from "./fund-mapping-words";
import { Moment, useDayName } from "./moment";
import { lineId } from "./opening-lines";
import {
  FILE_HAS_TO_WAIT,
  findingWords,
  fundNames,
  waitsForFile,
} from "./opening-words";

import type { BooksPreparation } from "@asym/api/admin/accounting/answer";
import type {
  OpeningFinding,
  OpeningReview,
} from "@asym/api/admin/accounting/opening-answer";

const LINKS_SHOWN = 8;

export const disputesId = (id: string) => `${id}-disputes`;

export const disputeId = (id: string, reference: string | null) =>
  `${disputesId(id)}-${reference ?? "without-gift"}`;

function whatNext(
  review: OpeningReview,
  waits: BooksPreparation["waitingFor"],
  canManage: boolean,
) {
  if (review.attested) {
    return waits.length > 0
      ? "What these books still wait for stands below."
      : "Someone who may approve them can look them over and start the books.";
  }

  return canManage
    ? "Look them over, then state below that they are all the balances."
    : "Someone who may set up accounting still has to state that they are all the balances.";
}

function NothingMissing({
  id,
  review,
  waits,
  canManage,
}: {
  id: string;
  review: OpeningReview;
  waits: BooksPreparation["waitingFor"];
  canManage: boolean;
}) {
  const disputes = review.openDisputes.length;
  const next = whatNext(review, waits, canManage);

  if (disputes === 0) {
    return (
      <Alert role="note">
        <CircleCheck aria-hidden="true" />
        <AlertTitle>The balances are complete</AlertTitle>
        <AlertDescription>{next}</AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert role="note" variant="warning">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Check the open disputes</AlertTitle>
      <AlertDescription>
        <p>
          No line misses anything. But the payment provider took more than what
          was left of a gift, and that part belongs on no line that names it.
        </p>
        <ProblemLinks
          problems={[
            {
              id: disputesId(id),
              message: `See ${counted(disputes, "gift")} with such a dispute`,
            },
          ]}
        />
        <p>{next}</p>
      </AlertDescription>
    </Alert>
  );
}

export function StillMissing({
  id,
  review,
  waits,
  canManage,
}: {
  id: string;
  review: OpeningReview;
  waits: BooksPreparation["waitingFor"];
  canManage: boolean;
}) {
  const nameOf = fundNames(review);
  const dayName = useDayName();
  const { findings } = review;

  if (findings.length === 0) {
    return (
      <NothingMissing
        id={id}
        review={review}
        waits={waits}
        canManage={canManage}
      />
    );
  }

  const placeOf = ({ line, fundId, reason, reference }: OpeningFinding) => {
    if (line !== null) {
      return lineId(id, line);
    }

    if (reference !== null || reason === "dispute_not_recorded") {
      return disputeId(id, reference);
    }

    if (fundId !== null) {
      return `${id}-fund-${fundId}`;
    }

    return reason.startsWith("old_books") ? `${id}-old-books` : `${id}-lines`;
  };

  const wordsOf = (finding: OpeningFinding) => {
    const words = findingWords(finding, nameOf);

    if (finding.line !== null) {
      return `Line ${finding.line}: ${words}`;
    }

    const day = review.openDisputes.find(
      ({ reference }) => reference !== null && reference === finding.reference,
    )?.giftDate;

    return day ? `Gift of ${dayName(day)}. ${words}` : words;
  };

  const ofDisputes = findings.filter(({ reference }) => reference !== null);

  const ofTheWhole = findings.filter(
    ({ line, reference }) => line === null && reference === null,
  );

  const ofLines = findings.filter(({ line }) => line !== null);

  const shown = [
    ...ofTheWhole,
    ...ofDisputes.slice(0, LINKS_SHOWN),
    ...ofLines.slice(0, LINKS_SHOWN),
  ];

  const others = findings.length - shown.length;

  return (
    <Alert role="note" variant="warning">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {counted(findings.length, "thing is", "things are")} still missing
      </AlertTitle>
      <AlertDescription>
        <ProblemLinks
          problems={shown.map((finding) => ({
            id: placeOf(finding),
            message: wordsOf(finding),
          }))}
        />
        {waitsForFile(findings, review.filesCanBeAdded) ? (
          <p>{FILE_HAS_TO_WAIT}</p>
        ) : null}
        {findings.some(
          ({ reason }) => reason === "dispute_without_program_fund",
        ) ? (
          <FieldLink {...CHOOSE_A_FUND} />
        ) : null}
        {others > 0 ? (
          <p>
            And {counted(others, "other thing")}. Each one stands below at its
            line, where you can show only the lines that miss something, or at
            its gift under “Open disputes”.
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

export function SavedVersions({ review }: { review: OpeningReview }) {
  const [latest, ...earlier] = review.versions;

  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      {latest ? (
        <p className="wrap-anywhere">
          Version {latest.version}, saved <Moment at={latest.savedAt} />
          {latest.savedByName ? ` by ${latest.savedByName}` : null}.
          {review.state === "open" ? " A colleague can go on from here." : null}
        </p>
      ) : null}
      {earlier.length > 0 ? (
        <details>
          <summary className="cursor-pointer py-1">Earlier versions</summary>
          <ol className="flex flex-col gap-0.5 pl-4">
            {earlier.map(({ preparation, version, savedAt, savedByName }) => (
              <li key={preparation} className="wrap-anywhere">
                Version {version}, <Moment at={savedAt} />
                {savedByName ? ` by ${savedByName}` : null}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </div>
  );
}
