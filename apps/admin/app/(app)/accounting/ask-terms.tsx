"use client";

import type { TermsChoices } from "@asym/api/admin/accounting/terms-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle } from "lucide-react";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { isNotAllowed } from "./accounting-api";
import { focusSoon } from "./books-form";
import { NOT_ALLOWED } from "./books-words";
import { DonorTermsForm } from "./donor-terms-form";
import { termsFormWords } from "./donor-terms-words";
import { NAMELESS_FUND } from "./restrictions-words";
import { useDecideTerms } from "./use-donor-terms";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export interface UndecidedTerms {
  fundId: string;
  fundName: string | null;
  termsKey: string;
}

interface Question extends UndecidedTerms {
  from: string;
  afterwards?: string;
  onDecided?: (choices: TermsChoices) => void;
}

export type AskTerms = ((question: Question) => void) | null;

const isTowardMissionaries = ({ termsKey }: Pick<UndecidedTerms, "termsKey">) =>
  termsKey.startsWith("missionary:");

export function giftsWords(terms: UndecidedTerms) {
  const fund = terms.fundName ?? NAMELESS_FUND;

  return isTowardMissionaries(terms)
    ? `gifts toward missionaries that go into ${fund}`
    : `gifts to ${fund}`;
}

export function AskTermsNotice({
  id,
  terms,
  onAsk,
  children,
  ...then
}: {
  id: string;
  terms: UndecidedTerms;
  onAsk: AskTerms;
  children: ReactNode;
} & Pick<Question, "afterwards" | "onDecided">) {
  return (
    <div
      id={id}
      role="group"
      tabIndex={-1}
      aria-label={`Donor terms of ${giftsWords(terms)}`}
      className="flex flex-col items-start gap-2 rounded-sm text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {children}
      {onAsk ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Decide now about ${giftsWords(terms)}`}
          onClick={() => onAsk({ ...terms, ...then, from: id })}
        >
          Decide now
        </Button>
      ) : (
        <p className="text-muted-foreground">
          Finance staff and administrators of this organization can decide these
          terms.
        </p>
      )}
    </div>
  );
}

const fieldAt = (id: string | undefined) =>
  id === undefined ? null : document.querySelector<HTMLElement>(`[id="${id}"]`);

function TermsQuestion({
  legalEntityId,
  question: { onDecided, ...terms },
  onClose,
}: {
  legalEntityId: string;
  question: Question;
  onClose: () => void;
}) {
  const headingId = useId();
  const decide = useDecideTerms();
  const isUnsure = decide.isError && isUnknownOutcome(decide.error);

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-lg border border-border p-4"
    >
      <div className="flex flex-col gap-1 text-sm">
        <h4 id={headingId} className="font-medium">
          Decide the donor terms first
        </h4>
        <p className="text-muted-foreground">
          Asym has no words that donors were shown with these gifts. What you
          entered so far is kept, and you come back to it.
        </p>
      </div>
      <DonorTermsForm
        words={termsFormWords(
          {
            towardMissionaries: isTowardMissionaries(terms),
            wordsState: "none_saved",
          },
          terms.fundName ?? NAMELESS_FUND,
        )}
        inForce={[]}
        pending={decide.isPending}
        onDecide={(choices, reason) =>
          decide.mutate(
            {
              legalEntityId,
              fundId: terms.fundId,
              termsKey: terms.termsKey,
              expectedVersion: 0,
              ...choices,
              reason,
            },
            {
              onSuccess: () => {
                onDecided?.(choices);
                onClose();
              },
            },
          )
        }
        onCancel={onClose}
      >
        {decide.isError ? (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertTitle>
              {isUnsure
                ? "Your decision isn’t confirmed"
                : "Your decision wasn’t saved"}
            </AlertTitle>
            <AlertDescription>
              {isNotAllowed(decide.error) ? NOT_ALLOWED : decide.error.message}
            </AlertDescription>
          </Alert>
        ) : null}
      </DonorTermsForm>
    </section>
  );
}

export function AsksTerms({
  legalEntityId,
  canDecide,
  children,
}: {
  legalEntityId: string;
  canDecide: boolean;
  children: (onAsk: AskTerms) => ReactNode;
}) {
  const [question, setQuestion] = useState<Question | null>(null);

  return (
    <>
      {canDecide && question ? (
        <TermsQuestion
          legalEntityId={legalEntityId}
          question={question}
          onClose={() => {
            setQuestion(null);
            focusSoon({
              get current() {
                return fieldAt(question.from) ?? fieldAt(question.afterwards);
              },
            });
          }}
        />
      ) : null}
      <div hidden={canDecide && question !== null}>
        {children(canDecide ? setQuestion : null)}
      </div>
    </>
  );
}
