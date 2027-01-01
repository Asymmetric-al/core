"use client";

import type {
  DonorTermsSet,
  TermsDecision,
} from "@asym/api/admin/accounting/terms-answer";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId } from "react";
import type { ReactNode } from "react";

import {
  HIDDEN_REASON,
  QUESTIONS,
  QUESTION_WORDS,
  answerInWords,
  canBeDecided,
  giftsInWords,
  withoutWords,
} from "./donor-terms-words";
import { Moment, useDayName } from "./moment";
import { endWords } from "./restrictions-words";

function Words({ set }: { set: DonorTermsSet }) {
  if (set.fundState === "missionary") {
    return (
      <p>
        This fund is a missionary’s now, so its name and its words aren’t shown
        here, and nothing more can be decided.
      </p>
    );
  }

  if (withoutWords(set)) {
    return (
      <>
        <p className="font-medium">No words recorded</p>
        <p className="text-muted-foreground">
          Asym has no record of any words shown with these gifts. The donors
          chose a missionary, and that is a preference. By itself, that
          restricts nothing. Decide by what your organization told its donors.
        </p>
      </>
    );
  }

  if (set.wordsState === "none_saved") {
    return (
      <>
        <p className="font-medium">No words saved</p>
        <p className="text-muted-foreground">
          Asym has no record of any words shown with these gifts. The donors may
          have known only the fund’s name.
        </p>
      </>
    );
  }

  if (set.wordsKeptBack) {
    return (
      <>
        <p className="font-medium">Words not shown here</p>
        <p className="text-muted-foreground">
          These words name somebody whose name Asym keeps back, so they aren’t
          shown here. Decide from what your organization knows about them.
        </p>
      </>
    );
  }

  if (set.words === null) {
    return (
      <>
        <p className="font-medium">Words removed</p>
        <p className="text-muted-foreground">
          The words shown with these gifts were removed, so nobody can decide
          them here.
        </p>
      </>
    );
  }

  return (
    <figure className="flex flex-col gap-1">
      <figcaption className="font-medium">What donors were shown</figcaption>
      <blockquote
        dir="auto"
        className="border-s-2 ps-3 wrap-anywhere whitespace-pre-wrap"
      >
        {set.words}
      </blockquote>
    </figure>
  );
}

function decisionReason({ reason, reasonKeptBack }: TermsDecision) {
  if (reasonKeptBack) {
    return "The reason isn’t shown here.";
  }

  return reason === null ? HIDDEN_REASON : `Why: ${reason}`;
}

export function Decision({ decision }: { decision: TermsDecision }) {
  const dayName = useDayName();
  const { donorRestriction, endsBy, endsOn } = decision;

  return (
    <div className="flex flex-col gap-2">
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-3">
        {QUESTIONS.map((question) => (
          <div key={question} className="flex flex-col gap-0.5">
            <dt className="font-medium">{QUESTION_WORDS[question].term}</dt>
            <dd className="text-muted-foreground">
              {answerInWords(decision, question)}
            </dd>
          </div>
        ))}
        {donorRestriction === "with_donor_restrictions" ? (
          <div className="flex flex-col gap-0.5">
            <dt className="font-medium">How it ends</dt>
            <dd className="text-muted-foreground">
              {endsBy === undefined || endsOn === undefined
                ? "Not recorded with this decision"
                : endWords({ endsBy }, endsOn && dayName(endsOn))}
            </dd>
          </div>
        ) : null}
      </dl>
      <div className="flex flex-col gap-0.5 text-muted-foreground wrap-anywhere">
        <p>
          Decided <Moment at={decision.decidedAt} />
          {decision.decidedByName ? ` by ${decision.decidedByName}` : null}
        </p>
        <p>{decisionReason(decision)}</p>
      </div>
    </div>
  );
}

export function EarlierDecisions({
  decisions,
}: {
  decisions: readonly TermsDecision[];
}) {
  return decisions.length > 0 ? (
    <details>
      <summary className="cursor-pointer">
        Earlier decisions ({decisions.length.toLocaleString("en-US")})
      </summary>
      <ol className="flex flex-col gap-4 pt-3 pl-4">
        {decisions.map((decision) => (
          <li key={decision.version}>
            <Decision decision={decision} />
          </li>
        ))}
      </ol>
    </details>
  ) : null;
}

export function DonorTermsItem({
  set,
  name,
  scope,
  canDecide,
  titleId,
  onOpen,
  children,
}: {
  set: DonorTermsSet;
  name: string;
  scope: string;
  canDecide: boolean;
  titleId: string;
  onOpen: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const [inForce, ...earlier] = set.decisions;

  return (
    <li className="flex flex-col gap-4 rounded-lg border p-4 text-sm">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h4
            id={titleId}
            tabIndex={-1}
            className="min-w-0 text-base font-medium outline-none wrap-anywhere"
          >
            {name}
          </h4>
          {set.towardMissionaries ? (
            <Badge variant="outline">Toward missionaries</Badge>
          ) : null}
          {set.fundState === "closed" ? (
            <Badge variant="outline">Closed fund</Badge>
          ) : null}
        </div>
        {set.fundState === "missionary" ? null : <p>{giftsInWords(set)}</p>}
      </div>
      <div id={`${id}-words`} className="flex flex-col gap-1">
        <Words set={set} />
      </div>
      {inForce ? <Decision decision={inForce} /> : null}
      <EarlierDecisions decisions={earlier} />
      {children}
      {canDecide && canBeDecided(set) ? (
        <Button
          variant={inForce ? "outline" : "default"}
          className="self-start"
          aria-label={`${inForce ? "Change decision" : "Decide"} for ${scope}`}
          aria-describedby={`${id}-words`}
          onClick={onOpen}
        >
          {inForce ? "Change decision" : "Decide"}
        </Button>
      ) : null}
    </li>
  );
}
