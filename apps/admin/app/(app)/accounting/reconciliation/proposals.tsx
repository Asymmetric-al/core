"use client";

import { NEAR_DAYS } from "@asym/api/admin/accounting/reconciliation-answer";
import type {
  MatchInput,
  MatchProposal,
  Reconciliation,
} from "@asym/api/admin/accounting/reconciliation-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId } from "react";

import { counted } from "../bank-words";
import { useDayName } from "../moment";
import { bookInput, bookKey, moneyWords } from "./reconciliation-words";

const inputOf = (proposal: MatchProposal): MatchInput[] => {
  const book = bookInput(proposal);

  return book ? [{ bank: [proposal.observationId], books: [book] }] : [];
};

function sideWords(text: string | null, reference: string | null) {
  const words = [text, reference && `Reference ${reference}`].filter(Boolean);

  return words.length > 0 ? `: ${words.join(" · ")}` : null;
}

function Proposal({
  proposal,
  pending,
  onMatch,
}: {
  proposal: MatchProposal;
  pending: boolean;
  onMatch: (() => void) | null;
}) {
  const dayName = useDayName();
  const amount = moneyWords(proposal.amountCents);

  const bank = sideWords(proposal.bankText, proposal.bankReference);
  const books = sideWords(proposal.bookText, proposal.bookReference);

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm">
      <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
        <p className="font-medium tabular-nums">
          {amount}
          {proposal.sameReference ? ", same reference" : null}
        </p>
        <p className="wrap-anywhere text-muted-foreground">
          Bank, {dayName(proposal.bankDate)}
          {bank}
        </p>
        <p className="wrap-anywhere text-muted-foreground">
          Books, {dayName(proposal.bookDate)}
          {books}
        </p>
      </div>
      {onMatch ? (
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          focusableWhenDisabled
          aria-label={`Match ${amount} of ${dayName(proposal.bankDate)}`}
          onClick={onMatch}
        >
          Match
        </Button>
      ) : null}
    </li>
  );
}

export function Proposals({
  proposals: { total, shown },
  pending,
  onMatch,
}: {
  proposals: Reconciliation["proposals"];
  pending: boolean;
  onMatch: ((matches: MatchInput[]) => void) | null;
}) {
  const headingId = useId();

  if (shown.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h4 id={headingId} className="text-sm font-medium">
          {counted(total, "pair")} that may belong together
        </h4>
        <p className="text-sm text-muted-foreground">
          {`Each pair has the same amount, at most ${NEAR_DAYS} days apart. Either the references are the same, not counting zeros in front of a number, or Asym found nothing else that could be the other half. Compare the two sides: a pair counts only when you match it.`}
        </p>
      </div>
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border"
      >
        {shown.map((proposal) => (
          <Proposal
            key={`${proposal.observationId}-${bookKey(proposal)}`}
            proposal={proposal}
            pending={pending}
            onMatch={onMatch ? () => onMatch(inputOf(proposal)) : null}
          />
        ))}
      </ul>
      {onMatch && shown.length > 1 ? (
        <Button
          variant="outline"
          className="self-start"
          disabled={pending}
          focusableWhenDisabled
          onClick={() => onMatch(shown.flatMap(inputOf))}
        >
          Match these {shown.length}
        </Button>
      ) : null}
    </section>
  );
}
