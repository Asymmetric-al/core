"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle, CircleCheck } from "lucide-react";

import { counted } from "./bank-words";
import { ProblemLinks } from "./books-form";
import { Moment } from "./moment";
import { lineId } from "./opening-lines";
import { findingWords, fundNames } from "./opening-words";

import type { BooksPreparation } from "@asym/api/admin/accounting/answer";
import type {
  OpeningFinding,
  OpeningReview,
} from "@asym/api/admin/accounting/opening-answer";

const LINKS_SHOWN = 8;

export const disputesId = (id: string) => `${id}-disputes`;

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
        <p>No line misses anything, but these balances may not be complete.</p>
        <ProblemLinks
          problems={[
            {
              id: disputesId(id),
              message: `Asym knows of ${counted(disputes, "open dispute")} that your balances don’t hold in full`,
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

  const placeOf = ({ line, fundId, reason }: OpeningFinding) => {
    if (line !== null) {
      return lineId(id, line);
    }

    if (fundId !== null) {
      return `${id}-fund-${fundId}`;
    }

    return reason.startsWith("old_books") ? `${id}-old-books` : `${id}-lines`;
  };

  const ofTheWhole = findings.filter(({ line }) => line === null);
  const ofLines = findings.filter(({ line }) => line !== null);
  const shown = [...ofTheWhole, ...ofLines.slice(0, LINKS_SHOWN)];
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
            message:
              finding.line === null
                ? findingWords(finding, nameOf)
                : `Line ${finding.line}: ${findingWords(finding, nameOf)}`,
          }))}
        />
        {others > 0 ? (
          <p>
            And {counted(others, "other thing")}. Each one stands at its line
            below, where you can show only the lines that miss something.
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
